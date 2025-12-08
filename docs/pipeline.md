# Pipeline Overview

## High-Level Flow

```
Microphone → AudioStreamer → Panel WebSocket → SessionManager → STT Provider → Token Processing → Translation → TTS → Audience WebSocket → Frontend Display
```

## Detailed Component Breakdown

### 1. Audio Capture (Frontend - `AudioStreamer.ts`)

**Purpose**: Capture microphone audio and stream to backend with minimal latency.

**Process**:
1. User grants microphone permission
2. Creates `AudioContext` (16kHz sample rate)
3. Uses `ScriptProcessorNode` with 1024-sample buffer (~64ms chunks)
4. Converts Float32 samples → Int16 PCM (`pcm_s16le`)
5. Sends binary chunks via WebSocket (or base64 JSON)

**Configuration**:
- **Buffer Size**: 1024 samples (~64ms) - optimized for low latency
- **Sample Rate**: 16kHz (matches STT provider requirements)
- **Format**: PCM 16-bit signed integer, mono channel
- **Transport**: Binary WebSocket frames (default) or base64 JSON
- **Pre-connection**: WebSocket established before audio capture starts

**Latency**: ~64ms per chunk (192ms improvement over previous 4096-sample buffer)

### 2. Panel WebSocket Handler (`panel-socket.ts`)

**Purpose**: Receive audio from panel client and forward to SessionManager.

**Process**:
1. Accepts WebSocket connection from panel client
2. Receives `start_streaming` message with audio format
3. Forwards audio chunks (binary or base64) to SessionManager
4. Handles `stop_streaming` to end session

**Message Types**:
- `start_streaming`: Initialize STT session
- `stop_streaming`: End STT session
- `audio_chunk`: Base64 encoded audio (JSON mode)
- Binary frames: Direct PCM audio (binary mode)

### 3. SessionManager (`session-manager.ts`)

**Purpose**: Central orchestrator for session lifecycle, token processing, and broadcasting.

**Key Responsibilities**:
- Session lifecycle management (create, start, stop, end)
- STT provider connection management
- Token processing and utterance finalization
- Speaker diarization and tracking
- Dialogue buffer management (for new/refreshing clients)
- TTS session management
- Database persistence (async, non-blocking)

**Token Processing Flow**:

1. **Receive tokens from STT** (via `handleTokens()`)
   - Tokens include: `text`, `isFinal`, `translationStatus`, `speaker`, `language`

2. **Process speaker information** (synchronous, in-memory)
   - Track new speakers in memory
   - Assign colors and display names
   - Defer database writes to async

3. **Update token buffers** (synchronous)
   - Separate `finalTokens` (stable) from `pendingTokens` (draft)
   - Accumulate tokens in `utteranceBuffer` until `<end>` token

4. **Check for utterance completion**
   - When `<end>` token received → trigger `finalizeUtterances()`
   - Extract original and translated text
   - Create dialogue turn if speaker changed

5. **Broadcast to audience** (critical path - lowest latency)
   - Send tokens immediately via WebSocket
   - Update dialogue buffer for new clients

6. **Defer database operations** (async, fire-and-forget)
   - Persist tokens, speakers, utterances
   - Doesn't block critical path

**Utterance Finalization**:
- Triggered when `<end>` token received
- Extracts complete text from `utteranceBuffer`
- Creates database record for utterance
- Broadcasts `utterance_finalized` message
- Triggers TTS synthesis with speaker-specific voice (if enabled, async)
  - Looks up voice mapping: `{targetLanguage}_{speakerNumber}`
  - Creates temporary TTS session with correct voice
  - Synthesizes and streams audio
  - Cleans up session after completion

**Dialogue Buffer**:
- In-memory conversation turns (speaker-based grouping)
- Sent to new/refreshing audience clients on connect
- Each turn contains: speaker info, messages (original + translated)

**Speaker Voice Mapping**:
- When new speaker detected, automatically assigns voice based on pattern: `{targetLanguage}_{speakerNumber}`
- Example: Greek session with 4 speakers → Speaker 1 → `el_1` (Stefanos), Speaker 2 → `el_2` (Eleni), etc.
- If more speakers than configured voices, cycles through available voices
- Mapping stored in `speakerVoiceMap` and used during TTS synthesis
- Each utterance uses speaker-specific voice for natural multi-speaker conversations

### 4. STT Provider (`soniox-stt-service.ts`)

**Purpose**: Interface with Soniox real-time STT API.

**Process**:
1. Establishes WebSocket connection to Soniox
2. Sends audio chunks as they arrive
3. Receives incremental tokens (final and non-final)
4. Handles speaker diarization automatically
5. Provides translation via Soniox built-in service

**Features**:
- Real-time incremental transcription
- Speaker diarization (automatic speaker identification)
- Custom vocabulary support
- 60+ language support
- Translation included

