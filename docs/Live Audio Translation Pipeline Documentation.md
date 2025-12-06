# Live Audio Translation Pipeline Documentation

## System Overview

The pipeline processes live microphone audio, transcribes it, translates it, and displays captions to the audience in real time.

---

## 1. PanelCapturePage (Frontend - React Component)

**Description:** React UI component that captures microphone audio and streams it to the backend.

### Data Flow

- **Receives from:** User microphone (browser `getUserMedia` API)
- **Sends to:** Backend WebSocket (`ws://localhost:3000/ws/panel/:sessionId`)

### Processing Steps

1. User clicks "Start Streaming" → creates `AudioStreamer` instance
2. Requests microphone permission (browser prompt)
3. Connects to backend WebSocket
4. Sends `start_streaming` JSON message
5. Waits for `streaming_started` confirmation
6. Begins streaming audio chunks

### Time Estimates

- Microphone permission prompt: **~1-3 seconds** (user-dependent)
- WebSocket connection: **~50-200ms** (network-dependent)
- `start_streaming` → `streaming_started` round-trip: **~100-500ms** (includes backend STT initialization)

### Connection Type

WebSocket (persistent bidirectional)

### Optimization Potential

- ✅ **Can optimize:** WebSocket connection can be pre-established
- ❌ **Fixed:** Microphone permission is browser-controlled
- ✅ **Can optimize:** Can reduce confirmation wait with better backend initialization

---

## 2. AudioStreamer (Frontend - Audio Processing Class)

**Description:** Captures microphone audio, converts it to PCM format, and streams binary audio data over WebSocket.

**OPTIMIZED (Phase 1):** Reduced buffer size from 4096 to 1024 samples for lower latency (~64ms vs ~256ms).

### Data Flow

- **Receives from:** Browser `MediaStream` (microphone)
- **Sends to:** Backend WebSocket (binary PCM frames or base64)

### Processing Steps

1. Creates `AudioContext` (16kHz sample rate)
2. **OPTIMIZED:** Creates `ScriptProcessorNode` (configurable buffer size, default: **1024 samples**)
3. Captures Float32 audio samples from microphone
4. Converts Float32 → Int16 PCM (`pcm_s16le` format)
   - Clamps values to [-1, 1]
   - Converts: `sample < 0 ? sample * 0x8000 : sample * 0x7FFF`
5. **NEW:** Accumulates samples in buffer (simul-translator pattern)
6. Sends chunks when threshold reached (default: immediately at 1024 samples)
7. **OPTIMIZED:** Pre-establishes WebSocket connection (eliminates connection delay)

### Configuration Options

- `bufferSize`: 1024 (default, ~64ms) | 2048 (~128ms) | 4096 (~256ms, legacy)
- `useBase64`: false (binary, default) | true (base64 JSON, +33% size)
- `preConnect`: true (default, lower latency) | false (connect on start)
- `targetChunkSize`: undefined (send immediately) | number (accumulate before sending)

### Time Estimates (UPDATED)

- AudioContext creation: **~10-50ms**
- PCM conversion per chunk (1024 samples): **~0.1-1ms** (CPU-bound)
- **OPTIMIZED:** Chunk generation frequency: **~64ms per chunk** (1024 samples ÷ 16000 Hz) - **192ms improvement**
- **OPTIMIZED:** WebSocket pre-connection: **~0ms** (already connected) - **50-200ms improvement**
- Buffer delay (if streaming not confirmed): **Minimal** (pre-connection eliminates this)

**Total latency reduction: ~240-390ms** (compared to previous implementation)

### Connection Type

WebSocket (binary frames or base64 JSON)

### Optimizations Applied

- ✅ **DONE:** Reduced buffer size from 4096 to 1024 samples (~192ms reduction)
- ✅ **DONE:** Pre-establish WebSocket connection (~50-200ms reduction)
- ✅ **DONE:** Buffer accumulation pattern for flexible chunking
- ✅ **DONE:** Configurable options for fine-tuning
- ⚙️ **Future:** Use `AudioWorkletNode` instead of `ScriptProcessorNode` (better performance, complex migration)

---

## 3. Panel WebSocket Handler (Backend - `panel-socket.ts`)

**Description:** Handles WebSocket connections from panel clients, receives audio chunks, and routes them to SessionManager.

### Data Flow

- **Receives from:** Frontend `AudioStreamer` (WebSocket binary frames or JSON messages)
- **Sends to:** `SessionManager.sendAudio()` → STT provider

### Processing Steps

