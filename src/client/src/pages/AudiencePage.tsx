import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { SettingsPanel } from '../components/SettingsPanel';
import { createTtsAudioPlayer, type ITtsAudioPlayer, type AudioPlayerPlatform, type TtsAudioFormat } from '../lib/TtsAudioPlayer';
import './AudiencePage.css';

// Backend URL configuration
const getBackendUrl = () => {
  // Highest priority: explicit environment variable (required for ngrok backend)
  if (import.meta.env.VITE_BACKEND_URL) {
    return import.meta.env.VITE_BACKEND_URL;
  }
  
  // Production: use same origin (frontend served by backend)
  if (import.meta.env.PROD) {
    return window.location.origin;
  }
  
  // Development: detect network access and use appropriate backend URL
  const hostname = window.location.hostname;
  
  // If accessing via localhost/127.0.0.1, use localhost backend
  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    return 'http://localhost:3000';
  }
  
  // If accessing via ngrok domain, backend URL MUST be set via VITE_BACKEND_URL
  if (hostname.includes('ngrok')) {
    console.error('[AudiencePage] Accessing via ngrok but VITE_BACKEND_URL not set!');
    console.error('[AudiencePage] Please set VITE_BACKEND_URL in .env and restart frontend');
    // Fallback to localhost (will fail from remote devices)
    return 'http://localhost:3000';
  }
  
  // If accessing via network IP (e.g., 192.168.x.x), use that IP for backend
  // This allows other devices on the network to connect
  return `http://${hostname}:3000`;
};

const BACKEND_URL = getBackendUrl();

// LocalStorage key for TTS preference
const TTS_PREFERENCE_KEY = 'audienceTtsEnabled';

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

interface LiveSpeakerLine {
  speakerKey: string;
  speakerLabel: string;
  speakerColor: string;
  finalSegments: string[];
  pendingText: string;
}

