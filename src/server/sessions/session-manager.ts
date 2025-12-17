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
import type { Session } from '@prisma/client';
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
import { SequenceManager } from '../utils/sequence-manager.js';
import { OrderedQueue } from '../utils/ordered-queue.js';
import { AUDIO_QUEUE_CONFIG, TOKEN_QUEUE_CONFIG, TTS_QUEUE_CONFIG } from '../utils/queue-config.js';
import { WorkerPool } from '../workers/worker-pool.js';
import { ContextWindowBuffer } from '../utils/context-window-buffer.js';
import type { DeepLTranslationJob } from '../workers/deepl-batching-worker.js';

type TtsQueuedChunk = { audio: Buffer; format: TtsAudioFormat };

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
  dbSession: Session;
  sttSession: SttSession | null;
  audienceClients: Set<WebSocket>;
  panelClient: WebSocket | null;
  
  // Dynamic config (can change mid-session)
  currentTargetLanguage?: string; // Current translation/TTS target language (runtime)
  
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
  
  // DeepL translation support (when translationEngine === 'deepl')
  contextWindowBuffer?: ContextWindowBuffer; // Global context window (previous 20 final ORIGINAL tokens)
  // Global DeepL context buffer (exact previous DeepL input utterance)
  lastDeepLInputUtterance?: string | null;
  deeplQueue?: Array<DeepLTranslationJob>; // Queue for DeepL translation jobs
  deeplProcessing?: boolean; // Flag to track if DeepL is currently processing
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

// Speaker colors moved to worker files

/**
 * Session Manager singleton
 */
class SessionManager extends EventEmitter {
  private sessions: Map<string, ActiveSession> = new Map();
  private sttProvider = getSttProvider();
  private ttsProvider = getTtsProvider();
  
  // Queue infrastructure
  private sequenceManager = new SequenceManager();
  private audioQueues: Map<string, OrderedQueue<Buffer>> = new Map();
  private tokenQueues: Map<string, OrderedQueue<SttToken[]>> = new Map();
  private ttsQueues: Map<string, OrderedQueue<TtsQueuedChunk>> = new Map();
  private workerPool = new WorkerPool();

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
   * Determine voice key for a given language + speaker number.
   * Deterministic rule:
   * - speaker 1 => female
   * - speaker 2 => male
   * - speaker 3 => female
   * - speaker 4 => male
   */
  private getVoiceKeyForLanguageAndSpeaker(language: string, speakerNumber: number): string {
    const gender = speakerNumber % 2 === 1 ? 'f' : 'm';
    return `${language}_${gender}`;
  }

  /**
   * Resolve ElevenLabs voiceId from language + speaker number with fallback.
   */
  private resolveVoiceId(language: string, speakerNumber: number): { voiceId: string; voiceKey: string } {
    const voiceKey = this.getVoiceKeyForLanguageAndSpeaker(language, speakerNumber);
    const mapped = config.elevenlabs.voiceMap[voiceKey];
    return {
      voiceId: mapped || config.elevenlabs.defaultVoiceId,
      voiceKey,
    };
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
        sessionContext: sessionConfig.sessionContext || null,
        sonioxGeneralContext: sessionConfig.sonioxGeneralContext as any, // Prisma JSON limitation - cast needed for typed arrays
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
      currentTargetLanguage: dbSession.targetLanguage ?? undefined,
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
      // DeepL translation support (initialize if using DeepL)
      contextWindowBuffer: config.translationEngine === 'deepl' ? new ContextWindowBuffer(5) : undefined,
      lastDeepLInputUtterance: config.translationEngine === 'deepl' ? null : undefined,
      deeplQueue: config.translationEngine === 'deepl' ? [] : undefined,
      deeplProcessing: config.translationEngine === 'deepl' ? false : undefined,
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
          // Determine which language to use for TTS (prefer dynamic target language)
          const ttsLanguage = session.currentTargetLanguage || session.dbSession.targetLanguage || session.dbSession.inputLanguage;

          // Select a deterministic voice for speaker 1 (female by default)
          const { voiceId, voiceKey } = this.resolveVoiceId(ttsLanguage, 1);
          console.log(`[SessionManager] Using TTS voice for init (${voiceKey}): ${voiceId}`);
          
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
      enableSpeakerDiarization: true,
      enableLanguageIdentification: true,
      enableEndpointDetection: true,
      trailing_silence_ms: 200, // Aggressive finalization (default ~700ms)
      clientReferenceId: session.id,
    };

