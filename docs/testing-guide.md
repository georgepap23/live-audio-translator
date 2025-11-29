# Testing Guide

## View Database with Prisma Studio

```bash
npm run db:studio
```

Opens a web interface at `http://localhost:5555` where you can:
- Browse all tables (Session, Speaker, Token, Utterance)
- View data in real-time
- Edit records
- See relationships between tables

## Live Testing Options

### Option 1: Test with Audio File

**Requirements:**
- Audio file in raw PCM format (16-bit, mono, 16kHz)
- Or convert from WAV/MP3 to PCM

**Convert audio to PCM:**
```bash
# Using ffmpeg (install: brew install ffmpeg)
ffmpeg -i input.wav -ar 16000 -ac 1 -f s16le -acodec pcm_s16le output.pcm

# Or from microphone (record 10 seconds)
ffmpeg -f avfoundation -i ":0" -ar 16000 -ac 1 -f s16le -t 10 test.pcm
```

**Run test:**
```bash
npm run test-soniox -- --audio test.pcm --input-lang en --target-lang el
```

### Option 2: Test Connection Only

```bash
npm run test-soniox
```

Tests WebSocket connection to Soniox without audio.

### Option 3: Create Session and Monitor

**Terminal 1 - Start server:**
```bash
npm run dev
```

**Terminal 2 - Create session:**
```bash
npm run start-session -- -i en -t el -n "Live Test"
```

**Terminal 3 - Monitor database:**
```bash
npm run db:studio
```

**Terminal 4 - Send test audio (when panel capture page is ready in Stage 2):**
- Open panel capture URL in browser
- Grant microphone permission
- Start streaming

### Option 4: Manual WebSocket Test

**Test panel WebSocket:**
```bash
# Using wscat (install: npm install -g wscat)
wscat -c ws://localhost:3000/ws/panel/YOUR_SESSION_ID

# Send start command:
{"type":"start_streaming","sessionId":"YOUR_SESSION_ID"}

# Send audio chunk (base64):
{"type":"audio_chunk","sessionId":"YOUR_SESSION_ID","chunk":"BASE64_DATA"}
```

**Test audience WebSocket:**
```bash
wscat -c ws://localhost:3000/ws/audience/YOUR_SESSION_ID
# Should receive initial state message
```

## Check Database After Test

1. Open Prisma Studio: `npm run db:studio`
2. Check `Session` table - should see your session
3. Check `Token` table - should see transcription tokens
4. Check `Speaker` table - should see diarized speakers

## Quick Test Script

Create a simple test audio file and run:

```bash
# Record 5 seconds of audio
ffmpeg -f avfoundation -i ":0" -ar 16000 -ac 1 -f s16le -t 5 test.pcm

# Test with Soniox
npm run test-soniox -- --audio test.pcm --input-lang en --target-lang el
```

