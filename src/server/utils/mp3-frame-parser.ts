/**
 * MP3 Frame Parser Utility
 * 
 * Detects MP3 frame boundaries to ensure we only emit complete frames.
 * This is critical for iOS Safari's AudioContext.decodeAudioData() which
 * requires complete, valid MP3 frames.
 * 
 * MP3 Frame Structure:
 * - Frame Header: 4 bytes (11 bits sync + metadata)
 * - Frame Size: Varies by bitrate/sample rate (typically ~417 bytes for 128kbps @ 44.1kHz)
 */

export class Mp3FrameParser {
  private buffer: Buffer = Buffer.alloc(0);

  /**
   * Add data to the parser buffer
   */
  addData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
  }

  /**
   * Extract all complete MP3 frames from the buffer
   * Returns array of complete frames, keeps incomplete data for next call
   */
  extractCompleteFrames(): Buffer[] {
    const frames: Buffer[] = [];
    let offset = 0;

    while (offset < this.buffer.length) {
      // Find next MP3 frame header
      const frameStart = this.findFrameSync(offset);
      if (frameStart === -1) {
        // No sync found, keep remaining data
        break;
      }

      // Need at least 4 bytes for header
      if (frameStart + 4 > this.buffer.length) {
        offset = frameStart;
        break;
      }

      // Parse frame header to get frame size
      const frameSize = this.getFrameSize(frameStart);
      if (frameSize === -1) {
        // Invalid header, skip this byte and continue
        offset = frameStart + 1;
        continue;
      }

      // Check if we have the complete frame
      if (frameStart + frameSize > this.buffer.length) {
        // Incomplete frame, keep it for next iteration
        offset = frameStart;
        break;
      }

      // Extract complete frame
      const frame = this.buffer.subarray(frameStart, frameStart + frameSize);
      frames.push(frame);
      offset = frameStart + frameSize;
    }

    // Keep remaining incomplete data
    this.buffer = this.buffer.subarray(offset);

    return frames;
  }

  /**
   * Get any remaining data (call this at end of stream)
   */
  flush(): Buffer | null {
    if (this.buffer.length > 0) {
      const remaining = this.buffer;
      this.buffer = Buffer.alloc(0);
      return remaining;
    }
    return null;
  }

  /**
   * Find MP3 frame sync (11 consecutive 1 bits: 0xFFE or 0xFFF)
   * Returns offset of sync, or -1 if not found
   */
  private findFrameSync(startOffset: number): number {
    for (let i = startOffset; i < this.buffer.length - 1; i++) {
      // MP3 sync: first 11 bits are all 1s (0xFF followed by 0xE0 or higher)
      if (this.buffer[i] === 0xFF && (this.buffer[i + 1] & 0xE0) === 0xE0) {
        return i;
      }
    }
    return -1;
  }

  /**
   * Calculate MP3 frame size from header
   * Returns frame size in bytes, or -1 if invalid
   */
  private getFrameSize(offset: number): number {
    if (offset + 4 > this.buffer.length) {
      return -1;
    }

    const header = this.buffer.readUInt32BE(offset);

    // Extract fields from header
    const version = (header >> 19) & 0x3;      // MPEG version (00=2.5, 01=reserved, 10=2, 11=1)
    const layer = (header >> 17) & 0x3;         // Layer (01=III, 10=II, 11=I)
    const bitrateIndex = (header >> 12) & 0xF;  // Bitrate index
    const sampleRateIndex = (header >> 10) & 0x3; // Sample rate index
    const padding = (header >> 9) & 0x1;        // Padding bit

    // Validate header
    if (version === 1 || layer === 0 || bitrateIndex === 0xF || sampleRateIndex === 3) {
      return -1; // Invalid header
    }

    // Bitrate table (kbps) for MPEG-1 Layer III
    const bitrates = [
      [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], // MPEG-1 Layer III
      [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],     // MPEG-2 Layer III
    ];

    // Sample rate table (Hz)
    const sampleRates = [
      [44100, 48000, 32000], // MPEG-1
      [22050, 24000, 16000], // MPEG-2
      [11025, 12000, 8000],  // MPEG-2.5
    ];

    // Determine MPEG version index
    let versionIndex = 0;
    if (version === 3) versionIndex = 0;      // MPEG-1
    else if (version === 2) versionIndex = 1; // MPEG-2
    else if (version === 0) versionIndex = 2; // MPEG-2.5
    else return -1;

    // Get bitrate and sample rate
    const bitrateRow = (versionIndex === 0) ? 0 : 1;
    const bitrate = bitrates[bitrateRow][bitrateIndex];
    const sampleRate = sampleRates[versionIndex][sampleRateIndex];

    if (!bitrate || !sampleRate) {
      return -1;
    }

    // Calculate frame size
    // For Layer III: FrameSize = 144 * BitRate / SampleRate + Padding
    const frameSize = Math.floor((144 * bitrate * 1000) / sampleRate) + padding;

    return frameSize;
  }

  /**
   * Check if buffer has data
   */
  hasData(): boolean {
    return this.buffer.length > 0;
  }

  /**
   * Get current buffer size
   */
  getBufferSize(): number {
    return this.buffer.length;
  }
}