    // Build Soniox context object (https://soniox.com/docs/stt/concepts/context)
    const sonioxContext: any = {};
    let hasContext = false;

    // 1. General context (structured metadata: domain, topic, speakers, etc.)
    if (Array.isArray(session.dbSession.sonioxGeneralContext) && session.dbSession.sonioxGeneralContext.length > 0) {
      const generalContext = session.dbSession.sonioxGeneralContext as { key: string; value: string }[];
      // Only include non-empty values
      const filteredGeneral = generalContext.filter(item => item.value && item.value.trim());
      if (filteredGeneral.length > 0) {
        sonioxContext.general = filteredGeneral;
        hasContext = true;
      }
    }

    // 2. Text context (longer free-form background)
    if (session.dbSession.sessionContext && session.dbSession.sessionContext.trim()) {
      sonioxContext.text = session.dbSession.sessionContext.trim();
      hasContext = true;
    }

    // 3. Terms (domain-specific or uncommon words)
    if (Array.isArray(session.dbSession.contextTerms) && session.dbSession.contextTerms.length > 0) {
      const terms = session.dbSession.contextTerms as string[];
      const filteredTerms = terms.filter(term => term && term.trim());
      if (filteredTerms.length > 0) {
        sonioxContext.terms = filteredTerms;
        hasContext = true;
      }
    }

    // Only add context if we have something to send
    if (hasContext) {
      sttConfig.context = sonioxContext;
      console.log(`[SessionManager] Soniox context configured:`, {
        hasGeneral: !!sonioxContext.general,
        generalCount: sonioxContext.general?.length || 0,
        hasText: !!sonioxContext.text,
        textLength: sonioxContext.text?.length || 0,
        hasTerms: !!sonioxContext.terms,
        termsCount: sonioxContext.terms?.length || 0,
      });
    }

    // ALWAYS enable Soniox translation (forces aggressive token finalization)
    // This makes Soniox finalize tokens every 2-3 words instead of waiting for <end>
    // When translationEngine is 'deepl', we ignore Soniox translations and use DeepL instead
    const translationType = session.dbSession.translationType as TranslationType;
    if (translationType === 'ONE_WAY' && session.dbSession.targetLanguage) {
      sttConfig.translation = {
        type: 'one_way',
        targetLanguage: session.dbSession.targetLanguage,
      };
      console.log(`[SessionManager] Soniox translation enabled to force aggressive finalization | Target: ${session.dbSession.targetLanguage} | Trailing silence: ${sttConfig.trailing_silence_ms}ms`);
    } else if (translationType === 'TWO_WAY' && session.dbSession.languageA && session.dbSession.languageB) {
      sttConfig.translation = {
        type: 'two_way',
        languageA: session.dbSession.languageA,
        languageB: session.dbSession.languageB,
      };
      console.log(`[SessionManager] Soniox translation enabled to force aggressive finalization | Languages: ${session.dbSession.languageA} ↔ ${session.dbSession.languageB} | Trailing silence: ${sttConfig.trailing_silence_ms}ms`);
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

    // Skip empty audio chunks - don't assign sequence numbers to them
    if (!audioChunk || audioChunk.length === 0) {
      return;
    }

    // Get or create audio queue for this session
    let queue = this.audioQueues.get(sessionId);
    if (!queue) {
      queue = new OrderedQueue(sessionId, this.sequenceManager, AUDIO_QUEUE_CONFIG, 'audio');
      
      // Set up queue event handler
      queue.on('item', (item) => {
        const currentSession = this.sessions.get(sessionId);
        if (currentSession?.sttSession) {
          currentSession.sttSession.sendAudio(item.data);
        }
      });
      
      // Handle backpressure
      queue.on('backpressure', (queueSize) => {
        console.warn(
          `[SessionManager] Audio queue backpressure for session ${sessionId}: ` +
          `${queueSize} items`
        );
      });
      
      // Handle errors
      queue.on('error', (error) => {
        console.error(
          `[SessionManager] Audio queue error for session ${sessionId}:`,
          error
        );
      });
      
      this.audioQueues.set(sessionId, queue);
    }

    // Enqueue audio chunk (non-blocking)
    queue.enqueue(audioChunk).catch((error) => {
      console.error(
        `[SessionManager] Failed to enqueue audio for session ${sessionId}:`,
        error
      );
    });
  }

