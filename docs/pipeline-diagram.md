# Live Audio Translation - Complete Pipeline Diagram

## System Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           CLIENT LAYER                                       │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                               │
│  ┌──────────────┐              ┌──────────────┐                             │
│  │ Panel Client │              │ Audience     │                             │
│  │ (Browser)    │              │ Clients      │                             │
│  │              │              │ (Browsers)   │                             │
│  │ - Captures   │              │ - View       │                             │
│  │   audio      │              │   captions   │                             │
│  │ - Streams    │              │ - View       │                             │
│  │   to server  │              │   translations│                             │
│  └──────┬───────┘              └──────┬───────┘                             │
│         │                            │                                       │
│         │ WebSocket                  │ WebSocket                             │
│         │ ws://.../ws/panel/:id     │ ws://.../ws/audience/:id             │
│         │                            │                                       │
└─────────┼────────────────────────────┼───────────────────────────────────────┘
          │                            │
          │                            │
          ▼                            ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                        BACKEND SERVER                                        │
│                    (Express + WebSocket Server)                              │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                               │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │                    HTTP Server (Port 3000)                           │   │
│  │  ┌───────────────────────────────────────────────────────────────┐  │   │
│  │  │  Express App                                                   │  │   │
│  │  │  ┌─────────────────────────────────────────────────────────┐  │  │   │
│  │  │  │  REST API Routes                                         │  │  │   │
│  │  │  │  POST   /api/sessions        → Create session            │  │  │   │
│  │  │  │  GET    /api/sessions/:id    → Get session               │  │  │   │
│  │  │  │  POST   /api/sessions/:id/end → End session              │  │  │   │
│  │  │  │  GET    /health               → Health check             │  │  │   │
│  │  │  └─────────────────────────────────────────────────────────┘  │  │   │
│  │  │                                                                │  │   │
│  │  │  ┌─────────────────────────────────────────────────────────┐  │  │   │
│  │  │  │  WebSocket Upgrade Handler                               │  │  │   │
│  │  │  │  Routes: /ws/panel/:id    → handlePanelSocket()         │  │  │   │
│  │  │  │          /ws/audience/:id → handleAudienceSocket()      │  │  │   │
│  │  │  └─────────────────────────────────────────────────────────┘  │  │   │
│  │  └───────────────────────────────────────────────────────────────┘  │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                                                               │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │                    Session Manager                                    │   │
│  │  ┌───────────────────────────────────────────────────────────────┐  │   │
│  │  │  Active Sessions (In-Memory Map)                              │  │  │   │
│  │  │  - Session state                                              │  │  │   │
│  │  │  - Token buffers (final + pending)                            │  │  │   │
│  │  │  - WebSocket connections (panel + audience)                   │  │  │   │
│  │  │  - Speaker tracking                                            │  │  │   │
│  │  └───────────────────────────────────────────────────────────────┘  │   │
│  │                                                                      │   │
│  │  Methods:                                                           │   │
│  │  - createSession()     → Creates DB record + in-memory state        │   │
│  │  - startStreaming()    → Initializes Soniox connection             │   │
│  │  - sendAudio()         → Forwards audio to Soniox                  │   │
│  │  - handleTokens()      → Processes Soniox tokens                    │   │
│  │  - addAudienceClient() → Subscribes client to session              │   │
│  │  - broadcastToAudience() → Sends tokens to all viewers             │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                                                               │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │                    STT Service Layer                                 │   │
│  │  ┌───────────────────────────────────────────────────────────────┐  │   │
│  │  │  STT Provider Interface                                        │  │  │   │
│  │  │  ┌─────────────────────────────────────────────────────────┐  │  │   │
│  │  │  │  SonioxSttProvider                                       │  │  │   │
│  │  │  │  - createSession() → Opens Soniox WebSocket             │  │  │   │
│  │  │  │  - Sends config JSON                                     │  │  │   │
│  │  │  │  - Streams binary audio                                  │  │  │   │
│  │  │  │  - Receives token JSON                                    │  │  │   │
│  │  │  │  - Emits events (tokens, error, finished)                │  │  │   │
│  │  │  └─────────────────────────────────────────────────────────┘  │  │   │
│  │  └───────────────────────────────────────────────────────────────┘  │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                                                               │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │                    Database Layer (Prisma)                            │   │
│  │  - Session records                                                    │   │
│  │  - Speaker records                                                    │   │
│  │  - Token records                                                      │   │
│  │  - Utterance records                                                   │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                                                               │
└─────────────────────────────────────────────────────────────────────────────┘
          │
          │ WebSocket
          │ wss://stt-rt.soniox.com/transcribe-websocket
          │
          ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                    EXTERNAL API (Soniox)                                    │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                               │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │  Soniox Real-time STT + Translation API                             │   │
