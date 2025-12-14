/**
 * OrderedQueue - Wraps P-Queue with sequence management
 * Ensures items are processed in the correct order
 */

import PQueue from 'p-queue';
import { EventEmitter } from 'events';
import type { SequenceManager, SequencedItem } from './sequence-manager.js';
import type { QueueConfig } from './queue-config.js';

export interface OrderedQueueEvents<T> {
  item: (item: SequencedItem<T>) => void;
  backpressure: (queueSize: number) => void;
  error: (error: Error) => void;
  drained: () => void;
}

export declare interface OrderedQueue<T> {
  on<K extends keyof OrderedQueueEvents<T>>(
    event: K,
    listener: OrderedQueueEvents<T>[K]
  ): this;
  
  emit<K extends keyof OrderedQueueEvents<T>>(
    event: K,
    ...args: Parameters<OrderedQueueEvents<T>[K]>
  ): boolean;
}

export class OrderedQueue<T> extends EventEmitter {
  private pqueue: PQueue;
  private sequenceManager: SequenceManager;
  private config: QueueConfig;
  private sessionId: string;
  private queueType: string;
  private itemCount: number = 0;
  private cleanupInterval: NodeJS.Timeout | null = null;
  
  constructor(
    sessionId: string,
    sequenceManager: SequenceManager,
    config: QueueConfig,
    queueType: string = 'default'
  ) {
    super();
    this.sessionId = sessionId;
    this.queueType = queueType;
    this.sequenceManager = sequenceManager;
    this.config = config;
    
    this.pqueue = new PQueue({
      concurrency: config.concurrency,
      autoStart: true,
    });
    
    // Set up cleanup interval for expired buffered items
    this.cleanupInterval = setInterval(() => {
      const sequenceKey = `${this.sessionId}:${this.queueType}`;
      this.sequenceManager.cleanupExpired(sequenceKey);
    }, 1000); // Check every second
    
    // Set up queue event handlers
    this.pqueue.on('idle', () => {
      this.emit('drained');
    });
  }
  
  /**
   * Enqueue an item with automatic sequence number assignment
   */
  async enqueue(data: T): Promise<void> {
    // Use composite key: sessionId:queueType for independent sequence numbering per queue type
    const sequenceKey = `${this.sessionId}:${this.queueType}`;
    const sequence = this.sequenceManager.getNextSequence(sequenceKey);
    const item: SequencedItem<T> = {
      sequence,
      data,
      sessionId: sequenceKey, // Use the composite key for sequence tracking
      timestamp: Date.now(),
    };
    
    // Check backpressure
    if (this.pqueue.size >= this.config.backpressureThreshold) {
      this.emit('backpressure', this.pqueue.size);
    }
    
    // Check max size
    if (this.pqueue.size >= this.config.maxSize) {
      const error = new Error(
        `Queue size limit reached: ${this.config.maxSize} for session ${this.sessionId}`
      );
      this.emit('error', error);
      throw error;
    }
    
    // Add to queue
    await this.pqueue.add(() => this.processItem(item));
  }
  
  /**
   * Enqueue an item with a specific sequence number (for manual control)
   */
  async enqueueWithSequence(data: T, sequence: number): Promise<void> {
    const item: SequencedItem<T> = {
      sequence,
      data,
      sessionId: this.sessionId,
      timestamp: Date.now(),
    };
    
    // Check backpressure
    if (this.pqueue.size >= this.config.backpressureThreshold) {
      this.emit('backpressure', this.pqueue.size);
    }
    
    // Check max size
    if (this.pqueue.size >= this.config.maxSize) {
      const error = new Error(
        `Queue size limit reached: ${this.config.maxSize} for session ${this.sessionId}`
      );
      this.emit('error', error);
      throw error;
    }
    
    // Add to queue
    await this.pqueue.add(() => this.processItem(item));
  }
  
  /**
   * Process an item (with sequence ordering)
   */
  private async processItem(item: SequencedItem<T>): Promise<void> {
    try {
      // Try to process the item
      const processedItem = this.sequenceManager.processItem(item);
      
      if (processedItem) {
        // Item is in sequence, emit it
        this.emit('item', processedItem);
        this.itemCount++;
        
        // Check for any buffered items that can now be processed
        for (const bufferedItem of this.sequenceManager.getBufferedItemsInSequence<T>(
          this.sessionId
        )) {
          this.emit('item', bufferedItem);
          this.itemCount++;
        }
      }
      // If null, item was buffered or skipped
    } catch (error) {
      this.emit('error', error as Error);
    }
  }
  
  /**
   * Get queue statistics
   */
  getStats() {
    return {
      queueSize: this.pqueue.size,
      pending: this.pqueue.pending,
      isPaused: this.pqueue.isPaused,
      itemsProcessed: this.itemCount,
      sequenceStats: this.sequenceManager.getStats(this.sessionId),
    };
  }
  
  /**
   * Pause the queue
   */
  pause(): void {
    this.pqueue.pause();
  }
  
  /**
   * Resume the queue
   */
  start(): void {
    this.pqueue.start();
  }
  
  /**
   * Clear the queue and reset sequence
   */
  async clear(): Promise<void> {
    this.pqueue.clear();
    this.sequenceManager.reset(this.sessionId);
    this.itemCount = 0;
  }
  
  /**
   * Clean up resources
   */
  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    this.pqueue.clear();
    this.sequenceManager.reset(this.sessionId);
    this.removeAllListeners();
  }
}
