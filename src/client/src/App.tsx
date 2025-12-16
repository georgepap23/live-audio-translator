import { useState, useCallback, useRef, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { CreateSessionResponse } from '../../shared/types';
import { AudioStreamer, AudioStreamerState } from './lib/AudioStreamer';
import './styles/App.css';

interface SessionConfig {
  name: string;
  inputLanguage: string;
  targetLanguage: string;
  contextTerms: string;
  sessionContext: string; // DeepL & Soniox translation context
  // Soniox general context (fixed + dynamic speakers)
  sonioxDomain: string;
  sonioxTopic: string;
  sonioxSpeaker1: string;
  sonioxExtraSpeakers: string[]; // speaker_2, speaker_3, etc.
  ttsSpeed: number;
  ttsStability: number;
  ttsSimilarityBoost: number;
}

type SessionStatus = 'idle' | 'creating' | 'ready' | 'error';

// Backend URL configuration
const getBackendUrl = () => {
  if (import.meta.env.PROD) {
    return window.location.origin;
  }
  return import.meta.env.VITE_API_URL || 'http://localhost:3000';
};

export function App() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [status, setStatus] = useState<SessionStatus>('idle');
  const [config, setConfig] = useState<SessionConfig>({
    name: '',
    inputLanguage: 'en',
    targetLanguage: 'el',
    contextTerms: '',
    sessionContext: '',
    sonioxDomain: '',
    sonioxTopic: '',
    sonioxSpeaker1: '',
    sonioxExtraSpeakers: [],
    ttsSpeed: 1.0,
    ttsStability: 0.5,
    ttsSimilarityBoost: 0.75,
  });
  const [sessionData, setSessionData] = useState<CreateSessionResponse | null>(null);
  const [error, setError] = useState<string>('');
  const [streamerState, setStreamerState] = useState<AudioStreamerState>('idle');
  const [audioLevel, setAudioLevel] = useState(0);
  
  const audioStreamerRef = useRef<AudioStreamer | null>(null);

  // Load session from URL on mount
  useEffect(() => {
    const sessionId = searchParams.get('session');
    if (sessionId) {
      loadSession(sessionId);
    }
  }, []);

  // Load existing session from backend
  const loadSession = async (sessionId: string) => {
    try {
      setStatus('creating'); // Show loading state
      setError('');
      
      const backendUrl = getBackendUrl();
      const response = await fetch(`${backendUrl}/api/sessions/${sessionId}`);
      
      if (!response.ok) {
        throw new Error('Session not found');
      }
      
      const data = await response.json();
      
      // Use session data from backend (includes proper ngrok URLs)
      const sessionResponse: CreateSessionResponse = {
        sessionId: data.session.id,
        audienceUrl: data.audienceUrl,
        panelCaptureUrl: data.panelCaptureUrl,
        session: data.session,
      };
      
      setSessionData(sessionResponse);
      setStatus('ready');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load session');
      setStatus('error');
      // Clear invalid session ID from URL
      setSearchParams({});
    }
  };

  const handleInputChange = (field: keyof SessionConfig, value: string | number) => {
    setConfig(prev => ({ ...prev, [field]: value }));
  };

  // Cleanup audio streamer on unmount
  useEffect(() => {
    return () => {
      if (audioStreamerRef.current) {
        audioStreamerRef.current.stop();
        audioStreamerRef.current.disconnect();
        audioStreamerRef.current = null;
      }
    };
  }, []);

  // Create AudioStreamer lazily when needed
  const getOrCreateStreamer = useCallback(() => {
    if (audioStreamerRef.current) {
      return audioStreamerRef.current;
    }
    
    if (!sessionData?.sessionId) return null;
    
    const backendUrl = getBackendUrl();
    const wsUrl = backendUrl.replace(/^http/, 'ws') + `/ws/panel/${sessionData.sessionId}`;
    
    const streamer = new AudioStreamer({
      sessionId: sessionData.sessionId,
      wsUrl,
      onStateChange: setStreamerState,
      onAudioLevel: setAudioLevel,
      onError: (err) => setError(err),
    });
    
    audioStreamerRef.current = streamer;
    return streamer;
  }, [sessionData?.sessionId]);

  const handleStartStreaming = useCallback(async () => {
    const streamer = getOrCreateStreamer();
    if (!streamer) return;
    
    try {
      setError('');
      await streamer.start();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start streaming');
    }
  }, [getOrCreateStreamer]);

  const handleStopStreaming = useCallback(() => {
    if (!audioStreamerRef.current) return;
    audioStreamerRef.current.stop();
  }, []);

  const getStreamingStatusText = () => {
    switch (streamerState) {
      case 'idle': return 'Ready to stream';
      case 'connecting': return 'Connecting...';
      case 'connected': return 'Connected (not streaming)';
      case 'streaming': return 'Live - Streaming Audio';
      case 'error': return 'Error occurred';
      default: return 'Unknown';
    }
  };

  const getStreamingStatusClass = () => {
    switch (streamerState) {
      case 'streaming': return 'status-streaming';
      case 'connected': return 'status-connected';
      case 'connecting': return 'status-connecting';
      case 'error': return 'status-error';
      default: return 'status-idle';
    }
  };

  const initializeSession = async () => {
    if (!config.name.trim()) {
      setError('Session name is required');
      return;
    }

    setStatus('creating');
    setError('');

    try {
      const backendUrl = getBackendUrl();
      
      // Build Soniox general context array from individual fields
      const sonioxGeneralContext: { key: string; value: string }[] = [];
      if (config.sonioxDomain.trim()) {
        sonioxGeneralContext.push({ key: 'domain', value: config.sonioxDomain.trim() });
      }
      if (config.sonioxTopic.trim()) {
        sonioxGeneralContext.push({ key: 'topic', value: config.sonioxTopic.trim() });
      }
      if (config.sonioxSpeaker1.trim()) {
        sonioxGeneralContext.push({ key: 'speaker_1', value: config.sonioxSpeaker1.trim() });
      }
      // Add extra speakers (speaker_2, speaker_3, etc.)
      config.sonioxExtraSpeakers.forEach((speaker, index) => {
        if (speaker.trim()) {
          sonioxGeneralContext.push({ key: `speaker_${index + 2}`, value: speaker.trim() });
        }
      });
      
      const response = await fetch(`${backendUrl}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: config.name,
          inputLanguage: config.inputLanguage,
          translationType: 'ONE_WAY',
          targetLanguage: config.targetLanguage,
          contextTerms: config.contextTerms.split(',').map(t => t.trim()).filter(Boolean),
          sessionContext: config.sessionContext.trim() || undefined,
          sonioxGeneralContext: sonioxGeneralContext.length > 0 ? sonioxGeneralContext : undefined,
          ttsConfig: {
            speed: config.ttsSpeed,
            stability: config.ttsStability,
            similarityBoost: config.ttsSimilarityBoost,
          },
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to create session');
      }

      const data: CreateSessionResponse = await response.json();
      setSessionData(data);
      setStatus('ready');
      
      // Add session ID to URL so page can be refreshed
      setSearchParams({ session: data.sessionId });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      setStatus('error');
    }
  };

  const downloadQRCode = async () => {
    if (!sessionData) return;
    
    try {
      const backendUrl = getBackendUrl();
      const qrUrl = `${backendUrl}/api/sessions/${sessionData.sessionId}/qr`;
      
      // Fetch the image as a blob
      const response = await fetch(qrUrl);
      const blob = await response.blob();
      
      // Create a temporary URL for the blob
      const blobUrl = URL.createObjectURL(blob);
      
      // Create invisible link and trigger download
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `qr-${sessionData.sessionId}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      
      // Clean up the blob URL
      URL.revokeObjectURL(blobUrl);
    } catch (error) {
      console.error('Failed to download QR code:', error);
      setError('Failed to download QR code');
    }
  };

  const resetSession = () => {
    // Stop and cleanup streamer
    if (audioStreamerRef.current) {
      audioStreamerRef.current.stop();
      audioStreamerRef.current.disconnect();
      audioStreamerRef.current = null;
    }
    
    setStatus('idle');
    setSessionData(null);
    setError('');
    setStreamerState('idle');
    setAudioLevel(0);
    
    // Clear session ID from URL
    setSearchParams({});
  };

  return (
    <div className="app-container">
      <header className="app-header">
        <h1>🎙️ Live Audio Translation Control Panel</h1>
        <p className="subtitle">Professional A/V Operator Interface</p>
      </header>

      <main className="app-main">
        {/* Instructions Section */}
        <section className="instructions-section">
          <h2>📋 How to Use This System</h2>
          <div className="instructions-grid">
            <div className="instruction-card">
              <div className="step-number">1</div>
              <h3>Configure Session</h3>
              <p>Fill in the session details below, including languages and optional voice settings.</p>
            </div>
            <div className="instruction-card">
              <div className="step-number">2</div>
              <h3>Initialize Session</h3>
              <p>Click "Initialize Session" to create the event and generate the audience QR code.</p>
            </div>
            <div className="instruction-card">
              <div className="step-number">3</div>
              <h3>Share QR Code</h3>
              <p>Download and display the QR code for attendees to scan and access live captions.</p>
            </div>
            <div className="instruction-card">
              <div className="step-number">4</div>
              <h3>Start Streaming</h3>
              <p>Click "Start Streaming" button below, grant microphone access when prompted, and begin capturing audio.</p>
            </div>
          </div>
        </section>

        {/* Configuration Form */}
        {status === 'idle' || status === 'creating' || status === 'error' ? (
          <section className="config-section">
            <h2>⚙️ Session Configuration</h2>

            {error && (
              <div className="error-message">
                <strong>Error:</strong> {error}
              </div>
            )}

            <form onSubmit={(e) => { e.preventDefault(); initializeSession(); }} className="config-form">
              {/* Mandatory Fields */}
              <div className="form-group">
                <label htmlFor="name" className="required">Session Name</label>
                <input
                  id="name"
                  type="text"
                  value={config.name}
                  onChange={(e) => handleInputChange('name', e.target.value)}
                  placeholder="e.g., Tech Conference 2024"
                  required
                  disabled={status === 'creating'}
                />
                <small>A descriptive name for this translation session</small>
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="inputLanguage" className="required">Original Language (Input)</label>
                  <select
                    id="inputLanguage"
                    value={config.inputLanguage}
                    onChange={(e) => handleInputChange('inputLanguage', e.target.value)}
                    required
                    disabled={status === 'creating'}
                  >
                    <option value="en">English</option>
                    <option value="el">Greek (Ελληνικά)</option>
                    <option value="es">Spanish (Español)</option>
                    <option value="fr">French (Français)</option>
                    <option value="de">German (Deutsch)</option>
                    <option value="it">Italian (Italiano)</option>
                    <option value="pt">Portuguese (Português)</option>
                    <option value="ru">Russian (Русский)</option>
                    <option value="zh">Chinese (中文)</option>
                    <option value="ja">Japanese (日本語)</option>
                    <option value="ko">Korean (한국어)</option>
                    <option value="ar">Arabic (العربية)</option>
                  </select>
                </div>

                <div className="form-group">
                  <label htmlFor="targetLanguage" className="required">Target Language (Translation)</label>
                  <select
                    id="targetLanguage"
                    value={config.targetLanguage}
                    onChange={(e) => handleInputChange('targetLanguage', e.target.value)}
                    required
                    disabled={status === 'creating'}
                  >
                    <option value="el">Greek (Ελληνικά)</option>
                    <option value="en">English</option>
                    <option value="es">Spanish (Español)</option>
                    <option value="fr">French (Français)</option>
                    <option value="de">German (Deutsch)</option>
                    <option value="it">Italian (Italiano)</option>
                    <option value="pt">Portuguese (Português)</option>
                    <option value="ru">Russian (Русский)</option>
                    <option value="zh">Chinese (中文)</option>
                    <option value="ja">Japanese (日本語)</option>
                    <option value="ko">Korean (한국어)</option>
                    <option value="ar">Arabic (العربية)</option>
                  </select>
                </div>
              </div>

              {/* Optional Fields */}
              <details className="optional-section" open>
                <summary>🎯 Optional: Context & Vocabulary</summary>
                <div className="optional-section-content">
                  <div className="form-group">
                    <label htmlFor="contextTerms">Soniox - Special Terms & Names</label>
                    <textarea
                      id="contextTerms"
                      value={config.contextTerms}
                      onChange={(e) => handleInputChange('contextTerms', e.target.value)}
                      placeholder="e.g., OpenAI, ChatGPT, Kubernetes, GraphQL"
                      rows={3}
                      disabled={status === 'creating'}
                    />
                    <small>Comma-separated list of technical terms, brand names, or unique vocabulary for speech recognition</small>
                  </div>

                  <div className="form-group">
                    <label htmlFor="sessionContext">Session Context (DeepL & Soniox)</label>
                    <textarea
                      id="sessionContext"
                      value={config.sessionContext}
                      onChange={(e) => handleInputChange('sessionContext', e.target.value)}
                      placeholder="e.g., This is a technical conference about artificial intelligence and machine learning"
                      rows={3}
                      disabled={status === 'creating'}
                    />
                    <small>Describe the session topic or conversation context (used by both DeepL and Soniox)</small>
                  </div>

                  {/* Soniox General Context: Fixed key-value pairs */}
                  <div className="form-group" style={{ marginTop: '1.5rem', padding: '1rem', background: '#1a3355', borderRadius: '8px', border: '1px solid #376996' }}>
                    <div style={{ marginBottom: '1rem', fontWeight: '600', color: '#ffffff' }}>
                      Soniox - General Context (Optional)
                    </div>
                    <small style={{ display: 'block', marginBottom: '1rem', color: '#b0c4de' }}>
                      Structured metadata to guide speech recognition accuracy
                    </small>

                    {/* Fixed fields: domain, topic, speaker_1 */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: '0.5rem', alignItems: 'center' }}>
                        <label style={{ fontWeight: '500', color: '#b0c4de' }}>domain:</label>
                        <input
                          type="text"
                          value={config.sonioxDomain}
                          onChange={(e) => handleInputChange('sonioxDomain', e.target.value)}
                          placeholder="e.g., Podcast, Panel, Tech Conference"
                          disabled={status === 'creating'}
                          style={{ padding: '0.5rem', border: '2px solid #376996', borderRadius: '6px', background: '#0a1f44', color: '#ffffff' }}
                        />
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: '0.5rem', alignItems: 'center' }}>
                        <label style={{ fontWeight: '500', color: '#b0c4de' }}>topic:</label>
                        <input
                          type="text"
                          value={config.sonioxTopic}
                          onChange={(e) => handleInputChange('sonioxTopic', e.target.value)}
                          placeholder="e.g., AI in Healthcare"
                          disabled={status === 'creating'}
                          style={{ padding: '0.5rem', border: '2px solid #376996', borderRadius: '6px', background: '#0a1f44', color: '#ffffff' }}
                        />
                      </div>

                      <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: '0.5rem', alignItems: 'center' }}>
                        <label style={{ fontWeight: '500', color: '#b0c4de' }}>speaker_1:</label>
                        <input
                          type="text"
                          value={config.sonioxSpeaker1}
                          onChange={(e) => handleInputChange('sonioxSpeaker1', e.target.value)}
                          placeholder="e.g., Dr. Alice Johnson"
                          disabled={status === 'creating'}
                          style={{ padding: '0.5rem', border: '2px solid #376996', borderRadius: '6px', background: '#0a1f44', color: '#ffffff' }}
                        />
                      </div>

                      {/* Dynamic extra speakers */}
                      {config.sonioxExtraSpeakers.map((speaker, index) => (
                        <div key={index} style={{ display: 'grid', gridTemplateColumns: '120px 1fr auto', gap: '0.5rem', alignItems: 'center' }}>
                          <label style={{ fontWeight: '500', color: '#b0c4de' }}>speaker_{index + 2}:</label>
                          <input
                            type="text"
                            value={speaker}
                            onChange={(e) => {
                              const newSpeakers = [...config.sonioxExtraSpeakers];
                              newSpeakers[index] = e.target.value;
                              setConfig({ ...config, sonioxExtraSpeakers: newSpeakers });
                            }}
                            placeholder={`e.g., ${index === 0 ? 'Bob Smith' : 'Guest ' + (index + 2)}`}
                            disabled={status === 'creating'}
                            style={{ padding: '0.5rem', border: '2px solid #376996', borderRadius: '6px', background: '#0a1f44', color: '#ffffff' }}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const newSpeakers = config.sonioxExtraSpeakers.filter((_, i) => i !== index);
                              setConfig({ ...config, sonioxExtraSpeakers: newSpeakers });
                            }}
                            disabled={status === 'creating'}
                            style={{
                              padding: '0.5rem 0.75rem',
                              background: '#e74c3c',
                              color: '#ffffff',
                              border: 'none',
                              borderRadius: '6px',
                              cursor: 'pointer',
                              fontSize: '0.9rem',
                              fontWeight: '600',
                              transition: 'all 0.2s ease'
                            }}
                            onMouseEnter={(e) => e.currentTarget.style.background = '#c0392b'}
                            onMouseLeave={(e) => e.currentTarget.style.background = '#e74c3c'}
                          >
                            ✕
                          </button>
                        </div>
                      ))}

                      {/* Add Speaker button */}
                      <button
                        type="button"
                        onClick={() => {
                          setConfig({ ...config, sonioxExtraSpeakers: [...config.sonioxExtraSpeakers, ''] });
                        }}
                        disabled={status === 'creating'}
                        style={{
                          marginTop: '0.5rem',
                          padding: '0.5rem 1rem',
                          background: '#376996',
                          color: '#ffffff',
                          border: '1px solid #376996',
                          borderRadius: '6px',
                          cursor: 'pointer',
                          fontSize: '0.9rem',
                          fontWeight: '600',
                          transition: 'all 0.2s ease',
                          boxShadow: '0 2px 8px rgba(55, 105, 150, 0.25)'
                        }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.background = '#5dade2';
                          e.currentTarget.style.transform = 'translateY(-2px)';
                          e.currentTarget.style.boxShadow = '0 8px 20px rgba(55, 105, 150, 0.35)';
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.background = '#376996';
                          e.currentTarget.style.transform = 'translateY(0)';
                          e.currentTarget.style.boxShadow = '0 2px 8px rgba(55, 105, 150, 0.25)';
                        }}
                      >
                        + Add Speaker
                      </button>
                    </div>
                  </div>
                </div>
              </details>

              <details className="optional-section">
                <summary>🔊 Optional: Voice & Speech Settings</summary>
                <div className="optional-section-content">
                  <div className="form-group">
                    <label htmlFor="ttsSpeed">Speech Speed: {config.ttsSpeed.toFixed(2)}x</label>
                    <input
                      id="ttsSpeed"
                      type="range"
                      min="0.7"
                      max="1.2"
                      step="0.05"
                      value={config.ttsSpeed}
                      onChange={(e) => handleInputChange('ttsSpeed', parseFloat(e.target.value))}
                      disabled={status === 'creating'}
                    />
                    <small>How fast the translated voice speaks (1.0 = normal)</small>
                  </div>

                  <div className="form-group">
                    <label htmlFor="ttsStability">Voice Stability: {config.ttsStability.toFixed(2)}</label>
                    <input
                      id="ttsStability"
                      type="range"
                      min="0"
                      max="1"
                      step="0.05"
                      value={config.ttsStability}
                      onChange={(e) => handleInputChange('ttsStability', parseFloat(e.target.value))}
                      disabled={status === 'creating'}
                    />
                    <small>Lower = more expressive, Higher = more consistent (recommended: 0.5)</small>
                  </div>

                  <div className="form-group">
                    <label htmlFor="ttsSimilarityBoost">Voice Clarity: {config.ttsSimilarityBoost.toFixed(2)}</label>
                    <input
                      id="ttsSimilarityBoost"
                      type="range"
                      min="0"
                      max="1"
                      step="0.05"
                      value={config.ttsSimilarityBoost}
                      onChange={(e) => handleInputChange('ttsSimilarityBoost', parseFloat(e.target.value))}
                      disabled={status === 'creating'}
                    />
                    <small>Higher values make the voice sound more consistent (recommended: 0.75)</small>
                  </div>
                </div>
              </details>

              <button
                type="submit"
                className="btn-primary btn-large"
                disabled={status === 'creating'}
              >
                {status === 'creating' ? '⏳ Creating Session...' : '🚀 Initialize Session'}
              </button>
            </form>
          </section>
        ) : null}

        {/* Session Ready - Streaming Controls */}
        {status === 'ready' && sessionData ? (
          <section className="session-ready-section">
            <div className="success-message">
              <strong>✅ Session Created Successfully!</strong>
              <p>Session ID: <code>{sessionData.sessionId}</code></p>
            </div>

            {/* Streaming Controls - TOP */}
            <div className="streaming-controls-top">
              <h2>🎤 Audio Streaming</h2>
              
              {error && (
                <div className="error-message">
                  <strong>Error:</strong> {error}
                </div>
              )}
              
              {/* Status Banner */}
              <div className="status-banner">
                <div className="status-item">
                  <span className="status-label">Status:</span>
                  <span className={`status-badge ${getStreamingStatusClass()}`}>
                    {getStreamingStatusText()}
                  </span>
                </div>
                <div className="status-item">
                  <span className="status-label">Configuration:</span>
                  <span className="status-value">{config.inputLanguage.toUpperCase()} → {config.targetLanguage.toUpperCase()}</span>
                </div>
              </div>

              {/* Start/Stop Button */}
              <div className="main-control">
                {streamerState === 'idle' || streamerState === 'error' ? (
                  <button onClick={handleStartStreaming} className="btn-primary btn-xl">
                    🎙️ Start Streaming
                  </button>
                ) : (
                  <button onClick={handleStopStreaming} className="btn-danger btn-xl">
                    ⏹️ Stop Streaming
                  </button>
                )}
              </div>

              {/* Audio Level Indicator */}
              {streamerState === 'streaming' && (
                <div className="audio-level-container">
                  <label>Microphone Level:</label>
                  <div className="audio-level-bar">
                    <div
                      className="audio-level-fill"
                      style={{ width: `${audioLevel * 100}%` }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Audience Access - QR and URL */}
            <div className="audience-section">
              <h2>👥 Audience Access</h2>
              
              {/* QR Code */}
              <div className="qr-card">
                <h3>📱 Scan to Join</h3>
                <div className="qr-container">
                  <img 
                    src={`${getBackendUrl()}/api/sessions/${sessionData.sessionId}/qr`} 
                    alt="QR Code for Audience" 
                    className="qr-image"
                  />
                </div>
                <button onClick={downloadQRCode} className="btn-secondary">
                  ⬇️ Download QR Code
                </button>
              </div>

              {/* Audience URL */}
              <div className="url-card">
                <h3>🔗 Or Share This Link</h3>
                <div className="url-display">
                  <input
                    type="text"
                    value={sessionData.audienceUrl}
                    readOnly
                    onClick={(e) => e.currentTarget.select()}
                  />
                  <button
                    onClick={() => navigator.clipboard.writeText(sessionData.audienceUrl)}
                    className="btn-copy"
                    title="Copy to clipboard"
                  >
                    📋
                  </button>
                </div>
                <p className="small-text">Attendees can scan the QR code or visit this URL to see live captions</p>
              </div>
            </div>

            {/* Reset Button at Bottom */}
            <div className="bottom-controls">
              <button onClick={resetSession} className="btn-secondary btn-large">
                🔄 Create New Session
              </button>
            </div>
          </section>
        ) : null}
      </main>

      <footer className="app-footer">
        <p>Powered by Soniox STT · ElevenLabs TTS · Real-time Audio Translation</p>
      </footer>
    </div>
  );
}
