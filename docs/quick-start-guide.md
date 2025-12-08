# Quick Start Guide

## Prerequisites

```bash
# Install dependencies
npm install

# Set up environment variables
cp .env.example .env
# Edit .env and add your API keys:
# - SONIOX_API_KEY
# - ELEVENLABS_API_KEY (optional, for TTS)
# - DATABASE_URL

# Initialize database
npm run db:push
```

## Start the Application

**Terminal 1 - Start server:**
```bash
cd src/server
npm run dev
```

**Terminal 2 - Start client:**
```bash
cd src/client
npm run dev
```

Server runs at `http://localhost:3000`, Client at `http://localhost:5173`

## Create and Test Session

**Web UI:**
1. Open `http://localhost:5173` → New Session → Configure languages → Create

**CLI:**
```bash
npm run start-session -- -i en -t el -n "My First Session"
```

**Test:**
1. **Panel URL**: Grant mic permission → Start Streaming → Speak
2. **Audience URL**: See real-time transcription/translation → Toggle TTS in Settings

## View Database

```bash
npm run db:studio
```
Opens `http://localhost:5555` to browse Sessions, Tokens, Utterances, Speakers

## Quick Audio File Test

```bash
# Record 5 seconds (requires ffmpeg: brew install ffmpeg)
ffmpeg -f avfoundation -i ":0" -ar 16000 -ac 1 -f s16le -t 5 test.pcm

# Test STT connection
npm run test-soniox -- --audio test.pcm --input-lang en --target-lang el
```

## Language Codes

- English: `en`
- Greek: `el`
- Spanish: `es`
- French: `fr`
- [Full list](https://docs.soniox.com/api-reference#supported-languages)

## TTS (Optional)

With `ELEVENLABS_API_KEY`: Greek → Stefanos/Eleni voices (speaker-specific), English → Rachel voice. Toggle in Settings.

### Mobile TTS (HTTPS Required)

**iOS/Android require HTTPS for TTS.** Use ngrok for secure tunnels (2 accounts needed):

**First time? Set up ngrok (5 minutes, FREE):**

1. **Install ngrok:**
   ```bash
   brew install ngrok  # macOS
   ```

2. **Create TWO ngrok accounts** (free, no credit card):
   - Account 1 (Frontend): https://dashboard.ngrok.com/signup
   - Account 2 (Backend): Sign up with different email

3. **Get authtokens:**
   - Account 1: https://dashboard.ngrok.com/get-started/your-authtoken
   - Account 2: Same URL after logging into second account

4. **Update `ngrok.yml`:**
   ```bash
   # Copy example file
   cp ngrok.yml.example ngrok.yml
   
   # Edit ngrok.yml and add both tokens:
   authtoken_frontend: YOUR_FRONTEND_TOKEN_HERE
   authtoken_backend: YOUR_BACKEND_TOKEN_HERE
   ```

**Terminal 3 - Start ngrok for FRONTEND:**
```bash
./bin/start-ngrok-frontend.sh
```

**Terminal 4 - Start ngrok for BACKEND:**
```bash
./bin/start-ngrok-backend.sh
```

**After both ngrok tunnels start:**
1. Copy BOTH HTTPS URLs:
   - Frontend: `https://abc123.ngrok-free.app` (from Terminal 3)
   - Backend: `https://xyz789.ngrok-free.app` (from Terminal 4)
   
2. Add to `.env`:
   ```bash
   NGROK_URL=https://abc123.ngrok-free.app
   VITE_BACKEND_URL=https://xyz789.ngrok-free.app
   ```
   
3. Restart backend and frontend (Terminals 1 & 2)
4. Run `npm run start-session` - QR codes will now use HTTPS
5. Open Audience URL from mobile → TTS works! ✅

**Why two accounts?** Free ngrok tier limits one tunnel per account. Using two accounts gives you two separate domains for frontend and backend.

**Alternative**: ngrok is **not required** for:
- Desktop browsers (Chrome, Firefox, Safari)
- Testing without TTS
- Local network HTTP access (captions work, TTS won't)

## Troubleshooting

- **No transcription**: Check Soniox API key, mic permission, browser console
- **DB errors**: Ensure PostgreSQL running, verify `DATABASE_URL`, run `npm run db:push`
- **TTS issues**: Optional feature - add `ELEVENLABS_API_KEY` to enable

