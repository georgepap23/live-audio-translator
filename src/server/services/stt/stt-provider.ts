/**
 * STT Provider Interface
 * 
 * This defines the contract that all STT providers must implement.
 * Currently supports Soniox, but designed to be extensible for other providers.
 */

import { EventEmitter } from 'events';
import type { SttSessionConfig, SttToken } from '../../../shared/types.js';

/**
 * Events emitted by an STT session
 */
export interface SttSessionEvents {
  tokens: (tokens: SttToken[]) => void;
  error: (error: Error) => void;
  end: () => void;
  finished: () => void;
}

/**
 * Represents an active STT streaming session
 */
export interface SttSession extends EventEmitter {
  readonly sessionId: string;
  readonly isConnected: boolean;

  /**
   * Send audio data to the STT provider
   * @param chunk Raw PCM audio data (16-bit, mono, 16kHz)
   */
  sendAudio(chunk: Buffer): void;

  /**
   * Gracefully close the STT session
   * Sends an empty frame to signal end of stream
   */
  close(): Promise<void>;

  // Event emitter typed methods
  on<K extends keyof SttSessionEvents>(event: K, listener: SttSessionEvents[K]): this;
  off<K extends keyof SttSessionEvents>(event: K, listener: SttSessionEvents[K]): this;
  emit<K extends keyof SttSessionEvents>(event: K, ...args: Parameters<SttSessionEvents[K]>): boolean;
}

/**
 * STT Provider interface
 * Implementations handle the specifics of connecting to different STT services
 */
export interface SttProvider {
  readonly name: string;

  /**
   * Create a new STT streaming session
   * @param config Session configuration
   * @returns Promise resolving to an active STT session
   */
  createSession(config: SttSessionConfig): Promise<SttSession>;
}

/**
 * Factory function type for creating STT providers
 */
export type SttProviderFactory = () => SttProvider;