**Token Types**:
- `isFinal: false`: Draft tokens (may change)
- `isFinal: true`: Stable tokens (won't change)
- `<end>` token: Marks utterance completion

### 5. TTS Provider (`elevenlabs-tts-service.ts`)

**Purpose**: Synthesize translated text to speech (optional).

**Process**:
1. Triggered on utterance finalization (when `<end>` token received)
2. Looks up speaker-specific voice from `speakerVoiceMap` (pattern: `{language}_{speakerNumber}`)
3. Creates temporary TTS session with correct voice for this utterance
4. Uses **ElevenLabs SDK** (`@elevenlabs/elevenlabs-js`) for streaming synthesis
5. Calls `textToSpeech.stream()` with translated text
6. Buffers incoming chunks to 8KB minimum (reduces network overhead)
7. Streams MP3 audio chunks as 8KB packets
8. Broadcasts base64-encoded chunks to TTS-enabled clients
9. Cleans up temporary session after synthesis completes

**SDK Integration**:
- **Package**: `@elevenlabs/elevenlabs-js`
- **Method**: `textToSpeech.stream()` for async iteration
- **Benefits**: Cleaner API, better error handling, automatic retries

**Chunk Buffering**:
- **Buffer Size**: 8KB minimum per chunk (like simul-translator)
- **Purpose**: Reduces WebSocket message overhead, enables progressive streaming
- **Latency Impact**: ~200-300ms from synthesis start to first audio playback

**Voice Selection**:
- **Speaker-specific**: Each speaker gets unique voice (e.g., `el_1` for Greek speaker 1, `el_2` for speaker 2)
- **Language fallback**: If no speaker-specific voice, uses language-specific voice (e.g., `el` → `el_1`)
- **Default fallback**: Falls back to default multilingual voice if no mapping found
- **Voice cycling**: If more speakers than voices, cycles through available voices

**Non-blocking**: TTS runs asynchronously, doesn't affect STT latency

### 6. Audience WebSocket Handler (`audience-socket.ts`)

**Purpose**: Manage audience client connections and preferences.

**Process**:
1. Accepts WebSocket connections from audience clients
2. Subscribes client to session
3. Sends initial state (session info, dialogue buffer, recent tokens)
4. Broadcasts real-time updates (tokens, utterances, TTS audio)
5. Handles TTS toggle preferences per client

**Message Types (Server → Audience)**:
- `state`: Initial session state with dialogue buffer
- `tokens`: Incremental token updates
- `utterance_finalized`: Complete utterance with translation
- `tts_audio`: Base64 MP3 audio chunk
- `tts_start`/`tts_end`: TTS lifecycle events
- `session_ended`: Session termination

**Message Types (Audience → Server)**:
- `subscribe`: Join session
- `unsubscribe`: Leave session
- `tts_toggle`: Enable/disable TTS for this client
- `metrics`: Frontend performance metrics

### 7. Audience Frontend (`AudiencePage.tsx`)

**Purpose**: Display captions and manage TTS playback.

**Process**:
1. Connects to audience WebSocket
2. Receives initial state and dialogue buffer
3. Processes incremental tokens
4. Groups tokens by speaker into conversation turns
5. Displays captions with speaker labels and colors
6. Manages TTS audio playback queue

**Token Processing**:
- Separates final vs pending tokens
- Groups by speaker (creates new turn on speaker change)
- Updates UI in real-time

**TTS Playback (Dual-Mode)**:

**Desktop/Android (MediaSource Extensions)**:
- **Persistent MediaSource**: Created once when user enables TTS, reused for all utterances
- Creates `SourceBuffer` for MP3 audio (`audio/mpeg` MIME type)
- Decodes base64 MP3 chunks and appends to `SourceBuffer` immediately
- **Progressive streaming**: Audio starts playing as first chunks arrive (~200-300ms)
- **Seamless playback**: No gaps between utterances, smooth speaker transitions
- **Queue management**: Chunks queued if `SourceBuffer` is updating
- MediaSource closed only when user disables TTS or session ends

**iOS Safari (Web Audio API with Frame-Aligned Chunks)**:
- Uses `AudioContext` (WebKit) via `IOSAudioPlayer` library for progressive playback
- **Server-side MP3 frame parsing**: ElevenLabs service emits ONLY complete MP3 frames
- **Immediate decoding**: Each frame-aligned chunk decoded via `audioContext.decodeAudioData()` (no accumulation)
- Queues `AudioBuffer` objects and plays sequentially with seamless scheduling
- **Progressive streaming**: Audio starts ~200-300ms after first frame (same as desktop)
- **Seamless playback**: No gaps, scheduled with precise timing (`nextStartTime`)
- **iOS-optimized**: AudioContext unlocked on user interaction (toggle button)
- **Benefits**: Lowest possible latency, no broken audio, smooth multi-speaker transitions

**TTS Preference Management**:
- **Default state**: TTS is OFF for all new clients
- **User control**: Each client independently enables/disables TTS via toggle button
- **Join from "now"**: When enabled, client receives TTS audio from that moment forward (not historical)
- **Session persistence**: Preference saved in `localStorage` for WebSocket reconnections during the same session
- **Independent clients**: One client enabling TTS doesn't affect other clients' audio state
- Server tracks each client's preference separately via `audienceTtsEnabled` Map

**Mobile TTS Requirements (iOS/Android)**:
- **HTTPS Required**: iOS and Android browsers require HTTPS for MediaSource API (used for TTS streaming)
- **Desktop Browsers**: Work over HTTP (`localhost` or network IP)
- **Solution**: Use ngrok to create HTTPS tunnel
  - Run: `./bin/start-ngrok.sh` to start tunnel
  - Copy HTTPS URL to `.env` as `NGROK_URL`
  - Restart servers → QR codes automatically use HTTPS
  - Mobile devices can now enable TTS ✅
- **Detection**: Frontend automatically detects mobile + HTTP and blocks TTS with helpful message
- **Fallback**: Captions work on all devices regardless of protocol; only TTS requires HTTPS on mobile

## Data Formats

### Audio Input
- **Format**: PCM 16-bit signed integer (`pcm_s16le`)
- **Sample Rate**: 16 kHz
- **Channels**: Mono (1 channel)
- **Chunk Size**: 1024 samples (~64ms)
- **Transport**: Binary WebSocket frames (preferred) or base64 JSON

### Audio Output (TTS)
- **Format**: MP3
- **Chunk Size**: 8KB minimum (buffered on server)
- **Transport**: Base64 encoded in JSON messages
- **Playback**: MediaSource Extensions (MSE) for progressive streaming
- **Latency**: ~200-300ms from synthesis start to first audio
- **Streaming**: Continuous playback as chunks arrive (no waiting for complete file)

### WebSocket Messages

**Panel → Server**:
```typescript
{ type: 'start_streaming', sessionId: string, audioFormat: 'webm_opus' | 'pcm_s16le' }
{ type: 'stop_streaming', sessionId: string }
{ type: 'audio_chunk', sessionId: string, chunk: string } // base64
// OR binary frames (direct PCM)
```

**Server → Audience**:
```typescript
{ type: 'state', session: Session, recentTokens: Token[], dialogueBuffer?: DialogueTurn[] }
{ type: 'tokens', tokens: Token[] }
{ type: 'utterance_finalized', utteranceId: string, text: string, translatedText?: string, speaker?: string }
{ type: 'tts_audio', audio: string } // base64 MP3
{ type: 'tts_start' | 'tts_end' }
{ type: 'session_ended' }
```

**Audience → Server**:
```typescript
{ type: 'subscribe', sessionId: string }
{ type: 'unsubscribe' }
{ type: 'tts_toggle', enabled: boolean }
{ type: 'metrics', stage: string, latencyMs: number }
```

## Latency Optimizations

1. **Audio Chunk Size**: 1024 samples (~64ms) vs 4096 (~256ms) - **192ms reduction**
2. **WebSocket Pre-connection**: Established before audio capture - **50-200ms reduction**
3. **Critical Path Optimization**: Broadcast before database writes - **non-blocking**
4. **Async Database Operations**: Fire-and-forget persistence - **no blocking**
5. **Streaming TTS**: Audio chunks sent as they arrive - **low latency**
6. **Non-blocking TTS**: Doesn't affect STT pipeline - **independent**

**Total Latency Improvements**: ~240-390ms reduction from Phase 1 optimizations

## Models & Services

### Speech-to-Text
- **Provider**: Soniox
- **Model**: `stt-rt-preview` (real-time)
- **Features**: 
  - Incremental transcription (final + non-final tokens)
  - Speaker diarization (automatic)
  - Custom vocabulary support
  - 60+ language support

### Translation
- **Provider**: Soniox (built-in)
- **Languages**: 60+ supported
- **Type**: Real-time incremental translation
- **Output**: Translated tokens alongside original

### Text-to-Speech
- **Provider**: ElevenLabs (optional)
- **Model**: `eleven_multilingual_v2`
- **Voice Selection**: Speaker-specific mapping based on target language and speaker number
- **Voice Mapping Pattern**: `{language}_{speakerNumber}` (e.g., `el_1`, `el_2`)
- **Voices**:
  - English (`en`): Rachel (`21m00Tcm4TlvDq8ikWAM`) - multilingual fallback
  - Greek Speaker 1 (`el_1`): Stefanos (`20zUtLxCwVzsFDWub4sB`) - male
  - Greek Speaker 2 (`el_2`): Eleni (`aTP4J5SJLQl74WTSRXKW`) - female
  - Additional speakers cycle through available voices if more speakers than voices
- **Dynamic Sessions**: Creates temporary TTS session per utterance with speaker-specific voice

## Database Schema

**Sessions**: Session configuration and metadata
**Speakers**: Speaker information (from diarization)
**Tokens**: Individual transcription tokens (final and pending)
**Utterances**: Complete utterances (when `<end>` token received)

**Persistence Strategy**: Async writes, non-blocking critical path

