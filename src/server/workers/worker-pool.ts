/**
 * Worker Pool - Manages worker threads for CPU-intensive tasks
 */

import { Worker } from 'worker_threads';
import { EventEmitter } from 'events';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { WorkerTask } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface PendingTask {
  task: WorkerTask;
  resolve: (result: any) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
}

interface WorkerInfo {
  worker: Worker;
  busy: boolean;
  tasksCompleted: number;
  errors: number;
}

/**
 * Calculate optimal worker count based on CPU architecture
 * Optimized for Apple Silicon (performance cores)
 */
function getOptimalWorkerCount(): number {
  const cpus = os.cpus();
  const totalCores = cpus.length;
  
  // Apple Silicon detection:
  // - M2: 8 cores (4 performance + 4 efficiency)
  // - M3 Max: 16 cores (12 performance + 4 efficiency)
  // Conservative approach: assume half are performance cores for > 4 cores
  
  if (totalCores <= 4) {
    // Small CPU, use cores - 1 (leave 1 for main thread)
    return Math.max(1, totalCores - 1);
  } else {
    // Larger CPU, assume performance cores, cap at 6
    const estimatedPerformanceCores = Math.ceil(totalCores / 2);
    return Math.min(estimatedPerformanceCores - 1, 6);
  }
}

export class WorkerPool extends EventEmitter {
  private workers: WorkerInfo[] = [];
  private taskQueue: PendingTask[] = [];
  private workerCount: number;
  private taskTimeout: number;
  private workerScripts: Map<string, string> = new Map();
  
  constructor(workerCount?: number, taskTimeout: number = 30000) {
    super();
    this.workerCount = workerCount || getOptimalWorkerCount();
    this.taskTimeout = taskTimeout;
    
    // Map task types to worker scripts
    this.workerScripts.set('token-and-dialogue', 'token-and-dialogue-processor-worker.js');
    this.workerScripts.set('deepl-batching', 'deepl-batching-worker.js');
    this.workerScripts.set('translation-merge', 'translation-merge-worker.js');
    
    console.log(
      `[WorkerPool] Initializing with ${this.workerCount} workers ` +
      `(${os.cpus().length} total cores)`
    );
    
    this.initializeWorkers();
  }
  
  /**
   * Initialize worker threads
   */
  private initializeWorkers(): void {
    for (let i = 0; i < this.workerCount; i++) {
      this.createWorker(i);
    }
  }
  
  /**
   * Create a single worker
   */
  private createWorker(id: number): void {
    // Create a generic worker that can handle multiple task types
    // Handle both development (tsx from src/) and production (node from dist/) modes
    let workerPath = path.join(__dirname, 'generic-worker.js');
    
    // If running with tsx from src/, workers are in dist/src/server/workers/
    // If running compiled from dist/, workers are in same directory
    if (__dirname.includes('/src/server/workers') && !__dirname.includes('/dist/')) {
      // Development mode with tsx - point to compiled workers in dist
      workerPath = path.join(process.cwd(), 'dist/src/server/workers/generic-worker.js');
    }
    
    console.log(`[WorkerPool] Loading worker from: ${workerPath}`);
    
    try {
      const worker = new Worker(workerPath, {
        workerData: { id },
      });
      
      const workerInfo: WorkerInfo = {
        worker,
        busy: false,
        tasksCompleted: 0,
        errors: 0,
      };
      
      worker.on('message', (message) => {
        this.handleWorkerMessage(workerInfo, message);
      });
      
      worker.on('error', (error) => {
        console.error(`[WorkerPool] Worker ${id} error:`, error);
        workerInfo.errors++;
        
        // Replace worker if too many errors
        if (workerInfo.errors > 5) {
          console.log(`[WorkerPool] Replacing worker ${id} due to excessive errors`);
          this.replaceWorker(workerInfo);
        }
      });
      
      worker.on('exit', (code) => {
        if (code !== 0) {
          console.error(`[WorkerPool] Worker ${id} exited with code ${code}`);
          this.replaceWorker(workerInfo);
        }
      });
      
      this.workers.push(workerInfo);
      console.log(`[WorkerPool] Worker ${id} created`);
    } catch (error) {
      console.error(`[WorkerPool] Failed to create worker ${id}:`, error);
    }
  }
  
