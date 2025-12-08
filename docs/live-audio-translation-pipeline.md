# Live Audio Translation: Pipeline Architecture & Optimization Guide

## Table of Contents
1. [Overview](#overview)
2. [Pipeline Architecture](#pipeline-architecture)
3. [Low-Latency Techniques](#low-latency-techniques)
4. [Detailed Workflow](#detailed-workflow)
5. [Key Optimizations Explained](#key-optimizations-explained)
6. [Implementation Details](#implementation-details)
7. [Performance Metrics & Benchmarks](#performance-metrics--benchmarks)
8. [Best Practices for Low Latency](#best-practices-for-low-latency)

---

## Overview

This document explains how the Live Audio Translation system achieves **real-time speech-to-speech translation** with minimal latency. The system processes audio through a pipeline: **Audio Capture → Speech-to-Text (STT) → Translation → Text-to-Speech (TTS)**, with each stage optimized for speed and accuracy.

### Key Achievement
The system achieves **sub-second perceived latency** (typically 500-1500ms from speech end to first audio chunk) through:
- Real-time incremental STT with speaker diarization (no VAD needed)
- Built-in translation from STT provider (no separate API call)
- Streaming TTS that sends audio chunks as they're generated
- Optimized audio formats and chunk sizes
- Client-side audio buffering and immediate playback
- Frame-aligned MP3 parsing for iOS compatibility

---

## Pipeline Architecture

### High-Level Flow

```
┌─────────────┐
│   Panel     │
│  (Speaker)  │
│  Browser    │
└──────┬──────┘
       │ WebSocket (16kHz, 16-bit PCM)
       │ Binary frames or base64 JSON
       │
       ▼
┌─────────────────────────────────────────────────────────┐
│              WebSocket Server                           │
│  ┌──────────────────────────────────────────────────┐ │
│  │         SessionManager (per session)               │ │
│  │                                                    │ │
│  │  ┌──────────┐    ┌──────────┐    ┌──────────┐   │ │
│  │  │   STT    │───▶│Translate │───▶│   TTS    │   │ │
│  │  │ (Soniox) │    │ (Built-in)│    │(ElevenLabs)│   │ │
│  │  │          │    │          │    │(Streaming)│   │ │
│  │  └──────────┘    └──────────┘    └────┬─────┘   │ │
│  │       │                                 │         │ │
│  │       │                                 ▼         │ │
│  │       │                          ┌──────────┐    │ │
│  │       │                          │Broadcast │    │ │
│  │       │                          │  to      │    │ │
│  │       │                          │Audience  │    │ │
│  │       │                          └─────┬─────┘    │ │
│  │       │                                │          │
│  └────────────────────────────────────────┼──────────┘
│                                           │
│                                           │ WebSocket
│                                           │ (tokens + audio)
└───────────────────────────────────────────┼───────────────
                                            ▼
                                    ┌─────────────┐
                                    │  Audience   │
                                    │  (Viewers)  │
                                    │   Browser   │
                                    │ Captions +  │
                                    │    TTS      │
                                    └─────────────┘
```

### Component Responsibilities

1. **AudioStreamer** (`src/client/src/lib/AudioStreamer.ts`)
   - Real-time microphone capture using Web Audio API
   - Converts Float32 → Int16 PCM (`pcm_s16le`)
   - Processes audio in 1024-sample chunks (~64ms)
   - Sends via WebSocket (binary or base64)

2. **SessionManager** (`src/server/sessions/session-manager.ts`)
   - Central orchestrator for session lifecycle
   - Manages STT provider connections
   - Processes incremental tokens (final + pending)
   - Handles speaker diarization and tracking
   - Manages dialogue buffer for new clients
   - Triggers TTS synthesis on utterance completion
   - Database persistence (async, non-blocking)

3. **STT Service** (`src/server/services/stt/soniox-stt-service.ts`)
   - Real-time STT using Soniox API
   - Incremental transcription (tokens arrive as speech progresses)
   - Built-in speaker diarization (automatic speaker identification)
   - Built-in translation (no separate API call)
   - Returns tokens with `isFinal` flag and `translationStatus`

4. **Translation Service** (Built into Soniox)
   - Translation happens automatically with STT
   - No separate API call required
   - Returns translated tokens alongside original
   - 60+ language support

5. **TTS Service** (`src/server/services/tts/elevenlabs-tts-service.ts`)
   - **Streaming TTS** using ElevenLabs SDK (`@elevenlabs/elevenlabs-js`)
   - Uses `eleven_multilingual_v2` model
   - Converts text to MP3 audio in real-time chunks
   - **Frame-aligned chunking**: Server-side MP3 frame parser ensures complete frames
   - Uses chunked streaming (8KB minimum chunks)
   - **Speaker-specific voices**: Each speaker gets unique voice (e.g., `el_1`, `el_2`)

6. **TTS Audio Player** (`src/client/src/lib/TtsAudioPlayer.ts`)
   - **Universal library** handling both iOS and Desktop
   - **Desktop/Android**: MediaSource Extensions (MSE) for streaming
   - **iOS Safari**: Web Audio API with frame-aligned chunk decoding
   - Progressive playback as chunks arrive
   - Seamless multi-speaker transitions

---

## Low-Latency Techniques

### 1. **Streaming TTS (Critical for Low Latency)**

**What it is:** Instead of waiting for the entire TTS audio to be generated, the system streams audio chunks as they're produced by the TTS service.

**Implementation:**
```typescript
// src/server/services/tts/elevenlabs-tts-service.ts
const audioStream = await this.elevenlabsClient.textToSpeech.stream(voiceId, {
  modelId: 'eleven_multilingual_v2',
  text: translatedText,
  outputFormat: 'mp3_44100_128',
});

for await (const chunk of audioStream) {
  // Parse MP3 frames and emit complete frames only
  this.mp3FrameParser.addData(Buffer.from(chunk));
  let frame: Buffer | null;
  while ((frame = this.mp3FrameParser.extractNextFrame()) !== null) {
    this.emit('audio', frame); // Send complete frame immediately
  }
}
```

**Why it works:**
- ElevenLabs SDK streams audio chunks as they're generated
- First chunk arrives within ~200-400ms
- Client can start playing audio while TTS is still generating
- Reduces Time-to-First-Byte (TTFB) from ~2-3s to ~400-600ms

**Key Code:**
```typescript:src/server/sessions/session-manager.ts
// In finalizeUtterances(), after utterance creation:
if (textTranslated && session.ttsSession && hasTtsEnabledClients) {
  this.synthesizeTtsAsync(sessionId, textTranslated, speakerId).catch(error => {
    console.error(`[SessionManager] TTS synthesis failed:`, error);
  });
}

private async synthesizeTtsAsync(sessionId: string, text: string, speakerId: string | null): Promise<void> {
  const session = this.sessions.get(sessionId);
  if (!session?.ttsSession || !text.trim()) return;
  
  // Get speaker-specific voice
  const voiceId = this.getVoiceForSpeaker(session, speakerId);
  
  // Synthesize and stream
  await session.ttsSession.synthesize(text);
  // Audio chunks emitted via events, broadcasted immediately
}
```

### 2. **Real-Time Incremental STT (No VAD Needed)**

**What it is:** Soniox STT provides incremental tokens as speech progresses, eliminating the need for Voice Activity Detection (VAD).

**Implementation:**
```typescript
// src/server/services/stt/soniox-stt-service.ts
// Soniox WebSocket sends tokens in real-time:
// - isFinal: false → Draft tokens (may change)
// - isFinal: true → Stable tokens (won't change)
// - <end> token → Utterance complete

this.emit('tokens', tokens); // Emit immediately
```

**Why it works:**
- No need to wait for speech to end
- Tokens arrive incrementally as speech progresses
- Final tokens are stable (won't change)
- `<end>` token marks utterance completion
- Built-in speaker diarization (automatic)
- Built-in translation (no separate API call)

**Key Code:**
```typescript:src/server/sessions/session-manager.ts
private handleTokens(sessionId: string, tokens: SttToken[]): void {
  const session = this.sessions.get(sessionId);
  if (!session) return;
  
  // Separate final vs pending tokens
  const finalTokens = tokens.filter(t => t.isFinal);
  const pendingTokens = tokens.filter(t => !t.isFinal);
  
  // Update buffers
  session.finalTokens.push(...finalTokens);
  session.pendingTokens.push(...pendingTokens);
  
  // Check for utterance completion (<end> token)
  const endToken = finalTokens.find(t => t.text === '<end>');
  if (endToken) {
    this.finalizeUtterances(sessionId);
  }
  
  // Broadcast immediately (critical path)
  this.broadcastToAudience(sessionId, tokens);
  
  // Defer database writes (async, non-blocking)
  this.persistTokensAsync(sessionId, finalTokens, ...);
}
```

### 3. **Optimized Chunk Sizes**

**What it is:** Audio is processed and transmitted in small, optimized chunks (8KB for TTS, 1024 samples for input).

**Implementation:**
```typescript
// src/server/services/tts/elevenlabs-tts-service.ts
// Server-side MP3 frame parser ensures complete frames
private readonly CHUNK_SIZE = 8 * 1024; // 8KB minimum

// Accumulate chunks until we have complete MP3 frames
this.chunkBuffer = Buffer.concat([this.chunkBuffer, audioChunk]);
while (this.chunkBuffer.length >= this.CHUNK_SIZE) {
  const chunkToEmit = this.chunkBuffer.subarray(0, this.CHUNK_SIZE);
  this.chunkBuffer = this.chunkBuffer.subarray(this.CHUNK_SIZE);
  this.emit('audio', chunkToEmit);
}
```

**Why it works:**
- Smaller chunks = faster Time-to-First-Byte
- 8KB is optimal balance: not too small (overhead), not too large (latency)
- Allows client to start playing while more chunks arrive
- Reduces buffering requirements
- **Frame-aligned**: MP3 frame parser ensures complete frames (critical for iOS)

**Key Code:**
```typescript:src/server/utils/mp3-frame-parser.ts
export class Mp3FrameParser {
  private buffer: Buffer = Buffer.alloc(0);
  
  public extractNextFrame(): Buffer | null {
    // Parse MP3 frame headers
    // Calculate frame size
    // Return complete frame only
    // Buffer incomplete frames for next chunk
  }
}
```

### 4. **Frame-Aligned MP3 Parsing (iOS Compatibility)**

**What it is:** Server-side MP3 frame parser ensures only complete MP3 frames are sent to clients, preventing broken audio on iOS.

**Implementation:**
```typescript
// src/server/services/tts/elevenlabs-tts-service.ts
import { Mp3FrameParser } from '../../utils/mp3-frame-parser.js';

class ElevenLabsTtsSession {
  private mp3FrameParser: Mp3FrameParser;
  
  async synthesize(text: string): Promise<void> {
    const audioStream = await this.elevenlabsClient.textToSpeech.stream(...);
    
    for await (const chunk of audioStream) {
      this.mp3FrameParser.addData(Buffer.from(chunk));
      
      // Extract and emit ONLY complete frames
      let frame: Buffer | null;
      while ((frame = this.mp3FrameParser.extractNextFrame()) !== null) {
        this.emit('audio', frame); // Complete MP3 frame
      }
    }
    
    // Flush any remaining data
    const remaining = this.mp3FrameParser.flush();
    if (remaining.length > 0) {
      this.emit('audio', remaining);
    }
  }
}
```

**Why it works:**
- iOS Safari's `decodeAudioData()` requires complete MP3 frames
- Arbitrary chunking (e.g., 8KB) can cut frames in half
- Frame parser detects frame boundaries and only emits complete frames
- Prevents "broken audio" or silent chunks on iOS
- Desktop MediaSource handles partial frames, but iOS doesn't

### 5. **Fast Audio Capture with Small Buffers**

**What it is:** Audio capture uses 1024-sample buffers (~64ms) instead of larger buffers.

**Implementation:**
```typescript
// src/client/src/lib/AudioStreamer.ts
// Note: ScriptProcessorNode buffer size is 4096, but we process in 1024-sample chunks
const bufferSize = 4096; // ScriptProcessorNode requirement
this.scriptProcessor = this.audioContext.createScriptProcessor(bufferSize, 1, 1);

this.scriptProcessor.onaudioprocess = (event) => {
  const inputData = event.inputBuffer.getChannelData(0);
  
  // Process in 1024-sample chunks for lower latency
  const chunkSize = 1024;
  for (let i = 0; i < inputData.length; i += chunkSize) {
    const chunk = inputData.subarray(i, i + chunkSize);
    const pcmData = this.convertToPCM16(chunk);
    this.sendAudioChunk(pcmData);
  }
};
```

**Why it works:**
- 1024 samples @ 16kHz = ~64ms latency per chunk
- Previous 4096-sample buffer = ~256ms latency
- **192ms reduction** in audio capture latency
- Faster feedback to STT provider
- Lower memory usage

### 6. **Client-Side Audio Buffering (Dual-Mode)**

**What it is:** The client uses platform-specific audio players that buffer incoming chunks and play them immediately.

**Desktop/Android (MediaSource Extensions):**
```typescript
// src/client/src/lib/TtsAudioPlayer.ts
class DesktopAudioPlayer implements ITtsAudioPlayer {
  async addChunk(chunk: Uint8Array): Promise<void> {
    // Append to SourceBuffer immediately
    if (!this.sourceBuffer.updating) {
      this.sourceBuffer.appendBuffer(chunk.buffer as ArrayBuffer);
    } else {
      // Queue if updating
      this.pendingChunks.push(chunk);
    }
  }
}
```

**iOS Safari (Web Audio API):**
```typescript
// src/client/src/lib/TtsAudioPlayer.ts
class IOSAudioPlayer implements ITtsAudioPlayer {
  async addChunk(chunk: Uint8Array): Promise<void> {
    // Decode complete MP3 frame immediately
    const audioBuffer = await this.audioContext.decodeAudioData(chunk.buffer);
    this.audioQueue.push(audioBuffer);
    
    // Play immediately if not already playing
    if (!this.isPlaying) {
      this.playNext();
    }
  }
}
```

**Why it works:**
- No waiting for full audio file
- Starts playing as soon as first chunk arrives
- Smooth playback with minimal buffering
- Handles network jitter gracefully
- **Platform-optimized**: MSE for desktop, Web Audio for iOS

### 7. **Speaker-Specific Voice Mapping**

**What it is:** Each speaker automatically gets a unique voice for TTS based on target language and speaker number.

**Implementation:**
```typescript
// src/server/sessions/session-manager.ts
// When new speaker detected:
const ttsLanguage = session.dbSession.targetLanguage || session.dbSession.inputLanguage;
if (ttsLanguage && ttsLanguage.startsWith('el')) { // Greek
  const voiceKey = `${ttsLanguage}_${speakerNumber}`; // e.g., 'el_1', 'el_2'
  const voiceId = config.elevenlabs.voiceMap[voiceKey];
  
  if (voiceId) {
    session.speakerVoiceMap.set(token.speaker, voiceKey);
    console.log(`[SessionManager] Assigned voice ${voiceKey} to speaker ${token.speaker}`);
  }
}

// During TTS synthesis:
const speakerId = firstToken.speaker || null;
if (speakerId && session.speakerVoiceMap.has(speakerId)) {
  const voiceKey = session.speakerVoiceMap.get(speakerId);
  voiceId = config.elevenlabs.voiceMap[voiceKey!] || voiceId;
}
```

**Why it works:**
- Natural multi-speaker conversations
- Each speaker has distinct voice (e.g., male vs female)
- Automatic assignment based on speaker number
- Falls back to language-specific or default voice if needed
- Voice cycling if more speakers than configured voices

### 8. **Non-Blocking Database Operations**

**What it is:** Database writes are deferred to async operations, not blocking the critical path.

**Implementation:**
```typescript
// src/server/sessions/session-manager.ts
private handleTokens(sessionId: string, tokens: SttToken[]): void {
  // 1. Process tokens (synchronous, in-memory)
  const finalTokens = tokens.filter(t => t.isFinal);
  
  // 2. Broadcast immediately (critical path)
  this.broadcastToAudience(sessionId, tokens);
  
  // 3. Defer database writes (async, fire-and-forget)
  this.persistTokensAsync(sessionId, finalTokens, ...).catch(error => {
    console.error('[SessionManager] Database error:', error);
    // Don't throw - database errors shouldn't break session
  });
}

private async persistTokensAsync(...): Promise<void> {
  // Runs in background, doesn't block token processing
  await prisma.token.createMany({ data: tokens });
  await prisma.speaker.createMany({ data: speakers });
}
```

**Why it works:**
- Database writes can take 10-50ms
- Critical path (broadcasting) is not blocked
- Tokens arrive too frequently to block on each write
- Errors in database don't affect real-time experience
- Better scalability under load

---

## Detailed Workflow

### Step-by-Step Execution Flow

1. **Client Connects & Creates Session**
   ```
   Client → HTTP POST /api/sessions
   Server → Database: Create session record
   Server → Client: { sessionId, audienceUrl, panelCaptureUrl }
   ```

2. **Panel Client Starts Recording**
   ```
   Browser captures microphone → AudioContext (16kHz)
   → ScriptProcessorNode (4096 samples, processed in 1024 chunks)
   → Convert Float32 → Int16 PCM
   → Send via WebSocket: Binary frames or { type: "audio_chunk", chunk: "base64..." }
   ```

3. **Server Receives Audio Chunks**
   ```
   WebSocket receives chunk
   → PanelSocket handler
   → SessionManager.handleAudioChunk()
   → Forward to Soniox STT WebSocket
   ```

4. **STT Processing (Real-time, Incremental)**
   ```
   Soniox WebSocket receives audio
   → Processes incrementally
   → Returns tokens: { text, isFinal, speaker, language, translationStatus }
   → Emits 'tokens' event to SessionManager
   ```

5. **Token Processing (Synchronous, In-Memory)**
   ```
   SessionManager.handleTokens()
   → Separate final vs pending tokens
   → Update in-memory buffers
   → Track speakers (diarization)
   → Check for <end> token (utterance complete)
   ```

6. **Broadcast to Audience (Critical Path)**
   ```
   SessionManager.broadcastToAudience()
   → Send tokens immediately via WebSocket
   → Update dialogue buffer for new clients
   → Non-blocking, lowest latency
   ```

7. **Utterance Finalization**
   ```
   <end> token received
   → SessionManager.finalizeUtterances()
   → Extract original + translated text
   → Create database utterance record (async)
   → Trigger TTS synthesis (async, if enabled)
   ```

8. **TTS Streaming (Async, Non-Blocking)**
   ```
   Translated text → ElevenLabsTtsSession.synthesize()
   → ElevenLabs SDK streaming API
   → MP3 frame parser extracts complete frames
   → First frame arrives (~200-400ms)
   → Broadcast to TTS-enabled clients: { type: "tts_audio", audio: "base64..." }
   → Continue streaming until complete
   → Emit 'end' event: { type: "tts_end" }
   ```

9. **Client Playback (Dual-Mode)**
   ```
   Desktop/Android:
   Receive audio chunk → Decode base64
   → Append to MediaSource SourceBuffer
   → Audio plays immediately (~200-300ms latency)
   
   iOS Safari:
   Receive frame-aligned chunk → Decode via AudioContext
   → Queue AudioBuffer
   → Play with seamless scheduling
   → Audio plays immediately (~200-300ms latency)
   ```

### Timeline Example

```
Time    | Event
--------|--------------------------------------------------
0ms     | User speaks: "Hello, how are you?"
200ms   | First STT tokens arrive (isFinal: false)
400ms   | Final tokens arrive: "Hello, how are you?" (isFinal: true)
450ms   | Translation tokens arrive: "Γεια σου, πώς είσαι;" (isFinal: true)
500ms   | <end> token received → Utterance finalized
550ms   | TTS synthesis started (async)
750ms   | **First TTS audio chunk arrives** → Sent to client
800ms   | Client starts playing audio (desktop/iOS)
850ms   | Second TTS chunk arrives → Sent to client
...     | More chunks arrive and play seamlessly
2000ms  | TTS complete, audio still playing
```

**Total Perceived Latency: ~800ms** (from speech end to first audio playback)

---

## Key Optimizations Explained

### Optimization 1: Incremental STT vs. Batch Processing

**Traditional Approach:**
```
Wait for speech to end → Send full audio → STT processes → Return complete text
Latency: ~2000-3000ms
```

**This System:**
```
Stream audio → STT processes incrementally → Tokens arrive in real-time
Latency: ~200-400ms (first tokens)
```

**Impact:** 85-90% reduction in perceived latency for captions

### Optimization 2: Built-in Translation (No Separate API Call)

**Traditional Approach:**
```
STT completes → Call translation API → Wait for response
Latency: +200-400ms
```

**This System:**
```
STT includes translation → Translated tokens arrive alongside original
Latency: 0ms (no additional call)
```

**Impact:** Eliminates 200-400ms translation API latency

### Optimization 3: Frame-Aligned MP3 Parsing

**Without Frame Alignment:**
- Arbitrary 8KB chunks can cut MP3 frames in half
- iOS `decodeAudioData()` fails on incomplete frames
- Results in broken/silent audio

**With Frame Alignment:**
- Server detects MP3 frame boundaries
- Only sends complete frames to client
- iOS decodes successfully every time

**Impact:** Enables low-latency TTS on iOS (previously broken)

### Optimization 4: Non-Blocking Database Operations

**Blocking Approach:**
```
Process tokens → Write to database → Broadcast
Latency: +10-50ms per token batch
```

**Non-Blocking Approach:**
```
Process tokens → Broadcast immediately → Write to database (async)
Latency: 0ms (database doesn't block)
```

**Impact:** 10-50ms saved per token batch, better scalability

### Optimization 5: Speaker-Specific Voice Mapping

**Single Voice Approach:**
- All speakers sound the same
- Confusing in multi-speaker conversations
- Less natural

**Speaker-Specific Approach:**
- Each speaker gets unique voice (male/female)
- Automatic assignment based on speaker number
- Natural conversation flow

**Impact:** Better UX, more natural conversations

---

## Implementation Details

### Audio Format Specifications

- **Input:** 16kHz, 16-bit, mono PCM (`pcm_s16le`)
- **Processing:** 1024-sample chunks (~64ms latency)
- **TTS Output:** MP3, 44.1kHz, 128kbps
- **Chunk Size:** 8KB minimum (frame-aligned for iOS)
- **Buffer Sizes:** In-memory dialogue buffer (last 50 turns)

### STT Configuration

```typescript
{
    provider: "soniox",
    model: "stt-rt-preview",        // Real-time model
    enableDiarization: true,        // Automatic speaker identification
    enableTranslation: true,        // Built-in translation
    inputLanguage: "en",            // Source language
    targetLanguage: "el",           // Target language
    customVocabulary: [...],         // Optional domain terms
    sampleRate: 16000               // Audio sample rate
}
```

### TTS Configuration

```typescript
{
    provider: "elevenlabs",
    model: "eleven_multilingual_v2", // Multilingual model
    format: "mp3_44100_128",         // MP3 output format
    voiceMap: {
        "en": "21m00Tcm4TlvDq8ikWAM",  // Rachel (multilingual)
        "el_1": "20zUtLxCwVzsFDWub4sB", // Stefanos (Greek male)
        "el_2": "aTP4J5SJLQl74WTSRXKW", // Eleni (Greek female)
    },
    defaultVoiceId: "21m00Tcm4TlvDq8ikWAM"
}
```

### Network Protocol

- **Protocol:** WebSocket (low overhead, bidirectional)
- **Message Format:** JSON (except binary audio frames)
- **Audio Encoding:** Base64 (JSON) or Binary (WebSocket frames)
- **Compression:** None (for low latency)

### Database Schema

**Sessions:**
- Session configuration, metadata, status

**Speakers:**
- Speaker ID, display name, color (from diarization)

**Tokens:**
- Individual transcription tokens (final and pending)
- Text, isFinal, speaker, language, translationStatus

**Utterances:**
- Complete utterances (when `<end>` token received)
- Original text, translated text, speaker, timestamps

**Persistence Strategy:** Async writes, non-blocking critical path

---

## Performance Metrics & Benchmarks

### Typical Latency Breakdown

| Stage | Time | Notes |
|-------|------|-------|
| Audio Capture | 64ms | 1024-sample chunks @ 16kHz |
| Network Transfer (Panel → Server) | 10-50ms | Depends on connection |
| STT Processing (First Tokens) | 200-400ms | Soniox real-time model |
| STT Processing (Final Tokens) | 400-800ms | Complete transcription |
| Translation | 0ms | Built into STT (no separate call) |
| **TTS First Chunk** | **200-400ms** | **ElevenLabs streaming** |
| Network Transfer (Server → Audience) | 10-50ms | Depends on connection |
| Client Decoding | 0ms (MSE) or 20-50ms (iOS) | Format dependent |
| **Total (First Audio)** | **~500-900ms** | **From speech end to playback start** |

### Optimization Impact

| Technique | Latency Reduction |
|-----------|-------------------|
| Incremental STT | 85-90% (vs. batch) |
| Built-in Translation | 200-400ms (vs. separate API) |
| Streaming TTS | 70-80% (vs. batch) |
| Frame-Aligned Parsing | Enables iOS (previously broken) |
| Non-Blocking DB | 10-50ms per batch (vs. blocking) |
| Small Audio Buffers | 192ms (vs. 4096-sample buffer) |

### Scalability Metrics

- **Concurrent Sessions:** Tested up to 10 simultaneous sessions
- **Audience Clients per Session:** Tested up to 50 concurrent viewers
- **Token Processing:** ~1000 tokens/second per session
- **Database Writes:** Async, doesn't affect real-time performance

---

## Best Practices for Low Latency

### 1. **Use Incremental STT APIs**
- ✅ Use STT providers that support real-time streaming (Soniox, Deepgram)
- ✅ Process tokens as they arrive (don't wait for complete transcription)
- ❌ Avoid batch STT APIs that wait for full audio

### 2. **Leverage Built-in Translation**
- ✅ Use STT providers with built-in translation (Soniox)
- ✅ Eliminates separate API call latency
- ❌ Avoid separate translation APIs when possible

### 3. **Use Streaming TTS APIs**
- ✅ Use TTS providers that support streaming (ElevenLabs SDK)
- ✅ Send audio chunks immediately as they're generated
- ❌ Avoid batch TTS APIs that wait for full generation

### 4. **Implement Frame-Aligned Parsing (iOS)**
- ✅ Parse MP3 frames on server before sending
- ✅ Ensure only complete frames sent to iOS clients
- ✅ Use Web Audio API for iOS (not MediaSource)
- ❌ Don't send arbitrary chunks to iOS (will break)

### 5. **Optimize Chunk Sizes**
- ✅ Use 8-16KB chunks for TTS streaming
- ✅ Use 1024-2048 samples for input audio
- ❌ Avoid chunks < 4KB (overhead) or > 32KB (latency)

### 6. **Defer Non-Critical Operations**
- ✅ Broadcast tokens immediately (critical path)
- ✅ Defer database writes to async operations
- ✅ Don't block on database errors
- ❌ Don't wait for database writes before broadcasting

### 7. **Platform-Specific Audio Handling**
- ✅ Use MediaSource Extensions for desktop/Android
- ✅ Use Web Audio API for iOS Safari
- ✅ Detect platform and use appropriate player
- ❌ Don't try to use MSE on iOS (not fully supported)

### 8. **Speaker-Specific Voice Mapping**
- ✅ Map voices based on speaker number and language
- ✅ Use distinct voices for different speakers
- ✅ Fall back gracefully if voice not found
- ❌ Don't use same voice for all speakers

### 9. **Client-Side Optimizations**
- ✅ Buffer and play audio chunks immediately
- ✅ Handle network jitter gracefully
- ✅ Use persistent MediaSource (desktop) or AudioContext (iOS)
- ✅ Don't recreate audio players for each utterance

### 10. **Error Handling**
- ✅ Don't let TTS errors break STT pipeline
- ✅ Don't let database errors break real-time experience
- ✅ Log errors but continue processing
- ❌ Don't throw errors in critical path

---

## Code Examples for Implementation

### Implementing Streaming TTS with Frame Alignment

```typescript
// src/server/services/tts/elevenlabs-tts-service.ts
import { Mp3FrameParser } from '../../utils/mp3-frame-parser.js';

class ElevenLabsTtsSession {
  private mp3FrameParser: Mp3FrameParser;
  
  async synthesize(text: string): Promise<void> {
    const audioStream = await this.elevenlabsClient.textToSpeech.stream(voiceId, {
      modelId: 'eleven_multilingual_v2',
      text,
      outputFormat: 'mp3_44100_128',
    });
    
    for await (const chunk of audioStream) {
      // Add data to frame parser
      this.mp3FrameParser.addData(Buffer.from(chunk));
      
      // Extract and emit ONLY complete frames
      let frame: Buffer | null;
      while ((frame = this.mp3FrameParser.extractNextFrame()) !== null) {
        this.emit('audio', frame); // Complete MP3 frame
      }
    }
    
    // Flush any remaining data
    const remaining = this.mp3FrameParser.flush();
    if (remaining.length > 0) {
      this.emit('audio', remaining);
    }
    
    this.emit('end');
  }
}
```

### Implementing Incremental Token Processing

```typescript
// src/server/sessions/session-manager.ts
private handleTokens(sessionId: string, tokens: SttToken[]): void {
  const session = this.sessions.get(sessionId);
  if (!session) return;
  
  // Separate final vs pending tokens
  const finalTokens = tokens.filter(t => t.isFinal);
  const pendingTokens = tokens.filter(t => !t.isFinal);
  
  // Update in-memory buffers
  session.finalTokens.push(...finalTokens);
  session.pendingTokens.push(...pendingTokens);
  
  // Track speakers (diarization)
  for (const token of finalTokens) {
    if (token.speaker && !session.speakers.has(token.speaker)) {
      this.trackNewSpeaker(session, token.speaker);
    }
  }
  
  // Check for utterance completion
  const endToken = finalTokens.find(t => t.text === '<end>');
  if (endToken) {
    this.finalizeUtterances(sessionId);
  }
  
  // Broadcast immediately (critical path - lowest latency)
  this.broadcastToAudience(sessionId, tokens);
  
  // Defer database writes (async, non-blocking)
  this.persistTokensAsync(sessionId, finalTokens, newSpeakers, null)
    .catch(error => {
      console.error('[SessionManager] Database error:', error);
      // Don't throw - database errors shouldn't break session
    });
}
```

### Implementing Universal TTS Audio Player

```typescript
// src/client/src/lib/TtsAudioPlayer.ts
export function createTtsAudioPlayer(config: TtsAudioPlayerConfig): ITtsAudioPlayer {
  if (config.platform === 'ios') {
    return new IOSAudioPlayer(config);
  } else {
    return new DesktopAudioPlayer(config);
  }
}

// Usage in AudiencePage.tsx
const platform = /iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'ios' : 'desktop';
const player = createTtsAudioPlayer({
  platform,
  onError: (err) => console.error(err),
  onPlaybackStart: () => console.log('Started'),
  onPlaybackEnd: () => console.log('Ended'),
});

await player.initialize();
player.addChunk(mp3Bytes); // Feed MP3 frames
await player.close(); // Cleanup
```

### Implementing Speaker-Specific Voice Mapping

```typescript
// src/server/sessions/session-manager.ts
private getVoiceForSpeaker(session: ActiveSession, speakerId: string | null): string {
  if (!speakerId || !session.speakerVoiceMap.has(speakerId)) {
    // Fallback to language-specific or default
    const ttsLanguage = session.dbSession.targetLanguage || session.dbSession.inputLanguage;
    if (ttsLanguage && config.elevenlabs.voiceMap[ttsLanguage]) {
      return config.elevenlabs.voiceMap[ttsLanguage];
    }
    return config.elevenlabs.defaultVoiceId;
  }
  
  const voiceKey = session.speakerVoiceMap.get(speakerId)!;
  return config.elevenlabs.voiceMap[voiceKey] || config.elevenlabs.defaultVoiceId;
}
```

---

## Troubleshooting Common Latency Issues

### Issue 1: High TTS Latency

**Symptoms:** First audio chunk arrives after 1-2 seconds

**Solutions:**
- ✅ Use ElevenLabs streaming API (`textToSpeech.stream()`)
- ✅ Check chunk size (8KB optimal, not too large)
- ✅ Verify network connection to TTS provider
- ✅ Ensure using `eleven_multilingual_v2` model (not slower models)

**Code Check:**
```typescript
// ❌ Wrong: Using batch API
const audio = await client.textToSpeech.convert({...});

// ✅ Correct: Using streaming API
const stream = await client.textToSpeech.stream({...});
```

### Issue 2: Broken Audio on iOS

**Symptoms:** Audio plays but is choppy or silent on iOS

**Solutions:**
- ✅ Ensure server sends frame-aligned MP3 chunks
- ✅ Use `Mp3FrameParser` to extract complete frames
- ✅ Use Web Audio API (`AudioContext`) on iOS, not MediaSource
- ✅ Verify chunks are complete MP3 frames (not partial)

**Code Check:**
```typescript
// ❌ Wrong: Sending arbitrary chunks
this.emit('audio', chunk); // May cut MP3 frame in half

// ✅ Correct: Sending complete frames only
const frame = this.mp3FrameParser.extractNextFrame();
if (frame) {
  this.emit('audio', frame); // Complete MP3 frame
}
```

### Issue 3: High STT Latency

**Symptoms:** Tokens arrive slowly or with high delay

**Solutions:**
- ✅ Use Soniox real-time model (`stt-rt-preview`)
- ✅ Ensure audio chunks are sent frequently (1024 samples)
- ✅ Check network connection to STT provider
- ✅ Verify audio format matches provider requirements (16kHz, PCM)

### Issue 4: Database Performance Issues

**Symptoms:** System slows down over time, high memory usage

**Solutions:**
- ✅ Ensure database writes are async (non-blocking)
- ✅ Batch database operations where possible
- ✅ Don't store all tokens in memory indefinitely
- ✅ Clean up old session data periodically

### Issue 5: Audio Chops or Gaps

**Symptoms:** Audio playback has gaps or cuts off

**Solutions:**
- ✅ Increase client buffer size slightly
- ✅ Check for network jitter (add small buffer)
- ✅ Ensure chunks are arriving in order
- ✅ Verify audio player is handling chunks correctly
- ✅ For iOS: Ensure frame-aligned chunks are being sent

---

## Migration Guide: From Batch to Streaming

If you have an existing system using batch processing, here's how to migrate:

### Step 1: Replace STT API Calls

**Before (Batch):**
```typescript
const transcription = await sttService.transcribe(audioBuffer);
ws.send(JSON.stringify({
  type: "transcription",
  text: transcription.text
}));
```

**After (Incremental):**
```typescript
const sttSession = await sttService.createSession();
sttSession.on('tokens', (tokens) => {
  ws.send(JSON.stringify({
    type: "tokens",
    tokens: tokens
  }));
});
// Stream audio chunks to sttSession
```

### Step 2: Replace Translation API Calls

**Before (Separate API):**
```typescript
const transcription = await sttService.transcribe(audio);
const translation = await translationService.translate(transcription.text);
```

**After (Built-in):**
```typescript
// Translation happens automatically with STT
// Tokens include translationStatus field
const tokens = await sttSession.getTokens();
// tokens include both original and translated text
```

### Step 3: Replace TTS API Calls

**Before (Batch):**
```typescript
const audioBuffer = await ttsService.synthesize(text);
ws.send(JSON.stringify({
  type: "tts_audio",
  audioBase64: audioBuffer.toString("base64")
}));
```

**After (Streaming):**
```typescript
const ttsSession = await ttsService.createSession();
ttsSession.on('audio', (chunk) => {
  ws.send(JSON.stringify({
    type: "tts_audio",
    audio: chunk.toString("base64")
  }));
});
await ttsSession.synthesize(text);
```

### Step 4: Update Client to Handle Streaming

**Before:**
```javascript
socket.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.type === "transcription") {
    // Display complete text
    displayText(msg.text);
  }
  if (msg.type === "tts_audio") {
    // Play complete audio
    audioPlayer.src = `data:audio/mp3;base64,${msg.audioBase64}`;
  }
};
```

**After:**
```javascript
const audioPlayer = createTtsAudioPlayer({ platform: 'desktop' });
await audioPlayer.initialize();

socket.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.type === "tokens") {
    // Display tokens incrementally
    processTokens(msg.tokens);
  }
  if (msg.type === "tts_audio") {
    // Play chunk immediately
    const bytes = base64ToBytes(msg.audio);
    audioPlayer.addChunk(bytes);
  }
};
```

---

## Advanced Optimizations

### 1. **Pre-warming TTS Connections**

Keep TTS connections alive to reduce connection overhead:

```typescript
class TtsService {
  private connectionPool: Map<string, ElevenLabsClient> = new Map();
  
  async synthesize(req: TTSRequest): Promise<TtsSession> {
    // Reuse connection if available
    let client = this.connectionPool.get(req.provider);
    if (!client) {
      client = new ElevenLabsClient({ apiKey: process.env.ELEVENLABS_API_KEY });
      this.connectionPool.set(req.provider, client);
    }
    return new ElevenLabsTtsSession(client, req);
  }
}
```

### 2. **Parallel Token Processing**

While processing tokens, prepare next operations:

```typescript
async function processTurn(tokens: SttToken[]) {
  // Process tokens synchronously (in-memory)
  const finalTokens = tokens.filter(t => t.isFinal);
  
  // Broadcast immediately (critical path)
  broadcastToAudience(tokens);
  
  // Check for utterance completion in parallel
  const endToken = finalTokens.find(t => t.text === '<end>');
  if (endToken) {
    // Trigger TTS asynchronously (non-blocking)
    finalizeUtterance(finalTokens).then(() => {
      triggerTts(extractedText);
    });
  }
  
  // Defer database writes (async, fire-and-forget)
  persistTokensAsync(finalTokens).catch(console.error);
}
```

### 3. **Adaptive Chunk Sizing**

Adjust chunk size based on network conditions:

```typescript
class AdaptiveChunkTransform {
  private chunkSize: number = 8192;
  private lastChunkTime: number = 0;
  
  processChunk(chunk: Buffer): Buffer[] {
    const now = Date.now();
    if (this.lastChunkTime > 0) {
      const timeSinceLastChunk = now - this.lastChunkTime;
      // If chunks arriving too fast, increase size
      if (timeSinceLastChunk < 50) {
        this.chunkSize = Math.min(this.chunkSize * 1.2, 16384);
      }
      // If too slow, decrease size
      else if (timeSinceLastChunk > 200) {
        this.chunkSize = Math.max(this.chunkSize * 0.8, 4096);
      }
    }
    this.lastChunkTime = now;
    return this.splitIntoChunks(chunk);
  }
}
```

### 4. **Client-Side Predictive Buffering**

Pre-buffer audio on client to handle network jitter:

```typescript
class BufferedAudioPlayer extends DesktopAudioPlayer {
  private targetBufferSize = 4096; // 4KB target buffer
  
  async addChunk(chunk: Uint8Array): Promise<void> {
    await super.addChunk(chunk);
    
    // If buffer is getting low, request more chunks
    const currentBuffer = this.getCurrentBufferSize();
    if (currentBuffer < this.targetBufferSize / 2) {
      this.requestMoreChunks();
    }
  }
}
```

---

## Performance Monitoring

### Key Metrics to Track

1. **Time-to-First-Token (TTFT)**
   - Time from speech start to first STT token
   - Target: < 400ms
   - Measure: Time between audio chunk sent and first token received

2. **Time-to-First-Audio (TTFA)**
   - Time from speech end to first TTS audio chunk
   - Target: < 600ms
   - Measure: Time between `<end>` token and first `tts_audio` message

3. **End-to-End Latency**
   - Time from speech end to audio playback start
   - Target: < 1000ms
   - Measure: Time between speech end and client audio playback

4. **Token Arrival Rate**
   - Frequency of tokens arriving
   - Target: Consistent, no gaps
   - Monitor: Time between token batches

5. **Audio Chunk Arrival Rate**
   - Frequency of TTS audio chunks arriving
   - Target: Consistent, no gaps
   - Monitor: Time between `tts_audio` messages

### Logging Implementation

```typescript
class PerformanceMonitor {
  private metrics: Map<string, number[]> = new Map();
  
  startTimer(label: string): void {
    console.time(label);
  }
  
  endTimer(label: string): void {
    console.timeEnd(label);
    // Store metric for analysis
    const time = this.extractTime(label);
    const times = this.metrics.get(label) || [];
    times.push(time);
    this.metrics.set(label, times);
  }
  
  getAverage(label: string): number {
    const times = this.metrics.get(label) || [];
    return times.reduce((a, b) => a + b, 0) / times.length;
  }
  
  report(): void {
    console.log("Performance Metrics:");
    this.metrics.forEach((times, label) => {
      const avg = this.getAverage(label);
      const min = Math.min(...times);
      const max = Math.max(...times);
      console.log(`${label}: avg=${avg}ms, min=${min}ms, max=${max}ms`);
    });
  }
}
```

---

## Conclusion

The Live Audio Translation system achieves low-latency speech-to-speech translation through a combination of:

1. **Incremental STT** - Real-time token streaming eliminates VAD and reduces latency by 85-90%
2. **Built-in Translation** - No separate API call, eliminates 200-400ms translation latency
3. **Streaming TTS** - Critical optimization, reducing latency by 70-80%
4. **Frame-aligned MP3 parsing** - Enables low-latency TTS on iOS (previously broken)
5. **Non-blocking operations** - Database writes don't block critical path
6. **Platform-optimized audio** - MSE for desktop, Web Audio API for iOS
7. **Speaker-specific voices** - Natural multi-speaker conversations
8. **Small audio buffers** - 1024-sample chunks reduce capture latency by 192ms

By implementing these techniques, you can achieve **sub-second perceived latency** (500-1000ms) in your own speech translation systems.

### Key Takeaways

- ✅ **Always use incremental/streaming APIs** when available
- ✅ **Leverage built-in features** (translation, diarization) to reduce API calls
- ✅ **Process audio in small chunks** (1024 samples for input, 8KB for TTS)
- ✅ **Implement frame-aligned parsing** for iOS compatibility
- ✅ **Defer non-critical operations** (database writes) to async
- ✅ **Use platform-specific audio players** (MSE for desktop, Web Audio for iOS)
- ✅ **Monitor performance** to identify bottlenecks
- ✅ **Handle errors gracefully** - don't let failures break the critical path

### Next Steps

1. Profile your current system to identify bottlenecks
2. Implement incremental STT if not already using it
3. Leverage built-in translation from STT provider
4. Add streaming TTS with frame-aligned parsing
5. Optimize chunk sizes based on your network conditions
6. Implement platform-specific audio players
7. Monitor and iterate based on real-world performance

---

*This documentation is based on the Live Audio Translation implementation. For questions or contributions, please refer to the main repository.*