type DisplayMode = 'original' | 'translation';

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
  const [liveOriginalLines, setLiveOriginalLines] = useState<LiveSpeakerLine[]>([]);

  // Settings
  const [displayMode, setDisplayMode] = useState<DisplayMode>('original');
  const showOnlyFinal = true;
  const [fontSize, setFontSize] = useState<'small' | 'medium' | 'large'>('medium');
  const [targetLanguage, setTargetLanguage] = useState<string>('en');

  // TTS (Text-to-Speech) state - Default OFF for all clients
  // Each client starts fresh and joins audio stream from the moment they enable TTS
  const [ttsEnabled, setTtsEnabled] = useState(false);
  
  // Unified TTS Audio Player (handles both iOS and Desktop/Android)
  const audioPlayerRef = useRef<ITtsAudioPlayer | null>(null);
  // Track current TTS audio format (negotiated with server)
  const ttsFormatRef = useRef<TtsAudioFormat | null>(null);

  // Refs
  const wsRef = useRef<WebSocket | null>(null);
  const captionsEndRef = useRef<HTMLDivElement>(null);
  const speakerColorsRef = useRef<Map<string, string>>(new Map());
  const processedMessageIds = useRef<Set<string>>(new Set()); // Track processed messages to avoid duplicates
  const ttsEnabledRef = useRef<boolean>(ttsEnabled); // Track latest TTS state for reconnections
  // Soniox-style live original transcript: append final, replace pending (per speaker)
  const liveFinalSegmentsBySpeakerRef = useRef<Map<string, string[]>>(new Map());
  const livePendingBySpeakerRef = useRef<Map<string, string>>(new Map());
  const liveRenderScheduledRef = useRef(false);
  const ttsRxStatsRef = useRef<{ utterance: number; chunks: number; bytes: number; startedAtMs: number }>({
    utterance: 0,
    chunks: 0,
    bytes: 0,
    startedAtMs: 0,
  });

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
  // TTS (Text-to-Speech) Functions
  // ============================================================================

  // Keep ref in sync with state for WebSocket reconnections
  useEffect(() => {
    ttsEnabledRef.current = ttsEnabled;
  }, [ttsEnabled]);

  // Detect platform for TTS audio player and format negotiation
  const getAudioPlatform = useCallback((): AudioPlayerPlatform => {
    const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    return isIOS ? 'ios' : 'desktop';
  }, []);
  
  // Get client platform string for server (for format negotiation)
  const getClientPlatform = useCallback((): 'ios' | 'desktop' | 'android' => {
    const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    const isAndroid = /Android/i.test(navigator.userAgent);
    if (isIOS) return 'ios';
    if (isAndroid) return 'android';
    return 'desktop';
  }, []);

  // Helper to send TTS preference to server (includes platform for format negotiation)
  const sendTtsPreference = useCallback((enabled: boolean) => {
    if (wsRef.current) {
      const readyState = wsRef.current.readyState;
      console.log(`[AudiencePage] WebSocket readyState: ${readyState} (0=CONNECTING, 1=OPEN, 2=CLOSING, 3=CLOSED)`);
      
      if (readyState === WebSocket.OPEN) {
        // Include platform for format negotiation (PCM for desktop/android, MP3 for iOS)
        const platform = getClientPlatform();
        const message = { type: 'tts_toggle', enabled, platform };
        console.log(`[AudiencePage] Sending TTS toggle message to server:`, message);
        wsRef.current.send(JSON.stringify(message));
        console.log(`[AudiencePage] TTS toggle message sent successfully`);
      } else {
        console.warn(`[AudiencePage] Cannot send TTS toggle - WebSocket not open (state: ${readyState})`);
      }
    } else {
      console.error(`[AudiencePage] Cannot send TTS toggle - WebSocket reference is null`);
    }
  }, [getClientPlatform]);

  // Helper to send target-language change to server
  const sendTargetLanguage = useCallback((language: string) => {
    if (!wsRef.current) return;
    if (wsRef.current.readyState !== WebSocket.OPEN) {
      console.warn('[AudiencePage] Cannot send target language - WebSocket not open');
      return;
    }
    const message = { type: 'set_target_language', language };
    wsRef.current.send(JSON.stringify(message));
  }, []);

  // Check if TTS is supported in this environment
  const isTtsSupported = useCallback(() => {
    const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    const isAndroid = /Android/i.test(navigator.userAgent);
    const isMobile = isIOS || isAndroid;
    const isSecure = window.location.protocol === 'https:' || window.location.hostname === 'localhost';
    
    if (isMobile && !isSecure) {
      console.warn('[AudiencePage] TTS requires HTTPS on mobile devices');
      return false;
    }
    
    // All platforms now use Web Audio API (PCM player or iOS MP3 decoder)
    // Check Web Audio API support
    const hasWebAudio = !!(window.AudioContext || (window as any).webkitAudioContext);
    if (!hasWebAudio) {
      console.warn('[AudiencePage] Web Audio API not supported');
      return false;
    }
    
    if (isIOS) {
      console.log('[AudiencePage] iOS detected - will use Web Audio API for TTS (MP3)');
    } else {
      console.log('[AudiencePage] Desktop/Android detected - will use Web Audio API for TTS (PCM, lowest latency)');
    }
    
    const supportsMP3 = MediaSource.isTypeSupported('audio/mpeg');
    if (!supportsMP3) {
      console.warn('[AudiencePage] Browser does not support MP3 playback via MediaSource');
      return false;
    }
    
    return true;
  }, []);

  // Initialize audio system when TTS is enabled
  useEffect(() => {
    if (ttsEnabled) {
      // Check support before initializing
      if (!isTtsSupported()) {
        console.error('[AudiencePage] TTS enabled but not supported, disabling');
        setTtsEnabled(false);
        return;
      }
      
      // TTS enabled - player will be initialized on first audio chunk (with correct format)
      // This allows server to determine format based on client platform
      console.log('[AudiencePage] TTS enabled - player will initialize on first audio chunk');
      // Clear format ref so first audio chunk will initialize with correct format
      ttsFormatRef.current = null;
    } else {
      // Cleanup when TTS is disabled
      if (audioPlayerRef.current) {
        console.log('[AudiencePage] TTS disabled, closing Audio Player');
        audioPlayerRef.current.close();
        audioPlayerRef.current = null;
        ttsFormatRef.current = null;
      }
    }
  }, [ttsEnabled, isTtsSupported]);


  // Handle TTS toggle
  // IMPORTANT: This runs during user gesture (click) - AudioContext can be resumed here
  const handleTtsToggle = useCallback(async (enabled: boolean) => {
    try {
      console.log(`[AudiencePage] TTS toggle called: ${enabled ? 'enabled' : 'disabled'}`);
      
      // If trying to enable, check if TTS is supported first
      if (enabled && !isTtsSupported()) {
        const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
        const isSecure = window.location.protocol === 'https:';
        
        let errorMessage = 'Text-to-Speech is not supported in this browser.';
        
        if (isMobile && !isSecure) {
          errorMessage = 'Text-to-Speech requires HTTPS on mobile devices.\n\nPlease access this page using HTTPS or use a desktop browser.';
        }
        
        alert(errorMessage);
        console.error('[AudiencePage] TTS not supported:', errorMessage);
        return;
      }
      
      // CRITICAL: Initialize audio player during user gesture (click event)
      // AudioContext can only be resumed during user gesture in modern browsers
      if (enabled && !audioPlayerRef.current) {
        console.log('[AudiencePage] Initializing TTS player during user gesture...');
        const platform = getAudioPlatform();
        // Default to PCM for desktop/android, MP3 for iOS
        const format: TtsAudioFormat = platform === 'ios' ? 'mp3' : 'pcm';
        
        try {
          const player = createTtsAudioPlayer({
            platform,
            format,
            sampleRate: 16000, // ElevenLabs pcm_16000
            onError: (error) => {
              console.error('[AudiencePage] Audio Player error:', error);
            },
            onPlaybackStart: () => {
              console.log('[AudiencePage] Audio playback started');
            },
            onPlaybackEnd: () => {
              console.log('[AudiencePage] Audio playback ended');
            },
            onUtteranceComplete: () => {
              console.log('[AudiencePage] Utterance complete');
            },
          });
          
          await player.initialize();
          audioPlayerRef.current = player;
          ttsFormatRef.current = format;
          console.log(`[AudiencePage] TTS Audio Player initialized during user gesture (format: ${format})`);
        } catch (error) {
          console.error('[AudiencePage] Failed to initialize Audio Player:', error);
          alert('Failed to initialize audio. Please try again.');
          return;
        }
      }
      
      // If disabling, close the player
      if (!enabled && audioPlayerRef.current) {
        console.log('[AudiencePage] Closing TTS player...');
        await audioPlayerRef.current.close();
        audioPlayerRef.current = null;
        ttsFormatRef.current = null;
      }
      
      // Save to localStorage for session persistence (handles reconnects)
      // Note: New page loads always start with TTS OFF
      localStorage.setItem(TTS_PREFERENCE_KEY, enabled.toString());
      console.log(`[AudiencePage] Saved TTS preference to localStorage: ${enabled}`);
      
      setTtsEnabled(enabled);
      
      // Send preference to server - client joins audio stream from this moment forward
      sendTtsPreference(enabled);
    } catch (error) {
      console.error('[AudiencePage] Error in handleTtsToggle:', error);
      // On error, ensure TTS is disabled to prevent further issues
      setTtsEnabled(false);
    }
  }, [sendTtsPreference, isTtsSupported, getAudioPlatform]);

  // ============================================================================
  // TTS Audio Handlers
  // ============================================================================

  // Handle TTS audio chunk from server
  // Server sends either PCM (16kHz, 16-bit) or frame-aligned MP3 chunks
  // NOTE: Player is initialized during handleTtsToggle (user gesture) to allow AudioContext resume
  const handleTtsAudio = useCallback(async (base64Audio: string, format: TtsAudioFormat = 'mp3') => {
    if (!ttsEnabled) {
      return; // Silently skip - TTS disabled
    }

    // Player must be initialized during user gesture (handleTtsToggle)
    if (!audioPlayerRef.current) {
      console.warn('[AudiencePage] No audio player - user must enable TTS first');
      return;
    }

    try {
      // Track receive stats (helps detect: no-audio vs decode/playback failures)
      const stats = ttsRxStatsRef.current;

      // Format mismatch is a common silent failure mode (e.g. session switches to MP3 due to iOS client)
      const expectedFormat = ttsFormatRef.current;
      if (expectedFormat && expectedFormat !== format) {
        console.warn(
          `[AudiencePage] TTS audio format mismatch: expected=${expectedFormat}, got=${format}. ` +
          `PlayerState=${audioPlayerRef.current.getState()}`
        );

        // Best-effort recovery: rebuild player to match incoming format.
        // Note: In some browsers, creating/resuming a new AudioContext may require a user gesture.
        try {
          console.log(`[AudiencePage] Re-initializing TTS player for incoming format=${format}...`);
          const platform = getAudioPlatform();
          await audioPlayerRef.current.close();
          audioPlayerRef.current = null;
          ttsFormatRef.current = null;

          const player = createTtsAudioPlayer({
            platform,
            format,
            sampleRate: 16000,
            onError: (error) => console.error('[AudiencePage] Audio Player error:', error),
            onPlaybackStart: () => console.log('[AudiencePage] Audio playback started'),
            onPlaybackEnd: () => console.log('[AudiencePage] Audio playback ended'),
            onUtteranceComplete: () => console.log('[AudiencePage] Utterance complete'),
          });
          await player.initialize();
          audioPlayerRef.current = player;
          ttsFormatRef.current = format;
          console.log(`[AudiencePage] Re-initialized TTS player (platform=${platform}, format=${format}, state=${player.getState()})`);
        } catch (e) {
          console.error('[AudiencePage] Failed to re-initialize TTS player after format mismatch:', e);
          console.error('[AudiencePage] If audio remains silent, try toggling TTS off/on.');
          // Continue anyway; the addChunk below will likely fail, but logs will show where.
        }
      }

      // Decode base64 to binary
      const binaryString = atob(base64Audio);
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }

      // Player may have been reset/rebuilt above; re-check before using
      const playerNow = audioPlayerRef.current;
      if (!playerNow) {
        console.warn('[AudiencePage] No audio player available after format handling; dropping TTS chunk');
        return;
      }
      
      stats.chunks += 1;
      stats.bytes += bytes.length;

      // Low-noise log (first chunk + every 25 chunks)
      if (stats.chunks === 1 || stats.chunks % 25 === 0) {
        console.log(
          `[AudiencePage] Received TTS audio: utterance=${stats.utterance}, chunks=${stats.chunks}, ` +
          `bytes=${stats.bytes}, latestChunk=${bytes.length}, format=${format}, playerState=${playerNow.getState()}`
        );
      }

      // Add chunk to audio player
      await playerNow.addChunk(bytes);
    } catch (error) {
      console.error('[AudiencePage] Failed to process TTS audio chunk:', error);
    }
  }, [ttsEnabled, getAudioPlatform]);

  // Handle TTS end - mark utterance complete
  const handleTtsEnd = useCallback(() => {
    if (!ttsEnabled || !audioPlayerRef.current) {
      console.log('[AudiencePage] TTS disabled or player not initialized, skipping TTS end');
      return;
    }
    
    console.log('[AudiencePage] TTS synthesis complete for this utterance');
    
    // Mark utterance complete (player stays active for next utterance)
    audioPlayerRef.current.markUtteranceComplete();
  }, [ttsEnabled]);

  // ============================================================================
  // OPTIMIZED Token Processing (Dialogue-style turns)
  // ============================================================================

  const processTokens = useCallback((tokens: Token[]) => {
    if (!tokens || tokens.length === 0) return;

    // METRICS: Start timing frontend processing
    const frontendStartTime = performance.now();

    // --------------------------------------------------------------------------
    // Live Original Transcript (Soniox-style):
    // - append FINAL original tokens per speaker
    // - replace PENDING (non-final) original hypothesis per speaker
    // --------------------------------------------------------------------------
    const finalDeltaBySpeaker = new Map<string, string[]>();
    const pendingBySpeaker = new Map<string, string[]>();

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
        
        // Live original transcript: track ORIGINAL/NONE only
        if (token.translationStatus !== 'TRANSLATION') {
          if (!finalDeltaBySpeaker.has(speakerKey)) finalDeltaBySpeaker.set(speakerKey, []);
          finalDeltaBySpeaker.get(speakerKey)!.push(token.text);
        }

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

        // Live original transcript: track ORIGINAL/NONE only
        if (token.translationStatus !== 'TRANSLATION') {
          if (!pendingBySpeaker.has(speakerKey)) pendingBySpeaker.set(speakerKey, []);
          pendingBySpeaker.get(speakerKey)!.push(token.text);
        }
      }
    }

    // Apply live transcript updates:
    // - push a NEW finalized segment each time we receive any FINAL original tokens
    // - replace pending hypothesis each message (Soniox-style)
    if (finalDeltaBySpeaker.size > 0 || pendingBySpeaker.size > 0) {
      // Push final deltas as separate segments (one batch = one new line)
      for (const [speakerKey, parts] of finalDeltaBySpeaker) {
        if (speakerKey === 'unknown') continue;
        const delta = parts.join('');
        if (!delta) continue;
        const prevSegments = liveFinalSegmentsBySpeakerRef.current.get(speakerKey) || [];
        const nextSegments = [...prevSegments, delta].slice(-200); // cap per speaker
        liveFinalSegmentsBySpeakerRef.current.set(speakerKey, nextSegments);
      }

      // Replace pending hypothesis (Soniox resets nonfinal per response)
      const pendingSpeakers = new Set<string>();
      for (const [speakerKey, parts] of pendingBySpeaker) {
        if (speakerKey === 'unknown') continue;
        const pending = parts.join('');
        pendingSpeakers.add(speakerKey);
        livePendingBySpeakerRef.current.set(speakerKey, pending);
      }
      // Clear pending for speakers not present in this message
      for (const speakerKey of livePendingBySpeakerRef.current.keys()) {
        if (!pendingSpeakers.has(speakerKey)) {
          livePendingBySpeakerRef.current.set(speakerKey, '');
        }
      }

      // Schedule a single UI refresh per frame
      if (!liveRenderScheduledRef.current) {
        liveRenderScheduledRef.current = true;
        requestAnimationFrame(() => {
          liveRenderScheduledRef.current = false;

          const keys = new Set<string>();
          for (const k of liveFinalSegmentsBySpeakerRef.current.keys()) keys.add(k);
          for (const k of livePendingBySpeakerRef.current.keys()) keys.add(k);

          const lines: LiveSpeakerLine[] = Array.from(keys)
            .filter((k) => k !== 'unknown')
            .map((speakerKey) => {
              const speakerLabel = getSpeakerLabel(speakerKey) || 'Unknown';
              const speakerColor = getSpeakerColor(speakerKey);
              return {
                speakerKey,
                speakerLabel,
                speakerColor,
                finalSegments: liveFinalSegmentsBySpeakerRef.current.get(speakerKey) || [],
                pendingText: livePendingBySpeakerRef.current.get(speakerKey) || '',
              };
            })
            .filter((l) => l.finalSegments.some((s) => s.trim()) || l.pendingText.trim())
            .sort((a, b) => (parseInt(a.speakerKey) || 0) - (parseInt(b.speakerKey) || 0));

          setLiveOriginalLines(lines);
        });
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
    try {
      if (!message || !message.type) {
        console.error('[AudiencePage] Invalid message received:', message);
        return;
      }
      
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
        if (stateMsg.session?.targetLanguage) {
          setTargetLanguage(stateMsg.session.targetLanguage);
        }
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

      case 'tts_audio': {
        const audioMsg = message as { type: 'tts_audio'; audio: string; format: 'pcm' | 'mp3' };
        // Server sends format with audio - PCM for desktop/android, MP3 for iOS
        const format = audioMsg.format || 'mp3'; // Default to mp3 for backward compatibility
        handleTtsAudio(audioMsg.audio, format);
        break;
      }

      case 'tts_start': {
        console.log('[AudiencePage] TTS synthesis started for new utterance');
        
        // Skip if TTS is disabled
        if (!ttsEnabled) {
          console.log('[AudiencePage] TTS disabled, skipping TTS start');
          break;
        }

        // Reset receive stats for this utterance
        ttsRxStatsRef.current.utterance += 1;
        ttsRxStatsRef.current.chunks = 0;
        ttsRxStatsRef.current.bytes = 0;
        ttsRxStatsRef.current.startedAtMs = performance.now();
        console.log(
          `[AudiencePage] TTS start: utterance=${ttsRxStatsRef.current.utterance}, ` +
          `expectedFormat=${ttsFormatRef.current ?? 'unknown'}, playerState=${audioPlayerRef.current?.getState() ?? 'no-player'}`
        );
        
        // Audio player is persistent - ready for new utterance chunks
        // No action needed here, player will handle incoming chunks
        break;
      }

      case 'tts_end': {
        console.log('[AudiencePage] TTS synthesis ended');
        if (ttsEnabled) {
          const stats = ttsRxStatsRef.current;
          const durationMs = stats.startedAtMs ? (performance.now() - stats.startedAtMs) : 0;
          console.log(
            `[AudiencePage] TTS end: utterance=${stats.utterance}, chunks=${stats.chunks}, bytes=${stats.bytes}, ` +
            `durationMs=${durationMs.toFixed(0)}, playerState=${audioPlayerRef.current?.getState() ?? 'no-player'}`
          );
        }
        handleTtsEnd();
        break;
      }
    }
    } catch (error) {
      console.error('[AudiencePage] Error handling server message:', error, message);
      // Don't crash the entire page - continue processing other messages
    }
  }, [processTokens, processHistory, handleTtsAudio, handleTtsEnd, ttsEnabled]);

  // ============================================================================
  // Effects
  // ============================================================================

  // Scroll to bottom when new captions arrive
  useEffect(() => {
    captionsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [pendingText, conversationTurns, liveOriginalLines]);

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
        if (data.session?.targetLanguage) {
          setTargetLanguage(data.session.targetLanguage);
        }
      })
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
        
        // Re-send TTS preference if user has enabled it during this session
        // This handles reconnections while maintaining user's choice
        // Use ref to get latest state (avoids stale closure)
        if (ttsEnabledRef.current) {
          console.log('[Audience] Re-sending TTS preference on reconnect: enabled');
          sendTtsPreference(true);
        } else {
          console.log('[Audience] TTS disabled, not sending preference');
        }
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
          console.error('[Audience] Failed to parse WebSocket message:', e);
          console.error('[Audience] Raw message data (first 500 chars):', 
            typeof event.data === 'string' ? event.data.substring(0, 500) : event.data);
          // Don't throw - continue processing other messages
          // Don't let parse errors crash the entire connection
        }
      };

      // Add error event listener to prevent crashes
      ws.addEventListener('error', (error) => {
        console.error('[Audience] WebSocket error event:', error);
      });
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
          targetLanguage={targetLanguage}
          onTargetLanguageChange={(lang) => {
            setTargetLanguage(lang);
            setSession((prev) => (prev ? { ...prev, targetLanguage: lang } : prev));
            sendTargetLanguage(lang);
          }}
          ttsEnabled={ttsEnabled}
          onTtsToggle={handleTtsToggle}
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
          {/* Live original transcript (shows final + pending tokens, Soniox-style) */}
          {displayMode === 'original' && liveOriginalLines.length > 0 && (
            <div className="live-original-container">
              {liveOriginalLines.map((line) => (
                <div key={`live-${line.speakerKey}`} className="speaker-card">
                  <div
                    className="speaker-header"
                    style={{ borderLeftColor: line.speakerColor }}
                  >
                    <span
                      className="speaker-name"
                      style={{ color: line.speakerColor }}
                    >
                      {line.speakerLabel}
                    </span>
                  </div>
                  <div className="speaker-messages">
                    <div className="message-block">
                      <div className="message-text original">
                        {line.finalSegments.map((seg, idx) => (
                          <span
                            key={`seg-${line.speakerKey}-${idx}`}
                            className="live-segment-line live-token-final"
                          >
                            {seg}
                          </span>
                        ))}
                        {line.pendingText && (
                          <span className="live-segment-line live-token-pending">
                            {line.pendingText}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Render conversation turns (dialogue style) */}
          {displayMode === 'translation' && conversationTurns.map((turn) => (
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
                    {message.translatedText && (
                      <div className="message-text translation">
                        {message.translatedText}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
          
          {/* Pending (non-final) text */}
          {displayMode === 'translation' && !showOnlyFinal && (pendingText.original || pendingText.translated) && pendingText.speaker && (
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
                  {pendingText.translated && (
                    <div className="message-text translation pending">
                      {pendingText.translated}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
          
          <div ref={captionsEndRef} />
        </div>

        {/* Empty state */}
        {((displayMode === 'original' && liveOriginalLines.length === 0) ||
          (displayMode === 'translation' && conversationTurns.length === 0 && !pendingText.original && !pendingText.translated)) &&
          !historyLoading && (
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
