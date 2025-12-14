/**
 * Generic Worker - Handles multiple task types
 * This worker can process different types of tasks by importing the appropriate processor
 */

import { parentPort, workerData } from 'worker_threads';
import type { WorkerTask, WorkerResult } from './types.js';

// Import task processors
import { createDeepLBatch } from './deepl-batching-worker.js';
import { mergeTranslation } from './translation-merge-worker.js';
import { processTokensAndDialogue } from './token-and-dialogue-processor-worker.js';

if (!parentPort) {
  throw new Error('This script must be run as a worker thread');
}

const workerId = workerData.id;

// Notify parent that worker is ready
parentPort.postMessage({ type: 'ready' });

// Handle incoming tasks
parentPort.on('message', async (message) => {
  if (message.type === 'task') {
    const task: WorkerTask = message.task;
    
    try {
      let result: any;
      
      // Route task to appropriate processor
      switch (task.type) {
        case 'token-and-dialogue':
          result = await processTokensAndDialogue(task.data);
          break;
          
        case 'deepl-batching':
          result = await createDeepLBatch(task.data);
          break;
          
        case 'translation-merge':
          result = await mergeTranslation(task.data);
          break;
          
        default:
          throw new Error(`Unknown task type: ${task.type}`);
      }
      
      // Send result back to parent
      const workerResult: WorkerResult = {
        taskId: task.id,
        success: true,
        data: result,
      };
      
      parentPort!.postMessage({
        type: 'result',
        result: workerResult,
      });
      
    } catch (error) {
      // Send error back to parent
      const workerResult: WorkerResult = {
        taskId: task.id,
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
      
      parentPort!.postMessage({
        type: 'result',
        result: workerResult,
      });
    }
  }
});

// Handle errors
process.on('uncaughtException', (error) => {
  console.error(`[Worker ${workerId}] Uncaught exception:`, error);
  parentPort!.postMessage({
    type: 'error',
    error: error.message,
  });
});

process.on('unhandledRejection', (reason) => {
  console.error(`[Worker ${workerId}] Unhandled rejection:`, reason);
  parentPort!.postMessage({
    type: 'error',
    error: String(reason),
  });
});

