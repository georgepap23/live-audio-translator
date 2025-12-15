/**
 * Context Window Buffer
 * 
 * Maintains a rolling window of recent token texts for translation context.
 * Used to provide DeepL with previous 20 final ORIGINAL tokens for better translation quality.
 * 
 * Supports multiple buffers via keys (e.g., 'global' for session-wide context, 
 * or speaker IDs for per-speaker context if needed).
 */

/**
 * Context Window Buffer - maintains keyed rolling buffers
 */
export class ContextWindowBuffer {
  private buffers: Map<string, string[]> = new Map();
  private readonly windowSize: number;

  /**
   * Create a new context window buffer
   * @param windowSize - Number of token texts to keep in the rolling window (default: 20)
   */
  constructor(windowSize: number = 20) {
    this.windowSize = windowSize;
  }

  /**
   * Add a single token text to the buffer
   * @param key - Buffer identifier (e.g., 'global', '1', '2')
   * @param tokenText - Text of the token to add
   */
  push(key: string, tokenText: string): void {
    if (!tokenText || !tokenText.trim()) {
      return; // Skip empty texts
    }

    let buffer = this.buffers.get(key);
    if (!buffer) {
      buffer = [];
      this.buffers.set(key, buffer);
    }

    // Add to buffer
    buffer.push(tokenText);

    // Trim to window size (keep most recent N items)
    if (buffer.length > this.windowSize) {
      buffer.shift(); // Remove oldest
    }
  }

  /**
   * Add multiple token texts to the buffer
   * @param key - Buffer identifier (e.g., 'global', '1', '2')
   * @param tokenTexts - Array of token texts to add
   */
  pushMany(key: string, tokenTexts: string[]): void {
    for (const text of tokenTexts) {
      this.push(key, text);
    }
  }

  /**
   * Get the last N token texts from a buffer
   * @param key - Buffer identifier (e.g., 'global', '1', '2')
   * @param count - Number of recent texts to retrieve (default: all in window)
   * @returns Array of recent token texts (oldest first)
   */
  getLast(key: string, count?: number): string[] {
    const buffer = this.buffers.get(key);
    if (!buffer || buffer.length === 0) {
      return [];
    }

    if (count === undefined || count >= buffer.length) {
      return [...buffer]; // Return copy of entire buffer
    }

    // Return last N items
    return buffer.slice(-count);
  }

  /**
   * Get the last N token texts as a single joined string
   * @param key - Buffer identifier (e.g., 'global', '1', '2')
   * @param count - Number of recent texts to retrieve
   * @param separator - Separator to use when joining (default: ' ')
   * @returns Joined string of recent token texts
   */
  getLastAsString(key: string, count?: number, separator: string = ' '): string {
    const texts = this.getLast(key, count);
    return texts.join(separator);
  }

  /**
   * Clear a specific buffer
   * @param key - Buffer identifier (e.g., 'global', '1', '2')
   */
  clear(key: string): void {
    this.buffers.delete(key);
  }

  /**
   * Clear all buffers
   */
  clearAll(): void {
    this.buffers.clear();
  }

  /**
   * Get the current size of a buffer
   * @param key - Buffer identifier (e.g., 'global', '1', '2')
   * @returns Number of items in the buffer
   */
  size(key: string): number {
    const buffer = this.buffers.get(key);
    return buffer ? buffer.length : 0;
  }

  /**
   * Check if a buffer has any context
   * @param key - Buffer identifier (e.g., 'global', '1', '2')
   * @returns True if buffer has at least one item
   */
  has(key: string): boolean {
    return this.size(key) > 0;
  }
}

