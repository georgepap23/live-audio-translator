# Live Audio Translation

Real-time speech-to-text transcription and translation system for live events, conferences, and multilingual conversations.

## What It Does

Captures live microphone audio, transcribes it in real-time, translates to target languages, and delivers synchronized captions and optional text-to-speech to audience members via web interface.

## Key Features

- **Real-time Transcription**: Low-latency speech-to-text with speaker diarization
- **Live Translation**: Automatic translation to 60+ languages
- **Streaming Text-to-Speech**: Progressive audio playback (MediaSource Extensions on desktop, Web Audio API on iOS)
- **Speaker-Specific Voices**: Each speaker gets a unique voice for TTS (e.g., Greek speakers use different voices)
- **Low Latency**: ~200-300ms from synthesis to audio playback (desktop and iOS, similar to YouTube/Spotify)
- **Cross-Platform**: Same low-latency experience on desktop, Android, and iOS Safari
- **Speaker Identification**: Automatic speaker diarization and labeling
- **Web Interface**: Panel capture page for speakers, audience page for viewers
- **Custom Vocabulary**: Support for domain-specific terms and names

## Models & Services

### Speech-to-Text (STT)
- **Provider**: Soniox
- **Model**: `stt-rt-preview` (real-time)
- **Features**: Speaker diarization, custom vocabulary, 60+ languages

### Translation
- **Provider**: Soniox (built-in)
- **Languages**: 60+ supported languages
- **Type**: Real-time incremental translation

### Text-to-Speech (TTS)
- **Provider**: ElevenLabs (optional)
- **SDK**: `@elevenlabs/elevenlabs-js` for streaming synthesis
- **Model**: `eleven_multilingual_v2`
- **Voice Selection**: Speaker-specific mapping based on target language and speaker number
- **Voices**: 
  - English: Rachel (multilingual fallback)
  - Greek Speaker 1: Stefanos (male)
  - Greek Speaker 2: Eleni (female)
  - Additional speakers cycle through available voices
- **Streaming**: Progressive audio playback (MediaSource Extensions on desktop/Android, Web Audio API on iOS)

## Audio Data Format

### Input (Microphone)
- **Format**: PCM 16-bit signed integer (`pcm_s16le`)
- **Sample Rate**: 16 kHz
- **Channels**: Mono (1 channel)
- **Chunk Size**: 1024 samples (~64ms latency)
- **Transport**: Binary WebSocket frames or base64 JSON

### Output (TTS)
- **Format**: MP3
- **Chunk Size**: 8KB minimum (buffered on server)
- **Transport**: Base64 encoded in JSON messages
- **Playback**:
  - Desktop/Android: MediaSource Extensions (MSE) for progressive streaming
  - iOS Safari: Web Audio API (`AudioContext`) with **frame-aligned chunk decoding** via `IOSAudioPlayer` library
- **MP3 Frame Parser**: Server-side frame boundary detection ensures complete frames sent to iOS (no broken audio)
- **Latency**: ~200-300ms from synthesis start to first audio (desktop and iOS)
- **Streaming**: Continuous playback as chunks arrive (no waiting for complete file)
- **iOS Optimized**: Same low-latency experience as desktop via Web Audio API with frame-aligned streaming

## Quick Start

See [docs/quick-start-guide.md](docs/quick-start-guide.md) for setup instructions.

```bash
# Install dependencies
npm install

# Configure environment
cp .env.example .env
# Add: SONIOX_API_KEY, DATABASE_URL, ELEVENLABS_API_KEY (optional)

# Initialize database
npm run db:push

# Start development servers
npm run dev:all
```

## Architecture

```
┌─────────────┐     ┌──────────────┐     ┌─────────────┐
│   Panel     │────▶│   Backend    │────▶│  Audience   │
│  (Speaker)  │     │  (Server)    │     │  (Viewers)  │
└─────────────┘     └──────────────┘     └─────────────┘
     │                     │                     │
     │ Audio (PCM)         │ STT + Translation   │ Captions + TTS
     │ WebSocket           │ SessionManager       │ WebSocket
     │                     │                     │
     │                     ▼                     │
     │              ┌──────────────┐            │
     │              │   Soniox      │            │
     │              │   ElevenLabs  │            │
     └──────────────▶   PostgreSQL  ◀────────────┘
```

## Project Structure

```
├── src/
│   ├── client/          # React frontend (Vite)
│   │   ├── pages/       # PanelCapturePage, AudiencePage
│   │   └── lib/         # AudioStreamer (audio capture)
│   ├── server/          # Node.js backend (Express)
│   │   ├── services/    # STT/TTS providers
│   │   ├── sessions/    # SessionManager
│   │   └── websocket/   # Panel/Audience handlers
│   └── shared/          # TypeScript types
├── prisma/              # Database schema
└── docs/                # Documentation
```

## Environment Variables

```bash
# Required
SONIOX_API_KEY=your_soniox_key
DATABASE_URL=postgresql://user:pass@localhost:5432/dbname

# Optional (for TTS)
ELEVENLABS_API_KEY=your_elevenlabs_key

# Optional (for mobile TTS via HTTPS)
NGROK_URL=https://your-ngrok-url.ngrok-free.app
```

### Mobile TTS Requirement

**iOS/Android devices require HTTPS for Text-to-Speech.** Desktop browsers work over HTTP.

To enable TTS on mobile, you need **two ngrok tunnels** (frontend + backend):

#### Quick Setup (Two Free Accounts)
1. Install ngrok: `brew install ngrok` (macOS)
2. Create **two** free ngrok accounts (different emails):
   - Account 1 (Frontend): https://dashboard.ngrok.com/signup
   - Account 2 (Backend): Sign up with different email
3. Get both authtokens and add to `ngrok.yml`:
   ```yaml
   authtoken_frontend: YOUR_FRONTEND_TOKEN
   authtoken_backend: YOUR_BACKEND_TOKEN
   ```
4. Start both tunnels:
   - Terminal 3: `./bin/start-ngrok-frontend.sh`
   - Terminal 4: `./bin/start-ngrok-backend.sh`
5. Add both HTTPS URLs to `.env`:
   ```bash
   NGROK_URL=https://frontend-url.ngrok-free.app
   VITE_BACKEND_URL=https://backend-url.ngrok-free.app
   ```
6. Restart servers - mobile TTS now works!

**Why two accounts?** Free ngrok limits one tunnel per account. Two accounts = two separate domains.

See [docs/quick-start-guide.md](docs/quick-start-guide.md) for detailed instructions.

## API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/sessions` | POST | Create session |
| `/api/sessions/:id` | GET | Get session |
| `/ws/panel/:id` | WS | Panel audio input |
| `/ws/audience/:id` | WS | Audience updates |

## Scripts

| Command | Description |
|--------|-------------|
| `npm run dev:all` | Start both servers |
| `npm run build` | Build for production |
| `npm run start-session` | Create session via CLI |
| `npm run db:studio` | Open database viewer |

## Documentation

- [Quick Start Guide](docs/quick-start-guide.md)
- [Pipeline Overview](docs/pipeline.md)

## License

MIT