1. Extracts `sessionId` from WebSocket URL path
2. Validates session exists
3. Sends `connected` confirmation
4. Listens for messages:
   - **JSON messages** (`start_streaming`, `stop_streaming`): Routes to `SessionManager`
   - **Binary frames**: Directly forwards to `SessionManager.sendAudio()`
5. Handles connection cleanup on close

### Time Estimates

- Session validation: **~1-5ms** (in-memory lookup)
- JSON parsing: **~0.1-1ms**
- Binary frame forwarding: **~0.1-1ms** (pass-through, no processing)

### Connection Type

WebSocket (Node.js `ws` library)

### Optimization Potential

- ✅ **Can optimize:** Session lookup can be cached
- ❌ **Fixed:** WebSocket message handling is already minimal overhead
- ✅ **Can optimize:** Batch small audio chunks if needed (not currently done)

---

## 4. SessionManager (Backend - `session-manager.ts`)

**Description:** Central orchestrator that manages session lifecycle, STT connections, token processing, database persistence, and audience broadcasting.

### Data Flow

- **Receives from:**
  - `PanelSocket` (audio chunks)
  - `SonioxSttSession` (token events)
- **Sends to:**
  - `SonioxSttSession.sendAudio()` (audio chunks)
  - `broadcastToAudience()` (token updates)
  - PostgreSQL database (tokens, utterances, speakers)

### Processing Steps

#### 4a. Audio Forwarding (`sendAudio()`)

- Validates session is streaming
- Forwards audio chunk to `sttSession.sendAudio()`
- **Time:** **~0.1-1ms** (direct pass-through)

#### 4b. Token Processing (`handleTokens()`)

1. Processes speaker information (creates/fetches speaker in DB)
2. Separates final vs pending tokens
3. Stores final tokens in database (`prisma.token.createMany()`)
4. Accumulates tokens in `utteranceBuffer`
5. Checks for `<end>` token → triggers `finalizeUtterances()`
6. Broadcasts tokens to all audience clients

### Time Estimates

- Speaker lookup/creation: **~10-50ms** (database query)
- Token storage: **~5-20ms** (bulk insert, `skipDuplicates: true`)
- Utterance finalization (when `<end>` received): **~50-200ms** (grouping + DB write)
- Audience broadcast: **~1-5ms per client** (JSON serialization + WebSocket send)

### Connection Type

- Internal function calls (synchronous)
- Database: Prisma ORM → PostgreSQL (TCP)
- Audience: WebSocket (Node.js `ws`)

### Optimization Potential

- ✅ **Can optimize:** Batch database writes (currently done for tokens)
- ✅ **Can optimize:** Cache speaker lookups in memory
- ✅ **Can optimize:** Parallelize database operations
- ❌ **Fixed:** Database write latency depends on PostgreSQL performance
- ✅ **Can optimize:** Use connection pooling for database

---

## 5. SonioxSttSession (Backend - `soniox-stt-service.ts`)

**Description:** Manages WebSocket connection to Soniox Real-time API, sends audio chunks, receives token responses, and converts them to internal format.

### Data Flow

- **Receives from:** `SessionManager.sendAudio()` (binary PCM frames)
- **Sends to:** Soniox WebSocket API (`wss://api.soniox.com/v1/transcribe_rt`)
- **Receives from:** Soniox API (JSON token responses)
- **Sends to:** `SessionManager` (via `'tokens'` event)

### Processing Steps

#### 5a. Connection & Configuration

1. Connects to Soniox WebSocket
2. Sends JSON configuration message:

```json
{
  "api_key": "...",
  "model": "en_v2_low_latency",
  "audio_format": "pcm_s16le",
  "sample_rate": 16000,
  "num_channels": 1,
  "enable_speaker_diarization": true,
  "enable_language_identification": true,
  "translation": {
    "type": "one_way",
    "target_language": "el"
  }
}
```

3. Waits for connection confirmation

**Time Estimates:**

- WebSocket connection to Soniox: **~100-500ms** (network + TLS handshake)
- Config message send: **~1-5ms**
- Soniox processing config: **~50-200ms** (Soniox-side, not controllable)

#### 5b. Audio Streaming

- Forwards binary PCM frames directly to Soniox (no processing)
- **Time:** **~0.1-1ms** (pass-through)

#### 5c. Token Reception & Conversion

1. Receives JSON message from Soniox
2. Parses JSON response
3. Converts Soniox token format → internal `SttToken` format
4. Emits `'tokens'` event to `SessionManager`

**Time Estimates:**

- JSON parsing: **~0.5-2ms**
- Token conversion: **~0.1-1ms per token**
- Event emission: **~0.1ms** (synchronous)

### Connection Type

WebSocket (TLS/WSS) to Soniox API

### Optimization Potential

