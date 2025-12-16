/**
 * Universal TTS Audio Player Library
 * 
 * Provides platform-specific TTS audio playback with a unified interface:
 * - iOS Safari: Web Audio API with frame-aligned chunk decoding
 * - Desktop/Android: MediaSource Extensions (MSE) for streaming
 * 
 * Usage:
 * ```typescript
 * const player = createTtsAudioPlayer({
 *   platform: isIOS ? 'ios' : 'desktop',
 *   onError: (err) => console.error(err),
 *   onPlaybackStart: () => console.log('Started'),
 *   onPlaybackEnd: () => console.log('Ended'),
 * });
 * 
 * await player.initialize();
 * player.addChunk(mp3Bytes); // Feed MP3 frames
 * await player.close(); // Cleanup
 * ```
 */

// ============================================================================
// Types & Interfaces
// ============================================================================

export type AudioPlayerPlatform = 'desktop' | 'ios';
export type TtsAudioFormat = 'pcm' | 'mp3';

export interface TtsAudioPlayerConfig {
  platform: AudioPlayerPlatform;
  /** Audio format - 'pcm' for raw PCM, 'mp3' for MP3 (default) */
  format?: TtsAudioFormat;
  /** PCM sample rate in Hz (default: 16000 for ElevenLabs pcm_16000) */
  sampleRate?: number;
  onError?: (error: Error) => void;
  onPlaybackStart?: () => void;
  onPlaybackEnd?: () => void;
  onUtteranceComplete?: () => void;
}

/**
 * Unified interface for TTS audio playback across all platforms
 */
export interface ITtsAudioPlayer {
  initialize(): Promise<void>;
  addChunk(chunk: Uint8Array): Promise<void>;
  markUtteranceComplete(): void;
  close(): Promise<void>;
  getState(): string;
}

// ============================================================================
// iOS Audio Player (Web Audio API)
// ============================================================================

/**
 * iOS-specific Audio Player using Web Audio API
 * Handles progressive MP3 chunk decoding and seamless playback
 */
class IOSAudioPlayer implements ITtsAudioPlayer {
  private audioContext: AudioContext | null = null;
  private audioQueue: AudioBuffer[] = [];
  private isPlaying = false;
  private currentSource: AudioBufferSourceNode | null = null;
  private nextStartTime: number = 0;

  constructor(private config: TtsAudioPlayerConfig) {}

