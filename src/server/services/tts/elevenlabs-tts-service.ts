/**
 * ElevenLabs TTS Provider Implementation
 * 
 * Uses the official ElevenLabs SDK for natural voice synthesis.
 * 
 * Key features:
 * - Streaming MP3 audio response
 * - Supports 29+ languages with multilingual models
 * - Frame-aligned chunk emission for iOS Safari compatibility
 * - Speaker-specific voice selection
 * 
 * @see https://elevenlabs.io/docs/api-reference/text-to-speech
 */

import { EventEmitter } from 'events';
import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { config } from '../../config.js';
import { Mp3FrameParser } from '../../utils/mp3-frame-parser.js';
import type { TtsProvider, TtsSession, TtsConfig } from './tts-provider.js';

/**
 * ElevenLabs TTS Session implementation
 */
class ElevenLabsTtsSession extends EventEmitter implements TtsSession {
  readonly sessionId: string;
  private readonly ttsConfig: TtsConfig;
  private isActive = true;
  private frameParser: Mp3FrameParser = new Mp3FrameParser();

  constructor(ttsConfig: TtsConfig) {
    super();
    this.sessionId = ttsConfig.sessionId;
    this.ttsConfig = ttsConfig;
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

    try {
      console.log(`[ElevenLabs] Synthesizing text for session ${this.sessionId}: "${text.substring(0, 50)}..."`);
      
      // Reset frame parser for new synthesis
      this.frameParser = new Mp3FrameParser();
      
      const apiKey = config.elevenlabs.apiKey;
      const voiceId = this.ttsConfig.voiceId || config.elevenlabs.defaultVoiceId;
      const modelId = this.ttsConfig.model || config.elevenlabs.model;

      console.log(`[ElevenLabs] Using voice ${voiceId} with model ${modelId}`);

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
        outputFormat: 'mp3_44100_128',
        voiceSettings: {
          stability: this.ttsConfig.stability ?? 0.5,
          similarityBoost: this.ttsConfig.similarityBoost ?? 0.75,
          useSpeakerBoost: true,
        },
      });

      let totalBytes = 0;

      // Process streaming chunks with MP3 frame alignment
      let chunkCount = 0;
      let totalFramesEmitted = 0;
      
      for await (const chunk of audioStream) {
        if (!this.isActive) {
          console.log(`[ElevenLabs] Session ${this.sessionId} no longer active, stopping synthesis`);
          break;
        }

        // Convert chunk to Buffer and add to frame parser
        const audioChunk = Buffer.from(chunk);
        totalBytes += audioChunk.length;
        chunkCount++;
        
        console.log(`[ElevenLabs] Chunk ${chunkCount}: ${audioChunk.length} bytes, buffer now: ${this.frameParser.getBufferSize()} bytes`);
        
        this.frameParser.addData(audioChunk);
        
        // Extract and emit all complete MP3 frames
        const frames = this.frameParser.extractCompleteFrames();
        console.log(`[ElevenLabs] Extracted ${frames.length} complete frames from chunk ${chunkCount}`);
        
        for (const frame of frames) {
          totalFramesEmitted++;
          console.log(`[ElevenLabs] Emitting frame ${totalFramesEmitted} (${frame.length} bytes)`);
          this.emit('audio', frame);
        }
      }

      // Flush any remaining buffered frames
      const remainingData = this.frameParser.flush();
      if (remainingData && remainingData.length > 0) {
        console.log(`[ElevenLabs] Flushing final partial frame (${remainingData.length} bytes)`);
        this.emit('audio', remainingData);
        totalFramesEmitted++;
      }
      
      console.log(`[ElevenLabs] Total: ${chunkCount} SDK chunks → ${totalFramesEmitted} MP3 frames emitted`);

      console.log(`[ElevenLabs] Synthesis complete for session ${this.sessionId} (${totalBytes} bytes)`);
      this.emit('end');
    } catch (error) {
      console.error(`[ElevenLabs] Error synthesizing text for session ${this.sessionId}:`, error);
      this.emit('error', error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  /**
   * Close the TTS session
   */
  async close(): Promise<void> {
    console.log(`[ElevenLabs] Closing TTS session ${this.sessionId}`);
    this.isActive = false;
    this.frameParser = new Mp3FrameParser(); // Reset parser
    this.removeAllListeners();
  }
}

/**
 * ElevenLabs TTS Provider
 */
export class ElevenLabsTtsProvider implements TtsProvider {
  readonly name = 'elevenlabs';

  async createSession(ttsConfig: TtsConfig): Promise<TtsSession> {
    console.log(`[ElevenLabs] Creating TTS session ${ttsConfig.sessionId}`);
    return new ElevenLabsTtsSession(ttsConfig);
  }
}


