/**
 * AudioStreamer - Captures microphone audio and streams to WebSocket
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

  constructor(options: AudioStreamerOptions) {
    this.sessionId = options.sessionId;
    this.wsUrl = options.wsUrl;
    this.onStateChange = options.onStateChange;
    this.onAudioLevel = options.onAudioLevel;
    this.onError = options.onError;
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

      // Connect to WebSocket first
      console.log('[AudioStreamer] Connecting to WebSocket:', this.wsUrl);
      await this.connectWebSocket();
      console.log('[AudioStreamer] WebSocket connected');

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
    
    // Clear streaming state
    this.streamingConfirmed = false;
    this.audioChunkBuffer = [];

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

    this.setState('idle');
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
    
    for (const chunk of this.audioChunkBuffer) {
      this.ws.send(chunk);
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
   * LOW-LATENCY OPTIMIZATION:
   * - ScriptProcessorNode requires a minimum buffer size of 4096 samples
   * - We process in 512-sample sub-chunks (~32ms @ 16kHz) for lower latency
   * - Each sub-chunk is sent immediately to reduce capture latency
   */
  private setupPcmCapture(): void {
    if (!this.mediaStream || !this.audioContext) return;

    // Create a source node from the media stream
    const source = this.audioContext.createMediaStreamSource(this.mediaStream);
    
    // Create a script processor node to capture raw audio samples
    // Note: ScriptProcessorNode is deprecated but still widely supported
    // For modern browsers, AudioWorkletNode would be preferred, but requires more setup
    const bufferSize = 4096; // ScriptProcessorNode minimum buffer size
    const processChunkSize = 512; // Process in 512-sample sub-chunks (~32ms @ 16kHz)
    
    this.scriptProcessor = this.audioContext.createScriptProcessor(bufferSize, 1, 1);
    
    this.scriptProcessor.onaudioprocess = (event) => {
      // Get the input audio data (Float32Array, values between -1.0 and 1.0)
      const inputData = event.inputBuffer.getChannelData(0);
      
      // Process in 512-sample sub-chunks for lower latency
      // This reduces capture latency from ~256ms (4096 samples) to ~32ms (512 samples)
      for (let offset = 0; offset < inputData.length; offset += processChunkSize) {
        const endOffset = Math.min(offset + processChunkSize, inputData.length);
        const chunkLength = endOffset - offset;
        
        // Convert Float32 samples to Int16 PCM (pcm_s16le)
        const pcmData = new Int16Array(chunkLength);
        for (let i = 0; i < chunkLength; i++) {
          // Clamp value to [-1, 1] and convert to 16-bit integer
          const sample = Math.max(-1, Math.min(1, inputData[offset + i]));
          pcmData[i] = sample < 0 ? sample * 0x8000 : sample * 0x7FFF;
        }
        
        // Convert to ArrayBuffer for sending
        const pcmBuffer = pcmData.buffer;
        
        // Only send if streaming is confirmed, otherwise buffer
        if (this.streamingConfirmed && this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(pcmBuffer);
        } else {
          // Buffer chunks until streaming is confirmed
          this.audioChunkBuffer.push(pcmBuffer);
        }
      }
    };
    
    // Connect source -> script processor -> gain node (silent) -> destination
    // This keeps the audio graph active without playing audio through speakers
    const gainNode = this.audioContext.createGain();
    gainNode.gain.value = 0; // Silent - prevents feedback/echo
    source.connect(this.scriptProcessor);
    this.scriptProcessor.connect(gainNode);
    gainNode.connect(this.audioContext.destination);
    
    console.log(`[AudioStreamer] PCM capture set up (16-bit, 16kHz, mono, ${processChunkSize}-sample chunks = ~${(processChunkSize / 16000 * 1000).toFixed(0)}ms latency)`);
  }

  getState(): AudioStreamerState {
    return this.state;
  }
}