  /**
   * Replace a failed worker
   */
  private replaceWorker(oldWorkerInfo: WorkerInfo): void {
    const index = this.workers.indexOf(oldWorkerInfo);
    if (index === -1) return;
    
    // Terminate old worker
    oldWorkerInfo.worker.terminate().catch(() => {});
    
    // Remove from pool
    this.workers.splice(index, 1);
    
    // Create replacement
    this.createWorker(index);
  }
  
  /**
   * Handle message from worker
   */
  private handleWorkerMessage(workerInfo: WorkerInfo, message: any): void {
    if (message.type === 'ready') {
      workerInfo.busy = false;
      this.processNextTask();
    } else if (message.type === 'result') {
      workerInfo.busy = false;
      workerInfo.tasksCompleted++;
      // Result will be handled by the pending task promise
      this.processNextTask();
    } else if (message.type === 'error') {
      workerInfo.busy = false;
      workerInfo.errors++;
      console.error('[WorkerPool] Worker task error:', message.error);
    }
  }
  
  /**
   * Execute a task in a worker thread
   */
  async execute<T = any>(taskType: string, data: any): Promise<T> {
    return new Promise((resolve, reject) => {
      const task: WorkerTask = {
        type: taskType,
        id: `${taskType}-${Date.now()}-${Math.random()}`,
        data,
      };
      
      const timeout = setTimeout(() => {
        reject(new Error(`Task ${task.id} timed out after ${this.taskTimeout}ms`));
      }, this.taskTimeout);
      
      const pendingTask: PendingTask = {
        task,
        resolve,
        reject,
        timeout,
      };
      
      this.taskQueue.push(pendingTask);
      this.processNextTask();
    });
  }
  
  /**
   * Process next task from queue
   */
  private processNextTask(): void {
    if (this.taskQueue.length === 0) return;
    
    // Find available worker
    const availableWorker = this.workers.find((w) => !w.busy);
    if (!availableWorker) return;
    
    // Get next task
    const pendingTask = this.taskQueue.shift();
    if (!pendingTask) return;
    
    // Mark worker as busy
    availableWorker.busy = true;
    
    // Set up one-time message handler for this task
    const messageHandler = (message: any) => {
      if (message.type === 'result' && message.result.taskId === pendingTask.task.id) {
        clearTimeout(pendingTask.timeout);
        availableWorker.worker.removeListener('message', messageHandler);
        
        if (message.result.success) {
          pendingTask.resolve(message.result.data);
        } else {
          pendingTask.reject(new Error(message.result.error || 'Task failed'));
        }
      }
    };
    
    availableWorker.worker.on('message', messageHandler);
    
    // Send task to worker
    availableWorker.worker.postMessage({
      type: 'task',
      task: pendingTask.task,
    });
  }
  
  /**
   * Get pool statistics
   */
  getStats() {
    return {
      workerCount: this.workers.length,
      busyWorkers: this.workers.filter((w) => w.busy).length,
      queueSize: this.taskQueue.length,
      totalTasksCompleted: this.workers.reduce((sum, w) => sum + w.tasksCompleted, 0),
      totalErrors: this.workers.reduce((sum, w) => sum + w.errors, 0),
      workers: this.workers.map((w, i) => ({
        id: i,
        busy: w.busy,
        tasksCompleted: w.tasksCompleted,
        errors: w.errors,
      })),
    };
  }
  
  /**
   * Shut down all workers
   */
  async shutdown(): Promise<void> {
    console.log('[WorkerPool] Shutting down...');
    
    // Clear task queue
    for (const pendingTask of this.taskQueue) {
      clearTimeout(pendingTask.timeout);
      pendingTask.reject(new Error('Worker pool shutting down'));
    }
    this.taskQueue = [];
    
    // Terminate all workers
    await Promise.all(
      this.workers.map((workerInfo) => workerInfo.worker.terminate())
    );
    
    this.workers = [];
    console.log('[WorkerPool] Shutdown complete');
  }
}

