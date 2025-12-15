import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { AudioStreamer, AudioStreamerState } from '../lib/AudioStreamer';
import './PanelCapturePage.css';

// Backend URL configuration
// In development: use direct connection (or VITE_BACKEND_URL if set)
// In production: use same origin (frontend served by backend)
const getBackendUrl = () => {
  // Production: use same origin (frontend served by backend)
  if (import.meta.env.PROD) {
    return window.location.origin;
  }
  
  // Development: Panel page ALWAYS uses localhost backend
  // (Panel page runs on same machine as backend)
  // VITE_BACKEND_URL is for Audience page only (remote devices via ngrok)
  console.log('[PanelCapturePage] Using localhost backend (panel runs on same machine)');
  return 'http://localhost:3000';
};

const BACKEND_URL = getBackendUrl();

interface SessionInfo {
  id: string;
  name: string;
  status: string;
  inputLanguage: string;
  translationType: string;
  targetLanguage?: string;
  contextTerms?: string[];
}

export function PanelCapturePage() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();
  
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [streamerState, setStreamerState] = useState<AudioStreamerState>('idle');
  const [audioLevel, setAudioLevel] = useState(0);
  
  const audioStreamerRef = useRef<AudioStreamer | null>(null);

  // Fetch session info on mount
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

  // Create AudioStreamer lazily when user clicks Start
  const getOrCreateStreamer = useCallback(() => {
    if (audioStreamerRef.current) {
      return audioStreamerRef.current;
    }
    
    if (!sessionId) return null;
    
    const wsUrl = BACKEND_URL.replace(/^http/, 'ws') + `/ws/panel/${sessionId}`;
    
    const streamer = new AudioStreamer({
      sessionId,
      wsUrl,
      onStateChange: setStreamerState,
      onAudioLevel: setAudioLevel,
      onError: setError,
    });
    
    audioStreamerRef.current = streamer;
    return streamer;
  }, [sessionId]);

  // Cleanup on unmount only
  useEffect(() => {
    return () => {
      if (audioStreamerRef.current) {
        audioStreamerRef.current.stop();
        audioStreamerRef.current.disconnect();
        audioStreamerRef.current = null;
      }
    };
  }, []);

  const handleStart = useCallback(async () => {
    const streamer = getOrCreateStreamer();
    if (!streamer) return;
    
    try {
      setError(null);
      await streamer.start();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start');
    }
  }, [getOrCreateStreamer]);

  const handleStop = useCallback(() => {
    if (!audioStreamerRef.current) return;
    audioStreamerRef.current.stop();
  }, []);

  const getStatusText = () => {
    switch (streamerState) {
      case 'idle': return 'Ready to start';
      case 'connecting': return 'Connecting...';
      case 'connected': return 'Connected (not streaming)';
      case 'streaming': return 'Streaming audio';
      case 'error': return 'Error occurred';
      default: return 'Unknown';
    }
  };

  const getStatusClass = () => {
    switch (streamerState) {
      case 'streaming': return 'connected';
      case 'connected': return 'connected';
      case 'connecting': return 'connecting';
      case 'error': return 'disconnected';
      default: return 'disconnected';
    }
  };

  if (error && !session) {
    return (
      <div className="panel-page">
        <div className="panel-container">
          <div className="error-message">
            <h2>Error</h2>
            <p>{error}</p>
            <button className="btn btn-primary" onClick={() => navigate('/')}>
              Go Home
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="panel-page">
      <div className="panel-container">
        <header className="panel-header">
          <h1>Panel Capture</h1>
          {session && (
            <div className="session-info">
              <h2>{session.name}</h2>
              <div className="session-meta">
                <span>Language: {session.inputLanguage.toUpperCase()}</span>
                {session.targetLanguage && (
                  <span>→ {session.targetLanguage.toUpperCase()}</span>
                )}
              </div>
              {session.contextTerms && session.contextTerms.length > 0 && (
                <div className="session-context">
                  <label>Session Context:</label>
                  <div className="context-tags">
                    {session.contextTerms.map((term, index) => (
                      <span key={index} className="context-tag">{term}</span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </header>

        <main className="panel-main">
          {/* Status */}
          <div className="status-section">
            <div className={`status-indicator ${getStatusClass()}`}>
              <span className="dot"></span>
              <span>{getStatusText()}</span>
            </div>
          </div>

          {/* Audio Level Meter */}
          <div className="audio-meter-section">
            <label>Audio Level</label>
            <div className="audio-meter">
              <div 
                className="audio-meter-fill" 
                style={{ width: `${Math.min(audioLevel * 100, 100)}%` }}
              />
            </div>
          </div>

          {/* Controls */}
          <div className="controls-section">
            {streamerState === 'streaming' ? (
              <button 
                className="btn btn-danger btn-large control-btn"
                onClick={handleStop}
              >
                <span className="btn-icon">⏹</span>
                Stop Streaming
              </button>
            ) : (
              <button 
                className="btn btn-primary btn-large control-btn"
                onClick={handleStart}
                disabled={streamerState === 'connecting'}
              >
                <span className="btn-icon">🎤</span>
                {streamerState === 'connecting' ? 'Connecting...' : 'Start Streaming'}
              </button>
            )}
          </div>

          {/* Error Display */}
          {error && (
            <div className="error-banner">
              <p>{error}</p>
            </div>
          )}

          {/* Instructions */}
          <div className="instructions-section">
            <h3>Instructions</h3>
            <ol>
              <li>Click "Start Streaming" to begin capturing audio</li>
              <li>Grant microphone permission when prompted</li>
              <li>Speak clearly into the microphone</li>
              <li>The audio level meter shows your input volume</li>
              <li>Click "Stop Streaming" when finished</li>
            </ol>
          </div>

          {/* Audience Link */}
          {session && (
            <div className="audience-link-section">
              <h3>Audience URL</h3>
              <code className="audience-url">
                {window.location.origin}/session/{sessionId}
              </code>
              <button 
                className="btn btn-secondary"
                onClick={() => {
                  navigator.clipboard.writeText(`${window.location.origin}/session/${sessionId}`);
                }}
              >
                Copy URL
              </button>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

