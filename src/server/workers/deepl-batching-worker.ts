/**
 * DeepL Batching Worker - Batches per-speaker translation jobs and calls DeepL API
 * Handles batching multiple speaker jobs into a single DeepL request for efficiency
 */

import { getTranslationProvider } from '../services/translation/index.js';
import type { TranslationRequest } from '../services/translation/index.js';

/**
 * Per-speaker translation job
 */
export interface DeepLTranslationJob {
  sessionId: string;
  speakerKey: string;
  text: string;  // Text to translate
  context: string;  // Context (session context + previous 5 tokens)
  sourceLang: string;
  targetLang: string;
  // Timing metadata to preserve for synthetic tokens
  timingMeta?: {
    startMs?: number;
    endMs?: number;
    language?: string;
  };
}

/**
 * Input: array of per-speaker jobs to batch
 */
export interface DeepLBatchingInput {
  jobs: DeepLTranslationJob[];
}

/**
 * Output: array of translation results (same order as input jobs)
 */
export interface DeepLBatchingOutput {
  results: Array<{
    sessionId: string;
    speakerKey: string;
    translatedText: string;
    timingMeta?: {
      startMs?: number;
      endMs?: number;
      language?: string;
    };
  }>;
}

/**
 * Batch translation jobs and call DeepL API
 * 
 * Strategy:
 * - Accepts multiple per-speaker jobs
 * - Batches them into a single DeepL request using text[] array
 * - Returns results in same order as input
 */
export async function createDeepLBatch(input: DeepLBatchingInput): Promise<DeepLBatchingOutput> {
  const { jobs } = input;

  if (!jobs || jobs.length === 0) {
    return { results: [] };
  }

  // Get translation provider
  const translationProvider = getTranslationProvider();
  if (!translationProvider) {
    throw new Error('Translation provider not available (translationEngine not set to deepl)');
  }

  // For now, we'll use the first job's source/target languages
  // (all jobs in a batch should have same language pair)
  const firstJob = jobs[0];
  const sourceLang = firstJob.sourceLang;
  const targetLang = firstJob.targetLang;

  // Build batched translation request
  // Each job gets its own text entry with its own context
  const textArray: string[] = [];
  const contexts: string[] = [];

  for (const job of jobs) {
    textArray.push(job.text);
    contexts.push(job.context);
  }

  // DeepL API only accepts a single context string, not per-text context
  // We'll use the first job's context as the global context
  // (This is a limitation of DeepL API - for better per-speaker context,
  // we'd need to make separate API calls per speaker)
  const globalContext = firstJob.context;

  try {
    const translationRequest: TranslationRequest = {
      text: textArray,
      sourceLang,
      targetLang,
      context: globalContext,
    };

    const response = await translationProvider.translateBatch(translationRequest);

    // Map results back to jobs
    const results = jobs.map((job, index) => ({
      sessionId: job.sessionId,
      speakerKey: job.speakerKey,
      translatedText: response.translations[index] || '',
      timingMeta: job.timingMeta,
    }));

    return { results };
  } catch (error) {
    console.error('[DeepL Worker] Translation error:', error);
    throw error;
  }
}