- ❌ **Fixed:** Soniox API latency is external (not controllable)
- ❌ **Fixed:** Soniox processing time depends on their infrastructure
- ✅ **Can optimize:** Token conversion is already minimal overhead
- ✅ **Can optimize:** Batch token events if needed (currently emits immediately)

---

## 6. Soniox API (External Service)

**Description:** Cloud-based speech-to-text and translation service that processes audio streams in real time.

### Data Flow

- **Receives from:** `SonioxSttSession` (binary PCM audio frames + config)
- **Sends to:** `SonioxSttSession` (JSON token responses)

### Processing Steps

1. Receives configuration → initializes STT model
2. Processes incoming audio frames (ASR + speaker diarization + translation)
3. Generates tokens with:
   - `text`: Word/subword text
   - `is_final`: Boolean (false = interim, true = final)
   - `speaker`: Speaker ID ("1", "2", etc.)
   - `translation_status`: "original" or "translation"
   - `start_ms`, `end_ms`: Timing information
4. Sends token batches via WebSocket

### Time Estimates

- Initial processing latency: **~200-1000ms** (model initialization)
- Token generation latency: **~100-500ms per token batch** (ASR processing)
- Translation latency: **~200-800ms additional** (if translation enabled)
- **Total end-to-end latency (audio → first token): ~300-1500ms**

### Connection Type

WebSocket (TLS/WSS)

### Optimization Potential

- ❌ **Fixed:** Soniox API latency is external and not controllable
- ❌ **Fixed:** Processing time depends on Soniox infrastructure
- ✅ **Can optimize:** Use lower-latency models (e.g., `en_v2_low_latency` - already used)
- ✅ **Can optimize:** Adjust `enable_endpoint_detection` settings (may affect latency)

---

## 7. Database (PostgreSQL via Prisma)

**Description:** Stores session metadata, speakers, tokens, and finalized utterances for persistence and historical access.

### Data Flow

- **Receives from:** `SessionManager` (Prisma ORM writes)
- **Sends to:** `SessionManager` (Prisma ORM reads)

### Processing Steps

#### 7a. Token Storage

- Bulk insert via `prisma.token.createMany()` with `skipDuplicates: true`
- **Time:** **~5-20ms per batch** (depends on batch size)

#### 7b. Speaker Creation

- `prisma.speaker.create()` or `findUnique()` (if duplicate)
- **Time:** **~10-50ms per operation**

#### 7c. Utterance Finalization

- `prisma.utterance.create()` + `prisma.token.updateMany()` (link tokens to utterance)
- **Time:** **~50-200ms per utterance** (2 database operations)

### Connection Type

TCP (PostgreSQL protocol via Prisma)

### Optimization Potential

- ✅ **Can optimize:** Connection pooling (Prisma handles this)
- ✅ **Can optimize:** Batch operations (already done for tokens)
- ✅ **Can optimize:** Index optimization (already indexed on `sessionId`, `isFinal`, etc.)
- ✅ **Can optimize:** Use transactions for utterance creation (currently separate operations)
- ❌ **Fixed:** Database write latency depends on hardware/network

---

## 8. Audience WebSocket Handler (Backend - `audience-socket.ts`)

**Description:** Manages WebSocket connections from audience clients, subscribes them to session updates, and sends token/state messages.

### Data Flow

- **Receives from:** `SessionManager.broadcastToAudience()` (token updates)
- **Sends to:** Audience clients (WebSocket JSON messages)

### Processing Steps

1. Extracts `sessionId` from WebSocket URL
2. Calls `SessionManager.addAudienceClient()` (subscribes to session)
3. Receives initial state from `SessionManager` (session info + recent tokens)
4. Forwards token updates from `SessionManager` broadcasts

### Time Estimates

- Session subscription: **~1-5ms** (in-memory operation)
- Initial state send: **~1-5ms** (JSON serialization + WebSocket send)
- Token broadcast: **~1-5ms per client** (JSON serialization + WebSocket send)

### Connection Type

WebSocket (Node.js `ws` library)

### Optimization Potential

- ✅ **Can optimize:** Batch multiple token updates into single message (currently sends immediately)
- ❌ **Fixed:** WebSocket send latency is minimal
- ✅ **Can optimize:** Compress JSON messages for large token batches (not currently done)

---

## 9. AudiencePage (Frontend - React Component)

**Description:** React UI component that displays live captions and translations to audience members, grouped by speaker.

### Data Flow

- **Receives from:** Backend WebSocket (`ws://localhost:3000/ws/audience/:sessionId`)
- **Sends to:** Browser DOM (rendered captions)

### Processing Steps

#### 9a. WebSocket Connection

