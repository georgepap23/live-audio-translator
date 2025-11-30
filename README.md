# Live Audio Translation

Real-time live captions and translation for conference events using Soniox Speech-to-Text API.

## Features

- **Live Captions**: Low-latency transcription with speaker diarization
- **Live Translation**: Real-time translation to 60+ languages
- **Custom Vocabulary**: Support for domain-specific terms, names, and brands
- **Final vs Non-final tokens**: Clear distinction between stable and draft text
- **WebSocket streaming**: Real-time updates to audience clients

## Project Structure

```
├── bin/                          # CLI tools
│   ├── start-session.ts          # Create sessions and generate QR codes
│   └── test-soniox.ts            # Test Soniox connection
├── src/
│   ├── client/                   # React frontend (Vite)
│   │   ├── src/
│   │   │   ├── main.tsx          # App entry point
│   │   │   ├── App.tsx           # Home page
│   │   │   ├── pages/
│   │   │   │   ├── PanelCapturePage.tsx  # Panel audio capture UI
│   │   │   │   └── AudiencePage.tsx      # Audience captions view
│   │   │   ├── components/
│   │   │   │   ├── CaptionDisplay.tsx    # Caption rendering
│   │   │   │   └── SettingsPanel.tsx     # Audience settings
│   │   │   ├── lib/
│   │   │   │   └── AudioStreamer.ts      # WebSocket audio streamer
│   │   │   └── styles/
│   │   │       └── global.css            # Global styles
│   │   ├── package.json
│   │   └── vite.config.ts
│   ├── server/
│   │   ├── app.ts                # Express server entry point
│   │   ├── config.ts             # Environment configuration
│   │   ├── db/
│   │   │   └── client.ts         # Prisma client
│   │   ├── routes/
│   │   │   └── sessions.ts       # REST API for sessions
│   │   ├── services/
│   │   │   └── stt/              # STT provider abstraction
│   │   │       ├── index.ts
│   │   │       ├── stt-provider.ts     # Provider interface
│   │   │       ├── stt-factory.ts      # Provider factory
│   │   │       └── soniox-stt-service.ts  # Soniox implementation
│   │   ├── sessions/
│   │   │   └── session-manager.ts  # Session lifecycle management
│   │   └── websocket/
│   │       ├── panel-socket.ts   # Panel audio input handler
│   │       └── audience-socket.ts # Audience client handler
│   └── shared/
│       └── types.ts              # Shared TypeScript types
├── prisma/
│   └── schema.prisma             # Database schema
├── docs/
│   └── features.md               # Feature documentation
└── package.json
```

## Prerequisites

- Node.js 18+
- PostgreSQL database
- Soniox API key (get one at https://soniox.com)

## Setup

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment:**
   ```bash
   cp .env.example .env
   # Edit .env with your settings:
   # - SONIOX_API_KEY: Your Soniox API key
   # - DATABASE_URL: PostgreSQL connection string
   ```

3. **Set up database:**
   ```bash
   npm run db:push
   ```

4. **Start the server:**
   ```bash
   npm run dev
   ```

## Usage

### Quick Start (Frontend + Backend)

1. **Start the backend server:**
   ```bash
   npm run dev
   ```

2. **Start the frontend dev server:**
   ```bash
   npm run dev:client
   ```

3. **Create a session:**
   ```bash
   npm run start-session -- \
     --input-lang en \
     --target-lang el \
     --session-name "AI Panel" \
     --terms "Soniox,WCAG,LLM"
   ```

4. **Open the Panel Capture URL** on the machine with the microphone (e.g., `http://localhost:5173/panel/{sessionId}`)

5. **Share the Audience URL** with attendees or display the QR code (e.g., `http://localhost:5173/session/{sessionId}`)

6. **Click "Start Streaming"** on the Panel page and grant microphone permission

### Production Build

```bash
# Build both server and client
npm run build

# Start production server
npm run start
```

### Backend Only (Terminal Output)

1. **Start the server:**
   ```bash
   npm run dev
   ```

2. **Create a session:**
   ```bash
   npm run start-session -- \
     --input-lang en \
     --target-lang el \
     --session-name "AI Panel" \
     --terms "Soniox,WCAG,LLM"
   ```

3. **Test Soniox connection:**
   ```bash
   npm run test-soniox
   ```

4. **Test with audio file:**
   ```bash
   npm run test-soniox -- --audio path/to/audio.pcm --input-lang en --target-lang el
   ```

### API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET | Health check |
| `/api/sessions` | POST | Create new session |
| `/api/sessions/:id` | GET | Get session details |
| `/api/sessions/:id/end` | POST | End a session |
| `/ws/panel/:sessionId` | WS | Panel audio input |
| `/ws/audience/:sessionId` | WS | Audience updates |

### CLI Options

```bash
npm run start-session -- [options]

Options:
  -i, --input-lang <code>   Input/spoken language (required)
  -t, --target-lang <code>  Target translation language
  -n, --session-name <name> Session name (default: "Live Session")
  --terms <terms>           Comma-separated context terms
  --two-way                 Enable two-way translation
  --lang-a <code>           First language for two-way
  --lang-b <code>           Second language for two-way
  --server-url <url>        Backend URL (default: http://localhost:3000)
  --no-qr                   Don't generate QR code
  --qr-terminal             Print QR code to terminal
```

## Architecture

### Provider-Agnostic Design

The STT service layer is designed to be provider-agnostic:

- `SttProvider` interface defines the contract
- `SonioxSttProvider` implements Soniox-specific logic
- `getSttProvider()` factory returns the configured provider
- Switch providers via `STT_PROVIDER` environment variable

### WebSocket Protocol

**Panel → Server:**
- `start_streaming`: Begin STT session (includes `audioFormat`: `webm_opus` or `pcm_s16le`)
- `stop_streaming`: End STT session
- `audio_chunk`: Base64-encoded audio (for JSON mode)
- Binary frames: Direct audio chunks (for binary mode)

**Server → Audience:**
- `state`: Initial session state with recent tokens
- `tokens`: Incremental token updates
- `utterance_finalized`: Complete utterance
- `session_ended`: Session has ended

### Frontend Pages

**Panel Capture Page** (`/panel/:sessionId`)
- Audio level visualization
- Start/Stop streaming controls
- Session info display
- Audience URL sharing

**Audience Page** (`/session/:sessionId`)
- Live caption display with speaker labels
- Settings panel:
  - Display mode: Original, Translation, Both
  - Caption mode: Show live updates or final only
  - Font size: Small, Medium, Large
- Auto-reconnect on disconnect

### Token Types

Tokens from Soniox include:
- `isFinal`: `true` = stable, `false` = may change
- `translationStatus`: `NONE`, `ORIGINAL`, or `TRANSLATION`
- `speaker`: Speaker ID for diarization
- `language`: Detected language code

## Development Stages

- [x] **Stage 1**: Backend server with terminal output
- [x] **Stage 2**: Web frontend (audience + panel capture)
- [ ] **Stage 3**: Docker deployment

## Scripts

| Script | Description |
|--------|-------------|
| `npm run dev` | Start backend dev server |
| `npm run dev:client` | Start frontend dev server |
| `npm run dev:all` | Start both servers concurrently |
| `npm run build` | Build both server and client |
| `npm run start` | Run production server |
| `npm run start-session` | Create new session via CLI |
| `npm run test-soniox` | Test Soniox connection |
| `npm run db:push` | Push Prisma schema to database |
| `npm run db:studio` | Open Prisma Studio |
| `npm run client:install` | Install client dependencies |

## License

MIT
