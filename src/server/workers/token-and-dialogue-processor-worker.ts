/**
 * Token and Dialogue Processor Worker - Combined token processing and dialogue buffer updates
 * Merges CPU-intensive operations to reduce worker round-trips
 */

import type { SttToken } from '../../shared/types.js';

const SPEAKER_COLORS = [
  '#3B82F6', // Blue
  '#10B981', // Green
  '#F59E0B', // Amber
  '#EF4444', // Red
  '#8B5CF6', // Purple
  '#EC4899', // Pink
  '#06B6D4', // Cyan
  '#F97316', // Orange
];

interface DialogueTurn {
  id: string;
  speakerId: string;
  speakerLabel: string;
  speakerColor: string;
  messages: Array<{
    id: string;
    originalText: string;
    translatedText: string;
    timestamp: number;
  }>;
}

export interface TokenAndDialogueInput {
  tokens: SttToken[];
  sessionId: string;
  speakers: Record<string, { id: string; displayName: string; color: string }> | Map<string, { id: string; displayName: string; color: string }>;
  currentBuffer: DialogueTurn[];
  lastSpeakerId: string | null;
}

export interface TokenAndDialogueOutput {
  // Token processing results
  finalTokens: SttToken[];
  pendingTokens: SttToken[];
  speakers: Map<string, { id: string; displayName: string; color: string }>;
  newSpeakers: Array<{ sonioxLabel: string; displayName: string; color: string }>;
  hasEndToken: boolean;
  tokensForBuffer: SttToken[];
  
  // Dialogue buffer results
  dialogueBuffer: DialogueTurn[];
  lastSpeakerId: string | null;
}

/**
 * Process tokens and update dialogue buffer in one pass
 * Combines token-processor and dialogue-buffer operations for efficiency
 */
export async function processTokensAndDialogue(input: TokenAndDialogueInput): Promise<TokenAndDialogueOutput> {
  const { tokens, currentBuffer, lastSpeakerId, speakers } = input;
  
  // ========================================================================
  // STEP 1: TOKEN PROCESSING
  // ========================================================================
  
  // Convert to Map if needed
  const speakersMap = speakers instanceof Map 
    ? speakers 
    : new Map(Object.entries(speakers));
  const newSpeakers: Array<{ sonioxLabel: string; displayName: string; color: string }> = [];
  
  // Process speaker information
  for (const token of tokens) {
    if (token.speaker && !speakersMap.has(token.speaker)) {
      const speakerIndex = speakersMap.size;
      const speakerNumber = parseInt(token.speaker) || (speakerIndex + 1);
      const speaker = {
        id: token.speaker,
        displayName: `Speaker ${speakerNumber}`,
        color: SPEAKER_COLORS[speakerIndex % SPEAKER_COLORS.length],
      };
      speakersMap.set(token.speaker, speaker);
      newSpeakers.push({
        sonioxLabel: token.speaker,
        displayName: speaker.displayName,
        color: speaker.color,
      });
    }
  }
  
  // Filter tokens
  const finalTokens = tokens.filter(t => t.isFinal);
  const pendingTokens = tokens.filter(t => !t.isFinal);
  
  // Check for end token
  const hasEndToken = finalTokens.some(t => t.text === '<end>');
  // Include <end> tokens in the buffer so they're displayed in the frontend
  const tokensForBuffer = finalTokens;
  
  // ========================================================================
  // STEP 2: DIALOGUE BUFFER UPDATE
  // ========================================================================
  
  let dialogueBuffer = [...currentBuffer];
  let newLastSpeakerId = lastSpeakerId;
  
  // Only update dialogue buffer if we have final tokens
  if (finalTokens.length > 0) {
    // Group tokens by speaker and translation status
    const speakerGroups = new Map<string, { original: string[]; translated: string[] }>();
    
    for (const token of finalTokens) {
      // Include <end> tokens now so they're visible in the frontend
      
      const speakerId = token.speaker || 'unknown';
      if (speakerId === 'unknown') continue;
      
      if (!speakerGroups.has(speakerId)) {
        speakerGroups.set(speakerId, { original: [], translated: [] });
      }
      
      const group = speakerGroups.get(speakerId)!;
      if (token.translationStatus === 'TRANSLATION') {
        group.translated.push(token.text);
      } else {
        group.original.push(token.text);
      }
    }
    
    // Process each speaker's tokens
    for (const [speakerId, group] of speakerGroups) {
      const originalText = group.original.join('').trim();
      const translatedText = group.translated.join('').trim();
      
      if (!originalText && !translatedText) continue;
      
      // Get speaker info
      const speakerInfo = speakersMap.get(speakerId);
      const speakerLabel = speakerInfo?.displayName || `Speaker ${parseInt(speakerId) || 1}`;
      const speakerColor = speakerInfo?.color || SPEAKER_COLORS[0];
      
      const lastTurn = dialogueBuffer[dialogueBuffer.length - 1];
      const messageId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      
      // Case 1: Only translation - update last message of same speaker
      if (!originalText && translatedText && lastTurn && lastTurn.speakerId === speakerId) {
        const lastMsg = lastTurn.messages[lastTurn.messages.length - 1];
        if (lastMsg && !lastMsg.translatedText) {
          lastMsg.translatedText = translatedText;
          continue;
        }
      }
      
      // Case 2: Same speaker as last turn - append to that turn
      if (lastTurn && lastTurn.speakerId === speakerId && originalText) {
        const lastMsg = lastTurn.messages[lastTurn.messages.length - 1];
        
        // Skip duplicate
        if (lastMsg && lastMsg.originalText === originalText) {
          if (translatedText && !lastMsg.translatedText) {
            lastMsg.translatedText = translatedText;
          }
          continue;
        }
        
        // Append new message to existing turn
        lastTurn.messages.push({
          id: messageId,
          originalText,
          translatedText,
          timestamp: Date.now(),
        });
      }
      // Case 3: Different speaker (or no turns) - create NEW turn
      else if (originalText) {
        const turnId = `turn-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
        dialogueBuffer.push({
          id: turnId,
          speakerId,
          speakerLabel,
          speakerColor,
          messages: [{
            id: messageId,
            originalText,
            translatedText,
            timestamp: Date.now(),
          }],
        });
        newLastSpeakerId = speakerId;
      }
    }
    
    // Limit buffer size (keep last ~100 turns to prevent memory bloat)
    const MAX_DIALOGUE_TURNS = 100;
    if (dialogueBuffer.length > MAX_DIALOGUE_TURNS) {
      dialogueBuffer = dialogueBuffer.slice(-MAX_DIALOGUE_TURNS);
    }
  }
  
  // ========================================================================
  // RETURN COMBINED RESULTS
  // ========================================================================
  
  return {
    // Token processing results
    finalTokens,
    pendingTokens,
    speakers: speakersMap,
    newSpeakers,
    hasEndToken,
    tokensForBuffer,
    
    // Dialogue buffer results
    dialogueBuffer,
    lastSpeakerId: newLastSpeakerId,
  };
}