  /**
   * Initialize AudioContext (requires user interaction on iOS)
   */
  async initialize(): Promise<void> {
    if (this.audioContext) {
      console.warn('[IOSAudioPlayer] Already initialized');
      return;
    }

    try {
      // Use webkitAudioContext for older Safari versions
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      this.audioContext = new AudioContextClass();

      // Resume AudioContext if suspended (iOS requirement)
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
        console.log('[IOSAudioPlayer] AudioContext resumed');
      }

      this.nextStartTime = this.audioContext.currentTime;
      console.log('[IOSAudioPlayer] Initialized, state:', this.audioContext.state);
    } catch (error) {
      console.error('[IOSAudioPlayer] Failed to initialize AudioContext:', error);
      this.config.onError?.(error as Error);
      throw error;
    }
  }

  /**
   * Decode and queue MP3 chunk for playback
   * Expects COMPLETE MP3 frames from the server (frame-aligned)
   */
  async addChunk(chunk: Uint8Array): Promise<void> {
    console.log(`[IOSAudioPlayer] Received chunk: ${chunk.length} bytes`);
    
    if (!this.audioContext) {
      console.error('[IOSAudioPlayer] AudioContext not initialized!');
      return;
    }

    console.log(`[IOSAudioPlayer] AudioContext state: ${this.audioContext.state}`);

    try {
      // Decode MP3 chunk to AudioBuffer
      const arrayBuffer = chunk.buffer.slice(
        chunk.byteOffset,
        chunk.byteOffset + chunk.byteLength
      ) as ArrayBuffer;

      console.log(`[IOSAudioPlayer] Decoding ${arrayBuffer.byteLength} bytes...`);
      const audioBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
      console.log(`[IOSAudioPlayer] ✅ Decoded: ${audioBuffer.duration.toFixed(2)}s`);

      // Queue the decoded buffer
      this.audioQueue.push(audioBuffer);
      console.log(`[IOSAudioPlayer] Queue: ${this.audioQueue.length} buffers, isPlaying: ${this.isPlaying}`);

      // Start playback if not already playing
      if (!this.isPlaying) {
        console.log('[IOSAudioPlayer] Starting playback');
        this.playNext();
      }
    } catch (error) {
      console.error('[IOSAudioPlayer] ❌ Failed to decode audio chunk:', error);
      console.error('[IOSAudioPlayer] Chunk details - length:', chunk.length, 'first bytes:', Array.from(chunk.slice(0, 10)));
      // Don't throw - partial decode failures shouldn't break entire playback
      this.config.onError?.(error as Error);
    }
  }

  /**
   * Mark utterance complete (for iOS, no action needed - chunks decode as they arrive)
   */
  markUtteranceComplete(): void {
    console.log('[IOSAudioPlayer] Utterance complete');
    this.config.onUtteranceComplete?.();
  }

  /**
   * Play next queued AudioBuffer with seamless scheduling
   */
  private playNext(): void {
    if (!this.audioContext || this.audioQueue.length === 0) {
      this.isPlaying = false;
      console.log('[IOSAudioPlayer] Playback ended - queue empty');
      this.config.onPlaybackEnd?.();
      return;
    }

    this.isPlaying = true;
    const audioBuffer = this.audioQueue.shift()!;

    // Create source node
    const source = this.audioContext.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.audioContext.destination);

    // Schedule playback (seamless, no gaps)
    const startTime = Math.max(this.nextStartTime, this.audioContext.currentTime);
    source.start(startTime);
    this.nextStartTime = startTime + audioBuffer.duration;

    console.log(
      `[IOSAudioPlayer] Playing buffer (${audioBuffer.duration.toFixed(2)}s) at ${startTime.toFixed(2)}s, ` +
      `queue: ${this.audioQueue.length} remaining`
    );

    // Notify playback start
    if (this.currentSource === null) {
      this.config.onPlaybackStart?.();
    }

    // When this buffer ends, play the next one
    source.onended = () => {
      this.currentSource = null;
      this.playNext(); // Recursive call to play next in queue
    };

    this.currentSource = source;
  }

  /**
   * Stop playback and clear queue
   */
  private stop(): void {
    if (this.currentSource) {
      try {
        this.currentSource.stop();
      } catch (e) {
        // Ignore if already stopped
      }
      this.currentSource = null;
    }

    this.audioQueue = [];
    this.isPlaying = false;
    this.nextStartTime = this.audioContext?.currentTime || 0;

    console.log('[IOSAudioPlayer] Stopped');
  }

  /**
   * Close AudioContext and cleanup resources
   */
  async close(): Promise<void> {
    console.log('[IOSAudioPlayer] Closing...');
    this.stop();

    if (this.audioContext) {
      await this.audioContext.close();
      this.audioContext = null;
      console.log('[IOSAudioPlayer] Closed');
    }
  }

  /**
   * Get AudioContext state
   */
  getState(): string {
    return this.audioContext?.state || 'closed';
  }
}

// ============================================================================
// Desktop Audio Player (MediaSource Extensions)
// ============================================================================

/**
 * Desktop/Android Audio Player using MediaSource Extensions (MSE)
 * Provides low-latency streaming playback with progressive chunk appending
 */
class DesktopAudioPlayer implements ITtsAudioPlayer {
  private mediaSource: MediaSource | null = null;
  private sourceBuffer: SourceBuffer | null = null;
  private audioElement: HTMLAudioElement | null = null;
  private pendingChunks: Uint8Array[] = [];
  private isSourceBufferUpdating = false;
  private mediaSourceUrl: string | null = null;

