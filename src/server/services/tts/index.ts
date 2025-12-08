/**
 * TTS Provider Factory
 * 
 * Returns the configured TTS provider based on environment configuration.
 */

import { config } from '../../config.js';
import { ElevenLabsTtsProvider } from './elevenlabs-tts-service.js';
import type { TtsProvider } from './tts-provider.js';

/**
 * Get the configured TTS provider
 * @returns TTS provider instance or null if not configured
 */
export function getTtsProvider(): TtsProvider | null {
  // Check if TTS is configured (API key present)
  if (!config.elevenlabs?.apiKey) {
    console.warn('[TTS] No TTS provider configured (missing API key)');
    return null;
  }

  switch (config.ttsProvider) {
    case 'elevenlabs':
      return new ElevenLabsTtsProvider();
    default:
      console.warn(`[TTS] Unknown TTS provider: ${config.ttsProvider}, using elevenlabs`);
      return new ElevenLabsTtsProvider();
  }
}

/**
 * Check if TTS is enabled
 */
export function isTtsEnabled(): boolean {
  return !!config.elevenlabs?.apiKey;
}

// Re-export types
export * from './tts-provider.js';

