# Implementation Plan: Replace Context Window with Previous DeepL Input Utterance

## Overview

Replace the fixed-size context window buffer (20 tokens) with tracking the exact previous utterance that was sent as input to the DeepL API. When we send an utterance to DeepL, we simultaneously store that sentence in a buffer that will be used as context in the next DeepL query. This provides more semantically meaningful context to DeepL by using the actual previous translated sentence rather than arbitrary token fragments.

---

## Current State Analysis

### What We Have Now

1. **Context Window Buffer** (`ContextWindowBuffer`):
   - Maintains a rolling window of 20 final ORIGINAL tokens
   - Global across all speakers (not speaker-specific)
   - Updated after creating translation jobs
   - Located in `ActiveSession.contextWindowBuffer`

2. **Current Flow**:
   - Tokens arrive from STT → `processTokensWithWorker()`
   - Final tokens are broadcasted to audience → `broadcastToAudience()`
   - After broadcast, `enqueueDeepLTranslation()` is called
   - Context is built from: `sessionContext + previous 20 tokens`
   - Context window buffer is updated with current batch (for next translation)

3. **Limitations**:
   - Uses token fragments (not complete sentences)
   - Global context (not speaker-specific)
   - Fixed size (20 tokens) may not align with utterance boundaries
   - Context buffer updated after job creation (current batch not included in its own context)

---

## Target State

### What We Want

1. **Track Last DeepL Input Utterance (Global)**:
   - Store the exact original language text that was sent as input to DeepL API
   - **Global buffer** (single string, not per-speaker)
   - Only original language text (not translated)
   - Updated **simultaneously** when sending utterance to DeepL

2. **Use as DeepL Context**:
   - When sending a new utterance to DeepL, use the previous utterance from the buffer
   - Context format: `"previous-sentence: {lastUtteranceText}"`
   - Fallback to session context only if no previous utterance exists (first call)
   - Remove dependency on `ContextWindowBuffer` for DeepL context

3. **Benefits**:
   - More semantically meaningful (complete sentence that was actually translated)
   - Simple global tracking (no speaker complexity)
   - Context aligns with what DeepL actually processed
   - Follows DeepL best practices (complete sentences)

---

## Implementation Plan

### Phase 1: Data Structure Changes

#### 1.1 Add Global Previous Utterance Buffer to ActiveSession

**Location:** `src/server/sessions/session-manager.ts` → `ActiveSession` interface

**Change:**
- Add new field: `lastDeepLInputUtterance: string | null`
  - Single string storing the last original language text sent to DeepL
  - `null` when no previous utterance exists (first call)
- This replaces the need for `contextWindowBuffer` in DeepL context building

**Initialization:**
- Initialize as `null` in `createSession()`
- Clear to `null` in `endSession()` or `removeSession()`

**Considerations:**
- Keep `contextWindowBuffer` for now (may be used elsewhere, or remove later)
- Or mark it as deprecated if only used for DeepL
- Simple single string (not a Map) - global across all speakers

---

### Phase 2: Track DeepL Input Utterances

#### 2.1 Identify Where DeepL Input is Sent

**Location:** `src/server/workers/deepl-batching-worker.ts` → `createDeepLBatch()`

**Current flow:**
1. `enqueueDeepLTranslation()` creates jobs and adds to queue
2. `processDeepLQueue()` batches jobs and calls worker
3. Worker calls `translationProvider.translateBatch()` with text array
4. DeepL API receives the input text

**Decision Point:** Where exactly to store the utterance that was sent to DeepL?

**Option A: Store in `enqueueDeepLTranslation()` before creating jobs**
- Pros: Have the text before it goes to DeepL
- Cons: Text might be modified/grouped in worker

**Option B: Store in `createDeepLBatch()` worker when sending to DeepL**
- Pros: Store the exact text that DeepL receives
- Cons: Need to pass session reference to worker

**Option C: Store in `processDeepLQueue()` after worker call**
- Pros: Know exactly what was sent
- Cons: Happens after DeepL call, but that's fine for next call

