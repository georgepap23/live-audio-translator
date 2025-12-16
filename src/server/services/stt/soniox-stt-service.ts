/**
 * Soniox STT Provider Implementation
 * 
 * Connects to Soniox Real-time WebSocket API for speech-to-text and translation.
 * 
 * Key Soniox API concepts:
 * - Send JSON config message first, then stream binary audio frames
 * - Receive JSON responses with tokens array
 * - Tokens have `is_final` flag: false = may change, true = stable
 * - Translation tokens have `translation_status`: "none", "original", "translation"
 * - Speaker diarization provides `speaker` field (e.g., "1", "2")
 * - Send empty frame to gracefully close and get final tokens
 * 
 * @see https://soniox.com/docs/stt/api-reference/websocket-api
 */

import { EventEmitter } from 'events';
import WebSocket from 'ws';
import { config } from '../../config.js';
import type { SttSessionConfig, SttToken, TranslationStatus } from '../../../shared/types.js';
import type { SttProvider, SttSession } from './stt-provider.js';
import { metricsCollector, MetricStages } from '../../metrics/metrics-collector.js';

/**
 * Soniox WebSocket configuration message format
 */
interface SonioxConfig {
  api_key: string;
  model: string;
  audio_format: string;
  sample_rate: number;
  num_channels: number;
  language_hints?: string[];
  context?: {
    general?: { key: string; value: string }[];
    text?: string;
    terms?: string[];
    translation_terms?: { source: string; target: string }[];
  };
  enable_speaker_diarization?: boolean;
  enable_language_identification?: boolean;
  enable_endpoint_detection?: boolean;
  trailing_silence_ms?: number;
  translation?: {
    type: 'one_way' | 'two_way';
    target_language?: string;
    language_a?: string;
    language_b?: string;
  };
  client_reference_id?: string;
}

/**
 * Soniox token response format
 */
interface SonioxToken {
  text: string;
  start_ms?: number;
  end_ms?: number;
  is_final?: boolean;
  speaker?: string;
  confidence?: number;
  language?: string;
  source_language?: string;
  translation_status?: 'none' | 'original' | 'translation';
}

/**
 * Soniox WebSocket response format
 */
interface SonioxResponse {
  tokens?: SonioxToken[];
  audio_final_proc_ms?: number;
  audio_total_proc_ms?: number;
  finished?: boolean;
  error?: {
    code: number;
    message: string;
  };
}

/**
 * Soniox STT Session implementation
 */
class SonioxSttSession extends EventEmitter implements SttSession {
  readonly sessionId: string;
  private ws: WebSocket | null = null;
  private _isConnected = false;
  private configSent = false;
  private readonly sessionConfig: SttSessionConfig;
  
  // Metrics tracking
  private lastAudioFinalProcMs = 0;  // Track previous value to calculate delta
  private lastTokenReceiveTime = 0;   // Track when we last received tokens

  constructor(sessionConfig: SttSessionConfig) {
    super();
    this.sessionId = sessionConfig.sessionId;
    this.sessionConfig = sessionConfig;
  }

  get isConnected(): boolean {
    return this._isConnected;
  }

  /**
   * Connect to Soniox WebSocket and send configuration
   */
  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      console.log(`[Soniox] Connecting for session ${this.sessionId}...`);

      this.ws = new WebSocket(config.soniox.websocketUrl);

      this.ws.on('open', () => {
        console.log(`[Soniox] WebSocket connected for session ${this.sessionId}`);
        this._isConnected = true;
        this.sendConfig();
        resolve();
      });

      this.ws.on('message', (data: WebSocket.RawData) => {
        this.handleMessage(data);
      });

      this.ws.on('error', (error: Error) => {
        console.error(`[Soniox] WebSocket error for session ${this.sessionId}:`, error.message);
        if (!this._isConnected) {
          reject(error);
        } else {
          this.emit('error', error);
        }
      });

