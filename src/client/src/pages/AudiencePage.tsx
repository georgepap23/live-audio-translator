import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { SettingsPanel } from '../components/SettingsPanel';
import './AudiencePage.css';

// Backend URL configuration
const getBackendUrl = () => {
  if (import.meta.env.VITE_BACKEND_URL) {
    return import.meta.env.VITE_BACKEND_URL;
  }
  if (import.meta.env.PROD) {
    return window.location.origin;
  }
  return 'http://localhost:3000';
};

const BACKEND_URL = getBackendUrl();

// ============================================================================
// Types
// ============================================================================

interface Token {
  text: string;
  isFinal: boolean;
  speaker?: string;
  language?: string;
  translationStatus: 'NONE' | 'ORIGINAL' | 'TRANSLATION';
}

interface SessionInfo {
  id: string;
  name: string;
  status: string;
  inputLanguage: string;
  translationType: string;
  targetLanguage?: string;
}

interface Utterance {
  id: string;
  speakerId?: string | null;
  speakerLabel?: string;
  speakerColor?: string;
  startMs: number;
  endMs: number;
  sourceLanguage: string;
  textOriginal: string;
  textTranslated?: string | null;
  createdAt: Date;
}

interface Message {
  id: string;
  originalText: string;
  translatedText: string;
  timestamp: number;
  isNew: boolean;
}

// Each "turn" in the conversation (when speaker changes, new turn is created)
interface ConversationTurn {
  id: string;
  speakerId: string;
  speakerLabel: string;
  speakerColor: string;
  messages: Message[];
}

type DisplayMode = 'original' | 'translation' | 'both';

// Speaker colors
const SPEAKER_COLORS = [
  '#3b82f6', // Blue
  '#10b981', // Green
  '#f59e0b', // Amber
  '#ef4444', // Red
  '#8b5cf6', // Purple
  '#ec4899', // Pink
  '#06b6d4', // Cyan
  '#f97316', // Orange
];

// ============================================================================
// Component
// ============================================================================

