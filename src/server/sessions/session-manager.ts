/**
 * Session Manager
 * 
 * Manages active transcription/translation sessions.
 * Handles:
 * - Session lifecycle (create, start, stop, end)
 * - STT provider connections
 * - Token routing to audience clients
 * - Database persistence
 */

import { EventEmitter } from 'events';
import type WebSocket from 'ws';
import { prisma } from '../db/client.js';
import { config } from '../config.js';
import { getSttProvider, type SttSession } from '../services/stt/index.js';
import type { 
  SessionConfig, 
  SttToken, 
  SttSessionConfig,
  ServerToAudienceMessage,
  TranslationType,
} from '../../shared/types.js';

/**
 * Active session state
 */
interface ActiveSession {
  id: string;
  dbSession: {
    id: string;
    name: string;
    inputLanguage: string;
    translationType: string;
    targetLanguage: string | null;
    languageA: string | null;
    languageB: string | null;
    contextTerms: unknown;
    status: string;
    createdAt: Date;
  };
  sttSession: SttSession | null;
  audienceClients: Set<WebSocket>;
  panelClient: WebSocket | null;
  
  // Token buffers
  finalTokens: SttToken[];
  pendingTokens: SttToken[];
  
  // Speaker tracking
  speakers: Map<string, { id: string; displayName: string; color: string }>;
}

/**
 * Session Manager events
 */
interface SessionManagerEvents {
  'session:created': (sessionId: string) => void;
  'session:started': (sessionId: string) => void;
  'session:ended': (sessionId: string) => void;
  'tokens': (sessionId: string, tokens: SttToken[]) => void;
  'error': (sessionId: string, error: Error) => void;
}

// Speaker colors for UI display
const SPEAKER_COLORS = [
  '#3B82F6', // Blue
  '#10B981', // Green
  '#F59E0B', // Amber
  '#EF4444', // Red
  '#8B5CF6', // Purple
  '#EC4899', // Pink
  '#06B6D4', // Cyan
  '#F97316', // Orange
];

/**
 * Session Manager singleton
 */
class SessionManager extends EventEmitter {
  private sessions: Map<string, ActiveSession> = new Map();
  private sttProvider = getSttProvider();

  constructor() {
    super();
    console.log(`[SessionManager] Initialized with STT provider: ${this.sttProvider.name}`);
  }

  /**
   * Create a new session
   */
  async createSession(sessionConfig: SessionConfig): Promise<{
    sessionId: string;
    audienceUrl: string;
    panelCaptureUrl: string;
  }> {
    // Create session in database
    const dbSession = await prisma.session.create({
      data: {
        name: sessionConfig.name,
        inputLanguage: sessionConfig.inputLanguage,
        translationType: sessionConfig.translationType,
        targetLanguage: sessionConfig.targetLanguage,
        languageA: sessionConfig.languageA,
        languageB: sessionConfig.languageB,
        contextTerms: sessionConfig.contextTerms || [],
        config: {
          model: config.soniox.model,
          audioFormat: 'pcm_s16le',
          sampleRate: 16000,
          numChannels: 1,
        },
        status: 'CREATED',
      },
    });

    // Create active session state
    const activeSession: ActiveSession = {
      id: dbSession.id,
      dbSession,
      sttSession: null,
      audienceClients: new Set(),
      panelClient: null,
      finalTokens: [],
      pendingTokens: [],
      speakers: new Map(),
    };

    this.sessions.set(dbSession.id, activeSession);

    const audienceUrl = `${config.appUrl}/session/${dbSession.id}`;
    const panelCaptureUrl = `${config.appUrl}/panel/${dbSession.id}`;

    console.log(`[SessionManager] Created session ${dbSession.id}: "${sessionConfig.name}"`);
    this.emit('session:created', dbSession.id);

    return {
      sessionId: dbSession.id,
      audienceUrl,
      panelCaptureUrl,
    };
  }

  /**
   * Get session by ID
   */
  getSession(sessionId: string): ActiveSession | undefined {
    return this.sessions.get(sessionId);
  }

  /**
   * Get session from database
   */
  async getSessionFromDb(sessionId: string) {
    return prisma.session.findUnique({
      where: { id: sessionId },
    });
  }

  /**
   * Start streaming for a session (called when panel connects)
   */
  async startStreaming(sessionId: string, panelClient: WebSocket): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    if (session.sttSession) {
      console.log(`[SessionManager] Session ${sessionId} already streaming`);
      return;
    }

    session.panelClient = panelClient;

    // Build STT session configuration
    const sttConfig = this.buildSttConfig(session);