│  │                                                                       │   │
│  │  Receives:                                                           │   │
│  │  1. JSON Config (model, audio_format, translation, etc.)            │   │
│  │  2. Binary PCM Audio (16-bit, mono, 16kHz)                           │   │
│  │                                                                       │   │
│  │  Returns:                                                           │   │
│  │  - JSON with tokens array                                            │   │
│  │  - is_final flag (draft vs stable)                                   │   │
│  │  - translation_status (original/translation)                        │   │
│  │  - speaker labels (diarization)                                     │   │
│  │  - language detection                                                │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                                                               │
└─────────────────────────────────────────────────────────────────────────────┘
```

## Complete Data Flow Sequence

### 1. Session Creation Flow

```
CLI (start-session)
    │
    │ HTTP POST
    ▼
┌─────────────────┐
│ POST /api/sessions │
│ (REST API)        │
└────────┬──────────┘
         │
         ▼
┌─────────────────────┐
│ Session Manager     │
│ createSession()     │
└────────┬────────────┘
         │
         ├──→ Prisma → PostgreSQL (INSERT Session)
         │
         └──→ In-Memory Map (ActiveSession)
         │
         ▼
┌─────────────────────┐
│ Response:           │
│ - sessionId         │
│ - audienceUrl       │
│ - panelCaptureUrl   │
└─────────────────────┘
```

### 2. Panel Audio Streaming Flow

```
Panel Browser
    │
    │ WebSocket: ws://localhost:3000/ws/panel/:sessionId
    ▼
┌─────────────────────┐
│ handlePanelSocket() │
│ (WebSocket Handler) │
└────────┬────────────┘
         │
         ├──→ Binary Frame? → sessionManager.sendAudio()
         │
         └──→ JSON {type: "audio_chunk"}? → Decode base64 → sendAudio()
         │
         ▼
┌─────────────────────┐
│ Session Manager     │
│ sendAudio()         │
└────────┬────────────┘
         │
         ▼
┌─────────────────────┐
│ SonioxSttSession    │
│ sendAudio()         │
└────────┬────────────┘
         │
         │ WebSocket Binary Frame
         ▼
┌─────────────────────┐
│ Soniox API          │
│ (Processes audio)   │
└─────────────────────┘
```

### 3. Token Processing & Broadcasting Flow

```
Soniox API
    │
    │ WebSocket JSON Response
    │ {
    │   "tokens": [
    │     {"text": "Hello", "is_final": false, ...},
    │     {"text": " world", "is_final": true, ...}
    │   ]
    │ }
    ▼
┌─────────────────────┐
│ SonioxSttSession    │
│ handleMessage()     │
│ convertTokens()     │
└────────┬────────────┘
         │
         │ Emits 'tokens' event
         ▼
┌─────────────────────┐
│ Session Manager     │
│ handleTokens()      │
└────────┬────────────┘
         │
         ├──→ Store final tokens → Prisma → PostgreSQL
         │
         ├──→ Update token buffers (final + pending)
         │
         ├──→ Create/update speakers → Prisma
         │
         └──→ broadcastToAudience()
         │
         ▼
┌─────────────────────┐
│ Audience WebSockets │
│ (All connected)     │
└────────┬────────────┘
         │
         │ JSON: {type: "tokens", tokens: [...]}
         ▼
┌─────────────────────┐
│ Audience Browsers   │
│ (Display captions)  │
└─────────────────────┘
```

### 4. Audience Connection Flow

```
Audience Browser
    │
    │ WebSocket: ws://localhost:3000/ws/audience/:sessionId
    ▼
┌─────────────────────┐
│ handleAudienceSocket()│
│ (WebSocket Handler)  │
└────────┬─────────────┘
         │
         ▼
┌─────────────────────┐
│ Session Manager     │
│ addAudienceClient() │
└────────┬────────────┘
         │
         ├──→ Add to audienceClients Set
         │
         └──→ Send initial state:
         │    {
         │      type: "state",
         │      session: {...},
         │      recentTokens: [...]
         │    }
         │
         ▼