      this.ws.on('close', (code: number, reason: Buffer) => {
        const reasonStr = reason.toString();
        console.log(`[Soniox] WebSocket closed for session ${this.sessionId}: ${code} - ${reasonStr || '(no reason)'}`);
        if (code !== 1000 && code !== 1001) {
          // Not a normal closure - log as error
          console.error(`[Soniox] Unexpected close code ${code} for session ${this.sessionId}. Reason: ${reasonStr}`);
          console.error(`[Soniox] Debug: configSent=${this.configSent}`);
        }
        this._isConnected = false;
        this.emit('end');
      });
    });
  }

  /**
   * Build and send the Soniox configuration message
   */
  private sendConfig(): void {
    if (!this.ws || this.configSent) return;

    // Build Soniox configuration object
    // See: https://soniox.com/docs/stt/api-reference/websocket-api
    const sonioxConfig: SonioxConfig = {
      api_key: config.soniox.apiKey,
      model: this.sessionConfig.model,
      audio_format: this.sessionConfig.audioFormat,
      sample_rate: this.sessionConfig.sampleRate,
      num_channels: this.sessionConfig.numChannels,
      language_hints: this.sessionConfig.languageHints,
      client_reference_id: this.sessionConfig.clientReferenceId || this.sessionId,
    };

    // Add optional boolean flags only if they're explicitly enabled
    if (this.sessionConfig.enableSpeakerDiarization) {
      sonioxConfig.enable_speaker_diarization = true;
    }
    if (this.sessionConfig.enableLanguageIdentification) {
      sonioxConfig.enable_language_identification = true;
    }
    if (this.sessionConfig.enableEndpointDetection) {
      sonioxConfig.enable_endpoint_detection = true;
    }

    // Add trailing_silence_ms if provided
    if (this.sessionConfig.trailing_silence_ms !== undefined) {
      sonioxConfig.trailing_silence_ms = this.sessionConfig.trailing_silence_ms;
    }

    // Add Soniox context if provided (general, text, terms, translation_terms)
    // See: https://soniox.com/docs/stt/concepts/context
    if (this.sessionConfig.context) {
      sonioxConfig.context = this.sessionConfig.context;
    }

    // Add translation configuration if enabled
    // See: https://soniox.com/docs/stt/rt/real-time-translation
    if (this.sessionConfig.translation) {
      sonioxConfig.translation = {
        type: this.sessionConfig.translation.type,
      };

      if (this.sessionConfig.translation.type === 'one_way') {
        // One-way translation: translate all speech to target language
        sonioxConfig.translation.target_language = this.sessionConfig.translation.targetLanguage;
      } else if (this.sessionConfig.translation.type === 'two_way') {
        // Two-way translation: translate between language_a and language_b
        sonioxConfig.translation.language_a = this.sessionConfig.translation.languageA;
        sonioxConfig.translation.language_b = this.sessionConfig.translation.languageB;
      }
    }

    // Log the config object (for debugging - shows object structure)
    console.log(`[Soniox] Sending config for session ${this.sessionId}:`, {
      model: sonioxConfig.model,
      audio_format: sonioxConfig.audio_format,
      sample_rate: sonioxConfig.sample_rate,
      language_hints: sonioxConfig.language_hints,
      trailing_silence_ms: sonioxConfig.trailing_silence_ms,
      translation: sonioxConfig.translation,
      enable_speaker_diarization: sonioxConfig.enable_speaker_diarization,
      context: sonioxConfig.context ? {
        hasGeneral: !!(sonioxConfig.context as any).general,
        hasText: !!(sonioxConfig.context as any).text,
        hasTerms: !!(sonioxConfig.context as any).terms,
      } : undefined,
    });

    // Send the config as JSON string (JSON.stringify automatically uses double quotes)
    const configJson = JSON.stringify(sonioxConfig);
    console.log(`[Soniox] Config JSON string being sent:`, configJson);
    this.ws.send(configJson);
    this.configSent = true;
  }

  /**
   * Handle incoming Soniox WebSocket messages
   */
  private handleMessage(data: WebSocket.RawData): void {
    try {
      const messageStr = data.toString();
      // Debug raw payload (first 500 chars) to diagnose unexpected closes
      console.debug(`[Soniox][debug] Raw message for session ${this.sessionId}: ${messageStr.slice(0, 500)}`);
      const response: SonioxResponse = JSON.parse(messageStr);

      // Handle errors FIRST - Soniox may send error before closing
      if (response.error) {
        console.error(`[Soniox] Error for session ${this.sessionId}:`, JSON.stringify(response.error, null, 2));
        this.emit('error', new Error(`Soniox error ${response.error.code}: ${response.error.message}`));
        return;
      }

      // Handle finished signal
      if (response.finished) {
        console.log(`[Soniox] Session ${this.sessionId} finished`);
        this.emit('finished');
        return;
      }

      // Handle tokens
      if (response.tokens && response.tokens.length > 0) {
        const tokenReceiveTime = performance.now();
        const tokens = this.convertTokens(response.tokens);
        
        // METRICS: Record Soniox processing latency
        // Method 1: Use delta of audio_final_proc_ms (represents audio chunk processing time)
        if (response.audio_final_proc_ms !== undefined && response.audio_final_proc_ms > 0) {
          const deltaMs = response.audio_final_proc_ms - this.lastAudioFinalProcMs;
          if (deltaMs > 0 && deltaMs < 10000) { // Sanity check: delta should be reasonable
            metricsCollector.recordMeasurement(
              this.sessionId,
              MetricStages.SONIOX_PROCESSING,
              deltaMs
            );
          }
          this.lastAudioFinalProcMs = response.audio_final_proc_ms;
        } else {
          // Debug: Log when audio_final_proc_ms is missing (first few times only)
          if (this.lastAudioFinalProcMs === 0 && Math.random() < 0.1) { // Log ~10% of the time
            console.log(`[Soniox Metrics] audio_final_proc_ms not available in response. Using token_batch_interval as proxy.`);
          }
        }
        
        // Method 2: Use audio_total_proc_ms as alternative (if audio_final_proc_ms not available)
        // This represents total audio processed so far, so we track the delta
        if (response.audio_total_proc_ms !== undefined && response.audio_total_proc_ms > 0) {
          // Only use this if we don't have audio_final_proc_ms
          if (!response.audio_final_proc_ms || response.audio_final_proc_ms === 0) {
            // We'd need to track lastAudioTotalProcMs, but for now let's use the value directly
            // as a proxy for processing time (not ideal, but better than nothing)
            // Actually, let's skip this as it's cumulative and not per-batch
          }
        }
        
        // Method 3: Track time between token batches (real-world latency)
        // This is what we're actually seeing in the metrics (token_batch_interval)
        if (this.lastTokenReceiveTime > 0) {
          const timeSinceLastBatch = tokenReceiveTime - this.lastTokenReceiveTime;
          // Only record if reasonable (< 10 seconds, to filter out pauses in speech)
          if (timeSinceLastBatch < 10000) {
            metricsCollector.recordMeasurement(
              this.sessionId,
              'token_batch_interval',
              timeSinceLastBatch
            );
          }
        }
        this.lastTokenReceiveTime = tokenReceiveTime;
        
        // OPTION 4: Translation Sync Trick
        // When Soniox sends TRANSLATION tokens, it means those utterances are finalized.
        // We use this as a trigger to force-finalize pending ORIGINAL tokens in the same batch.
        // This is the "glitch" we observed - Soniox finalizes more aggressively when translation is enabled.
        let tokensToEmit = tokens;
        let hadTranslationTokens = false;
        
        if (config.translationEngine === 'deepl') {
          // Check if this batch contains TRANSLATION tokens (before filtering)
          hadTranslationTokens = tokens.some(t => t.translationStatus === 'TRANSLATION');
          
          // If translation tokens are present, force-finalize ALL original tokens in this batch
          if (hadTranslationTokens) {
            tokensToEmit = tokens.map(t => {
              if (t.translationStatus === 'ORIGINAL' && !t.isFinal) {
                // Force finalize this pending token
                return { ...t, isFinal: true };
              }
              return t;
            });
            console.log(`[Soniox] 🎯 Translation sync trigger detected - force-finalized ${tokensToEmit.filter(t => t.translationStatus === 'ORIGINAL' && t.isFinal).length} original tokens`);
          }
          
          // Now filter out TRANSLATION tokens (we only want ORIGINAL tokens)
          tokensToEmit = tokensToEmit.filter(t => t.translationStatus !== 'TRANSLATION');
        }
        
        // Log token summary only when there are final tokens or translations (reduce noise)
        const finalCount = tokensToEmit.filter(t => t.isFinal).length;
        const pendingCount = tokensToEmit.filter(t => !t.isFinal).length;
        if (finalCount > 0 || hadTranslationTokens) {
          // Log detailed info about what tokens became final
          const finalTokenTexts = tokensToEmit.filter(t => t.isFinal && t.translationStatus !== 'TRANSLATION').map(t => `"${t.text}"`).join(', ');
          console.log(`[Soniox] Session ${this.sessionId} received ${tokensToEmit.length} tokens (${finalCount} final, ${pendingCount} pending)${hadTranslationTokens ? ' ⚡ TRANSLATION-TRIGGERED' : ''}${finalCount > 0 ? ` | Final tokens: [${finalTokenTexts}]` : ''}`);
        }
        
        if (tokensToEmit.length > 0) {
          this.emit('tokens', tokensToEmit);
        }
      }
    } catch (error) {
      console.error(`[Soniox] Failed to parse message for session ${this.sessionId}:`, error);
    }
  }

  /**
   * Convert Soniox tokens to our internal format
   */
  private convertTokens(sonioxTokens: SonioxToken[]): SttToken[] {
    return sonioxTokens.map((token): SttToken => {
      // Map Soniox translation_status to our TranslationStatus enum
      let translationStatus: TranslationStatus = 'NONE';
      if (token.translation_status === 'original') {
        translationStatus = 'ORIGINAL';
      } else if (token.translation_status === 'translation') {
        translationStatus = 'TRANSLATION';
      }

      return {
        text: token.text,
        startMs: token.start_ms,
        endMs: token.end_ms,
        isFinal: token.is_final ?? false,
        speaker: token.speaker,
        confidence: token.confidence,
        language: token.language,
        sourceLanguage: token.source_language,
        translationStatus,
      };
    });
  }

  /**
   * Send audio data to Soniox
   * Audio should be 16-bit PCM, mono, 16kHz
   */
  sendAudio(chunk: Buffer): void {
    if (!this.ws || !this._isConnected) {
      console.warn(`[Soniox] Cannot send audio: session ${this.sessionId} not connected`);
      return;
    }

    // Send audio as binary WebSocket frame
    this.ws.send(chunk);
  }

  /**
   * Gracefully close the STT session
   * Sends an empty frame to signal end of stream
   */
  async close(): Promise<void> {
    if (!this.ws) return;

    console.log(`[Soniox] Closing session ${this.sessionId}`);

    // Send empty frame to signal end of stream
    // This triggers Soniox to finalize any remaining tokens
    if (this._isConnected) {
      this.ws.send(Buffer.alloc(0));
    }

    // Wait for connection to close
    return new Promise((resolve) => {
      if (!this.ws) {
        resolve();
        return;
      }

      const timeout = setTimeout(() => {
        if (this.ws) {
          this.ws.terminate();
        }
        resolve();
      }, 5000);

      this.ws.once('close', () => {
        clearTimeout(timeout);
        resolve();
      });

      this.ws.close();
    });
  }
}

/**
 * Soniox STT Provider
 */
export class SonioxSttProvider implements SttProvider {
  readonly name = 'soniox';

  async createSession(sessionConfig: SttSessionConfig): Promise<SttSession> {
    const session = new SonioxSttSession(sessionConfig);
    await session.connect();
    return session;
  }
}