  constructor(private config: TtsAudioPlayerConfig) {}

  /**
   * Initialize MediaSource and Audio element
   */
  async initialize(): Promise<void> {
    if (this.mediaSource && this.mediaSource.readyState !== 'closed') {
      console.log('[DesktopAudioPlayer] Already initialized');
      return;
    }

    try {
      console.log('[DesktopAudioPlayer] Initializing MediaSource...');

      // Clean up old URL if exists
      if (this.mediaSourceUrl) {
        try {
          URL.revokeObjectURL(this.mediaSourceUrl);
        } catch (e) {
          console.warn('[DesktopAudioPlayer] Error revoking old URL:', e);
        }
        this.mediaSourceUrl = null;
      }

      // Create new MediaSource
      const mediaSource = new MediaSource();
      this.mediaSource = mediaSource;

      // Create object URL and attach to audio element
      const url = URL.createObjectURL(mediaSource);
      this.mediaSourceUrl = url;

      // Create or get audio element
      if (!this.audioElement) {
        const audio = new Audio();
        audio.autoplay = true;
        audio.volume = 1.0;
        audio.preload = 'auto';
        // @ts-ignore
        audio.playsInline = true;
        
        // Helpful diagnostics for "no sound" issues
        audio.addEventListener('error', () => {
          // `audio.error` is a MediaError or null
          console.error('[DesktopAudioPlayer] Audio element error:', audio.error);
          this.config.onError?.(new Error(`Audio element error: ${audio.error?.code ?? 'unknown'}`));
        });
        audio.addEventListener('stalled', () => console.warn('[DesktopAudioPlayer] Audio element stalled'));
        audio.addEventListener('waiting', () => console.warn('[DesktopAudioPlayer] Audio element waiting (buffering)'));
        audio.addEventListener('playing', () => console.log('[DesktopAudioPlayer] Audio element playing'));
        audio.addEventListener('pause', () => console.log('[DesktopAudioPlayer] Audio element paused'));

        this.audioElement = audio;
        console.log('[DesktopAudioPlayer] Created Audio element');
      }

      this.audioElement.src = url;

      // Set up MediaSource event handlers
      return new Promise<void>((resolve, reject) => {
        mediaSource.addEventListener('sourceopen', () => {
          console.log('[DesktopAudioPlayer] MediaSource opened, creating SourceBuffer');

          try {
            // Create SourceBuffer for MP3 audio
            const sourceBuffer = mediaSource.addSourceBuffer('audio/mpeg');
            this.sourceBuffer = sourceBuffer;

            // Handle SourceBuffer update events
            sourceBuffer.addEventListener('updateend', () => {
              this.isSourceBufferUpdating = false;

              // Process pending chunks
              if (this.pendingChunks.length > 0) {
                const nextChunk = this.pendingChunks.shift();
                if (nextChunk && sourceBuffer && !sourceBuffer.updating) {
                  this.isSourceBufferUpdating = true;
                  sourceBuffer.appendBuffer(nextChunk.buffer as ArrayBuffer);
                }
              }
            });

            sourceBuffer.addEventListener('error', (e) => {
              console.error('[DesktopAudioPlayer] SourceBuffer error:', e);
              this.config.onError?.(new Error('SourceBuffer error'));
            });

            console.log('[DesktopAudioPlayer] SourceBuffer created successfully');
            resolve();
          } catch (error) {
            console.error('[DesktopAudioPlayer] Error creating SourceBuffer:', error);
            this.config.onError?.(error as Error);
            reject(error);
          }
        });

        mediaSource.addEventListener('sourceended', () => {
          console.log('[DesktopAudioPlayer] MediaSource ended');
          this.config.onPlaybackEnd?.();
        });

        mediaSource.addEventListener('sourceclose', () => {
          console.log('[DesktopAudioPlayer] MediaSource closed');
        });

        // Timeout after 5 seconds if sourceopen never fires
        setTimeout(() => {
          if (this.sourceBuffer === null) {
            const error = new Error('MediaSource initialization timeout');
            console.error('[DesktopAudioPlayer]', error);
            reject(error);
          }
        }, 5000);
      });
    } catch (error) {
      console.error('[DesktopAudioPlayer] Initialization failed:', error);
      // Clean up on error
      if (this.mediaSourceUrl) {
        try {
          URL.revokeObjectURL(this.mediaSourceUrl);
        } catch (e) {
          // Ignore
        }
        this.mediaSourceUrl = null;
      }
      this.mediaSource = null;
      this.sourceBuffer = null;
      this.config.onError?.(error as Error);
      throw error;
    }
  }