  /**
   * Handle tokens from STT provider
   * 
   * CRITICAL PATH OPTIMIZATION WITH QUEUES:
   * 1. Enqueue tokens for ordered processing
   * 2. Process tokens via worker thread (CPU-intensive)
   * 3. Update session state and broadcast (critical path)
   * 4. Defer all database operations to async (fire-and-forget)
   */
  private handleTokens(sessionId: string, tokens: SttToken[]): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    // Skip empty token batches - don't assign sequence numbers to them
    // This prevents sequence gaps from Soniox heartbeat/timing messages
    if (!tokens || tokens.length === 0) {
      return;
    }

    // Get or create token queue for this session
    let queue = this.tokenQueues.get(sessionId);
    if (!queue) {
      queue = new OrderedQueue(sessionId, this.sequenceManager, TOKEN_QUEUE_CONFIG, 'token');
      
      // Set up queue event handler
      queue.on('item', async (item) => {
        await this.processTokensWithWorker(sessionId, item.data, item.sequence);
      });
      
      // Handle backpressure
      queue.on('backpressure', (queueSize) => {
        console.warn(
          `[SessionManager] Token queue backpressure for session ${sessionId}: ` +
          `${queueSize} items`
        );
      });
      
      // Handle errors
      queue.on('error', (error) => {
        console.error(
          `[SessionManager] Token queue error for session ${sessionId}:`,
          error
        );
      });
      
      this.tokenQueues.set(sessionId, queue);
    }