**Recommendation: Option B** - Store in `createDeepLBatch()` worker because:
- We have the exact text array that goes to DeepL
- Can store it right before/after the API call
- Ensures we track what DeepL actually received

**Alternative simpler approach: Option A** - Store in `enqueueDeepLTranslation()`:
- Simpler (no need to pass session to worker)
- Store the text that will be sent (close enough)
- Update buffer after creating jobs

**Final Decision: Use Option A (simpler) with modification:**
- Store the **combined text** from all speakers in the batch
- Or store each speaker's text separately? **Decision: Store combined text** (global buffer)
- Actually, store the **first job's text** as the representative utterance (or concatenate all)

#### 2.2 Implementation Logic

**In `enqueueDeepLTranslation()`:**

1. **Before creating jobs - Build context:**
   - Get `lastUtterance = session.lastDeepLInputUtterance`
   - Build context: 
     ```typescript
     const contextParts: string[] = [];
     if (sessionContext) {
       contextParts.push(sessionContext);
     }
     if (lastUtterance) {
       contextParts.push(`previous-sentence: ${lastUtterance}`);
     }
     const context = contextParts.join('\n\n');
     ```
   - If no previous utterance (`lastUtterance === null`), use only session context
   - **Log the context being used:**
     ```typescript
     if (lastUtterance) {
       console.log(`[DeepL Context] Using previous sentence as context: "${lastUtterance.substring(0, 50)}..."`);
     } else {
       console.log(`[DeepL Context] No previous sentence available, using session context only`);
     }
     ```

2. **After creating jobs - Store current batch:**
   - Extract the text(s) that will be sent to DeepL
   - For multiple speakers: Store the **first speaker's text** (or concatenate all with separator)
   - **Decision: Store first speaker's text** (simpler, representative)
   - Update: `session.lastDeepLInputUtterance = firstSpeakerText`
   - **Log the storage:**
     ```typescript
     console.log(`[DeepL Context] Stored sentence for next context: "${firstSpeakerText.substring(0, 50)}..."`);
     ```

**Edge Cases:**
- First utterance: `lastDeepLInputUtterance === null` → use only session context, log appropriately
- Empty text: Skip storing if text is empty/whitespace, keep previous value
- Multiple speakers in batch: Store first speaker's text (or could concatenate, but simpler to use first)

---

### Phase 3: Remove Context Window Buffer Dependency

#### 3.1 Update Context Building Logic

**Location:** `src/server/sessions/session-manager.ts` → `enqueueDeepLTranslation()`

**Current code (lines 1034-1046):**
```typescript
// Get GLOBAL previous 20 final ORIGINAL token texts
const prev20Texts = session.contextWindowBuffer.getLastAsString('global', 20, ' ');

// Build global context: session context + previous 20 tokens
const contextParts: string[] = [];
if (sessionContext) {
  contextParts.push(sessionContext);
}
if (prev20Texts) {
  contextParts.push(`Previous: ${prev20Texts}`);
}
const globalContext = contextParts.join('\n\n');
```

**New code:**
```typescript
// Get previous DeepL input utterance (global, from last API call)
const lastUtterance = session.lastDeepLInputUtterance;

// Build context: session context + previous sentence
const contextParts: string[] = [];
if (sessionContext) {
  contextParts.push(sessionContext);
}
if (lastUtterance) {
  contextParts.push(`previous-sentence: ${lastUtterance}`);
}
const context = contextParts.join('\n\n');

// Log context usage for verification
if (lastUtterance) {
  console.log(`[DeepL Context] ✓ Using previous sentence as context: "${lastUtterance.substring(0, 50)}${lastUtterance.length > 50 ? '...' : ''}"`);
} else {
  console.log(`[DeepL Context] ⚠ No previous sentence available, using session context only`);
}
```

**Key Changes:**
- Remove `contextWindowBuffer.getLastAsString()` call
- Use `lastDeepLInputUtterance` (single string, not a Map)
- Build global context (same for all speakers in batch)
- Use prefix `"previous-sentence: "` as specified
- Add logging to verify mechanism is working