    try {
      // Create STT session with the provider
      session.sttSession = await this.sttProvider.createSession(sttConfig);

      // Set up event handlers
      session.sttSession.on('tokens', (tokens: SttToken[]) => {
        this.handleTokens(sessionId, tokens);
      });

      session.sttSession.on('error', (error: Error) => {
        console.error(`[SessionManager] STT error for session ${sessionId}:`, error);
        this.emit('error', sessionId, error);
      });

      session.sttSession.on('finished', () => {
        console.log(`[SessionManager] STT finished for session ${sessionId}`);
      });

      session.sttSession.on('end', () => {
        console.log(`[SessionManager] STT connection ended for session ${sessionId}`);
        session.sttSession = null;
      });

      // Update session status in database
      await prisma.session.update({
        where: { id: sessionId },
        data: { status: 'ACTIVE' },
      });

      session.dbSession.status = 'ACTIVE';
      console.log(`[SessionManager] Started streaming for session ${sessionId}`);
      this.emit('session:started', sessionId);
    } catch (error) {
      console.error(`[SessionManager] Failed to start streaming for session ${sessionId}:`, error);
      throw error;
    }
  }

  /**
   * Build STT configuration from session data
   */
  private buildSttConfig(session: ActiveSession): SttSessionConfig {
    const sttConfig: SttSessionConfig = {
      sessionId: session.id,
      model: config.soniox.model,
      audioFormat: 'pcm_s16le',
      sampleRate: 16000,
      numChannels: 1,
      languageHints: [session.dbSession.inputLanguage],
      context: Array.isArray(session.dbSession.contextTerms) 
        ? session.dbSession.contextTerms as string[]
        : [],
      enableSpeakerDiarization: true,
      enableLanguageIdentification: true,
      enableEndpointDetection: true,
      clientReferenceId: session.id,
    };

    // Add translation configuration
    const translationType = session.dbSession.translationType as TranslationType;
    if (translationType === 'ONE_WAY' && session.dbSession.targetLanguage) {
      sttConfig.translation = {
        type: 'one_way',
        targetLanguage: session.dbSession.targetLanguage,
      };
    } else if (translationType === 'TWO_WAY' && session.dbSession.languageA && session.dbSession.languageB) {
      sttConfig.translation = {
        type: 'two_way',
        languageA: session.dbSession.languageA,
        languageB: session.dbSession.languageB,
      };
    }

    return sttConfig;
  }

  /**
   * Handle incoming audio chunk from panel
   */
  sendAudio(sessionId: string, audioChunk: Buffer): void {
    const session = this.sessions.get(sessionId);
    if (!session?.sttSession) {
      console.warn(`[SessionManager] Cannot send audio: session ${sessionId} not streaming`);
      return;
    }

    session.sttSession.sendAudio(audioChunk);
  }

  /**
   * Handle tokens from STT provider
   */
  private async handleTokens(sessionId: string, tokens: SttToken[]): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    // Process speaker information
    for (const token of tokens) {
      if (token.speaker && !session.speakers.has(token.speaker)) {
        const speakerIndex = session.speakers.size;
        const speaker = {
          id: token.speaker,
          displayName: `Speaker ${parseInt(token.speaker) + 1}`,
          color: SPEAKER_COLORS[speakerIndex % SPEAKER_COLORS.length],
        };
        session.speakers.set(token.speaker, speaker);

        // Create speaker in database
        try {
          await prisma.speaker.create({
            data: {
              sessionId,
              sonioxSpeakerLabel: token.speaker,
              displayName: speaker.displayName,
              color: speaker.color,
            },
          });
        } catch (error) {
          // Ignore duplicate key errors
          if (!(error instanceof Error && error.message.includes('Unique constraint'))) {
            console.error(`[SessionManager] Failed to create speaker:`, error);
          }
        }
      }
    }

    // Update token buffers
    const finalTokens = tokens.filter(t => t.isFinal);
    const pendingTokens = tokens.filter(t => !t.isFinal);

    session.finalTokens.push(...finalTokens);
    session.pendingTokens = pendingTokens;

    // Store final tokens in database
    if (finalTokens.length > 0) {
      try {
        await prisma.token.createMany({
          data: finalTokens.map(token => ({
            sessionId,
            text: token.text,
            startMs: token.startMs ?? null,
            endMs: token.endMs ?? null,
            isFinal: token.isFinal,
            translationStatus: token.translationStatus,
            language: token.language ?? null,
            sourceLanguage: token.sourceLanguage ?? null,
            confidence: token.confidence ?? null,
            speakerId: token.speaker ? session.speakers.get(token.speaker)?.id : null,
          })),
        });
      } catch (error) {
        console.error(`[SessionManager] Failed to store tokens:`, error);
      }
    }

    // Broadcast to audience clients
    this.broadcastToAudience(sessionId, {
      type: 'tokens',
      tokens,
    });

    // Emit event
    this.emit('tokens', sessionId, tokens);

    // Log to terminal for debugging
    this.logTokensToTerminal(sessionId, tokens);
  }

  /**
   * Log tokens to terminal for debugging
   */
  private logTokensToTerminal(_sessionId: string, tokens: SttToken[]): void {
    for (const token of tokens) {
      const speakerLabel = token.speaker ? `[Speaker ${parseInt(token.speaker) + 1}]` : '';
      const finalLabel = token.isFinal ? '✓' : '○';
      const translationLabel = token.translationStatus === 'TRANSLATION' ? '🌐' : '';
      const langLabel = token.language ? `(${token.language})` : '';
      
      console.log(
        `${finalLabel} ${speakerLabel} ${translationLabel}${langLabel}: ${token.text}`
      );
    }
  }

  /**
   * Add audience client to session
   */
  addAudienceClient(sessionId: string, client: WebSocket): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    session.audienceClients.add(client);
    console.log(`[SessionManager] Audience client added to session ${sessionId} (total: ${session.audienceClients.size})`);

    // Send initial state
    const initialState: ServerToAudienceMessage = {
      type: 'state',
      session: {
        id: session.dbSession.id,
        name: session.dbSession.name,
        createdAt: session.dbSession.createdAt,
        status: session.dbSession.status as 'CREATED' | 'ACTIVE' | 'PAUSED' | 'ENDED',
        inputLanguage: session.dbSession.inputLanguage,
        translationType: session.dbSession.translationType as TranslationType,
        targetLanguage: session.dbSession.targetLanguage,
        languageA: session.dbSession.languageA,
        languageB: session.dbSession.languageB,
        contextTerms: Array.isArray(session.dbSession.contextTerms) 
          ? session.dbSession.contextTerms as string[]
          : [],
      },
      recentTokens: [...session.finalTokens.slice(-100), ...session.pendingTokens],
    };

    client.send(JSON.stringify(initialState));
  }

  /**
   * Remove audience client from session
   */
  removeAudienceClient(sessionId: string, client: WebSocket): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.audienceClients.delete(client);
      console.log(`[SessionManager] Audience client removed from session ${sessionId} (remaining: ${session.audienceClients.size})`);
    }
  }

  /**
   * Broadcast message to all audience clients
   */
  private broadcastToAudience(sessionId: string, message: ServerToAudienceMessage): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    const messageStr = JSON.stringify(message);
    for (const client of session.audienceClients) {
      if (client.readyState === 1) { // WebSocket.OPEN
        client.send(messageStr);
      }
    }
  }

  /**
   * Stop streaming for a session
   */
  async stopStreaming(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    if (session.sttSession) {
      await session.sttSession.close();
      session.sttSession = null;
    }

    session.panelClient = null;

    await prisma.session.update({
      where: { id: sessionId },
      data: { status: 'PAUSED' },
    });

    session.dbSession.status = 'PAUSED';
    console.log(`[SessionManager] Stopped streaming for session ${sessionId}`);
  }

  /**
   * End a session completely
   */
  async endSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    // Stop STT if running
    if (session.sttSession) {
      await session.sttSession.close();
    }

    // Notify audience clients
    this.broadcastToAudience(sessionId, { type: 'session_ended' });

    // Close all audience connections
    for (const client of session.audienceClients) {
      client.close();
    }

    // Update database
    await prisma.session.update({
      where: { id: sessionId },
      data: { 
        status: 'ENDED',
        endedAt: new Date(),
      },
    });

    // Remove from active sessions
    this.sessions.delete(sessionId);

    console.log(`[SessionManager] Ended session ${sessionId}`);
    this.emit('session:ended', sessionId);
  }

  /**
   * Get all active sessions
   */
  getActiveSessions(): string[] {
    return Array.from(this.sessions.keys());
  }

  // Typed event emitter methods
  on<K extends keyof SessionManagerEvents>(event: K, listener: SessionManagerEvents[K]): this {
    return super.on(event, listener);
  }

  off<K extends keyof SessionManagerEvents>(event: K, listener: SessionManagerEvents[K]): this {
    return super.off(event, listener);
  }

  emit<K extends keyof SessionManagerEvents>(event: K, ...args: Parameters<SessionManagerEvents[K]>): boolean {
    return super.emit(event, ...args);
  }
}

// Export singleton instance
export const sessionManager = new SessionManager();

