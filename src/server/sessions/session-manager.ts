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
  
  // Utterance buffer - accumulates tokens until <end> is received
  utteranceBuffer: SttToken[];
  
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
      utteranceBuffer: [],
      speakers: new Map(),
    };

    this.sessions.set(dbSession.id, activeSession);

    const audienceUrl = `${config.frontendUrl}/session/${dbSession.id}`;
    const panelCaptureUrl = `${config.frontendUrl}/panel/${dbSession.id}`;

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
   * 
   * @param sessionId - Session ID
   * @param panelClient - WebSocket connection to panel
   * @param audioFormat - Audio format from client (default: webm_opus for browser)
   */
  async startStreaming(
    sessionId: string, 
    panelClient: WebSocket,
    audioFormat: string = 'webm_opus'
  ): Promise<void> {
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
    // Use the audio format provided by the client (webm_opus for browser, pcm_s16le for raw PCM)
    const sttConfig = this.buildSttConfig(session, audioFormat);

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
   * 
   * @param session - The active session
   * @param audioFormat - Audio format: 'pcm_s16le' for raw PCM (required by Soniox real-time API)
   */
  private buildSttConfig(session: ActiveSession, audioFormat: string = 'pcm_s16le'): SttSessionConfig {
    const sttConfig: SttSessionConfig = {
      sessionId: session.id,
      model: config.soniox.model,
      audioFormat,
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
        // Soniox speaker labels are "1", "2", "3", etc. (1-indexed)
        // So we use them directly without adding 1
        const speakerNumber = parseInt(token.speaker) || (speakerIndex + 1);
        const speaker = {
          id: token.speaker, // Temporary: will be replaced with database UUID
          displayName: `Speaker ${speakerNumber}`,
          color: SPEAKER_COLORS[speakerIndex % SPEAKER_COLORS.length],
        };
        session.speakers.set(token.speaker, speaker);

        // Create speaker in database
        try {
          const dbSpeaker = await prisma.speaker.create({
            data: {
              sessionId,
              sonioxSpeakerLabel: token.speaker,
              displayName: speaker.displayName,
              color: speaker.color,
            },
          });
          // Update the Map with the database UUID
          session.speakers.set(token.speaker, {
            id: dbSpeaker.id, // Store database UUID, not Soniox label
            displayName: speaker.displayName,
            color: speaker.color,
          });
        } catch (error) {
          // If it's a duplicate, fetch the existing speaker
          if (error instanceof Error && error.message.includes('Unique constraint')) {
            try {
              const existingSpeaker = await prisma.speaker.findUnique({
                where: {
                  sessionId_sonioxSpeakerLabel: {
                    sessionId,
                    sonioxSpeakerLabel: token.speaker,
                  },
                },
              });
              if (existingSpeaker) {
                session.speakers.set(token.speaker, {
                  id: existingSpeaker.id,
                  displayName: existingSpeaker.displayName || speaker.displayName,
                  color: existingSpeaker.color || speaker.color,
                });
              }
            } catch (fetchError) {
              console.error(`[SessionManager] Failed to fetch existing speaker:`, fetchError);
            }
          } else {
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

    // Store final tokens in database and accumulate for utterances
    if (finalTokens.length > 0) {
      try {
        // Create tokens in database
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
          skipDuplicates: true, // Skip if token already exists
        });
        
        // Accumulate tokens in utterance buffer
        // Filter out <end> tokens from buffer but check if we should finalize
        const hasEndToken = finalTokens.some(t => t.text === '<end>');
        const tokensForBuffer = finalTokens.filter(t => t.text !== '<end>');
        session.utteranceBuffer.push(...tokensForBuffer);
        
        // When we see <end>, finalize the buffered utterance
        if (hasEndToken && session.utteranceBuffer.length > 0) {
          await this.finalizeUtterances(sessionId, session.utteranceBuffer);
          session.utteranceBuffer = []; // Clear buffer after finalizing
        }
      } catch (error) {
        console.error(`[SessionManager] Failed to store tokens:`, error);
        // Log the full error for debugging
        if (error instanceof Error) {
          console.error(`[SessionManager] Error details:`, error.message, error.stack);
        }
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
      const speakerNumber = token.speaker ? (parseInt(token.speaker) || 1) : 0;
      const speakerLabel = token.speaker ? `[Speaker ${speakerNumber}]` : '';
      const finalLabel = token.isFinal ? '✓' : '○';
      const translationLabel = token.translationStatus === 'TRANSLATION' ? '🌐' : '';
      const langLabel = token.language ? `(${token.language})` : '';
      
      console.log(
        `${finalLabel} ${speakerLabel} ${translationLabel}${langLabel}: ${token.text}`
      );
    }
  }

  /**
   * Group final tokens into utterances and save them to the database
   * An utterance is a complete spoken segment, typically grouped by:
   * - Same speaker
   * - Consecutive tokens (no large time gaps)
   * 
   * IMPORTANT: We group ALL tokens (both original and translation) together
   * by speaker and time, then extract original and translated text separately.
   */
  private async finalizeUtterances(sessionId: string, tokens: SttToken[]): Promise<void> {
    if (tokens.length === 0) return;

    const session = this.sessions.get(sessionId);
    if (!session) return;

    // Group tokens by speaker first, then by time windows
    // We want to group ORIGINAL and TRANSLATION tokens together for the same utterance
    const tokensBySpeaker = new Map<string, SttToken[]>();
    
    for (const token of tokens) {
      const speakerKey = token.speaker || 'unknown';
      if (!tokensBySpeaker.has(speakerKey)) {
        tokensBySpeaker.set(speakerKey, []);
      }
      tokensBySpeaker.get(speakerKey)!.push(token);
    }

    // Process each speaker's tokens
    for (const [, speakerTokens] of tokensBySpeaker.entries()) {
      // Sort tokens by start time
      const sortedTokens = speakerTokens.sort((a, b) => {
        const aTime = a.startMs ?? 0;
        const bTime = b.startMs ?? 0;
        return aTime - bTime;
      });

      // Group into utterances by time gaps (> 2 seconds = new utterance)
      const utteranceGroups: SttToken[][] = [];
      let currentGroup: SttToken[] = [];

      for (let i = 0; i < sortedTokens.length; i++) {
        const token = sortedTokens[i];
        const prevToken = i > 0 ? sortedTokens[i - 1] : null;

        // Check if we should start a new utterance
        const shouldBreak =
          !prevToken ||
          (token.startMs !== undefined &&
            prevToken.endMs !== undefined &&
            token.startMs - prevToken.endMs > 2000); // 2 second gap

        if (shouldBreak && currentGroup.length > 0) {
          utteranceGroups.push(currentGroup);
          currentGroup = [token];
        } else {
          currentGroup.push(token);
        }
      }

      // Add the last group
      if (currentGroup.length > 0) {
        utteranceGroups.push(currentGroup);
      }

      // Create utterances for each group
      for (const group of utteranceGroups) {
        if (group.length === 0) continue;

        // Get the first token's properties
        const firstToken = group[0];
        const lastToken = group[group.length - 1];

        // Build original and translated text from ALL tokens in the group
        // Group by translation status to separate original and translation
        const originalTokens = group.filter(t => 
          t.translationStatus === 'ORIGINAL' || t.translationStatus === 'NONE'
        );
        const translatedTokens = group.filter(t => 
          t.translationStatus === 'TRANSLATION'
        );

        // Join tokens WITHOUT spaces - tokens already include proper spacing
        const textOriginal = originalTokens.map(t => t.text).join('').trim();
        const textTranslated = translatedTokens.length > 0
          ? translatedTokens.map(t => t.text).join('').trim()
          : null;

        // Skip if no original text (shouldn't happen, but safety check)
        if (!textOriginal) continue;

        // Get speaker ID
        const speakerId = firstToken.speaker
          ? session.speakers.get(firstToken.speaker)?.id
          : null;

        // Calculate timing
        const startMs = firstToken.startMs ?? 0;
        const endMs = lastToken.endMs ?? startMs;

        // Get source language
        const sourceLanguage = firstToken.sourceLanguage || firstToken.language || session.dbSession.inputLanguage;

        try {
          // Create utterance
          const utterance = await prisma.utterance.create({
            data: {
              sessionId,
              speakerId,
              startMs,
              endMs,
              sourceLanguage,
              textOriginal,
              textTranslated,
            },
          });

          // Update tokens with utteranceId
          // Link ALL tokens in the group (both original and translation)
          // We match by speaker, time window, and session
          await prisma.token.updateMany({
            where: {
              sessionId,
              speakerId: speakerId || undefined,
              startMs: {
                gte: startMs - 100, // Small buffer for timing
                lte: endMs + 100,
              },
              utteranceId: null, // Only update tokens not already linked
            },
            data: {
              utteranceId: utterance.id,
            },
          });

          // Broadcast utterance finalized event
          this.broadcastToAudience(sessionId, {
            type: 'utterance_finalized',
            utteranceId: utterance.id,
            text: textOriginal,
            translatedText: textTranslated || undefined,
            speaker: firstToken.speaker ? `Speaker ${parseInt(firstToken.speaker) || 1}` : undefined,
          });

          console.log(`[SessionManager] Created utterance ${utterance.id} for session ${sessionId}: "${textOriginal}" | "${textTranslated || '(no translation)'}"`);
        } catch (error) {
          console.error(`[SessionManager] Failed to create utterance:`, error);
          if (error instanceof Error) {
            console.error(`[SessionManager] Error details:`, error.message);
          }
        }
      }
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

