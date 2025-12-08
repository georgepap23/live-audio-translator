/**
 * ElevenLabs TTS Provider Implementation
 * 
 * Uses the official ElevenLabs SDK for natural voice synthesis.
 * 
 * Key features:
 * - Streaming audio response (PCM or MP3)
 * - PCM output for desktop/Android (zero decoding latency)
 * - Frame-aligned MP3 chunks for iOS Safari compatibility
 * - 8KB chunking for optimal streaming
 * - Speed control for faster/slower speech
 * - Performance monitoring with console.time
 * 
 * @see https://elevenlabs.io/docs/api-reference/text-to-speech
 */

import { EventEmitter } from 'events';
import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { config } from '../../config.js';
import { Mp3FrameParser } from '../../utils/mp3-frame-parser.js';
import { DEFAULT_TTS_CHUNK_SIZE } from '../../utils/chunk-size-transform.js';
import type { TtsProvider, TtsSession, TtsConfig, TtsOutputFormat } from './tts-provider.js';

// ElevenLabs SDK output format type (from SDK types)
type ElevenLabsOutputFormat = 
  | 'mp3_44100_128'
  | 'mp3_22050_32'
  | 'pcm_16000'
  | 'pcm_22050'
  | 'pcm_24000'
  | 'pcm_44100';

/**
 * Map TtsOutputFormat to ElevenLabs output format
 */
function mapOutputFormat(format: TtsOutputFormat): ElevenLabsOutputFormat {
  switch (format) {
    case 'pcm_16000':
      return 'pcm_16000';
    case 'mp3_22050_32':
      return 'mp3_22050_32';
    case 'mp3_44100_128':
    default:
      return 'mp3_44100_128';
  }
}

/**
 * Check if output format is PCM
 */
function isPcmFormat(format: TtsOutputFormat): boolean {
  return format.startsWith('pcm_');
}

/**
 * ElevenLabs TTS Session implementation
 */
class ElevenLabsTtsSession extends EventEmitter implements TtsSession {
  readonly sessionId: string;
  private readonly ttsConfig: TtsConfig;
  private isActive = true;
  private frameParser: Mp3FrameParser = new Mp3FrameParser();
  private pcmChunkBuffer: Buffer = Buffer.alloc(0);

  constructor(ttsConfig: TtsConfig) {
    super();
    this.sessionId = ttsConfig.sessionId;
    this.ttsConfig = ttsConfig;
  }

  /**
   * Get the output format for this session
   */
  getOutputFormat(): TtsOutputFormat {
    return this.ttsConfig.outputFormat || 'mp3_44100_128';
  }