#### 3.2 Update Job Creation

**Current:** All jobs in a batch share the same `globalContext`

**New:** All jobs in a batch share the same `context` (built from global previous utterance)

**Impact on DeepL Batching Worker:**
- Currently, DeepL worker uses first job's context for entire batch (line 91 in `deepl-batching-worker.ts`)
- This remains the same - we build one context and all jobs use it
- No changes needed to worker (it already uses first job's context)

#### 3.3 Store Current Batch for Next Context

**Location:** `src/server/sessions/session-manager.ts` → `enqueueDeepLTranslation()`

**After creating jobs, store the text that will be sent to DeepL:**

```typescript
// After creating all jobs, store the first speaker's text for next context
// (or could concatenate all speakers, but using first is simpler)
const firstSpeakerTokens = tokensBySpeaker.values().next().value;
if (firstSpeakerTokens && firstSpeakerTokens.length > 0) {
  const textToStore = firstSpeakerTokens.map((t) => t.text).join('').trim();
  if (textToStore) {
    session.lastDeepLInputUtterance = textToStore;
    console.log(`[DeepL Context] ✓ Stored sentence for next context: "${textToStore.substring(0, 50)}${textToStore.length > 50 ? '...' : ''}"`);
  }
}
```

**Consideration:** 
- Store after jobs are created (so current batch uses previous, next batch uses current)
- Only store non-empty text
- Log the storage for verification

#### 3.4 Remove Context Window Buffer Updates

**Location:** `src/server/sessions/session-manager.ts` → `enqueueDeepLTranslation()`

**Current code (line 1081):**
```typescript
// Update GLOBAL context window buffer with current batch (for next translation)
session.contextWindowBuffer.pushMany('global', tokens.map((t) => t.text));
```

**Action:** Remove this line (no longer needed)

**Consideration:** 
- Check if `contextWindowBuffer` is used elsewhere
- If only used for DeepL, can remove it entirely
- If used elsewhere, keep it but don't update it for DeepL

---

### Phase 4: Handle Utterance Storage and Error Cases

#### 4.1 What Constitutes an "Utterance" to Store?

**Current behavior:**
- Tokens are grouped by speaker in `enqueueDeepLTranslation()`
- Each speaker group becomes a job with combined text
- Multiple speakers can be in one batch

**Decision:** What text to store in `lastDeepLInputUtterance`?

**Option A: Store first speaker's text**
- Pros: Simple, always have a representative utterance
- Cons: Ignores other speakers in batch

**Option B: Concatenate all speakers' texts**
- Pros: Captures all context
- Cons: May be long, mixing speakers

**Option C: Store each speaker separately (Map)**
- Pros: Speaker-specific
- Cons: More complex, but we're removing speaker-specific restrictions

**Recommendation: Option A** - Store first speaker's text
- Simple implementation
- Representative of what was sent
- Global buffer as specified

#### 4.2 Error Handling: No Previous Utterance

**Scenario:** First DeepL API call (no previous utterance)

**Handling:**
- `session.lastDeepLInputUtterance === null`
- Build context with only `sessionContext`
- Log: `"[DeepL Context] ⚠ No previous sentence available, using session context only"`
- This is **not an error** - it's expected for the first call
- After first call, buffer will be populated for subsequent calls

**Code pattern:**
```typescript
const lastUtterance = session.lastDeepLInputUtterance;
if (lastUtterance) {
  // Use previous sentence
  contextParts.push(`previous-sentence: ${lastUtterance}`);
  console.log(`[DeepL Context] ✓ Using previous sentence as context: "${lastUtterance.substring(0, 50)}..."`);
} else {
  // First call - no previous sentence
  console.log(`[DeepL Context] ⚠ No previous sentence available, using session context only`);
}
```

#### 4.3 Error Handling: Empty Text

**Scenario:** Tokens result in empty/whitespace text

**Handling:**
- Before storing: Check `if (textToStore && textToStore.trim().length > 0)`
- If empty, **don't update** `lastDeepLInputUtterance`
- Keep previous value (or leave as `null` if first)
- Log: Skip logging if text is empty (or log that we're skipping)

**Code pattern:**
```typescript
const textToStore = firstSpeakerTokens.map((t) => t.text).join('').trim();
if (textToStore && textToStore.length > 0) {
  session.lastDeepLInputUtterance = textToStore;
  console.log(`[DeepL Context] ✓ Stored sentence for next context: "${textToStore.substring(0, 50)}..."`);
} else {
  console.log(`[DeepL Context] ⚠ Skipping storage - empty text`);
}
```

#### 4.4 Error Handling: Session Not Found

**Scenario:** Session doesn't exist when trying to access buffer

**Handling:**
- Early return in `enqueueDeepLTranslation()` already checks `if (!session)`
- No additional handling needed (function returns early)

#### 4.5 Logging for Verification

**Add comprehensive logging to verify mechanism:**

1. **When building context (before API call):**
   ```typescript
   if (lastUtterance) {
     console.log(`[DeepL Context] ✓ Using previous sentence as context: "${lastUtterance.substring(0, 50)}${lastUtterance.length > 50 ? '...' : ''}"`);
   } else {
     console.log(`[DeepL Context] ⚠ No previous sentence available, using session context only`);
   }
   ```

2. **When storing utterance (after creating jobs):**
   ```typescript
   console.log(`[DeepL Context] ✓ Stored sentence for next context: "${textToStore.substring(0, 50)}${textToStore.length > 50 ? '...' : ''}"`);
   ```

3. **When skipping storage (empty text):**
   ```typescript
   console.log(`[DeepL Context] ⚠ Skipping storage - empty text`);
   ```

**Log format:**
- Use `✓` for successful operations
- Use `⚠` for warnings (no previous, empty text)
- Truncate long texts to 50 chars for readability
- Include full mechanism name `[DeepL Context]` for easy filtering

---

### Phase 5: Additional Edge Cases

#### 5.1 Concurrent Translations

**Scenario:** Multiple batches arrive quickly, translations happen concurrently

**Handling:**
- Each batch updates `lastDeepLInputUtterance` after creating jobs
- If Batch 2 arrives before Batch 1's translation job is created:
  - Batch 2 will use Batch 1 as context (correct - Batch 1 was stored first)
  - Batch 1's job will use previous utterance (before Batch 1) as context (correct)
- Order is preserved by the queue system
- Since we store after job creation, the sequence is correct

#### 5.2 Multiple Speakers in Same Batch

**Scenario:** Batch contains tokens from multiple speakers

**Handling:**
- Store first speaker's text as representative
- All jobs in batch use same context (global previous utterance)
- This is acceptable - context is global, not speaker-specific

#### 5.3 Session Restart/Recovery

**Scenario:** Server restarts, session state is lost

**Handling:**
- `lastDeepLInputUtterance` resets to `null`
- First call after restart uses only session context
- Subsequent calls will have previous utterance
- This is acceptable - context is ephemeral, session context provides initial context

---

### Phase 6: Testing and Validation

#### 6.1 Test Scenarios

1. **First DeepL Call:**
   - First utterance: "Hello"
   - Verify: Context = session context only (no previous sentence)
   - Verify: Log shows "⚠ No previous sentence available"
   - Verify: After call, "Hello" is stored in buffer

2. **Second DeepL Call:**
   - Second utterance: "How are you?"
   - Verify: Context = session context + "previous-sentence: Hello"
   - Verify: Log shows "✓ Using previous sentence as context: Hello"
   - Verify: After call, "How are you?" is stored in buffer

3. **Multiple Speakers in Batch:**
   - Batch: Speaker 1 "Hello", Speaker 2 "Hi"
   - Verify: Both jobs use same context (global previous sentence)
   - Verify: First speaker's text ("Hello") is stored for next context

4. **Empty Text:**
   - Tokens result in empty/whitespace text
   - Verify: Previous utterance not updated (keeps previous value)
   - Verify: Log shows "⚠ Skipping storage - empty text"

5. **Consecutive Calls:**
   - Call 1: "First sentence"
   - Call 2: "Second sentence"
   - Call 3: "Third sentence"
   - Verify: Call 2 uses "First sentence" as context
   - Verify: Call 3 uses "Second sentence" as context

#### 6.2 Validation Points

- ✅ Context is global (not speaker-specific)
- ✅ Context contains complete sentence that was sent to DeepL (not token fragments)
- ✅ First call uses only session context (no previous sentence)
- ✅ Context is updated **simultaneously** when sending to DeepL
- ✅ Context uses prefix "previous-sentence: " as specified
- ✅ No dependency on `contextWindowBuffer` for DeepL
- ✅ Logging shows mechanism is working correctly
- ✅ Error cases handled gracefully (empty text, no previous)

---

### Phase 7: Cleanup (Optional)

#### 7.1 Remove Context Window Buffer

**If `contextWindowBuffer` is only used for DeepL:**

1. Remove `contextWindowBuffer` from `ActiveSession` interface
2. Remove initialization in `createSession()`
3. Remove import of `ContextWindowBuffer` if not used elsewhere
4. Consider removing `ContextWindowBuffer` class if truly unused

**If `contextWindowBuffer` is used elsewhere:**
- Keep it but don't update it for DeepL
- Document that it's not used for DeepL context anymore

#### 7.2 Update Documentation

- Update code comments in `enqueueDeepLTranslation()`
- Update any documentation about DeepL context strategy
- Document the new speaker-specific context approach

---

## Implementation Order

1. **Step 1:** Add `lastDeepLInputUtterance: string | null` to `ActiveSession` interface
2. **Step 2:** Initialize as `null` in `createSession()`
3. **Step 3:** Update `enqueueDeepLTranslation()` to:
   - Build context from `lastDeepLInputUtterance` with prefix "previous-sentence: "
   - Handle case when `lastDeepLInputUtterance === null` (first call)
   - Add logging for context usage
   - Store current batch's text after creating jobs
   - Add logging for storage
   - Handle empty text (skip storage)
4. **Step 4:** Remove `contextWindowBuffer` usage from DeepL context building
5. **Step 5:** Remove `contextWindowBuffer.pushMany()` call
6. **Step 6:** Test with various scenarios and verify logs
7. **Step 7:** (Optional) Remove `contextWindowBuffer` entirely if unused

---

## Risks and Considerations

### Risk 1: DeepL API Limitation
- DeepL API only accepts one `context` string per request
- When batching multiple speakers, all use the same context
- **Mitigation:** Use first speaker's context, or make separate calls per speaker

### Risk 2: Context Size
- Previous utterance might be very long
- DeepL has 128 KiB request limit
- **Mitigation:** Monitor context size, truncate if needed (unlikely for single utterance)

### Risk 3: Timing Issues
- If translation jobs are created before broadcast completes
- **Mitigation:** Jobs are created after broadcast, so timing is correct

### Risk 4: Lost Context on Restart
- If server restarts, `lastBroadcastedUtterance` map is lost
- **Mitigation:** Acceptable - first utterance after restart uses session context only

---

## Success Criteria

1. ✅ Context is built from previous DeepL input utterance (not token window)
2. ✅ Context is global (single buffer, not speaker-specific)
3. ✅ Context uses prefix "previous-sentence: " as specified
4. ✅ No dependency on `contextWindowBuffer` for DeepL
5. ✅ First call uses only session context (no previous sentence)
6. ✅ Context is updated **simultaneously** when sending utterance to DeepL
7. ✅ Error cases handled correctly (empty text, no previous)
8. ✅ Logging shows mechanism is working correctly
9. ✅ Translation quality improves (subjective, but expected)

---

## Future Enhancements (Out of Scope)

1. **Accumulate until `<end>` token:** Track complete utterances instead of batches
2. **Multiple previous utterances:** Track last 2-3 utterances for richer context
3. **Persist context:** Save `lastDeepLInputUtterance` to database for session recovery
4. **Concatenate all speakers:** Store combined text from all speakers in batch instead of first