export function AudiencePage() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();

  // State
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  // Array of conversation turns - each turn is a new card (when speaker changes)
  const [conversationTurns, setConversationTurns] = useState<ConversationTurn[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [pendingText, setPendingText] = useState<{ original: string; translated: string; speaker?: string }>({
    original: '',
    translated: '',
  });

  // Settings
  const [displayMode, setDisplayMode] = useState<DisplayMode>('both');
  const showOnlyFinal = true;
  const [fontSize, setFontSize] = useState<'small' | 'medium' | 'large'>('medium');

  // Refs
  const wsRef = useRef<WebSocket | null>(null);
  const captionsEndRef = useRef<HTMLDivElement>(null);
  const speakerColorsRef = useRef<Map<string, string>>(new Map());
  const processedMessageIds = useRef<Set<string>>(new Set()); // Track processed messages to avoid duplicates

  // ============================================================================
  // Helper Functions
  // ============================================================================

  const getSpeakerColor = useCallback((speaker: string) => {
    if (!speakerColorsRef.current.has(speaker)) {
      const colorIndex = speakerColorsRef.current.size % SPEAKER_COLORS.length;
      speakerColorsRef.current.set(speaker, SPEAKER_COLORS[colorIndex]);
    }
    return speakerColorsRef.current.get(speaker) || SPEAKER_COLORS[0];
  }, []);

  const getSpeakerLabel = useCallback((speaker?: string) => {
    if (!speaker) return null;
    const speakerNum = parseInt(speaker) || 1;
    return `Speaker ${speakerNum}`;
  }, []);

  // ============================================================================
  // OPTIMIZED Token Processing (Dialogue-style turns)
  // ============================================================================

  const processTokens = useCallback((tokens: Token[]) => {
    if (!tokens || tokens.length === 0) return;

    // METRICS: Start timing frontend processing
    const frontendStartTime = performance.now();

    // SINGLE-PASS: Group tokens by speaker and translation status
    const speakerGroups = new Map<string, { original: string[]; translated: string[] }>();
    let hasFinalTokens = false;
    let pendingOriginal: string[] = [];
    let pendingTranslated: string[] = [];
    let pendingSpeaker: string | undefined;

    for (const token of tokens) {
      const speakerKey = token.speaker || 'unknown';
      
      if (token.isFinal) {
        hasFinalTokens = true;
        
        // Skip <end> tokens
        if (token.text === '<end>') continue;
        
        // Get or create speaker group
        if (!speakerGroups.has(speakerKey)) {
          speakerGroups.set(speakerKey, { original: [], translated: [] });
        }
        const group = speakerGroups.get(speakerKey)!;
        
        // Add to appropriate array
        if (token.translationStatus === 'TRANSLATION') {
          group.translated.push(token.text);
        } else {
          group.original.push(token.text);
        }
      } else {
        // Pending token - track for display
        pendingSpeaker = speakerKey !== 'unknown' ? speakerKey : pendingSpeaker;
        if (token.translationStatus === 'TRANSLATION') {
          pendingTranslated.push(token.text);
        } else {
          pendingOriginal.push(token.text);
        }
      }
    }

    // Process final tokens - update conversation turns (dialogue style)
    if (hasFinalTokens && speakerGroups.size > 0) {
      setConversationTurns(prev => {
        const updated = [...prev];
        
        for (const [speakerKey, group] of speakerGroups) {
          if (speakerKey === 'unknown') continue;
          
          const originalText = group.original.join('').trim();
          const translatedText = group.translated.join('').trim();
          
          if (!originalText && !translatedText) continue;
          
          // Get the last turn
          const lastTurn = updated[updated.length - 1];
          const messageId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
          
          // Case 1: Only translation - update last message of the last turn if it's the same speaker
          if (!originalText && translatedText && lastTurn && lastTurn.speakerId === speakerKey) {
            const lastMessage = lastTurn.messages[lastTurn.messages.length - 1];
            if (lastMessage && !lastMessage.translatedText) {
              lastMessage.translatedText = translatedText;
              lastMessage.isNew = true;
              scheduleRemoveNewFlag(lastTurn.id, lastMessage.id);
              continue;
            }
          }
          
          // Case 2: Same speaker as last turn - append message to that turn
          if (lastTurn && lastTurn.speakerId === speakerKey && originalText) {
            const lastMessage = lastTurn.messages[lastTurn.messages.length - 1];
            
            // Skip duplicate
            if (lastMessage && lastMessage.originalText === originalText) {
              if (translatedText && !lastMessage.translatedText) {
                lastMessage.translatedText = translatedText;
                lastMessage.isNew = true;
              }
              continue;
            }
            
            // Append to existing turn
            lastTurn.messages.push({
              id: messageId,
              originalText,
              translatedText,
              timestamp: Date.now(),
              isNew: true,
            });
            scheduleRemoveNewFlag(lastTurn.id, messageId);
          }
          // Case 3: Different speaker (or no turns) - create NEW turn
          else if (originalText) {
            const turnId = `turn-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
            updated.push({
              id: turnId,
              speakerId: speakerKey,
              speakerLabel: getSpeakerLabel(speakerKey) || 'Unknown',
              speakerColor: getSpeakerColor(speakerKey),
              messages: [{
                id: messageId,
                originalText,
                translatedText,
                timestamp: Date.now(),
                isNew: true,
              }],
            });
            scheduleRemoveNewFlag(turnId, messageId);
          }
        }
        
        return updated;
      });
    }

    // Update pending text
    if (pendingOriginal.length > 0 || pendingTranslated.length > 0) {
      setPendingText({
        original: pendingOriginal.join('').trim(),
        translated: pendingTranslated.join('').trim(),
        speaker: pendingSpeaker,
      });
    } else if (hasFinalTokens) {
      setPendingText({ original: '', translated: '', speaker: undefined });
    }

    // METRICS: Record frontend processing time (async, non-blocking)
    const frontendEndTime = performance.now();
    const frontendLatency = frontendEndTime - frontendStartTime;
    
    // Send to backend via WebSocket (deferred to not block rendering)
    setTimeout(() => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({
          type: 'metrics',
          stage: 'frontend_processing',
          latencyMs: frontendLatency,
        }));
      }
    }, 0);
    
    // Log only if processing took notable time (>1ms)
    if (frontendLatency > 1) {
      console.log(`[Metrics] Frontend processing: ${frontendLatency.toFixed(2)}ms (${tokens.length} tokens)`);
    }
  }, [getSpeakerLabel, getSpeakerColor]);

  // Helper to schedule removing the "new" flag after 2 seconds
  const scheduleRemoveNewFlag = (turnId: string, messageId: string) => {
    setTimeout(() => {
      setConversationTurns(prev => {
        return prev.map(turn => {
          if (turn.id === turnId) {
            return {
              ...turn,
              messages: turn.messages.map(msg => 
                msg.id === messageId ? { ...msg, isNew: false } : msg
              ),
            };
          }
          return turn;
        });
      });
    }, 2000);
  };

  // ============================================================================
  // History Processing (from database) - Dialogue style
  // ============================================================================

  const processHistory = useCallback((utterances: Utterance[]) => {
    if (!utterances || utterances.length === 0) {
      setHistoryLoading(false);
      return;
    }

    console.log(`[AudiencePage] Processing ${utterances.length} utterances from history`);

    // Sort utterances by timestamp first
    const sortedUtterances = [...utterances].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );

    setConversationTurns(prev => {
      // Build turns from history, maintaining dialogue order
      const historyTurns: ConversationTurn[] = [];
      
      for (const utterance of sortedUtterances) {
        // Skip if already processed (avoid duplicates)
        if (processedMessageIds.current.has(utterance.id)) continue;
        processedMessageIds.current.add(utterance.id);
        
        const speakerKey = utterance.speakerId || 'unknown';
        if (speakerKey === 'unknown' || !utterance.textOriginal) continue;
        
        const lastTurn = historyTurns[historyTurns.length - 1];
        const timestamp = new Date(utterance.createdAt).getTime();
        
        // Check if should append to last turn (same speaker)
        if (lastTurn && lastTurn.speakerId === speakerKey) {
          // Check for duplicate
          const isDuplicate = lastTurn.messages.some(m => 
            m.originalText === utterance.textOriginal &&
            Math.abs(m.timestamp - timestamp) < 5000
          );
          
          if (!isDuplicate) {
            lastTurn.messages.push({
              id: utterance.id,
              originalText: utterance.textOriginal,
              translatedText: utterance.textTranslated || '',
              timestamp,
              isNew: false,
            });
          }
        } else {
          // Create new turn (different speaker)
          historyTurns.push({
            id: `history-turn-${utterance.id}`,
            speakerId: speakerKey,
            speakerLabel: utterance.speakerLabel || getSpeakerLabel(speakerKey) || 'Unknown',
            speakerColor: utterance.speakerColor || getSpeakerColor(speakerKey),
            messages: [{
              id: utterance.id,
              originalText: utterance.textOriginal,
              translatedText: utterance.textTranslated || '',
              timestamp,
              isNew: false,
            }],
          });
        }
      }
      
      // Merge with existing turns (history comes before live turns)
      // But we need to handle case where history overlaps with recent tokens
      if (prev.length === 0) {
        return historyTurns;
      }
      
      // If we have existing turns, merge carefully
      // History is older, so it goes first - but check for duplicates with existing
      const existingTimestamps = new Set<number>();
      prev.forEach(turn => turn.messages.forEach(m => existingTimestamps.add(m.timestamp)));
      
      // Filter history turns that don't overlap with existing
      const nonOverlapping = historyTurns.filter(turn => 
        !turn.messages.every(m => existingTimestamps.has(m.timestamp))
      );
      
      return [...nonOverlapping, ...prev];
    });

    setHistoryLoading(false);
  }, [getSpeakerLabel, getSpeakerColor]);

  // ============================================================================
  // Server Message Handler
  // ============================================================================

  const handleServerMessage = useCallback((message: { type: string; [key: string]: unknown }) => {
    switch (message.type) {
      case 'state': {
        interface DialogueBufferTurn {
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
        
        const stateMsg = message as { 
          type: 'state'; 
          session: SessionInfo; 
          recentTokens: Token[];
          dialogueBuffer?: DialogueBufferTurn[];
        };
        
        console.log('[AudiencePage] Received initial state:', {
          dialogueTurns: stateMsg.dialogueBuffer?.length || 0,
          pendingTokens: stateMsg.recentTokens?.length || 0,
        });
        
        setSession(stateMsg.session);
        setHistoryLoading(false);
        
        // Load dialogue buffer directly (already formatted as conversation turns)
        if (stateMsg.dialogueBuffer && stateMsg.dialogueBuffer.length > 0) {
          // Convert server dialogue buffer to frontend ConversationTurn format
          const turns: ConversationTurn[] = stateMsg.dialogueBuffer.map(turn => ({
            id: turn.id,
            speakerId: turn.speakerId,
            speakerLabel: turn.speakerLabel,
            speakerColor: turn.speakerColor,
            messages: turn.messages.map(msg => ({
              id: msg.id,
              originalText: msg.originalText,
              translatedText: msg.translatedText,
              timestamp: msg.timestamp,
              isNew: false, // Historical messages are not "new"
            })),
          }));
          setConversationTurns(turns);
        }
        
        // Process any pending tokens (in-progress speech)
        if (stateMsg.recentTokens && stateMsg.recentTokens.length > 0) {
          processTokens(stateMsg.recentTokens);
        }
        break;
      }

      case 'history': {
        // Legacy history handling - can be removed later
        const historyMsg = message as { 
          type: 'history'; 
          utterances: Utterance[];
          complete: boolean;
        };
        console.log('[AudiencePage] Received history (legacy):', historyMsg.utterances?.length, 'utterances');
        processHistory(historyMsg.utterances);
        break;
      }

      case 'tokens': {
        const tokensMsg = message as { type: 'tokens'; tokens: Token[] };
        processTokens(tokensMsg.tokens);
        break;
      }

      case 'session_ended': {
        setError('Session has ended');
        break;
      }

      case 'error': {
        setError(message.message as string);
        break;
      }
    }
  }, [processTokens, processHistory]);

  // ============================================================================
  // Effects
  // ============================================================================

  // Scroll to bottom when new captions arrive
  useEffect(() => {
    captionsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [pendingText, conversationTurns]);

  // Fetch session info
  useEffect(() => {
    if (!sessionId) {
      setError('No session ID provided');
      return;
    }

    fetch(`${BACKEND_URL}/api/sessions/${sessionId}`)
      .then(res => {
        if (!res.ok) throw new Error('Session not found');
        return res.json();
      })
      .then(data => setSession(data.session))
      .catch(err => setError(err.message));
  }, [sessionId]);

  // WebSocket connection
  useEffect(() => {
    if (!sessionId) return;

    const wsUrl = BACKEND_URL.replace(/^http/, 'ws') + `/ws/audience/${sessionId}`;
    console.log('[AudiencePage] Connecting to WebSocket:', wsUrl);
    
    const connect = () => {
      setConnectionStatus('connecting');
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        console.log('[Audience] WebSocket connected');
        setConnectionStatus('connected');
      };

      ws.onclose = () => {
        console.log('[Audience] WebSocket closed');
        setConnectionStatus('disconnected');
        setTimeout(() => {
          if (wsRef.current === ws) connect();
        }, 3000);
      };

      ws.onerror = (error) => {
        console.error('[Audience] WebSocket error:', error);
      };

      ws.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data);
          handleServerMessage(message);
        } catch (e) {
          console.error('[Audience] Failed to parse message:', e);
        }
      };
    };

    connect();

    return () => {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [sessionId, handleServerMessage]);

  // ============================================================================
  // Render
  // ============================================================================

  if (error && !session) {
    return (
      <div className="audience-page">
        <div className="error-container">
          <h2>Error</h2>
          <p>{error}</p>
          <button className="btn btn-primary" onClick={() => navigate('/')}>
            Go Home
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`audience-page font-${fontSize}`}>
      {/* Header */}
      <header className="audience-header">
        <div className="header-left">
          <h1>{session?.name || 'Live Captions'}</h1>
          <div className={`status-indicator ${connectionStatus}`}>
            <span className="dot"></span>
            <span>{connectionStatus === 'connected' ? 'Live' : connectionStatus}</span>
          </div>
        </div>
        <SettingsPanel
          displayMode={displayMode}
          onDisplayModeChange={setDisplayMode}
          fontSize={fontSize}
          onFontSizeChange={setFontSize}
          hasTranslation={!!session?.targetLanguage}
        />
      </header>

      {/* Captions Area */}
      <main className="captions-container">
        {/* History Loading Indicator */}
        {historyLoading && (
          <div className="history-loading">
            <span className="loading-spinner"></span>
            <span>Loading conversation history...</span>
          </div>
        )}

        <div className="captions-scroll">
          {/* Render conversation turns (dialogue style) */}
          {conversationTurns.map((turn) => (
            <div key={turn.id} className="speaker-card">
              {/* Speaker Header */}
              <div 
                className="speaker-header"
                style={{ borderLeftColor: turn.speakerColor }}
              >
                <span 
                  className="speaker-name"
                  style={{ color: turn.speakerColor }}
                >
                  {turn.speakerLabel}
                </span>
              </div>
              
              {/* Messages for this turn */}
              <div className="speaker-messages">
                {turn.messages.map((message) => (
                  <div 
                    key={message.id} 
                    className={`message-block ${message.isNew ? 'new-entry' : ''}`}
                  >
                    {displayMode === 'both' ? (
                      <div className="message-parallel">
                        {message.originalText && (
                          <div className="message-text original">
                            {message.originalText}
                          </div>
                        )}
                        {message.translatedText && (
                          <div className="message-text translation">
                            {message.translatedText}
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                        {displayMode === 'original' && message.originalText && (
                          <div className="message-text original">
                            {message.originalText}
                          </div>
                        )}
                        {displayMode === 'translation' && message.translatedText && (
                          <div className="message-text translation">
                            {message.translatedText}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
          
          {/* Pending (non-final) text */}
          {!showOnlyFinal && (pendingText.original || pendingText.translated) && pendingText.speaker && (
            <div className="speaker-card">
              <div 
                className="speaker-header"
                style={{ borderLeftColor: getSpeakerColor(pendingText.speaker) }}
              >
                <span 
                  className="speaker-name"
                  style={{ color: getSpeakerColor(pendingText.speaker) }}
                >
                  {getSpeakerLabel(pendingText.speaker)}
                </span>
              </div>
              <div className="speaker-messages">
                <div className="message-block pending">
                  {displayMode === 'both' ? (
                    <div className="message-parallel">
                      {pendingText.original && (
                        <div className="message-text original pending">
                          {pendingText.original}
                        </div>
                      )}
                      {pendingText.translated && (
                        <div className="message-text translation pending">
                          {pendingText.translated}
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      {displayMode === 'original' && pendingText.original && (
                        <div className="message-text original pending">
                          {pendingText.original}
                        </div>
                      )}
                      {displayMode === 'translation' && pendingText.translated && (
                        <div className="message-text translation pending">
                          {pendingText.translated}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          )}
          
          <div ref={captionsEndRef} />
        </div>

        {/* Empty state */}
        {conversationTurns.length === 0 && !pendingText.original && !pendingText.translated && !historyLoading && (
          <div className="empty-state">
            <p>Waiting for captions...</p>
            <p className="empty-hint">
              {connectionStatus === 'connected' 
                ? 'Captions will appear here when the speaker starts talking'
                : `Connection status: ${connectionStatus}`}
            </p>
            {connectionStatus === 'disconnected' && (
              <p className="empty-hint" style={{ color: 'var(--color-accent-error)' }}>
                Reconnecting...
              </p>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