  /**
   * Add MP3 chunk to SourceBuffer (progressive streaming)
   */
  async addChunk(chunk: Uint8Array): Promise<void> {
    const sourceBuffer = this.sourceBuffer;
    const mediaSource = this.mediaSource;

    if (!sourceBuffer || !mediaSource || mediaSource.readyState !== 'open') {
      console.warn('[DesktopAudioPlayer] SourceBuffer not ready, queueing chunk');
      this.pendingChunks.push(chunk);
      return;
    }

    // If SourceBuffer is updating, queue the chunk
    if (sourceBuffer.updating || this.isSourceBufferUpdating) {
      this.pendingChunks.push(chunk);
      return;
    }

    try {
      this.isSourceBufferUpdating = true;
      sourceBuffer.appendBuffer(chunk.buffer as ArrayBuffer);
      console.log(`[DesktopAudioPlayer] Appended ${chunk.length} bytes to SourceBuffer`);

      // Start playback on first chunk (if not already playing)
      if (this.audioElement && this.audioElement.paused) {
        console.log('[DesktopAudioPlayer] Starting audio playback...');
        this.audioElement.play()
          .then(() => {
            console.log('[DesktopAudioPlayer] Playback started successfully');
            this.config.onPlaybackStart?.();
          })
          .catch((error) => {
            console.error('[DesktopAudioPlayer] Failed to start playback:', error);
            // Retry play after a short delay (browser might need time to buffer)
            setTimeout(() => {
              this.audioElement?.play().catch(e => {
                console.error('[DesktopAudioPlayer] Playback retry failed:', e);
              });
            }, 100);
          });
      }
    } catch (error) {
      console.error('[DesktopAudioPlayer] Error appending chunk to SourceBuffer:', error);
      this.isSourceBufferUpdating = false;
      this.config.onError?.(error as Error);
      // Retry by queueing
      this.pendingChunks.push(chunk);
    }
  }

  /**
   * Mark utterance complete (MediaSource stays open for next utterance)
   */
  markUtteranceComplete(): void {
    console.log('[DesktopAudioPlayer] Utterance complete, MediaSource remains open');
    
    // Just log completion - MediaSource stays open and ready for next utterance
    // This allows seamless transitions between speakers
    const sourceBuffer = this.sourceBuffer;
    if (sourceBuffer && sourceBuffer.updating) {
      console.log('[DesktopAudioPlayer] SourceBuffer still updating');
    }
    
    this.config.onUtteranceComplete?.();
  }

  /**
   * Close MediaSource and cleanup resources
   */
  async close(): Promise<void> {
    console.log('[DesktopAudioPlayer] Closing...');

    // Stop current audio element
    if (this.audioElement) {
      this.audioElement.pause();
      this.audioElement.src = '';
    }

    // Clean up MediaSource
    if (this.mediaSource) {
      try {
        if (this.mediaSource.readyState === 'open') {
          this.mediaSource.endOfStream();
        }
      } catch (e) {
        console.warn('[DesktopAudioPlayer] Error ending MediaSource:', e);
      }
      this.mediaSource = null;
    }

    // Clean up SourceBuffer
    this.sourceBuffer = null;

    // Revoke object URL
    if (this.mediaSourceUrl) {
      URL.revokeObjectURL(this.mediaSourceUrl);
      this.mediaSourceUrl = null;
    }

    // Clear pending chunks
    this.pendingChunks = [];
    this.isSourceBufferUpdating = false;

    console.log('[DesktopAudioPlayer] Closed');
  }

