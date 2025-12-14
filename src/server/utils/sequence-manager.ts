/**
 * SequenceManager - Manages sequence numbers and ordering for queues
 * Ensures items are processed in the correct order even if they arrive out of sequence
 */

export interface SequencedItem<T> {
  sequence: number;
  data: T;
  sessionId: string;
  timestamp: number;
}

interface BufferedItem<T> {
  item: SequencedItem<T>;
  expiresAt: number;
}

export class SequenceManager {
  // Track next sequence number to ASSIGN when enqueueing
  private nextAssignment: Map<string, number> = new Map();
  
  // Track next sequence number we EXPECT to process
  private nextExpected: Map<string, number> = new Map();
  
  // Buffer for out-of-order items per session
  private buffer: Map<string, Map<number, BufferedItem<any>>> = new Map();
  
  // Configuration
  private readonly maxWaitTime: number;
  private readonly maxBufferSize: number;
  
  constructor(maxWaitTime: number = 5000, maxBufferSize: number = 100) {
    this.maxWaitTime = maxWaitTime;
    this.maxBufferSize = maxBufferSize;
  }
  
  /**
   * Get the next sequence number for a session (for enqueueing)
   */
  getNextSequence(sessionId: string): number {
    const current = this.nextAssignment.get(sessionId) || 0;
    const next = current + 1;
    this.nextAssignment.set(sessionId, next);
    return next;
  }
  
  /**
   * Check if an item should be processed immediately or buffered
   * Returns the item if it's in sequence, or null if it should be buffered
   */
  processItem<T>(item: SequencedItem<T>): SequencedItem<T> | null {
    const { sessionId, sequence } = item;
    const expected = this.getExpectedSequence(sessionId);
    
    if (sequence === expected) {
      // Item is in sequence, process it
      this.incrementExpected(sessionId);
      return item;
    } else if (sequence > expected) {
      // Item is ahead of expected, buffer it
      this.bufferItem(item);
      return null;
    } else {
      // Item is behind expected (duplicate or very late), skip it
      console.warn(
        `[SequenceManager] Skipping stale item: session=${sessionId}, ` +
        `sequence=${sequence}, expected=${expected}`
      );
      return null;
    }
  }
  
  /**
   * Try to get the next buffered item in sequence
   */
  getNextBufferedItem<T>(sessionId: string): SequencedItem<T> | null {
    const expected = this.getExpectedSequence(sessionId);
    const sessionBuffer = this.buffer.get(sessionId);
    
    if (!sessionBuffer) {
      return null;
    }
    
    const bufferedItem = sessionBuffer.get(expected);
    if (bufferedItem) {
      // Found the next item in sequence
      sessionBuffer.delete(expected);
      this.incrementExpected(sessionId);
      
      // Clean up empty buffer
      if (sessionBuffer.size === 0) {
        this.buffer.delete(sessionId);
      }
      
      return bufferedItem.item as SequencedItem<T>;
    }
    
    return null;
  }
  
  /**
   * Get all available buffered items in sequence
   */
  *getBufferedItemsInSequence<T>(sessionId: string): Generator<SequencedItem<T>> {
    let item = this.getNextBufferedItem<T>(sessionId);
    while (item !== null) {
      yield item;
      item = this.getNextBufferedItem<T>(sessionId);
    }
  }
  
  /**
   * Clean up expired items from buffer
   */
  cleanupExpired(sessionId?: string): number {
    const now = Date.now();
    let cleanedCount = 0;
    
    const sessionsToClean = sessionId 
      ? [sessionId] 
      : Array.from(this.buffer.keys());
    
    for (const sid of sessionsToClean) {
      const sessionBuffer = this.buffer.get(sid);
      if (!sessionBuffer) continue;
      
      const toDelete: number[] = [];
      
      for (const [seq, bufferedItem] of sessionBuffer.entries()) {
        if (now > bufferedItem.expiresAt) {
          toDelete.push(seq);
          console.warn(
            `[SequenceManager] Expired buffered item: session=${sid}, sequence=${seq}`
          );
        }
      }
      
      for (const seq of toDelete) {
        sessionBuffer.delete(seq);
        cleanedCount++;
      }
      
      // Clean up empty buffer
      if (sessionBuffer.size === 0) {
        this.buffer.delete(sid);
      }
    }
    
    return cleanedCount;
  }
  
  /**
   * Reset sequence tracking for a session
   */
  reset(sessionId: string): void {
    this.nextAssignment.delete(sessionId);
    this.nextExpected.delete(sessionId);
    this.buffer.delete(sessionId);
  }
  
  /**
   * Get buffer statistics for monitoring
   */
  getStats(sessionId?: string) {
    if (sessionId) {
      const sessionBuffer = this.buffer.get(sessionId);
      return {
        expectedSequence: this.getExpectedSequence(sessionId),
        bufferedCount: sessionBuffer?.size || 0,
        bufferedSequences: sessionBuffer 
          ? Array.from(sessionBuffer.keys()).sort((a, b) => a - b)
          : [],
      };
    }
    
    // Stats for all sessions
    const allStats = new Map<string, any>();
    for (const [sid, sessionBuffer] of this.buffer.entries()) {
      allStats.set(sid, {
        expectedSequence: this.getExpectedSequence(sid),
        bufferedCount: sessionBuffer.size,
        bufferedSequences: Array.from(sessionBuffer.keys()).sort((a, b) => a - b),
      });
    }
    return allStats;
  }
  
  // Private helper methods
  
  private getExpectedSequence(sessionId: string): number {
    // The expected sequence is the next sequence we want to process
    // It starts at 1 (first sequence number)
    return this.nextExpected.get(sessionId) || 1;
  }
  
  private incrementExpected(sessionId: string): void {
    const current = this.getExpectedSequence(sessionId);
    this.nextExpected.set(sessionId, current + 1);
  }
  
  private bufferItem<T>(item: SequencedItem<T>): void {
    const { sessionId, sequence } = item;
    
    let sessionBuffer = this.buffer.get(sessionId);
    if (!sessionBuffer) {
      sessionBuffer = new Map();
      this.buffer.set(sessionId, sessionBuffer);
    }
    
    // Check buffer size limit
    if (sessionBuffer.size >= this.maxBufferSize) {
      console.warn(
        `[SequenceManager] Buffer size limit reached for session ${sessionId}, ` +
        `dropping oldest item`
      );
      // Remove oldest (lowest sequence number)
      const oldest = Math.min(...sessionBuffer.keys());
      sessionBuffer.delete(oldest);
    }
    
    // Buffer the item with expiration
    sessionBuffer.set(sequence, {
      item,
      expiresAt: Date.now() + this.maxWaitTime,
    });
  }
}
