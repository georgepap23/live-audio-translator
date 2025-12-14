/**
 * Worker thread types and interfaces
 */

import type { SttToken } from '../../shared/types.js';

/**
 * Base worker task interface
 */
export interface WorkerTask {
  type: string;
  id: string;
  data: any;
}

/**
 * Base worker result interface
 */
export interface WorkerResult {
  taskId: string;
  success: boolean;
  data?: any;
  error?: string;
}

/**
 * Token processing task
 */
export interface TokenProcessingTask extends WorkerTask {
  type: 'token-processing';
  data: {
    tokens: SttToken[];
    sessionId: string;
    speakers: Map<string, { id: string; displayName: string; color: string }>;
  };
}

/**
 * Token processing result
 */
export interface TokenProcessingResult extends WorkerResult {
  data: {
    finalTokens: SttToken[];
    pendingTokens: SttToken[];
    speakers: Map<string, { id: string; displayName: string; color: string }>;
    hasEndToken: boolean;
  };
}

/**
 * Dialogue buffer update task
 */
export interface DialogueBufferTask extends WorkerTask {
  type: 'dialogue-buffer';
  data: {
    finalTokens: SttToken[];
    currentBuffer: any[];
    lastSpeakerId: string | null;
    speakers: Map<string, { id: string; displayName: string; color: string }>;
  };
}

/**
 * Dialogue buffer result
 */
export interface DialogueBufferResult extends WorkerResult {
  data: {
    dialogueBuffer: any[];
    lastSpeakerId: string | null;
  };
}

/**
 * DeepL batching task
 */
export interface DeepLBatchingTask extends WorkerTask {
  type: 'deepl-batching';
  data: {
    tokens: SttToken[];
    contextTokens: SttToken[];
    sessionContext: any;
    sourceLang: string;
    targetLang: string | null;
  };
}

/**
 * DeepL batching result
 */
export interface DeepLBatchingResult extends WorkerResult {
  data: {
    text: string;
    context: string;
    sourceLang: string;
    targetLang: string;
    originalTokens: SttToken[];
  };
}

/**
 * Translation merge task
 */
export interface TranslationMergeTask extends WorkerTask {
  type: 'translation-merge';
  data: {
    originalTokens: SttToken[];
    translatedText: string;
    sessionId: string;
  };
}

/**
 * Translation merge result
 */
export interface TranslationMergeResult extends WorkerResult {
  data: {
    tokens: SttToken[];
  };
}

/**
 * Token and Dialogue combined task (merges token-processing + dialogue-buffer)
 */
export interface TokenAndDialogueTask extends WorkerTask {
  type: 'token-and-dialogue';
  data: {
    tokens: SttToken[];
    sessionId: string;
    speakers: Map<string, { id: string; displayName: string; color: string }>;
    currentBuffer: any[];
    lastSpeakerId: string | null;
  };
}

/**
 * Token and Dialogue combined result
 */
export interface TokenAndDialogueResult extends WorkerResult {
  data: {
    finalTokens: SttToken[];
    pendingTokens: SttToken[];
    speakers: Map<string, { id: string; displayName: string; color: string }>;
    newSpeakers: Array<{ sonioxLabel: string; displayName: string; color: string }>;
    hasEndToken: boolean;
    tokensForBuffer: SttToken[];
    dialogueBuffer: any[];
    lastSpeakerId: string | null;
  };
}

/**
 * Worker message types
 */
export type WorkerMessage = 
  | { type: 'task'; task: WorkerTask }
  | { type: 'result'; result: WorkerResult }
  | { type: 'error'; error: string }
  | { type: 'ready' };