  /**
   * Synthesize text to speech using ElevenLabs SDK
   */
  async synthesize(text: string): Promise<void> {
    if (!this.isActive) {
      throw new Error(`TTS session ${this.sessionId} is not active`);
    }

    if (!text || text.trim().length === 0) {
      console.warn(`[ElevenLabs] Empty text for session ${this.sessionId}, skipping synthesis`);
      return;
    }

    // Generate unique response ID for timing
    const responseId = `${this.sessionId}-${Date.now()}`;
    
    try {
      console.log(`[ElevenLabs] Synthesizing text for session ${this.sessionId}: "${text.substring(0, 50)}..."`);
      
      // Start performance timers
      console.time(`TTS_Full_${responseId}`);
      console.time(`TTS_Start_${responseId}`);
      
      const apiKey = config.elevenlabs.apiKey;
      const voiceId = this.ttsConfig.voiceId || config.elevenlabs.defaultVoiceId;
      const modelId = this.ttsConfig.model || config.elevenlabs.model;
      const outputFormat = this.getOutputFormat();
      const speed = this.ttsConfig.speed ?? 1.0;
      const isPcm = isPcmFormat(outputFormat);

      console.log(`[ElevenLabs] Using voice ${voiceId}, model ${modelId}, format ${outputFormat}, speed ${speed}`);

      // Reset buffers for new synthesis
      if (isPcm) {
        this.pcmChunkBuffer = Buffer.alloc(0);
      } else {
        this.frameParser = new Mp3FrameParser();
      }

      // Initialize ElevenLabs client
      const elevenlabs = new ElevenLabsClient({
        apiKey: apiKey,
      });

      // Emit start event
      this.emit('start');

      // Stream audio using SDK
      const audioStream = await elevenlabs.textToSpeech.stream(voiceId, {
        text,
        modelId: modelId,
        outputFormat: mapOutputFormat(outputFormat),
        voiceSettings: {
          stability: this.ttsConfig.stability ?? 0.5,
          similarityBoost: this.ttsConfig.similarityBoost ?? 0.75,
          useSpeakerBoost: true,
          speed: speed, // ElevenLabs speed parameter
        },
      });

      let totalBytes = 0;
      let chunkCount = 0;
      let totalChunksEmitted = 0;
      let isFirstChunk = true;

      // Process streaming chunks
      for await (const chunk of audioStream) {
        if (!this.isActive) {
          console.log(`[ElevenLabs] Session ${this.sessionId} no longer active, stopping synthesis`);
          break;
        }

        const audioChunk = Buffer.from(chunk);
        totalBytes += audioChunk.length;
        chunkCount++;

        if (isPcm) {
          // PCM: Use 8KB chunking for consistent network delivery
          const emittedChunks = this.processPcmChunk(audioChunk);
          
          for (const emittedChunk of emittedChunks) {
            if (isFirstChunk) {
              console.timeEnd(`TTS_Start_${responseId}`);
              isFirstChunk = false;
            }
            totalChunksEmitted++;
            this.emit('audio', emittedChunk);
          }
        } else {
          // MP3: Use frame parser for iOS compatibility
          this.frameParser.addData(audioChunk);
          const frames = this.frameParser.extractCompleteFrames();
          
          for (const frame of frames) {
            if (isFirstChunk) {
              console.timeEnd(`TTS_Start_${responseId}`);
              isFirstChunk = false;
            }
            totalChunksEmitted++;
            this.emit('audio', frame);
          }
        }
      }

      // Flush remaining data
      if (isPcm) {
        // Flush PCM buffer
        if (this.pcmChunkBuffer.length > 0) {
          if (isFirstChunk) {
            console.timeEnd(`TTS_Start_${responseId}`);
          }
          this.emit('audio', this.pcmChunkBuffer);
          totalChunksEmitted++;
          this.pcmChunkBuffer = Buffer.alloc(0);
        }
      } else {
        // Flush MP3 frame parser
        const remainingData = this.frameParser.flush();
        if (remainingData && remainingData.length > 0) {
          if (isFirstChunk) {
            console.timeEnd(`TTS_Start_${responseId}`);
          }
          this.emit('audio', remainingData);
          totalChunksEmitted++;
        }
      }

      console.timeEnd(`TTS_Full_${responseId}`);
      console.log(`[ElevenLabs] Total: ${chunkCount} SDK chunks → ${totalChunksEmitted} ${isPcm ? 'PCM' : 'MP3'} chunks emitted (${totalBytes} bytes)`);
      
      this.emit('end');
    } catch (error) {
      console.error(`[ElevenLabs] Error synthesizing text for session ${this.sessionId}:`, error);
      this.emit('error', error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  /**
   * Process PCM chunk with 8KB chunking
   * Returns array of chunks to emit (may be 0, 1, or more)
   */
  private processPcmChunk(chunk: Buffer): Buffer[] {
    const chunks: Buffer[] = [];
    
    // Accumulate data
    this.pcmChunkBuffer = Buffer.concat([this.pcmChunkBuffer, chunk]);

    // Emit chunks when we have enough data (8KB)
    while (this.pcmChunkBuffer.length >= DEFAULT_TTS_CHUNK_SIZE) {
      const chunkToEmit = this.pcmChunkBuffer.subarray(0, DEFAULT_TTS_CHUNK_SIZE);
      this.pcmChunkBuffer = this.pcmChunkBuffer.subarray(DEFAULT_TTS_CHUNK_SIZE);
      chunks.push(chunkToEmit);
    }

    return chunks;
  }

  /**
   * Close the TTS session
   */
  async close(): Promise<void> {
    console.log(`[ElevenLabs] Closing TTS session ${this.sessionId}`);
    this.isActive = false;
    this.frameParser = new Mp3FrameParser();
    this.pcmChunkBuffer = Buffer.alloc(0);
    this.removeAllListeners();
  }
}

/**
 * ElevenLabs TTS Provider
 */
export class ElevenLabsTtsProvider implements TtsProvider {
  readonly name = 'elevenlabs';

  async createSession(ttsConfig: TtsConfig): Promise<TtsSession> {
    const format = ttsConfig.outputFormat || 'mp3_44100_128';
    const speed = ttsConfig.speed ?? 1.0;
    console.log(`[ElevenLabs] Creating TTS session ${ttsConfig.sessionId} (format: ${format}, speed: ${speed})`);
    return new ElevenLabsTtsSession(ttsConfig);
  }
}
