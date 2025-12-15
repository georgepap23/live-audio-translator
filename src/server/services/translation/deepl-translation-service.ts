/**
 * DeepL Translation Service Implementation
 * 
 * Implements translation using DeepL's REST API
 * @see https://developers.deepl.com/docs/api-reference/translate
 */

import { config } from '../../config.js';
import type { TranslationProvider, TranslationRequest, TranslationResponse } from './translation-provider.js';

/**
 * DeepL API request body
 */
interface DeepLRequest {
  text: string[];
  source_lang: string;
  target_lang: string;
  context?: string;
  show_billed_characters?: boolean;
  split_sentences?: '0' | '1' | 'nonewlines';
  preserve_formatting?: boolean;
  formality?: 'default' | 'more' | 'less' | 'prefer_more' | 'prefer_less';
  model_type?: 'quality_optimized' | 'latency_optimized';
  glossary_id?: string;
  style_id?: string;
  custom_instructions?: string[];
  tag_handling?: string;
  tag_handling_version?: string;
  outline_detection?: boolean;
  enable_beta_languages?: boolean;
  non_splitting_tags?: string[];
  splitting_tags?: string[];
  ignore_tags?: string[];
}

/**
 * DeepL API response
 */
interface DeepLResponse {
  translations: Array<{
    detected_source_language: string;
    text: string;
  }>;
  billed_characters?: number;
}

/**
 * DeepL Translation Service
 */
export class DeepLTranslationService implements TranslationProvider {
  readonly name = 'deepl';
  private readonly apiKey: string;
  private readonly endpoint: string;

  constructor() {
    this.apiKey = config.deepl.apiKey;
    this.endpoint = config.deepl.endpoint;

    if (!this.apiKey) {
      console.warn('[DeepL] API key not configured - translation will fail');
    }
  }

  /**
   * Translate a batch of texts using DeepL API
   */
  async translateBatch(request: TranslationRequest): Promise<TranslationResponse> {
    if (!this.apiKey) {
      throw new Error('DeepL API key not configured');
    }

    if (!request.text || request.text.length === 0) {
      return { translations: [] };
    }

    // Build DeepL request body
    const deeplRequest: DeepLRequest = {
      text: request.text,
      source_lang: this.normalizeLanguageCode(request.sourceLang, 'source'),
      target_lang: this.normalizeLanguageCode(request.targetLang, 'target'),
      context: request.context,
      // Apply defaults from config
      show_billed_characters: config.deepl.defaults.show_billed_characters,
      split_sentences: config.deepl.defaults.split_sentences,
      preserve_formatting: config.deepl.defaults.preserve_formatting,
      formality: request.formality || config.deepl.defaults.formality,
      model_type: config.deepl.defaults.model_type,
      tag_handling: config.deepl.defaults.tag_handling,
      tag_handling_version: config.deepl.defaults.tag_handling_version,
      outline_detection: config.deepl.defaults.outline_detection,
      enable_beta_languages: config.deepl.defaults.enable_beta_languages,
      glossary_id: request.glossaryId || config.deepl.defaults.glossary_id,
      style_id: request.styleId || config.deepl.defaults.style_id,
      custom_instructions: config.deepl.defaults.custom_instructions,
      non_splitting_tags: config.deepl.defaults.non_splitting_tags,
      splitting_tags: config.deepl.defaults.splitting_tags,
      ignore_tags: config.deepl.defaults.ignore_tags,
    };

    // Remove undefined fields (DeepL API doesn't accept them)
    Object.keys(deeplRequest).forEach((key) => {
      if (deeplRequest[key as keyof DeepLRequest] === undefined) {
        delete deeplRequest[key as keyof DeepLRequest];
      }
    });

    try {
      const response = await fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'Authorization': `DeepL-Auth-Key ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(deeplRequest),
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(
          `DeepL API error (${response.status}): ${errorText}`
        );
      }

      const data = await response.json() as DeepLResponse;

      return {
        translations: data.translations.map((t) => t.text),
        billedCharacters: data.billed_characters,
      };
    } catch (error) {
      console.error('[DeepL] Translation error:', error);
      throw error;
    }
  }

  /**
   * Normalize language codes for DeepL API
   * DeepL uses uppercase codes and has specific requirements for some languages
   */
  private normalizeLanguageCode(code: string, type: 'source' | 'target'): string {
    const upper = code.toUpperCase();
    
    // DeepL specific mappings
    // For target languages, some codes need regional variants
    if (type === 'target') {
      // English variants: EN-US (American) or EN-GB (British)
      if (upper === 'EN') return 'EN-US';
      // Portuguese variants: PT-PT (European) or PT-BR (Brazilian)
      if (upper === 'PT') return 'PT-PT';
    }
    
    return upper;
  }
}

