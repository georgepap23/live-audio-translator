/**
 * DeepL Batching Worker - Creates translation batches with context
 * Extracts CPU-intensive batching logic from main thread
 */

import type { SttToken } from '../../shared/types.js';

interface DeepLBatchingInput {
  tokens: SttToken[];
  contextTokens: SttToken[];
  sessionContext: any;
  sourceLang: string;
  targetLang: string | null;
}

interface DeepLBatchingOutput {
  text: string;
  context: string;
  sourceLang: string;
  targetLang: string;
  originalTokens: SttToken[];
}

/**
 * Create a DeepL translation batch with context
 */
export async function createDeepLBatch(input: DeepLBatchingInput): Promise<DeepLBatchingOutput> {
  const { tokens, contextTokens, sessionContext, sourceLang, targetLang } = input;
  
  // Extract text from tokens
  const text = tokens.map(t => t.text).join('').trim();
  
  // Build context string
  const contextParts: string[] = [];
  
  // Add session context if available
  if (sessionContext && typeof sessionContext === 'object' && sessionContext.topic) {
    contextParts.push(`Session topic: ${sessionContext.topic}`);
  } else if (sessionContext && typeof sessionContext === 'string') {
    contextParts.push(`Session context: ${sessionContext}`);
  }
  
  // Add previous tokens as context
  if (contextTokens && contextTokens.length > 0) {
    const previousText = contextTokens.map(t => t.text).join('').trim();
    if (previousText) {
      contextParts.push(`Previous: ${previousText}`);
    }
  }
  
  const context = contextParts.join('. ');
  
  return {
    text,
    context,
    sourceLang: sourceLang.toUpperCase(),
    targetLang: (targetLang || sourceLang).toUpperCase(),
    originalTokens: tokens,
  };
}

