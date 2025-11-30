import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { SettingsPanel } from '../components/SettingsPanel';
import './AudiencePage.css';

// Backend URL configuration
// In development: use direct connection (or VITE_BACKEND_URL if set)
// In production: use same origin (frontend served by backend)
const getBackendUrl = () => {
  if (import.meta.env.VITE_BACKEND_URL) {
    return import.meta.env.VITE_BACKEND_URL;
  }
  // In production, frontend is served by backend, so use same origin
  if (import.meta.env.PROD) {
    return window.location.origin;
  }
  // In development, connect directly to backend (avoids WebSocket proxy issues)
  return 'http://localhost:3000';
};

const BACKEND_URL = getBackendUrl();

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

interface SpeakerCard {
  speakerId: string;
  speakerLabel: string;
  speakerColor: string;
  messages: Array<{
    id: string;
    originalText: string;
    translatedText: string;
    timestamp: number;
    isNew: boolean;
  }>;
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

export function AudiencePage() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();

  const [session, setSession] = useState<SessionInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  // Using speakerCards for display instead of flat captions list
  const [pendingText, setPendingText] = useState<{ original: string; translated: string; speaker?: string }>({
    original: '',
    translated: '',
  });
  const [speakerCards, setSpeakerCards] = useState<Map<string, SpeakerCard>>(new Map());

  // Settings
  const [displayMode, setDisplayMode] = useState<DisplayMode>('both');
  // Always show only final captions (no pending/partial text)
  const showOnlyFinal = true;
  const [fontSize, setFontSize] = useState<'small' | 'medium' | 'large'>('medium');

  const wsRef = useRef<WebSocket | null>(null);
  const captionsEndRef = useRef<HTMLDivElement>(null);
  const speakerColorsRef = useRef<Map<string, string>>(new Map());

  // Get color for speaker
  const getSpeakerColor = useCallback((speaker: string) => {
    if (!speakerColorsRef.current.has(speaker)) {
      const colorIndex = speakerColorsRef.current.size % SPEAKER_COLORS.length;
      speakerColorsRef.current.set(speaker, SPEAKER_COLORS[colorIndex]);
    }
    return speakerColorsRef.current.get(speaker) || SPEAKER_COLORS[0];
  }, []);

  // Get speaker label
  const getSpeakerLabel = useCallback((speaker?: string) => {
    if (!speaker) return null;
    // Soniox speaker labels are "1", "2", "3", etc. (1-indexed)
    const speakerNum = parseInt(speaker) || 1;
    return `Speaker ${speakerNum}`;
  }, []);

