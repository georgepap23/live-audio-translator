/**
 * Translation Merge Worker - Merges original and translated tokens
 * Extracts CPU-intensive merging logic from main thread
 */

import type { SttToken } from '../../shared/types.js';

interface TranslationMergeInput {
  originalTokens: SttToken[];
  translatedText: string;
}

interface TranslationMergeOutput {
  tokens: SttToken[];
}

/**
 * Merge original tokens with translated text
 * Creates translated token copies with TRANSLATION status
 */
export async function mergeTranslation(input: TranslationMergeInput): Promise<TranslationMergeOutput> {
  const { originalTokens, translatedText } = input;
  
  // Create a copy of original tokens
  const mergedTokens: SttToken[] = [...originalTokens];
  
  // If we have translated text, create translated tokens
  if (translatedText && translatedText.trim()) {
    // Simple approach: create a single translated token for the entire translated text
    // In a more sophisticated implementation, we could try to align tokens
    const firstOriginalToken = originalTokens[0];
    if (firstOriginalToken) {
      const translatedToken: SttToken = {
        ...firstOriginalToken,
        text: translatedText,
        translationStatus: 'TRANSLATION',
      };
      mergedTokens.push(translatedToken);
    }
  }
  
  return {
    tokens: mergedTokens,
  };
}

