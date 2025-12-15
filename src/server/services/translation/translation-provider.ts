/**
 * Translation Provider Interface
 * 
 * Defines the contract for translation services (e.g., DeepL)
 */

/**
 * Translation request configuration
 */
export interface TranslationRequest {
  text: string[];  // Array of texts to translate (supports batching)
  sourceLang: string;  // Source language code (ISO 639-1, e.g., 'en', 'el')
  targetLang: string;  // Target language code (ISO 639-1, e.g., 'en', 'el')
  context?: string;  // Optional context for better translation quality
  // Optional per-request overrides
  formality?: 'default' | 'more' | 'less' | 'prefer_more' | 'prefer_less';
  glossaryId?: string;
  styleId?: string;
}

/**
 * Translation response
 */
export interface TranslationResponse {
  translations: string[];  // Translated texts in same order as input
  billedCharacters?: number;  // Optional: number of characters billed
}

/**
 * Translation Provider interface
 */
export interface TranslationProvider {
  readonly name: string;
  
  /**
   * Translate a batch of texts
   * @param request - Translation request with text array and configuration
   * @returns Promise resolving to translated texts in same order
   */
  translateBatch(request: TranslationRequest): Promise<TranslationResponse>;
}

