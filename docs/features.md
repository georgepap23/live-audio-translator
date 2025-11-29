# Live Audio Translation Features

## Live Captions

### What it does
Delivers low-latency captions on web and mobile so attendees can follow every word in noisy rooms, from the back row, or without audio.

### How it works
- Ingests the room audio feed (or device mic) and runs a streaming ASR engine tuned for conferences.
- Speaker diarization separates voices; custom vocab handles names, brands, and domain terms.
- Captions are time-coded and attached to the session record for search and replay.

### Why it matters
Accessibility (WCAG-aligned), inclusivity for non-native speakers, and better comprehension in fast panels.

---

## Live Translation

### What it does
Shows real-time subtitles in the attendee's preferred language, aligned to the original speaker.

### How it works
- Translates from the transcription stream with context memory per speaker.
- Handles code-switching and preserves key terms via glossary pinning.
- Displays parallel text (original + translation) on demand.

### Why it matters
Expands reach to multilingual audiences and increases engagement for international events.

---

## Technical Features

### Real-time Processing
- Ultra-low latency streaming transcription
- Final vs non-final token distinction for smooth UX
- Endpoint detection for natural sentence boundaries

### Speaker Diarization
- Automatic speaker identification
- Color-coded speaker labels in UI
- Per-speaker context tracking

### Custom Vocabulary
- Domain-specific term recognition
- Name and brand pronunciation hints
- Technical vocabulary support

### Translation Modes
- **One-way**: Translate all speech to a single target language
- **Two-way**: Bidirectional translation between two languages

### Supported Languages
60+ languages supported for transcription and translation. See [Soniox documentation](https://soniox.com/docs/stt/shared/languages) for the full list.