  /**
   * Get MediaSource state
   */
  getState(): string {
    return this.mediaSource?.readyState || 'closed';
  }
}

// ============================================================================
// PCM Audio Player (Web Audio API - ScriptProcessorNode)
// ============================================================================

/**
 * PCM Audio Player using Web Audio API
 * 
 * Provides zero-decoding-latency playback of raw PCM audio.
 * Similar to simul-translator's demo/js/pcm-player.js implementation.
 * 
 * Benefits:
 * - No decoding step (PCM is raw audio data)
 * - Direct playback via ScriptProcessorNode
 * - ~50-100ms lower latency than MP3 decoding
 * 
 * Expects: 16-bit signed little-endian PCM (pcm_s16le)
 */
class PcmAudioPlayer implements ITtsAudioPlayer {
  private audioContext: AudioContext | null = null;
  private scriptProcessor: ScriptProcessorNode | null = null;
  private bufferQueue: Float32Array = new Float32Array(0);
  private hasStartedPlaying = false;
  private isFirstUtterance = true; // Only pre-buffer for first utterance
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private readonly sampleRate: number;
  
  // Pre-buffer threshold for FIRST utterance only
  // At 48000 Hz, 16000 samples = ~333ms of audio
  // Subsequent utterances play immediately for continuous flow
  private readonly INITIAL_PRE_BUFFER_SAMPLES = 16000;

  constructor(private config: TtsAudioPlayerConfig) {
    // Default to 16000 Hz (ElevenLabs pcm_16000 format)
    this.sampleRate = config.sampleRate || 16000;
  }

