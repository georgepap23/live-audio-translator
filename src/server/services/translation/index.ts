/**
 * Translation Service Factory
 * 
 * Provides the configured translation provider based on config
 */

import { config } from '../../config.js';
import type { TranslationProvider } from './translation-provider.js';
import { DeepLTranslationService } from './deepl-translation-service.js';

let translationProviderInstance: TranslationProvider | null = null;

/**
 * Get the configured translation provider
 * Returns null if translation engine is 'soniox' (uses Soniox built-in translation)
 */
export function getTranslationProvider(): TranslationProvider | null {
  if (config.translationEngine === 'soniox') {
    // Soniox handles translation internally
    return null;
  }

  if (!translationProviderInstance) {
    if (config.translationEngine === 'deepl') {
      translationProviderInstance = new DeepLTranslationService();
      console.log('[Translation] Using DeepL translation service');
    } else {
      console.warn(`[Translation] Unknown translation engine: ${config.translationEngine}`);
      return null;
    }
  }

  return translationProviderInstance;
}

// Re-export types
export type { TranslationProvider, TranslationRequest, TranslationResponse } from './translation-provider.js';

