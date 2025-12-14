/**
 * Chunk Size Transform Utility
 * 
 * Accumulates audio data and emits chunks of a specified minimum size.
 * Used for PCM streaming to ensure consistent chunk sizes for optimal
 * network transmission and client playback.
 * 
 * Based on the simul-translator pattern for low-latency audio streaming.
 */

import { Transform, TransformCallback } from 'stream';

/**
 * Transform stream that buffers incoming data and emits chunks
 * of a specified minimum size.
 * 
 * This is critical for low-latency streaming:
 * - Too small chunks = high overhead, more network round trips
 * - Too large chunks = higher latency, slower Time-to-First-Byte
 * - 8KB is optimal balance for most network conditions
 */
export class ChunkSizeTransform extends Transform {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly chunkSize: number;

  /**
   * Create a new ChunkSizeTransform
   * @param chunkSize Minimum chunk size in bytes (default: 8192 = 8KB)
   */
  constructor(chunkSize: number = 8192) {
    super();
    this.chunkSize = chunkSize;
  }

  /**
   * Transform incoming data - accumulate until we reach chunk size
   */
  _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    // Accumulate data
    this.buffer = Buffer.concat([this.buffer, chunk]);

    // Emit chunks when we have enough data
    while (this.buffer.length >= this.chunkSize) {
      const chunkToEmit = this.buffer.subarray(0, this.chunkSize);
      this.buffer = this.buffer.subarray(this.chunkSize);
      this.push(chunkToEmit);
    }

    callback();
  }

  /**
   * Flush any remaining data when the stream ends
   */
  _flush(callback: TransformCallback): void {
    // Push any remaining buffered data (may be < chunkSize)
    if (this.buffer.length > 0) {
      this.push(this.buffer);
      this.buffer = Buffer.alloc(0);
    }
    callback();
  }

  /**
   * Get the current buffer size (for debugging)
   */
  getBufferSize(): number {
    return this.buffer.length;
  }

  /**
   * Reset the buffer (useful when reusing the transform)
   */
  reset(): void {
    this.buffer = Buffer.alloc(0);
  }
}

/**
 * Default chunk size for TTS streaming (8KB)
 * 
 * Rationale:
 * - 8KB is ~0.25 seconds of 16kHz 16-bit PCM audio
 * - Small enough for low latency (~10-20ms network transfer)
 * - Large enough to avoid excessive overhead
 * - Works well across different network conditions
 */
export const DEFAULT_TTS_CHUNK_SIZE = 8 * 1024; // 8KB





