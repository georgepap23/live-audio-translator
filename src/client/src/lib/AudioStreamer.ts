/**
 * AudioStreamer - Captures microphone audio and streams to WebSocket
 * 
 * OPTIMIZED for low latency (Phase 1):
 * - Reduced buffer size from 4096 to 1024 samples (~64ms chunks)
 * - Buffer accumulation pattern (simul-translator style)
 * - Configurable options for fine-tuning
 * - Optional base64 encoding for compatibility
 * - Pre-connection capability
 * 
 * Uses Web Audio API to:
 * - Capture audio from getUserMedia
 * - Process and analyze audio levels
 * - Stream audio chunks to the backend via WebSocket
 */

export type AudioStreamerState = 'idle' | 'connecting' | 'connected' | 'streaming' | 'error';

export interface AudioStreamerOptions {
  sessionId: string;
  wsUrl: string;
  onStateChange?: (state: AudioStreamerState) => void;
  onAudioLevel?: (level: number) => void;
  onError?: (error: string) => void;
  
  // NEW: Audio configuration options for latency optimization
  /**
   * Buffer size for ScriptProcessorNode (samples per callback)
   * - 1024: ~64ms latency (default, recommended for low latency)
   * - 2048: ~128ms latency (balanced)
   * - 4096: ~256ms latency (previous default, lower CPU but higher latency)
   */
  bufferSize?: number;
  
  /**
   * Use base64 encoding for audio chunks (JSON transport)
   * - false: Binary WebSocket frames (default, more efficient)
   * - true: Base64 in JSON (compatible with older browsers, ~33% larger)
   */
  useBase64?: boolean;
  
  /**
   * Pre-establish WebSocket connection before audio capture starts
   * - true: Connect WebSocket on AudioStreamer creation (default, lower latency)
   * - false: Connect WebSocket only when start() is called
   */
  preConnect?: boolean;
  
  /**
   * Target chunk size for accumulated buffer (samples)
   * - undefined: Send immediately when bufferSize is reached (default, lowest latency)
   * - number: Accumulate to this size before sending (~8KB = 4096 samples in simul-translator)
   */
  targetChunkSize?: number;
}

export class AudioStreamer {
  private sessionId: string;
  private wsUrl: string;
  private ws: WebSocket | null = null;
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private scriptProcessor: ScriptProcessorNode | null = null; // For capturing raw PCM audio
  private state: AudioStreamerState = 'idle';
  private levelCheckInterval: number | null = null;
  private streamingConfirmed: boolean = false; // Track if server confirmed streaming started
  private audioChunkBuffer: ArrayBuffer[] = []; // Buffer chunks until streaming is confirmed

  private onStateChange?: (state: AudioStreamerState) => void;
  private onAudioLevel?: (level: number) => void;
  private onError?: (error: string) => void;
  
  // NEW: Configuration options for latency optimization
  private readonly bufferSize: number; // Default: 1024 samples (~64ms at 16kHz)
  private readonly useBase64: boolean; // Default: false (binary is faster)
  private readonly targetChunkSize?: number; // Optional accumulation target
  
  // NEW: Buffer accumulation pattern (input_audio_buffer.append style)
  private audioBuffer: Int16Array = new Int16Array(0); // Accumulated PCM samples
  private isPreConnecting: boolean = false; // Track if pre-connection is in progress

  constructor(options: AudioStreamerOptions) {
    this.sessionId = options.sessionId;
    this.wsUrl = options.wsUrl;
    this.onStateChange = options.onStateChange;
    this.onAudioLevel = options.onAudioLevel;
    this.onError = options.onError;
    
    // NEW: Initialize configuration with defaults
    // Default buffer size: 1024 samples = ~64ms at 16kHz (was 4096 = ~256ms)
    this.bufferSize = options.bufferSize ?? 1024;
    this.useBase64 = options.useBase64 ?? false;
    this.targetChunkSize = options.targetChunkSize; // undefined = send immediately
    
    console.log(`[AudioStreamer] Initialized with config:`, {
      bufferSize: this.bufferSize,
      latencyMs: (this.bufferSize / 16000) * 1000,
      useBase64: this.useBase64,
      targetChunkSize: this.targetChunkSize,
      preConnect: options.preConnect !== false,
    });
    
    // NEW: Pre-connect WebSocket if enabled (default: true)
    if (options.preConnect !== false) {
      this.preConnectWebSocket();
    }
  }
  