┌─────────────────────┐
│ Audience Browser    │
│ (Receives state)    │
└─────────────────────┘
```

## Message Formats

### Panel → Server

**Binary Audio (Method A):**
```
WebSocket Binary Frame: [raw PCM bytes]
```

**JSON Audio (Method B):**
```json
{
  "type": "audio_chunk",
  "sessionId": "abc-123",
  "chunk": "base64_encoded_pcm..."
}
```

**Control Messages:**
```json
{"type": "start_streaming", "sessionId": "abc-123"}
{"type": "stop_streaming", "sessionId": "abc-123"}
```

### Server → Panel

```json
{"type": "connected", "sessionId": "abc-123"}
{"type": "streaming_started"}
{"type": "streaming_stopped"}
{"type": "error", "message": "..."}
```

### Server → Soniox

**Config (First Message):**
```json
{
  "api_key": "...",
  "model": "stt-rt-preview",
  "audio_format": "pcm_s16le",
  "sample_rate": 16000,
  "num_channels": 1,
  "language_hints": ["en"],
  "context": ["Soniox", "WCAG"],
  "enable_speaker_diarization": true,
  "translation": {
    "type": "one_way",
    "target_language": "el"
  }
}
```

**Audio:**
```
WebSocket Binary Frame: [raw PCM bytes]
```

### Soniox → Server

```json
{
  "tokens": [
    {
      "text": "Hello",
      "start_ms": 0,
      "end_ms": 500,
      "is_final": false,
      "speaker": "1",
      "translation_status": "original"
    },
    {
      "text": "Γεια",
      "is_final": false,
      "translation_status": "translation"
    }
  ],
  "audio_final_proc_ms": 500
}
```

### Server → Audience

**Initial State:**
```json
{
  "type": "state",
  "session": {
    "id": "abc-123",
    "name": "AI Panel",
    "status": "ACTIVE",
    "inputLanguage": "en",
    "translationType": "ONE_WAY"
  },
  "recentTokens": [...]
}
```

**Token Updates:**
```json
{
  "type": "tokens",
  "tokens": [
    {
      "text": "Hello",
      "isFinal": false,
      "speaker": "1",
      "translationStatus": "ORIGINAL"
    }
  ]
}
```

**Utterance Finalized:**
```json
{
  "type": "utterance_finalized",
  "utteranceId": "uuid",
  "text": "Hello world",
  "translatedText": "Γεια σας κόσμε",
  "speaker": "Speaker 1"
}
```

## Component Interactions

```
┌─────────────┐
│   CLI       │──HTTP POST──→┌──────────────┐
│             │              │ REST API      │
└─────────────┘              └──────┬───────┘
                                     │
                                     ▼
                            ┌─────────────────┐
                            │ Session Manager │
                            └────┬──────┬─────┘
                                 │      │
        ┌────────────────────────┘      └──────────────────┐
        │                                                  │
        ▼                                                  ▼
┌──────────────┐                                  ┌──────────────┐
│ Panel Socket │                                  │Audience Socket│
└──────┬───────┘                                  └──────┬───────┘
       │                                                  │
       │ Audio Chunks                                    │ Token Updates
       │                                                  │
       ▼                                                  ▼
┌──────────────┐                                  ┌──────────────┐
│ STT Provider │                                  │Broadcast List │
│ (Soniox)     │                                  │(All Audience) │
└──────┬───────┘                                  └───────────────┘
       │
       │ WebSocket
       │
       ▼
┌──────────────┐
│ Soniox API   │
└──────┬───────┘
       │
       │ Tokens
       │
       ▼
┌──────────────┐
│ Session Mgr  │──→ Prisma ──→ PostgreSQL
│ (Process)    │
└──────────────┘
```

## Key Points

1. **Single HTTP Server**: Express handles both REST API and WebSocket upgrades
2. **Two WebSocket Types**: Panel (input) and Audience (output) on different paths
3. **Session Manager**: Central orchestrator managing state, connections, and routing
4. **Provider Abstraction**: STT provider is swappable (currently Soniox)
5. **Dual Storage**: In-memory for active state, PostgreSQL for persistence
6. **Real-time Broadcasting**: Tokens from Soniox are immediately broadcast to all audience clients