    // Enqueue tokens (non-blocking)
    queue.enqueue(tokens).catch((error) => {
      console.error(
        `[SessionManager] Failed to enqueue tokens for session ${sessionId}:`,
        error
      );
    });
  }

  /**
   * Process tokens using worker thread
   */
  private async processTokensWithWorker(
    sessionId: string,
    tokens: SttToken[],
    _sequence: number // Prefixed with _ to indicate intentionally unused
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    // METRICS: Start timing backend processing
    const backendStartTime = performance.now();

    try {
      // ========================================================================
      // STEP 1: Process tokens AND update dialogue buffer via worker thread (CPU-intensive)
      // Combined operation reduces worker round-trips from 2 to 1
      // ========================================================================
      const processed = await this.workerPool.execute('token-and-dialogue', {
        tokens,
        sessionId,
        speakers: session.speakers,
        currentBuffer: session.dialogueBuffer,
        lastSpeakerId: session.lastSpeakerId,
      });

      // ========================================================================
      // STEP 2: Update session state with processed results
      // ========================================================================
      this.updateSessionWithProcessedTokens(sessionId, processed);
      
      // Update dialogue buffer from combined result
      session.dialogueBuffer = processed.dialogueBuffer;
      session.lastSpeakerId = processed.lastSpeakerId;

      // Update voice mapping for new speakers (main thread only)
      const ttsLanguage = session.currentTargetLanguage || session.dbSession.targetLanguage || session.dbSession.inputLanguage;
      if (ttsLanguage) {
        for (const newSpeaker of processed.newSpeakers) {
          const speakerNumber = parseInt(newSpeaker.sonioxLabel) || session.speakers.size;
          if (!session.speakerVoiceMap.has(newSpeaker.sonioxLabel)) {
            const voiceKey = this.getVoiceKeyForLanguageAndSpeaker(ttsLanguage, speakerNumber);
            session.speakerVoiceMap.set(newSpeaker.sonioxLabel, voiceKey);
            console.log(`[SessionManager] Assigned voice ${voiceKey} to speaker ${newSpeaker.sonioxLabel}`);
          }
        }
      }

      // ========================================================================
      // STEP 3: BROADCAST TO AUDIENCE (critical path - lowest latency)
      // Broadcast BOTH final + non-final tokens
      // - Final tokens are append-only and permanent
      // - Non-final tokens are a replaceable hypothesis (Soniox-style)
      // ========================================================================
      const broadcastTime = new Date().toISOString();
      const hasFinalTokens = processed.finalTokens.length > 0;
      const hasPendingTokens = processed.pendingTokens.length > 0;

      // Broadcast whenever we have anything (final or pending)
      if (hasFinalTokens || hasPendingTokens) {
        const tokensToBroadcast: SttToken[] = [
          ...processed.finalTokens,
          ...processed.pendingTokens,
        ];

        this.broadcastToAudience(sessionId, {
          type: 'tokens',
          tokens: tokensToBroadcast,
        });

        // Log detailed token info to debug what we're broadcasting
        const tokenTexts = tokensToBroadcast.map((t: SttToken) => `${t.isFinal ? 'F' : 'P'}:"${t.text}"`).join(', ');
        const hasEndToken = processed.finalTokens.some((t: SttToken) => t.text === '<end>');
        console.log(
          `[TIMING] ✓ TOKENS broadcast at ${broadcastTime} | Session: ${sessionId} | ` +
          `Final=${processed.finalTokens.length}, Pending=${processed.pendingTokens.length} | ` +
          `Tokens: [${tokenTexts}]${hasEndToken ? ' ⚠️ INCLUDES <end>' : ''}`
        );
      }

      // Check for <end> token and prepare utterance finalization
      // This happens AFTER broadcast, so it doesn't delay the audience
      session.utteranceBuffer.push(...processed.tokensForBuffer);
      const utteranceTokensToFinalize = processed.hasEndToken && session.utteranceBuffer.length > 0
        ? [...session.utteranceBuffer]
        : null;
      
      if (processed.hasEndToken) {
        session.utteranceBuffer = []; // Clear buffer immediately
      }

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
      // ========================================================================
      this.persistTokensAsync(
        sessionId,
        processed.finalTokens,
        processed.newSpeakers,
        utteranceTokensToFinalize
      );

      // ========================================================================
      // STEP 5: DEEPL TRANSLATION (async, non-blocking, separate stream)
      // Only if translationEngine === 'deepl'
      // ========================================================================
      if (config.translationEngine === 'deepl' && processed.finalTokens.length > 0) {
        const enqueueTime = new Date().toISOString();
        console.log(`[TIMING] → DeepL translation ENQUEUED at ${enqueueTime} | Session: ${sessionId} | Tokens: ${processed.finalTokens.length}`);
        this.enqueueDeepLTranslation(sessionId, processed.finalTokens);
      }
    } catch (error) {
      console.error(
        `[SessionManager] Error processing tokens for session ${sessionId}:`,
        error
      );
    }
  }

  /**
   * Update session state with processed token results
   */
  private updateSessionWithProcessedTokens(sessionId: string, processed: any): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    // Update speakers
    for (const [speakerId, speakerInfo] of processed.speakers.entries()) {
      if (!session.speakers.has(speakerId)) {
        session.speakers.set(speakerId, speakerInfo);
      }
    }

    // Update token buffers
    session.finalTokens.push(...processed.finalTokens);
    session.pendingTokens = processed.pendingTokens;
  }

  /**
   * Update the in-memory dialogue buffer with new tokens
   * NOTE: This is now handled by the dialogue-buffer worker
   * This method has been removed and replaced with worker-based processing
   */
  // private updateDialogueBuffer() method removed - now handled by dialogue-buffer worker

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
   * Enqueue DeepL translation jobs for final ORIGINAL tokens
   * Called after broadcasting original tokens (non-blocking, async)
   */
  private enqueueDeepLTranslation(sessionId: string, finalTokens: SttToken[]): void {
    const session = this.sessions.get(sessionId);
    if (!session || !session.deeplQueue) {
      return; // DeepL not enabled for this session
    }

    // Filter to ORIGINAL/NONE final tokens only (skip TRANSLATION tokens, skip <end>)
    const originalFinalTokens = finalTokens.filter(
      (t) => t.isFinal && 
             (t.translationStatus === 'ORIGINAL' || t.translationStatus === 'NONE') &&
             t.text !== '<end>'
    );

    if (originalFinalTokens.length === 0) {
      return; // Nothing to translate
    }

    // Group by speaker
    const tokensBySpeaker = new Map<string, SttToken[]>();
    for (const token of originalFinalTokens) {
      const speakerKey = token.speaker || 'unknown';
      if (!tokensBySpeaker.has(speakerKey)) {
        tokensBySpeaker.set(speakerKey, []);
      }
      tokensBySpeaker.get(speakerKey)!.push(token);
    }

    // Session context (static per session). We will inject the dynamic
    // "previous-sentence: ..." context at SEND time (in processDeepLQueue),
    // so queued jobs don't capture stale context.
    const sessionContext = session.dbSession.sessionContext || '';

    // Get source and target languages
    const sourceLang = session.dbSession.inputLanguage;
    const targetLang = session.currentTargetLanguage || session.dbSession.targetLanguage || session.dbSession.inputLanguage;

    // Create a job for each speaker (all using same global context)
    for (const [speakerKey, tokens] of tokensBySpeaker) {
      if (speakerKey === 'unknown') continue;

      // Join token texts
      const text = tokens.map((t) => t.text).join('').trim();
      if (!text) continue;

      // Extract timing metadata from first/last token
      const timingMeta = {
        startMs: tokens[0].startMs,
        endMs: tokens[tokens.length - 1].endMs,
        language: tokens[0].language,
      };

      // Create job with base context only (dynamic previous-sentence is injected at send time)
      const job: DeepLTranslationJob = {
        sessionId,
        speakerKey,
        text,
        context: sessionContext,
        sourceLang,
        targetLang,
        timingMeta,
      };

      session.deeplQueue.push(job);
    }

    // Start processing if not already running
    if (!session.deeplProcessing && session.deeplQueue.length > 0) {
      this.processDeepLQueue(sessionId).catch((error) => {
        console.error(`[SessionManager] DeepL queue processing failed for session ${sessionId}:`, error);
      });
    }
  }

  /**
   * Process DeepL translation queue
   * Batches jobs and calls DeepL worker
   */
  private async processDeepLQueue(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || !session.deeplQueue) return;

    // Mark as processing
    session.deeplProcessing = true;

    while (session.deeplQueue.length > 0) {
      // No batching: process exactly 1 utterance per DeepL call
      const batchSize = 1;
      const jobs = session.deeplQueue.splice(0, batchSize);

      try {
        // Inject dynamic DeepL context at SEND time:
        // context = sessionContext + (previous-sentence: {lastDeepLInputUtterance})
        const job = jobs[0];
        if (job) {
          const sessionContext = session.dbSession.sessionContext || '';
          const prev = session.lastDeepLInputUtterance || null;

          const contextParts: string[] = [];
          if (sessionContext) contextParts.push(sessionContext);
          if (prev) contextParts.push(`previous-sentence: ${prev}`);

          job.context = contextParts.join('\n\n');

          const prevSnippet = prev ? `${prev.substring(0, 80)}${prev.length > 80 ? '...' : ''}` : '';
          const currSnippet = job.text ? `${job.text.substring(0, 80)}${job.text.length > 80 ? '...' : ''}` : '';

          if (prev) {
            console.log(
              `[DeepL Context] Using previous-sentence | session=${sessionId} | prev="${prevSnippet}" | curr="${currSnippet}"`
            );
          } else {
            console.log(
              `[DeepL Context] No previous-sentence (first call) | session=${sessionId} | curr="${currSnippet}"`
            );
          }

          // Store the current utterance for the NEXT call (only if non-empty)
          if (job.text && job.text.trim()) {
            session.lastDeepLInputUtterance = job.text;
            console.log(
              `[DeepL Context] Stored for next call | session=${sessionId} | stored="${currSnippet}"`
            );
          }
        }

        // Call DeepL worker
        const result = await this.workerPool.execute('deepl-batching', { jobs });

        // Broadcast translated tokens for each result
        for (const translationResult of result.results) {
          this.broadcastDeepLTranslation(
            translationResult.sessionId,
            translationResult.speakerKey,
            translationResult.translatedText,
            translationResult.timingMeta
          );

          // Persist translated token to DB (fire-and-forget)
          this.persistDeepLTranslationAsync(
            translationResult.sessionId,
            translationResult.speakerKey,
            translationResult.translatedText,
            translationResult.timingMeta
          );
        }
      } catch (error) {
        console.error(`[SessionManager] DeepL batch translation failed for session ${sessionId}:`, error);
        // Continue processing remaining jobs
      }
    }

    // Mark as not processing
    session.deeplProcessing = false;
  }

  /**
   * Broadcast DeepL translation as a separate tokens message
   * Creates synthetic TRANSLATION token(s)
   * Also updates the in-memory dialogue buffer
   */
  private broadcastDeepLTranslation(
    sessionId: string,
    speakerKey: string,
    translatedText: string,
    timingMeta?: { startMs?: number; endMs?: number; language?: string }
  ): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    // Get target language
    const targetLang = session.currentTargetLanguage || session.dbSession.targetLanguage || session.dbSession.inputLanguage;

    // Create synthetic TRANSLATION token
    const translationToken: SttToken = {
      text: translatedText,
      isFinal: true,
      speaker: speakerKey,
      translationStatus: 'TRANSLATION',
      language: targetLang,
      sourceLanguage: timingMeta?.language || session.dbSession.inputLanguage,
      startMs: timingMeta?.startMs,
      endMs: timingMeta?.endMs,
      confidence: 1.0, // Synthetic token, assume high confidence
    };

    // Update dialogue buffer with translated text
    // Find the most recent turn for this speaker and add translation
    const lastTurn = session.dialogueBuffer[session.dialogueBuffer.length - 1];
    if (lastTurn && lastTurn.speakerId === speakerKey) {
      const lastMsg = lastTurn.messages[lastTurn.messages.length - 1];
      if (lastMsg && !lastMsg.translatedText) {
        lastMsg.translatedText = translatedText;
        console.log(`[DialogueBuffer] Updated last message with DeepL translation for speaker ${speakerKey}`);
      }
    }

    // Broadcast as a separate tokens message
    const broadcastTime = new Date().toISOString();
    this.broadcastToAudience(sessionId, {
      type: 'tokens',
      tokens: [translationToken],
    });

    console.log(
      `[TIMING] ✓ TRANSLATED tokens broadcast at ${broadcastTime} | Session: ${sessionId}, Speaker: ${speakerKey} | Text: "${translatedText.substring(0, 50)}..."`
    );

    // ----------------------------------------------------------------------------
    // TTS trigger for DeepL translations
    //
    // IMPORTANT:
    // Utterances are often finalized BEFORE DeepL results arrive, so `finalizeUtterances()`
    // cannot reliably queue TTS from `textTranslated`. This ensures TTS is generated for
    // the same translated text that the audience sees.
    // ----------------------------------------------------------------------------
    const hasTtsEnabledClients = Array.from(session.audienceTtsEnabled.values()).some(v => v === true);
    if (!translatedText || !translatedText.trim()) {
      console.warn(`[SessionManager] Skipping TTS from DeepL translation - empty translatedText (session ${sessionId})`);
      return;
    }
    if (!this.ttsProvider || !session.ttsSession) {
      console.warn(
        `[SessionManager] Skipping TTS from DeepL translation - TTS not initialized (provider=${this.ttsProvider ? this.ttsProvider.name : 'none'})`
      );
      return;
    }
    if (!hasTtsEnabledClients) {
      // Avoid wasting TTS calls when nobody is listening
      console.log(`[SessionManager] Skipping TTS from DeepL translation - no clients have TTS enabled (session ${sessionId})`);
      return;
    }

    // Queue TTS using the speakerKey (Soniox speaker label) so we can pick speaker-specific voices
    this.queueTts(sessionId, translatedText, speakerKey || null);
  }

  /**
   * Persist DeepL translation token to database (fire-and-forget)
   */
  private async persistDeepLTranslationAsync(
    sessionId: string,
    speakerKey: string,
    translatedText: string,
    timingMeta?: { startMs?: number; endMs?: number; language?: string }
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    try {
      // Get speaker ID from map
      const speakerInfo = session.speakers.get(speakerKey);
      if (!speakerInfo) {
        console.warn(`[SessionManager] Speaker ${speakerKey} not found in session ${sessionId}`);
        return;
      }

      // Get target language
      const targetLang = session.currentTargetLanguage || session.dbSession.targetLanguage || session.dbSession.inputLanguage;

      // Create translated token in DB
      const dbToken = await prisma.token.create({
        data: {
          sessionId,
          text: translatedText,
          startMs: timingMeta?.startMs ?? null,
          endMs: timingMeta?.endMs ?? null,
          isFinal: true,
          translationStatus: 'TRANSLATION',
          language: targetLang,
          sourceLanguage: timingMeta?.language || session.dbSession.inputLanguage,
          confidence: 1.0,
          speakerId: speakerInfo.id,
        },
      });

      console.log(
        `[DB] ✓ Persisted DeepL translation token to DB | Session: ${sessionId}, Speaker: ${speakerKey}, Token ID: ${dbToken.id}`
      );
    } catch (error) {
      console.error(
        `[SessionManager] Failed to persist DeepL translation for session ${sessionId}:`,
        error
      );
      // Don't throw - fire-and-forget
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
   * Update the session target language at runtime.
   * This affects:
   * - DeepL target language for subsequent translations
   * - ElevenLabs TTS language + voice selection for subsequent synthesis
   */
  async setTargetLanguage(sessionId: string, language: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }

    const normalized = language.trim().toLowerCase();
    if (!normalized) {
      throw new Error('Target language is required');
    }

    session.currentTargetLanguage = normalized;
    session.dbSession.targetLanguage = normalized;

    // Update speaker voice map immediately so subsequent TTS uses new language voices
    session.speakerVoiceMap.clear();
    for (const speakerKey of session.speakers.keys()) {
      const speakerNumber = parseInt(speakerKey) || 1;
      const voiceKey = this.getVoiceKeyForLanguageAndSpeaker(normalized, speakerNumber);
      session.speakerVoiceMap.set(speakerKey, voiceKey);
    }

    // Persist to DB so reconnects/GET reflect latest target
    await prisma.session.update({
      where: { id: sessionId },
      data: { targetLanguage: normalized },
    });

    console.log(`[SessionManager] Updated target language for session ${sessionId} -> ${normalized}`);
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
        
        // Determine which language to use for TTS (prefer dynamic target language)
        const ttsLanguage = session.currentTargetLanguage || session.dbSession.targetLanguage || session.dbSession.inputLanguage;
        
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
          // Fallback: deterministic language voice for speaker 1 (female)
          const resolved = this.resolveVoiceId(ttsLanguage, 1);
          voiceKey = resolved.voiceKey;
          voiceId = resolved.voiceId;
          console.log(`[SessionManager] Using fallback voice ${voiceKey}: ${voiceId}`);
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

          // Stats for debugging end-to-end delivery
          let utteranceChunkCount = 0;
          let utteranceByteCount = 0;
          
          // Set up event handlers for this synthesis
          tempTtsSession.on('audio', (audioChunk: Buffer) => {
            // Skip empty TTS audio chunks - don't assign sequence numbers to them
            if (!audioChunk || audioChunk.length === 0) {
              console.warn(`[SessionManager] TTS emitted empty audio chunk (session ${sessionId}, format ${outputFormat})`);
              return;
            }

            utteranceChunkCount++;
            utteranceByteCount += audioChunk.length;

            // Get or create TTS queue for this session
            let ttsQueue = this.ttsQueues.get(sessionId);
            if (!ttsQueue) {
              ttsQueue = new OrderedQueue<TtsQueuedChunk>(sessionId, this.sequenceManager, TTS_QUEUE_CONFIG, 'tts');
              
              // Set up queue event handler
              ttsQueue.on('item', (item) => {
                const base64Audio = item.data.audio.toString('base64');
                this.broadcastTtsAudio(sessionId, base64Audio, item.data.format);
              });
              
              // Handle backpressure
              ttsQueue.on('backpressure', (queueSize) => {
                console.warn(
                  `[SessionManager] TTS queue backpressure for session ${sessionId}: ` +
                  `${queueSize} items`
                );
              });
              
              // Handle errors
              ttsQueue.on('error', (error) => {
                console.error(
                  `[SessionManager] TTS queue error for session ${sessionId}:`,
                  error
                );
              });
              
              this.ttsQueues.set(sessionId, ttsQueue);
              console.log(`[SessionManager] Created TTS ordered queue for session ${sessionId} (per-chunk format tagging enabled)`);
            }
            
            // Enqueue TTS audio chunk (non-blocking)
            ttsQueue.enqueue({ audio: audioChunk, format: simplifiedFormat }).catch((error) => {
              console.error(
                `[SessionManager] Failed to enqueue TTS audio for session ${sessionId}:`,
                error
              );
            });

            // Low-noise progress log (first chunk + every 25 chunks)
            if (utteranceChunkCount === 1 || utteranceChunkCount % 25 === 0) {
              console.log(
                `[SessionManager] TTS audio progress (session ${sessionId}): ` +
                `${utteranceChunkCount} chunks, ${utteranceByteCount} bytes, ` +
                `format=${outputFormat} (${simplifiedFormat}), latestChunk=${audioChunk.length} bytes`
              );
            }
          });
          
          tempTtsSession.on('start', () => {
            this.broadcastToAudienceTtsEnabled(sessionId, { type: 'tts_start' });
          });
          
          tempTtsSession.on('end', () => {
            this.broadcastToAudienceTtsEnabled(sessionId, { type: 'tts_end' });
            console.timeEnd(`Total_TTS_${responseId}`);
            console.log(
              `[SessionManager] TTS utterance finished (session ${sessionId}): ` +
              `${utteranceChunkCount} chunks, ${utteranceByteCount} bytes, format=${outputFormat} (${simplifiedFormat})`
            );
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
    
    // Clean up queues
    const audioQueue = this.audioQueues.get(sessionId);
    if (audioQueue) {
      await audioQueue.clear();
    }
    
    const tokenQueue = this.tokenQueues.get(sessionId);
    if (tokenQueue) {
      await tokenQueue.clear();
    }
    
    const ttsQueue = this.ttsQueues.get(sessionId);
    if (ttsQueue) {
      await ttsQueue.clear();
    }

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
    
    // Clean up and destroy queues
    const audioQueue = this.audioQueues.get(sessionId);
    if (audioQueue) {
      audioQueue.destroy();
      this.audioQueues.delete(sessionId);
    }
    
    const tokenQueue = this.tokenQueues.get(sessionId);
    if (tokenQueue) {
      tokenQueue.destroy();
      this.tokenQueues.delete(sessionId);
    }
    
    const ttsQueue = this.ttsQueues.get(sessionId);
    if (ttsQueue) {
      ttsQueue.destroy();
      this.ttsQueues.delete(sessionId);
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