  /**
   * Initialize AudioContext and ScriptProcessorNode
   * MUST be called during a user gesture (click, tap) for AudioContext to resume
   */
  async initialize(): Promise<void> {
    if (this.audioContext) {
      console.warn('[PcmAudioPlayer] Already initialized');
      return;
    }

    try {
      // Create AudioContext - let browser choose sample rate for compatibility
      // We'll resample manually if needed
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
      this.audioContext = new AudioContextClass();
      
      console.log(`[PcmAudioPlayer] AudioContext created (state: ${this.audioContext.state}, sampleRate: ${this.audioContext.sampleRate})`);

      // Resume AudioContext - this MUST happen during user gesture
      // Use Promise.race to avoid hanging if resume doesn't complete
      if (this.audioContext.state === 'suspended') {
        console.log('[PcmAudioPlayer] AudioContext suspended, resuming during user gesture...');
        try {
          // Give resume 2 seconds max, then continue anyway
          const resumePromise = this.audioContext.resume();
          const timeoutPromise = new Promise<void>((resolve) => setTimeout(resolve, 2000));
          await Promise.race([resumePromise, timeoutPromise]);
          console.log(`[PcmAudioPlayer] AudioContext state after resume attempt: ${this.audioContext.state}`);
        } catch (e) {
          console.warn('[PcmAudioPlayer] Resume failed, will retry on audio playback:', e);
        }
      }

      // Create ScriptProcessorNode for playback
      // Larger buffer size (8192) reduces callback frequency and improves stability
      // Using 1 input channel helps ensure onaudioprocess fires consistently
      const bufferSize = 8192;
      this.scriptProcessor = this.audioContext.createScriptProcessor(bufferSize, 1, 1);

      // Audio processing callback - pulls from bufferQueue
      // Plays continuously once started - no pausing between utterances
      this.scriptProcessor.onaudioprocess = (event) => {
        const output = event.outputBuffer.getChannelData(0);
        const framesNeeded = output.length;

        // First utterance: wait for initial pre-buffer before starting
        if (this.isFirstUtterance && this.bufferQueue.length < this.INITIAL_PRE_BUFFER_SAMPLES) {
          output.fill(0);
          return;
        }

        // Once we start playing, never go back to buffering (continuous flow)
        if (this.isFirstUtterance && this.bufferQueue.length >= this.INITIAL_PRE_BUFFER_SAMPLES) {
          this.isFirstUtterance = false;
          console.log(`[PcmAudioPlayer] Initial pre-buffer complete, starting continuous playback`);
        }

        // Play whatever we have, fill rest with silence if needed
        if (this.bufferQueue.length === 0) {
          // No data - output silence but DON'T stop playing
          output.fill(0);
          return;
        }

        if (this.bufferQueue.length < framesNeeded) {
          // Partial buffer: copy what we have, fill rest with silence
          output.set(this.bufferQueue, 0);
          output.fill(0, this.bufferQueue.length);
          this.bufferQueue = new Float32Array(0);
        } else {
          // Full buffer: copy data from queue to output
          const chunk = this.bufferQueue.slice(0, framesNeeded);
          output.set(chunk);
          this.bufferQueue = this.bufferQueue.slice(framesNeeded);
        }
        
        // Mark as playing if not already
        if (!this.hasStartedPlaying) {
          this.hasStartedPlaying = true;
          console.log('[PcmAudioPlayer] Playback started');
          this.config.onPlaybackStart?.();
        }
      };

      // Create a silent oscillator to keep the audio graph active
      // This ensures ScriptProcessorNode's onaudioprocess keeps firing
      const silentOscillator = this.audioContext.createOscillator();
      const silentGain = this.audioContext.createGain();
      silentGain.gain.value = 0; // Silent
      silentOscillator.connect(silentGain);
      silentGain.connect(this.scriptProcessor);
      silentOscillator.start();

      // Connect script processor to destination
      this.scriptProcessor.connect(this.audioContext.destination);

      // Periodic interval to check AudioContext state and try to resume if needed
      this.flushTimer = setInterval(() => {
        if (this.audioContext && this.audioContext.state === 'suspended') {
          console.log('[PcmAudioPlayer] AudioContext suspended, attempting resume...');
          this.audioContext.resume().catch(() => {});
        }
      }, 500);

      console.log(`[PcmAudioPlayer] Initialized successfully (context sampleRate: ${this.audioContext.sampleRate} Hz, state: ${this.audioContext.state})`);
    } catch (error) {
      console.error('[PcmAudioPlayer] Failed to initialize:', error);
      this.config.onError?.(error as Error);
      throw error;
    }
  }

  /**
   * Add PCM audio chunk for playback
   * Expects 16-bit signed little-endian PCM (pcm_s16le)
   */
  async addChunk(chunk: Uint8Array): Promise<void> {
    if (!this.audioContext || !this.scriptProcessor) {
      console.error('[PcmAudioPlayer] Not initialized');
      return;
    }

    console.log(`[PcmAudioPlayer] Received chunk: ${chunk.length} bytes`);

    try {
      // Convert Uint8Array to Int16Array (16-bit PCM)
      const int16Array = new Int16Array(
        chunk.buffer,
        chunk.byteOffset,
        chunk.byteLength / 2
      );

      // Convert Int16 to Float32 (Web Audio API uses -1.0 to 1.0)
      let float32Array = new Float32Array(int16Array.length);
      for (let i = 0; i < int16Array.length; i++) {
        // Convert 16-bit signed to float (-1.0 to 1.0)
        float32Array[i] = int16Array[i] / 32768;
      }

      // Resample if AudioContext sample rate differs from TTS sample rate
      const contextSampleRate = this.audioContext.sampleRate;
      if (contextSampleRate !== this.sampleRate) {
        const resampled = this.resample(float32Array, this.sampleRate, contextSampleRate);
        float32Array = new Float32Array(resampled);
      }

      // Append to buffer queue
      const newBuffer = new Float32Array(this.bufferQueue.length + float32Array.length);
      newBuffer.set(this.bufferQueue, 0);
      newBuffer.set(float32Array, this.bufferQueue.length);
      this.bufferQueue = newBuffer;

      const bufferMs = (this.bufferQueue.length / contextSampleRate * 1000).toFixed(0);
      console.log(`[PcmAudioPlayer] Buffer: ${this.bufferQueue.length} samples (~${bufferMs}ms)`);
    } catch (error) {
      console.error('[PcmAudioPlayer] Failed to process chunk:', error);
      this.config.onError?.(error as Error);
    }
  }

