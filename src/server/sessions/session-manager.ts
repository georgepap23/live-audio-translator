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
import { getTtsProvider, type TtsSession } from '../services/tts/index.js';
import type { 
  SessionConfig, 
  SttToken, 
  SttSessionConfig,
  ServerToAudienceMessage,
  TranslationType,
  TtsAudioFormat,
  ClientPlatform,
} from '../../shared/types.js';
import type { TtsOutputFormat } from '../services/tts/tts-provider.js';
import { metricsCollector, MetricStages } from '../metrics/metrics-collector.js';

/**
 * Dialogue turn - a single "card" in the conversation
 * When speaker changes, a new turn is created
 */
interface DialogueTurn {
  id: string;
  speakerId: string;
  speakerLabel: string;
  speakerColor: string;
  messages: Array<{
    id: string;
    originalText: string;
    translatedText: string;
    timestamp: number;
  }>;
}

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
  
  // Token buffers (for processing)
  finalTokens: SttToken[];
  pendingTokens: SttToken[];
  
  // Utterance buffer - accumulates tokens until <end> is received
  utteranceBuffer: SttToken[];
  
  // Speaker tracking
  speakers: Map<string, { id: string; displayName: string; color: string }>;
  
  // IN-MEMORY dialogue buffer - keeps conversation turns for new/refreshing clients
  dialogueBuffer: DialogueTurn[];
  lastSpeakerId: string | null;
  
  // TTS (Text-to-Speech) support
  ttsSession: TtsSession | null;
  audienceTtsEnabled: Map<WebSocket, boolean>; // Track TTS preference per client (Option A)
  audiencePlatform: Map<WebSocket, ClientPlatform>; // Track platform per client for format selection
  speakerVoiceMap: Map<string, string>; // Map speaker ID to voice key (e.g., '1' -> 'el_1', '2' -> 'el_2')
  
  // TTS Queue for sequential processing (prevents audio mixing/cutting)
  ttsQueue: Array<{ text: string; speakerId: string | null }>;
  ttsProcessing: boolean; // Flag to track if TTS is currently processing
  currentTtsSession: TtsSession | null; // Track current TTS session for cancellation
  // STT reconnect tracking
  lastAudioFormat?: string;
  sttReconnectAttempts?: number;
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
  private ttsProvider = getTtsProvider();

  constructor() {
    super();
    console.log(`[SessionManager] Initialized with STT provider: ${this.sttProvider.name}`);
    if (this.ttsProvider) {
      console.log(`[SessionManager] TTS enabled with provider: ${this.ttsProvider.name}`);
    } else {
      console.log(`[SessionManager] TTS disabled (no API key configured)`);
    }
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
      dialogueBuffer: [],
      lastSpeakerId: null,
      ttsSession: null,
      audienceTtsEnabled: new Map(),
      audiencePlatform: new Map(), // Track platform per client for TTS format selection
      speakerVoiceMap: new Map(), // Speaker ID -> voice key mapping
      ttsQueue: [], // Queue for sequential TTS processing
      ttsProcessing: false, // Flag to track if TTS is currently processing
      currentTtsSession: null, // Track current TTS session
    };

    this.sessions.set(dbSession.id, activeSession);

    // Use network IP for audience (QR codes, other devices)
    const audienceUrl = `${config.frontendUrl}/session/${dbSession.id}`;
    // Use localhost for panel (requires microphone access)
    const panelCaptureUrl = `${config.localFrontendUrl}/panel/${dbSession.id}`;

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
    session.lastAudioFormat = audioFormat;
    session.sttReconnectAttempts = 0;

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

        // Minimal auto-retry: try once to repair the STT connection if panel is still connected
        const attempts = session.sttReconnectAttempts ?? 0;
        if (session.panelClient && session.lastAudioFormat && attempts < 1) {
          session.sttReconnectAttempts = attempts + 1;
          console.log(`[SessionManager] Attempting STT reconnect #${session.sttReconnectAttempts} for session ${sessionId}`);
          setTimeout(() => {
            this.startStreaming(sessionId, session.panelClient as WebSocket, session.lastAudioFormat as string)
              .catch((err) => {
                console.error(`[SessionManager] STT reconnect failed for session ${sessionId}:`, err);
                try {
                  session.panelClient?.send(JSON.stringify({ type: 'streaming_stopped', reason: 'stt_reconnect_failed' }));
                } catch (e) {
                  // ignore
                }
              });
          }, 300);
          return;
        }

        // Notify panel to stop sending audio
        try {
          session.panelClient?.send(JSON.stringify({ type: 'streaming_stopped', reason: 'stt_disconnected' }));
        } catch (e) {
          // ignore
        }
      });

      // Initialize TTS session if provider is available
      if (this.ttsProvider) {
        console.log(`[SessionManager] Initializing TTS for session ${sessionId}`);
        try {
          // Determine which language to use for TTS (prefer target language for translation)
          const ttsLanguage = session.dbSession.targetLanguage || session.dbSession.inputLanguage;
          
          // Select voice ID based on language (use language-specific voice if available)
          let voiceId = config.elevenlabs.defaultVoiceId;
          let voiceKey = ttsLanguage;
          
          // Handle gender-specific voices (e.g., el_ma, el_fe)
          // For Greek (el), default to male voice (el_ma) if no gender-specific key found
          if (ttsLanguage === 'el' && !config.elevenlabs.voiceMap[ttsLanguage]) {
            voiceKey = 'el_ma'; // Default to male Greek voice
          }
          
          if (voiceKey && config.elevenlabs.voiceMap[voiceKey]) {
            voiceId = config.elevenlabs.voiceMap[voiceKey];
            console.log(`[SessionManager] Using language-specific voice for ${voiceKey}: ${voiceId}`);
          } else {
            console.log(`[SessionManager] Using default multilingual voice: ${voiceId}`);
          }
          
          // Note: This session is not used for synthesis - we create per-utterance sessions
          // in synthesizeTtsAsync() to handle speaker-specific voices and format negotiation
          const ttsConfig = {
            sessionId,
            language: ttsLanguage,
            model: config.elevenlabs.model,
            voiceId,
            outputFormat: 'mp3_44100_128' as const, // Default format for initial session
            speed: config.elevenlabs.speed ?? 1.0,
          };
          
          session.ttsSession = await this.ttsProvider.createSession(ttsConfig);
          
          // Set up TTS event handlers (used if initial session is ever triggered)
          session.ttsSession.on('audio', (audioChunk: Buffer) => {
            // Convert audio chunk to base64 for JSON transport
            const base64Audio = audioChunk.toString('base64');
            
            // Broadcast to clients with TTS enabled (default to MP3 format)
            this.broadcastTtsAudio(sessionId, base64Audio, 'mp3');
          });
          
          session.ttsSession.on('start', () => {
            this.broadcastToAudienceTtsEnabled(sessionId, { type: 'tts_start' });
          });
          
          session.ttsSession.on('end', () => {
            this.broadcastToAudienceTtsEnabled(sessionId, { type: 'tts_end' });
          });
          
          session.ttsSession.on('error', (error: Error) => {
            console.error(`[SessionManager] TTS error for session ${sessionId}:`, error);
            // Don't emit error - TTS is optional, shouldn't break session
          });
          
          console.log(`[SessionManager] TTS initialized for session ${sessionId}`);
        } catch (error) {
          console.error(`[SessionManager] Failed to initialize TTS for session ${sessionId}:`, error);
          // Don't throw - TTS is optional
        }
      }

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
   * 
   * CRITICAL PATH OPTIMIZATION:
   * 1. Process speaker info in-memory (synchronous, needed for broadcast)
   * 2. Update in-memory token buffers (synchronous)
   * 3. Broadcast to audience FIRST (critical path - lowest latency)
   * 4. Defer all database operations to async (fire-and-forget)
   */
  private handleTokens(sessionId: string, tokens: SttToken[]): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    // METRICS: Start timing backend processing
    const backendStartTime = performance.now();

    // ========================================================================
    // STEP 1: Process speaker information IN-MEMORY (synchronous)
    // This is needed for broadcast but we defer DB write
    // ========================================================================
    const newSpeakers: Array<{ sonioxLabel: string; displayName: string; color: string }> = [];
    
    for (const token of tokens) {
      if (token.speaker && !session.speakers.has(token.speaker)) {
        const speakerIndex = session.speakers.size;
        const speakerNumber = parseInt(token.speaker) || (speakerIndex + 1);
        const speaker = {
          id: token.speaker, // Temporary ID, will be updated by async DB write
          displayName: `Speaker ${speakerNumber}`,
          color: SPEAKER_COLORS[speakerIndex % SPEAKER_COLORS.length],
        };
        session.speakers.set(token.speaker, speaker);
        newSpeakers.push({
          sonioxLabel: token.speaker,
          displayName: speaker.displayName,
          color: speaker.color,
        });
        
        // Assign voice to speaker based on target language and speaker number
        const ttsLanguage = session.dbSession.targetLanguage || session.dbSession.inputLanguage;
        if (ttsLanguage && !session.speakerVoiceMap.has(token.speaker)) {
          // Build voice key: language + speaker number (e.g., 'el_1', 'el_2', 'el_3', 'el_4')
          const voiceKey = `${ttsLanguage}_${speakerNumber}`;
          
          // Check if this voice key exists in the voice map
          if (config.elevenlabs.voiceMap[voiceKey]) {
            session.speakerVoiceMap.set(token.speaker, voiceKey);
            console.log(`[SessionManager] Assigned voice ${voiceKey} to speaker ${token.speaker} (Speaker ${speakerNumber})`);
          } else {
            // Fallback: cycle through available voices for this language
            const languageVoices = Object.keys(config.elevenlabs.voiceMap).filter(k => k.startsWith(`${ttsLanguage}_`));
            if (languageVoices.length > 0) {
              const fallbackVoiceKey = languageVoices[(speakerNumber - 1) % languageVoices.length];
              session.speakerVoiceMap.set(token.speaker, fallbackVoiceKey);
              console.log(`[SessionManager] Assigned voice ${fallbackVoiceKey} to speaker ${token.speaker} (cycling through ${languageVoices.length} available voices)`);
            } else {
              console.log(`[SessionManager] No language-specific voices found for ${ttsLanguage}, will use default`);
            }
          }
        }
      }
    }

    // ========================================================================
    // STEP 2: Update in-memory token buffers (synchronous)
    // ========================================================================
    const finalTokens = tokens.filter(t => t.isFinal);
    const pendingTokens = tokens.filter(t => !t.isFinal);

    session.finalTokens.push(...finalTokens);
    session.pendingTokens = pendingTokens;

    // Check for <end> token and prepare utterance finalization
    const hasEndToken = finalTokens.some(t => t.text === '<end>');
    const tokensForBuffer = finalTokens.filter(t => t.text !== '<end>');
    session.utteranceBuffer.push(...tokensForBuffer);
    
    // Capture buffer for async finalization before clearing
    const utteranceTokensToFinalize = hasEndToken && session.utteranceBuffer.length > 0
      ? [...session.utteranceBuffer]
      : null;
    
    if (hasEndToken) {
      session.utteranceBuffer = []; // Clear buffer immediately
    }

    // ========================================================================
    // STEP 2.5: Update dialogue buffer (for new/refreshing clients)
    // ========================================================================
    this.updateDialogueBuffer(session, finalTokens);

    // ========================================================================
    // STEP 3: BROADCAST TO AUDIENCE FIRST (critical path - lowest latency)
    // ========================================================================
    this.broadcastToAudience(sessionId, {
      type: 'tokens',
      tokens,
    });

    // METRICS: Record backend processing time (includes broadcast)
    const backendEndTime = performance.now();
    metricsCollector.recordMeasurement(
      sessionId, 
      MetricStages.BACKEND_PROCESSING, 
      backendEndTime - backendStartTime
    );

    // Emit event (for debugging/logging)
    this.emit('tokens', sessionId, tokens);

    // ========================================================================
    // STEP 4: DEFER DATABASE OPERATIONS (async, fire-and-forget)
    // These run in the background and don't block the critical path
    // ========================================================================
    this.persistTokensAsync(sessionId, finalTokens, newSpeakers, utteranceTokensToFinalize);
  }

  /**
   * Update the in-memory dialogue buffer with new tokens
   * This maintains conversation turns for new/refreshing clients
   */
  private updateDialogueBuffer(session: ActiveSession, finalTokens: SttToken[]): void {
    if (finalTokens.length === 0) return;

    // Group tokens by speaker and translation status
    const speakerGroups = new Map<string, { original: string[]; translated: string[] }>();
    
    for (const token of finalTokens) {
      if (token.text === '<end>') continue;
      
      const speakerId = token.speaker || 'unknown';
      if (speakerId === 'unknown') continue;
      
      if (!speakerGroups.has(speakerId)) {
        speakerGroups.set(speakerId, { original: [], translated: [] });
      }
      
      const group = speakerGroups.get(speakerId)!;
      if (token.translationStatus === 'TRANSLATION') {
        group.translated.push(token.text);
      } else {
        group.original.push(token.text);
      }
    }

    // Process each speaker's tokens
    for (const [speakerId, group] of speakerGroups) {
      const originalText = group.original.join('').trim();
      const translatedText = group.translated.join('').trim();
      
      if (!originalText && !translatedText) continue;

      // Get speaker info
      const speakerInfo = session.speakers.get(speakerId);
      const speakerLabel = speakerInfo?.displayName || `Speaker ${parseInt(speakerId) || 1}`;
      const speakerColor = speakerInfo?.color || SPEAKER_COLORS[0];

      const lastTurn = session.dialogueBuffer[session.dialogueBuffer.length - 1];
      const messageId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

      // Case 1: Only translation - update last message of same speaker
      if (!originalText && translatedText && lastTurn && lastTurn.speakerId === speakerId) {
        const lastMsg = lastTurn.messages[lastTurn.messages.length - 1];
        if (lastMsg && !lastMsg.translatedText) {
          lastMsg.translatedText = translatedText;
          continue;
        }
      }

      // Case 2: Same speaker as last turn - append to that turn
      if (lastTurn && lastTurn.speakerId === speakerId && originalText) {
        const lastMsg = lastTurn.messages[lastTurn.messages.length - 1];
        
        // Skip duplicate
        if (lastMsg && lastMsg.originalText === originalText) {
          if (translatedText && !lastMsg.translatedText) {
            lastMsg.translatedText = translatedText;
          }
          continue;
        }
        
        // Append new message to existing turn
        lastTurn.messages.push({
          id: messageId,
          originalText,
          translatedText,
          timestamp: Date.now(),
        });
      }
      // Case 3: Different speaker (or no turns) - create NEW turn
      else if (originalText) {
        const turnId = `turn-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
        session.dialogueBuffer.push({
          id: turnId,
          speakerId,
          speakerLabel,
          speakerColor,
          messages: [{
            id: messageId,
            originalText,
            translatedText,
            timestamp: Date.now(),
          }],
        });
        session.lastSpeakerId = speakerId;
      }
    }

    // Limit buffer size (keep last ~100 turns to prevent memory bloat)
    const MAX_DIALOGUE_TURNS = 100;
    if (session.dialogueBuffer.length > MAX_DIALOGUE_TURNS) {
      session.dialogueBuffer = session.dialogueBuffer.slice(-MAX_DIALOGUE_TURNS);
    }
  }

  /**
   * Persist tokens to database asynchronously (fire-and-forget)
   * This runs in the background and doesn't block the critical path
   */
  private async persistTokensAsync(
    sessionId: string,
    finalTokens: SttToken[],
    newSpeakers: Array<{ sonioxLabel: string; displayName: string; color: string }>,
    utteranceTokensToFinalize: SttToken[] | null
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    try {
      // Create new speakers in database (in parallel if multiple)
      if (newSpeakers.length > 0) {
        await Promise.all(newSpeakers.map(async (speaker) => {
          try {
            const dbSpeaker = await prisma.speaker.create({
              data: {
                sessionId,
                sonioxSpeakerLabel: speaker.sonioxLabel,
                displayName: speaker.displayName,
                color: speaker.color,
              },
            });
            // Update the Map with the database UUID
            session.speakers.set(speaker.sonioxLabel, {
              id: dbSpeaker.id,
              displayName: speaker.displayName,
              color: speaker.color,
            });
          } catch (error) {
            // If it's a duplicate, fetch the existing speaker
            if (error instanceof Error && error.message.includes('Unique constraint')) {
              const existingSpeaker = await prisma.speaker.findUnique({
                where: {
                  sessionId_sonioxSpeakerLabel: {
                    sessionId,
                    sonioxSpeakerLabel: speaker.sonioxLabel,
                  },
                },
              });
              if (existingSpeaker) {
                session.speakers.set(speaker.sonioxLabel, {
                  id: existingSpeaker.id,
                  displayName: existingSpeaker.displayName || speaker.displayName,
                  color: existingSpeaker.color || speaker.color,
                });
              }
            } else {
              console.error(`[SessionManager] Failed to create speaker:`, error);
            }
          }
        }));
      }

      // Store final tokens in database
      if (finalTokens.length > 0) {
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
          skipDuplicates: true,
        });
      }

      // Finalize utterances if needed
      if (utteranceTokensToFinalize) {
        await this.finalizeUtterances(sessionId, utteranceTokensToFinalize);
      }
    } catch (error) {
      // Log but don't throw - this is fire-and-forget
      console.error(`[SessionManager] Async DB error for session ${sessionId}:`, error);
      if (error instanceof Error) {
        console.error(`[SessionManager] Error details:`, error.message);
      }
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
          
          // Queue TTS for translated text (processed sequentially to prevent mixing)
          // Only queue if at least one client has TTS enabled
          const hasTtsEnabledClients = Array.from(session.audienceTtsEnabled.values()).some(v => v === true);
          if (textTranslated && session.ttsSession && hasTtsEnabledClients) {
            const speakerId = firstToken.speaker || null;
            this.queueTts(sessionId, textTranslated, speakerId);
          } else if (textTranslated && session.ttsSession && !hasTtsEnabledClients) {
            console.log(`[SessionManager] Skipping TTS synthesis - no clients have TTS enabled`);
          }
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
   * 
   * SIMPLE APPROACH:
   * Send the in-memory dialogue buffer immediately - maintains dialogue flow
   * No database fetching, just in-memory buffer with proper turn tracking
   */
  addAudienceClient(sessionId: string, client: WebSocket): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    session.audienceClients.add(client);
    console.log(`[SessionManager] Audience client added to session ${sessionId} (total: ${session.audienceClients.size})`);

    // Send initial state with dialogue buffer (maintains conversation turn order)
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
      // Send dialogue buffer (pre-formatted conversation turns) for immediate display
      dialogueBuffer: session.dialogueBuffer,
      // Also send pending tokens for any in-progress speech
      recentTokens: session.pendingTokens,
    };

    client.send(JSON.stringify(initialState));
    console.log(`[SessionManager] Sent ${session.dialogueBuffer.length} dialogue turns to new client`);
  }

  /**
   * Remove audience client from session
   */
  removeAudienceClient(sessionId: string, client: WebSocket): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.audienceClients.delete(client);
      session.audienceTtsEnabled.delete(client); // Clean up TTS preference
      session.audiencePlatform.delete(client); // Clean up platform tracking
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
   * Broadcast message only to audience clients with TTS enabled (Option A - efficient)
   */
  private broadcastToAudienceTtsEnabled(sessionId: string, message: ServerToAudienceMessage): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    const messageStr = JSON.stringify(message);
    let sentCount = 0;
    
    for (const client of session.audienceClients) {
      if (client.readyState === 1 && session.audienceTtsEnabled.get(client) === true) {
        client.send(messageStr);
        sentCount++;
      }
    }
    
    if (sentCount > 0) {
      console.log(`[SessionManager] Broadcast TTS message to ${sentCount} clients with TTS enabled`);
    }
  }

  /**
   * Broadcast TTS audio chunk to clients with TTS enabled
   * @param sessionId - Session ID
   * @param base64Audio - Base64-encoded audio chunk
   * @param format - Audio format ('pcm' or 'mp3')
   */
  private broadcastTtsAudio(sessionId: string, base64Audio: string, format: TtsAudioFormat): void {
    this.broadcastToAudienceTtsEnabled(sessionId, {
      type: 'tts_audio',
      audio: base64Audio,
      format,
    });
  }

  /**
   * Set TTS preference for a client
   * @param sessionId - Session ID
   * @param client - WebSocket client
   * @param enabled - Whether TTS is enabled
   * @param platform - Client platform (ios, desktop, android) for format selection
   */
  setClientTtsPreference(sessionId: string, client: WebSocket, enabled: boolean, platform?: ClientPlatform): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    session.audienceTtsEnabled.set(client, enabled);
    
    // Track platform for format negotiation (default to desktop if not provided)
    if (platform) {
      session.audiencePlatform.set(client, platform);
      console.log(`[SessionManager] Client platform: ${platform}`);
    } else if (!session.audiencePlatform.has(client)) {
      session.audiencePlatform.set(client, 'desktop'); // Default
    }
    
    console.log(`[SessionManager] Client TTS ${enabled ? 'enabled' : 'disabled'} for session ${sessionId} (platform: ${session.audiencePlatform.get(client)}, total enabled: ${Array.from(session.audienceTtsEnabled.values()).filter(v => v).length})`);
  }
  
  /**
   * Get the TTS output format for a session based on connected clients
   * Returns pcm_16000 for desktop/android, mp3_44100_128 for iOS
   */
  private getTtsOutputFormatForSession(session: ActiveSession): TtsOutputFormat {
    // Check if any iOS clients have TTS enabled
    for (const [client, enabled] of session.audienceTtsEnabled.entries()) {
      if (enabled) {
        const platform = session.audiencePlatform.get(client);
        if (platform === 'ios') {
          // iOS needs MP3 with frame-aligned chunks
          return 'mp3_44100_128';
        }
      }
    }
    // Default to PCM for desktop/android (zero decoding latency)
    return 'pcm_16000';
  }
  
  /**
   * Get simplified format for client messages
   */
  private getSimplifiedFormat(outputFormat: TtsOutputFormat): TtsAudioFormat {
    return outputFormat.startsWith('pcm_') ? 'pcm' : 'mp3';
  }

  /**
   * Queue TTS for sequential processing
   * This prevents audio mixing and cutting issues
   */
  private queueTts(sessionId: string, text: string, speakerId: string | null): void {
    const session = this.sessions.get(sessionId);
    if (!session || !this.ttsProvider || !text.trim()) return;

    // Add to queue
    session.ttsQueue.push({ text, speakerId });
    console.log(`[SessionManager] Queued TTS for session ${sessionId} (queue size: ${session.ttsQueue.length}): "${text.substring(0, 30)}..."`);

    // Start processing if not already running
    if (!session.ttsProcessing) {
      this.processTtsQueue(sessionId).catch(error => {
        console.error(`[SessionManager] TTS queue processing failed for session ${sessionId}:`, error);
      });
    }
  }

  /**
   * Process TTS queue sequentially
   * Ensures one utterance completes before the next starts
   */
  private async processTtsQueue(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || !this.ttsProvider) return;

    // Mark as processing
    session.ttsProcessing = true;

    while (session.ttsQueue.length > 0) {
      const item = session.ttsQueue.shift();
      if (!item) continue;

      const { text, speakerId } = item;

      // Check if session still has TTS-enabled clients
      const hasTtsEnabledClients = Array.from(session.audienceTtsEnabled.values()).some(v => v === true);
      if (!hasTtsEnabledClients) {
        console.log(`[SessionManager] Skipping queued TTS - no clients have TTS enabled`);
        continue;
      }

      // Process this utterance
      await this.synthesizeTtsBlocking(sessionId, text, speakerId);
    }

    // Mark as not processing
    session.ttsProcessing = false;
  }

  /**
   * Synthesize text to speech (blocking, waits for completion)
   * Uses speaker-specific voice if available
   * Determines output format based on connected clients (PCM for desktop, MP3 for iOS)
   */
  private async synthesizeTtsBlocking(sessionId: string, text: string, speakerId: string | null): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || !this.ttsProvider || !text.trim()) return;

    // Start total TTS timing
    const responseId = `${sessionId}-${Date.now()}`;
    console.time(`Total_TTS_${responseId}`);

    return new Promise<void>((resolve) => {
      try {
        // Determine output format based on connected clients
        const outputFormat = this.getTtsOutputFormatForSession(session);
        const simplifiedFormat = this.getSimplifiedFormat(outputFormat);
        console.log(`[SessionManager] TTS output format: ${outputFormat} (${simplifiedFormat})`);
        
        // Determine which language to use for TTS
        const ttsLanguage = session.dbSession.targetLanguage || session.dbSession.inputLanguage;
        
        // Get speaker-specific voice if available
        let voiceId = config.elevenlabs.defaultVoiceId;
        let voiceKey = null;
        
        if (speakerId && session.speakerVoiceMap.has(speakerId)) {
          voiceKey = session.speakerVoiceMap.get(speakerId)!;
          if (config.elevenlabs.voiceMap[voiceKey]) {
            voiceId = config.elevenlabs.voiceMap[voiceKey];
            console.log(`[SessionManager] Using speaker-specific voice ${voiceKey} (${voiceId}) for speaker ${speakerId}`);
          }
        } else {
          // Fallback: try language-specific voice
          if (ttsLanguage && config.elevenlabs.voiceMap[ttsLanguage]) {
            voiceId = config.elevenlabs.voiceMap[ttsLanguage];
            console.log(`[SessionManager] Using language-specific voice for ${ttsLanguage}: ${voiceId}`);
          } else {
            console.log(`[SessionManager] Using default multilingual voice: ${voiceId}`);
          }
        }
        
        // Create a temporary TTS session for this synthesis with the correct voice and format
        const ttsConfig = {
          sessionId: `${sessionId}-${speakerId || 'default'}`,
          language: ttsLanguage,
          model: config.elevenlabs.model,
          voiceId,
          outputFormat,
          speed: config.elevenlabs.speed ?? 1.0, // Use configured speed (default 1.0)
        };
        
        this.ttsProvider!.createSession(ttsConfig).then(tempTtsSession => {
          // Store as current session for potential cancellation
          session.currentTtsSession = tempTtsSession;
          
          // Set up event handlers for this synthesis
          tempTtsSession.on('audio', (audioChunk: Buffer) => {
            const base64Audio = audioChunk.toString('base64');
            this.broadcastTtsAudio(sessionId, base64Audio, simplifiedFormat);
          });
          
          tempTtsSession.on('start', () => {
            this.broadcastToAudienceTtsEnabled(sessionId, { type: 'tts_start' });
          });
          
          tempTtsSession.on('end', () => {
            this.broadcastToAudienceTtsEnabled(sessionId, { type: 'tts_end' });
            console.timeEnd(`Total_TTS_${responseId}`);
            // Clean up temp session
            tempTtsSession.close();
            session.currentTtsSession = null;
            resolve(); // Signal completion to process next in queue
          });
          
          tempTtsSession.on('error', (error: Error) => {
            console.error(`[SessionManager] TTS error for session ${sessionId}:`, error);
            tempTtsSession.close();
            session.currentTtsSession = null;
            resolve(); // Continue with next item even on error
          });
          
          console.log(`[SessionManager] Synthesizing TTS for session ${sessionId} with voice ${voiceKey || 'default'}, format ${outputFormat}: "${text.substring(0, 50)}..."`);
          tempTtsSession.synthesize(text).catch(error => {
            console.error(`[SessionManager] TTS synthesis call failed:`, error);
            session.currentTtsSession = null;
            resolve();
          });
        }).catch(error => {
          console.error(`[SessionManager] Failed to create TTS session:`, error);
          resolve();
        });
      } catch (error) {
        console.error(`[SessionManager] TTS synthesis error for session ${sessionId}:`, error);
        resolve(); // Continue with next item even on error
      }
    });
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

    // Stop TTS if running
    if (session.ttsSession) {
      await session.ttsSession.close();
      session.ttsSession = null;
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

