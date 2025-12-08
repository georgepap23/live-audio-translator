/**
 * TTS Provider Interface
 * 
 * This defines the contract that all TTS providers must implement.
 * Currently supports ElevenLabs, but designed to be extensible for other providers.
 */

import { EventEmitter } from 'events';

/**
 * TTS output format options
 * - pcm_16000: 16kHz PCM (16-bit, mono) - lowest latency, no decoding needed
 * - mp3_44100_128: 44.1kHz MP3 @ 128kbps - high quality, needs decoding
 * - mp3_22050_32: 22.05kHz MP3 @ 32kbps - smaller size, needs decoding
 */
export type TtsOutputFormat = 'pcm_16000' | 'mp3_44100_128' | 'mp3_22050_32';

/**
 * TTS configuration
 */
export interface TtsConfig {
  sessionId: string;
  voiceId?: string;
  model?: string;
  language?: string;
  stability?: number;
  similarityBoost?: number;
  /**
   * Output audio format
   * - pcm_16000: For desktop/Android (zero decoding latency)
   * - mp3_44100_128: For iOS (requires frame-aligned chunks)
   * Default: mp3_44100_128 for compatibility
   */
  outputFormat?: TtsOutputFormat;
  /**
   * Speech speed multiplier (1.0 = normal, 1.25 = 25% faster)
   * Default: 1.0
   */
  speed?: number;
}

/**
 * Events emitted by a TTS session
 */
export interface TtsSessionEvents {
  audio: (audioChunk: Buffer) => void;
  error: (error: Error) => void;
  start: () => void;
  end: () => void;
}

/**
 * Represents an active TTS session
 */
export interface TtsSession extends EventEmitter {
  readonly sessionId: string;

  /**
   * Synthesize text to speech
   * @param text Text to convert to speech
   * @returns Promise that resolves when synthesis is complete
   */
  synthesize(text: string): Promise<void>;

  /**
   * Close the TTS session
   */
  close(): Promise<void>;

  // Event emitter typed methods
  on<K extends keyof TtsSessionEvents>(event: K, listener: TtsSessionEvents[K]): this;
  off<K extends keyof TtsSessionEvents>(event: K, listener: TtsSessionEvents[K]): this;
  emit<K extends keyof TtsSessionEvents>(event: K, ...args: Parameters<TtsSessionEvents[K]>): boolean;
}

/**
 * TTS Provider interface
 * Implementations handle the specifics of connecting to different TTS services
 */
export interface TtsProvider {
  readonly name: string;

  /**
   * Create a new TTS session
   * @param config TTS configuration
   * @returns Promise resolving to an active TTS session
   */
  createSession(config: TtsConfig): Promise<TtsSession>;
}

/**
 * Factory function type for creating TTS providers
 */
export type TtsProviderFactory = () => TtsProvider;

