/**
 * Queue configuration constants for different queue types
 */

export interface QueueConfig {
  maxSize: number;
  maxWaitTime: number; // milliseconds
  backpressureThreshold: number;
  concurrency: number;
}

export const AUDIO_QUEUE_CONFIG: QueueConfig = {
  maxSize: 1000,
  maxWaitTime: 5000, // 5 seconds
  backpressureThreshold: 100,
  concurrency: 1, // Process one at a time (ensures order)
};

export const TOKEN_QUEUE_CONFIG: QueueConfig = {
  maxSize: 500,
  maxWaitTime: 3000, // 3 seconds
  backpressureThreshold: 50,
  concurrency: 1,
};

export const TTS_QUEUE_CONFIG: QueueConfig = {
  maxSize: 200,
  maxWaitTime: 2000, // 2 seconds
  backpressureThreshold: 20,
  concurrency: 1,
};

export const DEEPL_INPUT_QUEUE_CONFIG: QueueConfig = {
  maxSize: 100,
  maxWaitTime: 2000, // 2 seconds
  backpressureThreshold: 20,
  concurrency: 3, // Allow 3 parallel DeepL requests
};

export const DEEPL_OUTPUT_QUEUE_CONFIG: QueueConfig = {
  maxSize: 100,
  maxWaitTime: 3000, // 3 seconds
  backpressureThreshold: 20,
  concurrency: 1, // Process one at a time (for merging)
};