  // Scroll to bottom when new captions arrive
  useEffect(() => {
    captionsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [pendingText, speakerCards]);

  // Debug: Log speaker cards changes
  useEffect(() => {
    console.log('[AudiencePage] Speaker cards updated:', speakerCards.size);
    speakerCards.forEach((card, id) => {
      console.log(`[AudiencePage] Speaker ${id}: ${card.messages.length} messages`);
    });
  }, [speakerCards]);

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
      .then(data => {
        setSession(data.session);
      })
      .catch(err => {
        setError(err.message);
      });
  }, [sessionId]);

  // Connect to WebSocket
  useEffect(() => {
    if (!sessionId) return;

    // Connect directly to backend WebSocket (not through Vite proxy)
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
        // Reconnect after 3 seconds
        setTimeout(() => {
          if (wsRef.current === ws) {
            connect();
          }
        }, 3000);
      };

      ws.onerror = (error) => {
        console.error('[Audience] WebSocket error:', error);
      };

      ws.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data);
          console.log('[AudiencePage] Received message:', message.type, message);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]); // Only depend on sessionId, handleServerMessage is stable

  // Process tokens function - must be defined before handleServerMessage
  const processTokens = useCallback((tokens: Token[]) => {
    if (!tokens || tokens.length === 0) {
      console.log('[AudiencePage] No tokens to process');
      return;
    }
    
    console.log('[AudiencePage] Processing tokens:', tokens.length, tokens);
    console.log('[AudiencePage] Token details:', tokens.map(t => ({
      text: t.text,
      isFinal: t.isFinal,
      speaker: t.speaker,
      translationStatus: t.translationStatus
    })));
    
    // Separate final and pending tokens
    const finalTokens: Token[] = [];
    const pendingTokens: Token[] = [];
    
    for (const token of tokens) {
      if (token.isFinal) {
        finalTokens.push(token);
      } else {
        pendingTokens.push(token);
      }
    }
    
    console.log('[AudiencePage] Final tokens:', finalTokens.length, 'Pending tokens:', pendingTokens.length);
    
    // Process final tokens - create messages
    // For now, only process final tokens to create messages
    // Pending tokens are handled separately below
    const tokensToProcess = finalTokens;
    
    if (tokensToProcess.length > 0) {
      // Group tokens by speaker
      const tokensBySpeaker = new Map<string, { original: Token[]; translated: Token[] }>();
      
      for (const token of tokensToProcess) {
        const speakerKey = token.speaker || 'unknown';
        if (!tokensBySpeaker.has(speakerKey)) {
          tokensBySpeaker.set(speakerKey, { original: [], translated: [] });
        }
        
        const group = tokensBySpeaker.get(speakerKey)!;
        if (token.translationStatus === 'TRANSLATION') {
          group.translated.push(token);
        } else {
          group.original.push(token);
        }
      }
      
      // Create messages for each speaker
      for (const [speakerKey, groups] of tokensBySpeaker.entries()) {
        // Join tokens WITHOUT spaces - tokens already include proper spacing
        const originalText = groups.original.map(t => t.text).join('').trim();
        const translatedText = groups.translated.map(t => t.text).join('').trim();
        
        // Skip <end> tokens
        if (originalText === '<end>' || translatedText === '<end>') continue;
        
        console.log(`[AudiencePage] Speaker ${speakerKey}: original="${originalText}", translated="${translatedText}"`);
        
        if (originalText || translatedText) {
          // Update speaker cards only (removed duplicate setCaptions)
          if (speakerKey !== 'unknown') {
            setSpeakerCards(prev => {
              const updated = new Map(prev);
              const speakerId = speakerKey;
              const speakerLabel = getSpeakerLabel(speakerId) || 'Unknown';
              const speakerColor = getSpeakerColor(speakerId);
              
              if (!updated.has(speakerId)) {
                updated.set(speakerId, {
                  speakerId,
                  speakerLabel,
                  speakerColor,
                  messages: [],
                });
              }
              
              const card = updated.get(speakerId)!;
              const messageId = Date.now().toString() + Math.random().toString(36).substr(2, 9);
              const lastMessage = card.messages[card.messages.length - 1];
              
              // Case 1: Only translation tokens - update the last message
              if (!originalText && translatedText && lastMessage && !lastMessage.translatedText) {
                lastMessage.translatedText = translatedText;
                lastMessage.isNew = true;
                
                setTimeout(() => {
                  setSpeakerCards(prevState => {
                    const updatedState = new Map(prevState);
                    if (updatedState.has(speakerId)) {
                      const updatedCard = updatedState.get(speakerId)!;
                      const msg = updatedCard.messages.find(m => m.id === lastMessage.id);
                      if (msg) msg.isNew = false;
                    }
                    return updatedState;
                  });
                }, 2000);
              }
              // Case 2: Original text exists - check for duplicates before adding
              else if (originalText) {
                // Skip if the last message has the same original text (duplicate)
                if (lastMessage && lastMessage.originalText === originalText) {
                  // Just update translation if we have new one
                  if (translatedText && !lastMessage.translatedText) {
                    lastMessage.translatedText = translatedText;
                    lastMessage.isNew = true;
                  }
                } else {
                  // New unique message
                  card.messages.push({
                    id: messageId,
                    originalText: originalText,
                    translatedText: translatedText,
                    timestamp: Date.now(),
                    isNew: true,
                  });
                  
                  setTimeout(() => {
                    setSpeakerCards(prevState => {
                      const updatedState = new Map(prevState);
                      if (updatedState.has(speakerId)) {
                        const updatedCard = updatedState.get(speakerId)!;
                        updatedCard.messages = updatedCard.messages.map(msg => 
                          msg.id === messageId ? { ...msg, isNew: false } : msg
                        );
                      }
                      return updatedState;
                    });
                  }, 2000);
                }
              }
              
              return updated;
            });
          }
        }
      }
    }
    
    // Process pending tokens - update pending text
    if (pendingTokens.length > 0) {
      const pendingBySpeaker = new Map<string, { original: Token[]; translated: Token[] }>();
      
      for (const token of pendingTokens) {
        const speakerKey = token.speaker || 'unknown';
        if (!pendingBySpeaker.has(speakerKey)) {
          pendingBySpeaker.set(speakerKey, { original: [], translated: [] });
        }
        
        const group = pendingBySpeaker.get(speakerKey)!;
        if (token.translationStatus === 'TRANSLATION') {
          group.translated.push(token);
        } else {
          group.original.push(token);
        }
      }
      
      // Get the most recent speaker's pending text
      if (pendingBySpeaker.size > 0) {
        const lastSpeaker = Array.from(pendingBySpeaker.keys()).pop()!;
        const groups = pendingBySpeaker.get(lastSpeaker)!;
        // Join WITHOUT spaces - tokens already include proper spacing
        const originalText = groups.original.map(t => t.text).join('').trim();
        const translatedText = groups.translated.map(t => t.text).join('').trim();
        
        setPendingText({
          original: originalText,
          translated: translatedText,
          speaker: lastSpeaker !== 'unknown' ? lastSpeaker : undefined,
        });
      }
    } else if (finalTokens.length > 0) {
      // Clear pending text if we only have final tokens
      setPendingText({ original: '', translated: '', speaker: undefined });
    }
  }, [getSpeakerLabel, getSpeakerColor, showOnlyFinal]);

  // Handle server messages
  const handleServerMessage = useCallback((message: { type: string; [key: string]: unknown }) => {
    switch (message.type) {
      case 'state': {
        // Initial state with session info and recent tokens
        const stateMsg = message as { 
          type: 'state'; 
          session: SessionInfo; 
          recentTokens: Token[];
        };
        console.log('[AudiencePage] Received initial state:', stateMsg);
        setSession(stateMsg.session);
        
        // Process recent tokens - this will create speaker cards and messages
        if (stateMsg.recentTokens && stateMsg.recentTokens.length > 0) {
          console.log('[AudiencePage] Processing', stateMsg.recentTokens.length, 'recent tokens');
          processTokens(stateMsg.recentTokens);
        } else {
          console.log('[AudiencePage] No recent tokens in initial state');
        }
        break;
      }

      case 'tokens': {
        // Incremental token updates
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
  }, [processTokens]);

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
        <div className="captions-scroll">
          {/* Render speaker cards */}
          {Array.from(speakerCards.values()).map((card) => (
            <div key={card.speakerId} className="speaker-card">
              {/* Speaker Header */}
              <div 
                className="speaker-header"
                style={{ borderLeftColor: card.speakerColor }}
              >
                <span 
                  className="speaker-name"
                  style={{ color: card.speakerColor }}
                >
                  {card.speakerLabel}
                </span>
              </div>
              
              {/* Messages for this speaker */}
              <div className="speaker-messages">
                {card.messages.map((message) => (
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
        {speakerCards.size === 0 && !pendingText.original && !pendingText.translated && (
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