  /**
   * Pre-establish WebSocket connection (reduces start latency)
   */
  private preConnectWebSocket(): void {
    if (this.isPreConnecting || this.ws) return;
    
    console.log('[AudioStreamer] Pre-connecting WebSocket...');
    this.isPreConnecting = true;
    
    this.connectWebSocket()
      .then(() => {
        console.log('[AudioStreamer] Pre-connection successful');
        this.isPreConnecting = false;
      })
      .catch(err => {
        console.warn('[AudioStreamer] Pre-connection failed, will retry on start:', err);
        this.isPreConnecting = false;
        this.ws = null; // Clear failed connection
      });
  }

  private setState(state: AudioStreamerState) {
    this.state = state;
    this.onStateChange?.(state);
  }

  private handleError(error: string) {
    console.error('[AudioStreamer]', error);
    this.setState('error');
    this.onError?.(error);
  }

  /**
   * Connect to WebSocket and start streaming audio
   */
  async start(): Promise<void> {
    try {
      console.log('[AudioStreamer] Starting...');
      this.setState('connecting');

      // Connect to WebSocket (if not already connected via pre-connect)
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        console.log('[AudioStreamer] Connecting to WebSocket:', this.wsUrl);
        await this.connectWebSocket();
        console.log('[AudioStreamer] WebSocket connected');
      } else {
        console.log('[AudioStreamer] Using pre-established WebSocket connection');
      }

      // Get microphone access
      console.log('[AudioStreamer] Requesting microphone access...');
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          sampleRate: 16000,
          channelCount: 1,
        },
      });
      console.log('[AudioStreamer] Microphone access granted');

      // Set up audio analysis for level meter
      this.setupAudioAnalysis();

      // Set up PCM audio capture (starts capturing, but buffers chunks)
      this.setupPcmCapture();

      // Tell server to start streaming with pcm_s16le format
      console.log('[AudioStreamer] Sending start_streaming message to server');
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        throw new Error('WebSocket is not open. State: ' + (this.ws?.readyState ?? 'null'));
      }
      
      this.sendMessage({ 
        type: 'start_streaming', 
        sessionId: this.sessionId,
        audioFormat: 'pcm_s16le' // Soniox real-time API requires raw PCM
      });
      
      // Set state optimistically - will be confirmed when server responds
      // If server rejects, we'll get an error message
      this.setState('streaming');
      
      // Set a timeout to detect if server never responds
      setTimeout(() => {
        if (!this.streamingConfirmed && this.state === 'streaming') {
          console.warn('[AudioStreamer] Server has not confirmed streaming after 5 seconds');
        }
      }, 5000);
      
    } catch (error) {
      console.error('[AudioStreamer] Error in start():', error);
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.handleError(message);
      throw error;
    }
  }

  /**
   * Stop streaming and release resources
   */
  stop(): void {
    // NEW: Flush any remaining buffered audio before stopping
    if (this.audioBuffer.length > 0 && this.streamingConfirmed && this.ws?.readyState === WebSocket.OPEN) {
      console.log(`[AudioStreamer] Flushing ${this.audioBuffer.length} remaining samples`);
      this.sendAudioChunk(this.audioBuffer);
    }
    
    // FIRST: Tell server to stop (before clearing local state)
    // This must happen before setting streamingConfirmed = false
    const wasStreaming = this.streamingConfirmed;
    if (wasStreaming && this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        console.log('[AudioStreamer] Sending stop_streaming message');
        this.sendMessage({ type: 'stop_streaming', sessionId: this.sessionId });
      } catch (error) {
        console.warn('[AudioStreamer] Failed to send stop_streaming message:', error);
      }
    }

    // Stop level checking
    if (this.levelCheckInterval) {
      clearInterval(this.levelCheckInterval);
      this.levelCheckInterval = null;
    }

    // Disconnect script processor (stops sending audio)
    if (this.scriptProcessor) {
      this.scriptProcessor.disconnect();
      this.scriptProcessor = null;
    }
    
    // Clear streaming state and buffers
    this.streamingConfirmed = false;
    this.audioChunkBuffer = [];
    this.audioBuffer = new Int16Array(0); // NEW: Clear accumulation buffer

    // Stop all tracks
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(track => track.stop());
      this.mediaStream = null;
    }

    // Close audio context
    if (this.audioContext) {
      this.audioContext.close();
      this.audioContext = null;
    }
    this.analyser = null;

    this.setState('connected');
    this.onAudioLevel?.(0);
  }

  /**
   * Disconnect WebSocket
   */
  disconnect(): void {
    this.stop();
    
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }

    this.setState('idle');
  }

  private async connectWebSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        this.ws = new WebSocket(this.wsUrl);

        this.ws.onopen = () => {
          console.log('[AudioStreamer] WebSocket connected');
          this.setState('connected');
          resolve();
        };

        this.ws.onclose = (event) => {
          console.log('[AudioStreamer] WebSocket closed:', event.code);
          if (this.state === 'streaming') {
            this.stop();
          }
          this.setState('idle');
        };

        this.ws.onerror = (error) => {
          console.error('[AudioStreamer] WebSocket error:', error);
          reject(new Error('WebSocket connection failed'));
        };

        this.ws.onmessage = (event) => {
          try {
            const message = JSON.parse(event.data);
            this.handleServerMessage(message);
          } catch (e) {
            console.error('[AudioStreamer] Failed to parse message:', e);
          }
        };
      } catch (error) {
        reject(error);
      }
    });
  }

  private handleServerMessage(message: { type: string; [key: string]: unknown }) {
    console.log('[AudioStreamer] Server message:', message.type, message);

    switch (message.type) {
      case 'connected':
        console.log('[AudioStreamer] Session connected:', message.sessionId);
        break;
      case 'streaming_started':
        console.log('[AudioStreamer] Streaming started - server confirmed');
        this.streamingConfirmed = true;
        this.setState('streaming');
        
        // Send any buffered chunks that arrived before confirmation
        this.flushAudioBuffer();
        break;
      case 'streaming_stopped':
        console.log('[AudioStreamer] Streaming stopped');
        this.streamingConfirmed = false;
        break;
      case 'error':
        const errorMsg = message.message as string || 'Unknown server error';
        console.error('[AudioStreamer] Server error:', errorMsg);
        this.handleError(errorMsg);
        break;
    }
  }
  
  /**
   * Flush buffered audio chunks now that streaming is confirmed
   */
  private flushAudioBuffer(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    
    console.log(`[AudioStreamer] Flushing ${this.audioChunkBuffer.length} buffered chunks`);
    
    for (const chunk of this.audioChunkBuffer) {
      // Send buffered chunks directly (they're already in ArrayBuffer format)
      if (this.useBase64) {
        const bytes = new Uint8Array(chunk);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        const base64 = btoa(binary);
        
        this.sendMessage({
          type: 'audio_chunk',
          sessionId: this.sessionId,
          chunk: base64,
        });
      } else {
        this.ws.send(chunk);
      }
    }
    this.audioChunkBuffer = [];
  }

  private sendMessage(message: object): void {
    if (!this.ws) {
      console.error('[AudioStreamer] Cannot send message - WebSocket is null');
      throw new Error('WebSocket is not initialized');
    }
    
    if (this.ws.readyState !== WebSocket.OPEN) {
      console.error('[AudioStreamer] Cannot send message - WebSocket not open. State:', this.ws.readyState);
      throw new Error(`WebSocket is not open. State: ${this.ws.readyState}`);
    }
    
    const messageStr = JSON.stringify(message);
    console.log('[AudioStreamer] Sending message:', messageStr);
    try {
      this.ws.send(messageStr);
      console.log('[AudioStreamer] Message sent successfully');
    } catch (error) {
      console.error('[AudioStreamer] Error sending message:', error);
      throw error;
    }
  }

  private setupAudioAnalysis(): void {
    if (!this.mediaStream) return;

    this.audioContext = new AudioContext({ sampleRate: 16000 });
    const actualSampleRate = this.audioContext.sampleRate;
    console.log(`[AudioStreamer] AudioContext created with sample rate: ${actualSampleRate} Hz (requested: 16000 Hz)`);
    
    // Note: If actualSampleRate !== 16000, we may need resampling
    // For now, Soniox should handle common sample rates (16kHz, 48kHz)
    const source = this.audioContext.createMediaStreamSource(this.mediaStream);
    
    this.analyser = this.audioContext.createAnalyser();
    this.analyser.fftSize = 256;
    source.connect(this.analyser);

    // Start level checking
    const dataArray = new Uint8Array(this.analyser.frequencyBinCount);
    
    this.levelCheckInterval = window.setInterval(() => {
      if (!this.analyser) return;
      
      this.analyser.getByteFrequencyData(dataArray);
      const average = dataArray.reduce((a, b) => a + b, 0) / dataArray.length;
      const level = average / 255;
      this.onAudioLevel?.(level);
    }, 50);
  }

  /**
   * Set up PCM audio capture using Web Audio API
   * Converts Float32 audio samples to 16-bit signed PCM (pcm_s16le)
   * 
   * OPTIMIZED: Uses configurable buffer size (default 1024 samples = ~64ms)
   * with buffer accumulation pattern for flexible chunking strategy
   */
  private setupPcmCapture(): void {
    if (!this.mediaStream || !this.audioContext) return;

    // Create a source node from the media stream
    const source = this.audioContext.createMediaStreamSource(this.mediaStream);
    
    // Create a script processor node to capture raw audio samples
    // Note: ScriptProcessorNode is deprecated but still widely supported
    // For modern browsers, AudioWorkletNode would be preferred, but requires more setup
    // OPTIMIZED: Use configurable buffer size (default: 1024 samples = ~64ms at 16kHz)
    this.scriptProcessor = this.audioContext.createScriptProcessor(this.bufferSize, 1, 1);
    
    const latencyMs = (this.bufferSize / 16000) * 1000;
    console.log(`[AudioStreamer] PCM capture buffer: ${this.bufferSize} samples (~${latencyMs.toFixed(1)}ms latency)`);
    
    this.scriptProcessor.onaudioprocess = (event) => {
      // Get the input audio data (Float32Array, values between -1.0 and 1.0)
      const inputData = event.inputBuffer.getChannelData(0);
      
      // Convert Float32 samples to Int16 PCM (pcm_s16le)
      const pcmData = new Int16Array(inputData.length);
      for (let i = 0; i < inputData.length; i++) {
        // Clamp value to [-1, 1] and convert to 16-bit integer
        const sample = Math.max(-1, Math.min(1, inputData[i]));
        pcmData[i] = sample < 0 ? sample * 0x8000 : sample * 0x7FFF;
      }
      
      // NEW: Buffer accumulation pattern (input_audio_buffer.append style)
      // Append new samples to existing buffer
      const newBuffer = new Int16Array(this.audioBuffer.length + pcmData.length);
      newBuffer.set(this.audioBuffer);
      newBuffer.set(pcmData, this.audioBuffer.length);
      this.audioBuffer = newBuffer;
      
      // Determine when to send based on configuration
      const sendThreshold = this.targetChunkSize ?? this.bufferSize;
      
      // Send chunks when buffer reaches threshold
      while (this.audioBuffer.length >= sendThreshold) {
        const chunkToSend = this.audioBuffer.subarray(0, sendThreshold);
        this.sendAudioChunk(chunkToSend);
        this.audioBuffer = this.audioBuffer.subarray(sendThreshold);
      }
    };
    
    // Connect source -> script processor -> gain node (silent) -> destination
    // This keeps the audio graph active without playing audio through speakers
    const gainNode = this.audioContext.createGain();
    gainNode.gain.value = 0; // Silent - prevents feedback/echo
    source.connect(this.scriptProcessor);
    this.scriptProcessor.connect(gainNode);
    gainNode.connect(this.audioContext.destination);
    
    console.log('[AudioStreamer] PCM capture set up (16-bit, 16kHz, mono)');
  }
  
  /**
   * NEW: Send audio chunk via WebSocket (binary or base64)
   * Handles buffering if streaming not confirmed
   */
  private sendAudioChunk(pcmData: Int16Array): void {
    // Convert to proper ArrayBuffer (not ArrayBufferLike)
    const arrayBuffer = pcmData.buffer.slice(0) as ArrayBuffer;
    
    // Buffer if streaming not confirmed yet
    if (!this.streamingConfirmed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.audioChunkBuffer.push(arrayBuffer);
      return;
    }
    
    if (this.useBase64) {
      // Base64 encoding (for compatibility, ~33% larger than binary)
      const bytes = new Uint8Array(arrayBuffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const base64 = btoa(binary);
      
      this.sendMessage({
        type: 'audio_chunk',
        sessionId: this.sessionId,
        chunk: base64,
      });
    } else {
      // Binary (more efficient, current approach)
      this.ws.send(arrayBuffer);
    }
  }

  getState(): AudioStreamerState {
    return this.state;
  }
}

