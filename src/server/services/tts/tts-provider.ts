/**
 * TTS Provider Interface
 * 
 * This defines the contract that all TTS providers must implement.
 * Currently supports ElevenLabs, but designed to be extensible for other providers.
 */

import { EventEmitter } from 'events';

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