1. Connects to backend WebSocket
2. Receives initial `state` message (session info + recent tokens)
3. Listens for `tokens` messages (incremental updates)

**Time Estimates:**

- WebSocket connection: **~50-200ms** (network-dependent)
- Initial state processing: **~1-10ms** (depends on token count)

#### 9b. Token Processing (`processTokens()`)

1. Separates final vs pending tokens
2. Groups tokens by speaker
3. Separates original vs translated tokens
4. Joins tokens into text strings
5. Updates `speakerCards` state (creates/updates messages)
6. Handles duplicate detection
7. Marks new messages with `isNew` flag (for highlight effect)

**Time Estimates:**

- Token grouping: **~0.1-1ms per token**
- State update: **~1-5ms** (React state update + re-render)
- DOM update: **~5-20ms** (React reconciliation + paint)

#### 9c. Rendering

- Renders speaker cards with messages
- Applies CSS styling (colors, fonts, layout)
- Auto-scrolls to bottom on new messages

**Time Estimates:**

- React render: **~5-20ms** (depends on message count)
- Browser paint: **~5-16ms** (target: 60fps = 16.67ms per frame)

### Connection Type

WebSocket (browser WebSocket API)

### Optimization Potential

- ✅ **Can optimize:** Use `React.memo()` for speaker cards (reduce re-renders)
- ✅ **Can optimize:** Virtualize long message lists (not currently done)
- ✅ **Can optimize:** Debounce state updates (currently updates immediately)
- ❌ **Fixed:** Browser paint time depends on CSS complexity (already optimized)
- ✅ **Can optimize:** Use `requestAnimationFrame` for smooth scrolling

---

## End-to-End Latency Summary

### Total Pipeline Latency (Audio → Display) - UPDATED AFTER PHASE 1 OPTIMIZATION

#### Before Optimization:
1. **Audio Capture → Backend:** ~256ms (chunk generation) + ~50-200ms (network) = **~300-450ms**
2. **Backend → Soniox:** ~0.1-1ms (forwarding) = **~0.1-1ms**
3. **Soniox Processing:** ~300-1500ms (ASR + translation) = **~300-1500ms**
4. **Soniox → Backend:** ~1-5ms (network) = **~1-5ms**
5. **Backend Processing:** ~10-50ms (token storage + broadcast) = **~10-50ms**
6. **Backend → Audience:** ~1-5ms (WebSocket send) = **~1-5ms**
7. **Audience Processing:** ~1-10ms (token processing + state update) = **~1-10ms**
8. **DOM Update:** ~5-20ms (React render + paint) = **~5-20ms**

**Total Before: ~618-2041ms (0.6-2 seconds)**

#### After Phase 1 Optimization:
1. **Audio Capture → Backend:** **~64ms** (chunk generation, **-192ms**) + **~0ms** (pre-connected, **-50-200ms**) = **~64ms** ⚡
2. **Backend → Soniox:** ~0.1-1ms (forwarding) = **~0.1-1ms**
3. **Soniox Processing:** ~300-1500ms (ASR + translation) = **~300-1500ms**
4. **Soniox → Backend:** ~1-5ms (network) = **~1-5ms**
5. **Backend Processing:** ~10-50ms (token storage + broadcast) = **~10-50ms**
6. **Backend → Audience:** ~1-5ms (WebSocket send) = **~1-5ms**
7. **Audience Processing:** ~1-10ms (token processing + state update) = **~1-10ms**
8. **DOM Update:** ~5-20ms (React render + paint) = **~5-20ms**

**Total After Phase 1: ~382-1651ms (0.4-1.7 seconds)** ⚡

**Improvement: 236-390ms reduction (20-38% faster)** 🎉

### Optimization Status

#### Phase 1 (COMPLETED) ✅
- ✅ **DONE:** Reduced buffer size (1024 samples, ~192ms improvement)
- ✅ **DONE:** Pre-establish WebSocket connections (~50-200ms improvement)
- ✅ **DONE:** Buffer accumulation pattern
- ✅ **DONE:** Configurable chunking options

#### Future Optimizations
- ⚙️ **Can reduce:** Batch token updates (trade-off: slightly higher latency for better throughput)
- ❌ **Fixed:** Soniox API latency is the largest component and not controllable
- ⚙️ **Can reduce:** Use faster database operations (connection pooling, transactions)
- ⚙️ **Can reduce:** Optimize React rendering (memoization, virtualization)
- ⚙️ **Advanced:** AudioWorkletNode instead of ScriptProcessorNode

---

This documentation covers the pipeline from microphone capture to audience display, including processing steps, time estimates, connection types, and optimization potential for each component.