  /**
   * Simple linear interpolation resampling
   * Converts audio from source sample rate to target sample rate
   */
  private resample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
    if (fromRate === toRate) return input;
    
    const ratio = fromRate / toRate;
    const outputLength = Math.ceil(input.length / ratio);
    const output = new Float32Array(outputLength);
    
    for (let i = 0; i < outputLength; i++) {
      const srcIndex = i * ratio;
      const srcIndexFloor = Math.floor(srcIndex);
      const srcIndexCeil = Math.min(srcIndexFloor + 1, input.length - 1);
      const fraction = srcIndex - srcIndexFloor;
      
      // Linear interpolation between samples
      output[i] = input[srcIndexFloor] * (1 - fraction) + input[srcIndexCeil] * fraction;
    }
    
    return output;
  }

  /**
   * Mark utterance complete
   * Don't reset any state - keep playing continuously for seamless audio
   */
  markUtteranceComplete(): void {
    console.log(`[PcmAudioPlayer] Utterance complete, buffer: ${this.bufferQueue.length} samples`);
    this.config.onUtteranceComplete?.();
    // Don't reset anything - next utterance's audio will flow in seamlessly
  }

  /**
   * Close AudioContext and cleanup resources
   */
  async close(): Promise<void> {
    console.log('[PcmAudioPlayer] Closing...');

    // Clear flush timer
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }

    // Disconnect script processor
    if (this.scriptProcessor) {
      this.scriptProcessor.disconnect();
      this.scriptProcessor = null;
    }

    // Close AudioContext
    if (this.audioContext) {
      await this.audioContext.close();
      this.audioContext = null;
    }

    // Clear buffer and reset state
    this.bufferQueue = new Float32Array(0);
    this.hasStartedPlaying = false;
    this.isFirstUtterance = true;

    console.log('[PcmAudioPlayer] Closed');
    this.config.onPlaybackEnd?.();
  }

  /**
   * Get AudioContext state
   */
  getState(): string {
    return this.audioContext?.state || 'closed';
  }
}

// ============================================================================
// Factory Function
// ============================================================================

/**
 * Create appropriate audio player for the platform and format
 * 
 * Selection logic:
 * - iOS + MP3: IOSAudioPlayer (Web Audio API with MP3 decoding)
 * - iOS + PCM: PcmAudioPlayer (Web Audio API, no decoding)
 * - Desktop + PCM: PcmAudioPlayer (lowest latency, no decoding)
 * - Desktop + MP3: DesktopAudioPlayer (MediaSource Extensions)
 * 
 * @param config - Player configuration including platform and format
 * @returns Platform and format-specific audio player instance
 */
export function createTtsAudioPlayer(config: TtsAudioPlayerConfig): ITtsAudioPlayer {
  const format = config.format || 'mp3'; // Default to MP3 for backward compatibility
  
  if (format === 'pcm') {
    // PCM works on all platforms with Web Audio API
    console.log('[createTtsAudioPlayer] Creating PcmAudioPlayer');
    return new PcmAudioPlayer(config);
  }
  
  // MP3 format
  if (config.platform === 'ios') {
    console.log('[createTtsAudioPlayer] Creating IOSAudioPlayer (MP3)');
    return new IOSAudioPlayer(config);
  } else {
    console.log('[createTtsAudioPlayer] Creating DesktopAudioPlayer (MP3)');
    return new DesktopAudioPlayer(config);
  }
}

// Export individual players for direct use if needed
export { IOSAudioPlayer, DesktopAudioPlayer, PcmAudioPlayer };
