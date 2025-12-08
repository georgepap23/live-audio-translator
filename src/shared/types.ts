/**
 * Shared types for Live Audio Translation
 * These types are used across server, CLI, and potentially client
 */

// ============================================================================
// Session Types
// ============================================================================

export type TranslationType = 'NONE' | 'ONE_WAY' | 'TWO_WAY';
export type SessionStatus = 'CREATED' | 'ACTIVE' | 'PAUSED' | 'ENDED';
export type TranslationStatus = 'NONE' | 'ORIGINAL' | 'TRANSLATION';

export interface SessionConfig {
  name: string;
  inputLanguage: string;
  translationType: TranslationType;
  targetLanguage?: string;
  languageA?: string;
  languageB?: string;
  contextTerms?: string[];
}

export interface Session {
  id: string;
  name: string;
  createdAt: Date;
  status: SessionStatus;
  inputLanguage: string;
  translationType: TranslationType;
  targetLanguage?: string | null;
  languageA?: string | null;
  languageB?: string | null;
  contextTerms: string[];
}

// ============================================================================
// Token Types (from Soniox API)
// ============================================================================

export interface SttToken {
  text: string;
  startMs?: number;
  endMs?: number;
  isFinal: boolean;
  speaker?: string;
  confidence?: number;
  language?: string;
  sourceLanguage?: string;
  translationStatus: TranslationStatus;
}

export interface SttResponse {
  tokens: SttToken[];
  audioFinalProcMs?: number;
  audioTotalProcMs?: number;
  finished?: boolean;
  error?: {
    code: number;
    message: string;
  };
}

// ============================================================================
// WebSocket Message Types
// ============================================================================

// Panel → Server messages
export type PanelToServerMessage =
  | { type: 'audio_chunk'; sessionId: string; chunk: string } // base64 audio
  | { type: 'start_streaming'; sessionId: string; audioFormat?: string } // audioFormat: webm_opus, pcm_s16le
  | { type: 'stop_streaming'; sessionId: string };

// Server → Panel messages
export type ServerToPanelMessage =
  | { type: 'connected'; sessionId: string }
  | { type: 'streaming_started' }
  | { type: 'streaming_stopped' }
  | { type: 'error'; message: string };

// Utterance type for history
export interface Utterance {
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

// Dialogue turn - for in-memory conversation buffer
export interface DialogueTurn {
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

// Server → Audience messages
export type ServerToAudienceMessage =
  | { type: 'state'; session: Session; recentTokens: SttToken[]; dialogueBuffer?: DialogueTurn[] }
  | { type: 'history'; utterances: Utterance[]; complete: boolean }
  | { type: 'tokens'; tokens: SttToken[] }
  | { type: 'utterance_finalized'; utteranceId: string; text: string; translatedText?: string; speaker?: string }
  | { type: 'session_ended' }
  | { type: 'error'; message: string }
  | { type: 'tts_audio'; audio: string } // Base64 encoded MP3 audio chunk
  | { type: 'tts_start' } // TTS synthesis started
  | { type: 'tts_end' }; // TTS synthesis ended

// Audience → Server messages
export type AudienceToServerMessage =
  | { type: 'subscribe'; sessionId: string }
  | { type: 'unsubscribe' }
  | { type: 'metrics'; stage: string; latencyMs: number }
  | { type: 'tts_toggle'; enabled: boolean }; // Enable/disable TTS for this client

// ============================================================================
// API Types
// ============================================================================

export interface CreateSessionRequest {
  name: string;
  inputLanguage: string;
  translationType: TranslationType;
  targetLanguage?: string;
  languageA?: string;
  languageB?: string;
  contextTerms?: string[];
}

export interface CreateSessionResponse {
  sessionId: string;
  audienceUrl: string;
  panelCaptureUrl: string;
  session: Session;
}

export interface GetSessionResponse {
  session: Session;
}

// ============================================================================
// STT Provider Types
// ============================================================================

export interface SttSessionConfig {
  sessionId: string;
  model: string;
  audioFormat: string;
  sampleRate: number;
  numChannels: number;
  languageHints: string[];
  context?: string[];
  enableSpeakerDiarization: boolean;
  enableLanguageIdentification: boolean;
  enableEndpointDetection: boolean;
  translation?: {
    type: 'one_way' | 'two_way';
    targetLanguage?: string;
    languageA?: string;
    languageB?: string;
  };
  clientReferenceId?: string;
}

export interface SttProviderEvents {
  onTokens: (tokens: SttToken[]) => void;
  onError: (error: Error) => void;
  onEnd: () => void;
  onFinished: () => void;
}

