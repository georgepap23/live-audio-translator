# Unused Code Analysis Report

This document identifies code, scripts, and features that are written but never used, or that we think we use but are actually useless or ineffective.

---

## 🔴 Definitely Unused (Dead Code Paths / Files)

### 1. `src/server/services/translation/deepl-service.ts` (DeepLService using `deepl-node`)

**Status:** Dead file - not imported anywhere

- **Not imported anywhere** (no imports found in codebase)
- Root `package.json` **does not include** `deepl-node` dependency
- Lockfile confirms it's not installed
- This file is currently **dead code** and would not work if called

**What it means:**
- You have **two DeepL implementations**, but only the **fetch-based** one is used:
  - ✅ `deepl-translation-service.ts` (via `getTranslationProvider()` and DeepL batching worker)
  - ❌ `deepl-service.ts` (using `deepl-node` SDK - unused)

---

### 2. Audience WebSocket `subscribe` / `unsubscribe` Message Types

**Status:** Dead protocol messages (from client side)

- `AudienceToServerMessage` supports `subscribe` and `unsubscribe` (in `src/shared/types.ts`)
- Server handler supports them (in `src/server/websocket/audience-socket.ts`)
- **Client never sends them**: repo-wide search in `src/client/src` shows **no matches** for sending `{ type: 'subscribe' }` or `{ type: 'unsubscribe' }`

**What it means:**
- You "support" resubscription, but in practice the audience auto-subscribes via the URL path `/ws/audience/:sessionId` and never uses those message types

---

## ⚠️ Defined But Not Used As Intended (Logic Exists, But Behavior Doesn't Happen)

### 3. Soniox "Translation Sync Trick" Force-Finalization

**Status:** Almost always a no-op

**Location:** `src/server/services/stt/soniox-stt-service.ts`

**What it does:**
- Detects Soniox `TRANSLATION` tokens
- Force-finalizes pending `ORIGINAL` tokens in the **same message**
- Then filters out the translation tokens

**Reality from logs:**
- Almost always prints **"force-finalized 0 original tokens"**
- Soniox usually sends translation tokens in a **separate message** (often alongside `<end>`)
- By the time translation arrives, originals are already final or not present in that batch

**What it means:**
- The mechanism exists, but in real runs it's **not producing the intended effect** (it's "written" but functionally not being used)

---

## 🟡 "We Think We Use It, But It's Useless/Misleading" (Footguns)

### 4. `TTS_PREFERENCE_KEY` in `AudiencePage.tsx` is Write-Only

**Status:** Stored but never read

- You call `localStorage.setItem(TTS_PREFERENCE_KEY, ...)`
- There is **no `localStorage.getItem(...)`** for it anywhere in the client

**What it means:**
- You think you have "TTS preference persistence", but you actually **don't restore it on reload**
- It only persists for potential future usage, not current behavior

---

### 5. Metrics History Endpoints Exist, But No Client Uses Them

**Status:** Unused API endpoints

**Server defines:**
- `GET /api/metrics-history`
- `GET /api/metrics-history/:id`

**Client usage:**
- Repo-wide search finds **no client usage** of `/api/metrics-history`

**What it means:**
- The endpoint exists but the product/UI doesn't consume it (so it's dead unless you hit it manually)

---

### 6. `audio_total_proc_ms` "Method 2" Comment in Soniox Service

**Status:** Dead branch / placeholder code

**Location:** `src/server/services/stt/soniox-stt-service.ts`

- You mention using `audio_total_proc_ms`, but the code path is essentially a placeholder
- Comment says: "skip this as it's cumulative..."

**What it means:**
- It's not harmful, but it's effectively **documentation / dead branch** (doesn't contribute to behavior)

---

## 🟠 "Newly Added / Assumed Used" But Should Be Verified Carefully

These are **not provably unused**, but are high-risk "looks useful but may not behave as expected":

### 7. TTS Trigger from DeepL Translation (Server-Side)

**Status:** Should verify it works correctly

You added logic to trigger TTS synthesis directly when DeepL translation is broadcast (instead of waiting for utterance finalization). That is conceptually correct (because DeepL result arrives after utterance grouping), but it introduces the risk of:

- **Double-TTS** (if another path also queues TTS)
- **Wrong ordering** across speakers
- **Mismatched speaker voice mapping** if `speakerKey` differs

**Action needed:**
- Worth verifying in runtime logs whether TTS is now triggered **exactly once** per translated segment

---

### 8. Audience-Side "Format Mismatch Recovery" Code

**Status:** May not work as expected in all browsers

You added logic that rebuilds the audio player if incoming TTS format doesn't match expected.

**Potential issue:**
- In browsers (especially iOS), reinitializing audio can require a **user gesture**
- So it may look like it "should recover" but still be silent in practice

**What it means:**
- Not unused, but "easy to believe it fixes it when it sometimes can't"

---

## ✅ Quick Inventory: What *Is* Used (So You Don't Accidentally Remove It)

- ✅ `src/server/services/translation/deepl-translation-service.ts` - **Used** by `getTranslationProvider()` and `deepl-batching-worker.ts`
- ✅ `token_batch_interval` - **Used** as fallback in `metrics-collector.ts` when `audio_final_proc_ms` is missing
- ✅ `Mp3FrameParser` - **Used** in `elevenlabs-tts-service.ts` (iOS MP3 chunk alignment)

---

## 📋 Summary: Highest-Confidence "Remove Later" List

1. **Dead file:** `src/server/services/translation/deepl-service.ts` (unused + dependency not installed)
2. **Dead protocol messages (from client):** Audience WS `subscribe` / `unsubscribe` types (supported server-side, but never sent by the client)
3. **Write-only preference:** `TTS_PREFERENCE_KEY` (stored, never read)
4. **Unused API:** `/api/metrics-history*` endpoints (no client call sites)
5. **Mostly-no-op mechanism:** Soniox "translation sync trick" force-finalization (exists but rarely/never triggers in real logs)

---

## 🎯 Recommended Actions

### Safe to Delete Now:
- `src/server/services/translation/deepl-service.ts` (dead file, dependency not installed)

### Keep But Instrument:
- Soniox force-finalization mechanism (add metrics to track when it actually triggers)
- TTS preference localStorage (add `getItem` to restore on page load)

### Consider Removing Later:
- `/api/metrics-history` endpoints (if no monitoring dashboard planned)
- Audience WS `subscribe`/`unsubscribe` handlers (if URL-based subscription is sufficient)
