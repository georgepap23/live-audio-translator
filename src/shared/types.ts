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

// Soniox general context key-value pair
export interface SonioxGeneralContextItem {
  key: string;
  value: string;
}

export interface SessionConfig {
  name: string;
  inputLanguage: string;
  translationType: TranslationType;
  targetLanguage?: string;
  languageA?: string;
  languageB?: string;
  contextTerms?: string[]; // Soniox: Special vocabulary for speech recognition (context.terms)
  sessionContext?: string; // DeepL & Soniox: Conversation topic/context (Soniox: context.text, DeepL: context parameter)
  sonioxGeneralContext?: SonioxGeneralContextItem[]; // Soniox: Structured metadata (context.general)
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
  sessionContext?: string; // DeepL & Soniox: Conversation topic/context
  sonioxGeneralContext?: SonioxGeneralContextItem[]; // Soniox: Structured metadata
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

// TTS Audio Format - used for format negotiation
// - pcm: Raw 16-bit PCM at 16kHz (lowest latency, no decoding)
// - mp3: MP3 audio (requires frame-aligned chunks for iOS)
export type TtsAudioFormat = 'pcm' | 'mp3';

// Client Platform - used for automatic format selection
export type ClientPlatform = 'ios' | 'desktop' | 'android';

// Server → Audience messages
export type ServerToAudienceMessage =
  | { type: 'state'; session: Session; recentTokens: SttToken[]; dialogueBuffer?: DialogueTurn[] }
  | { type: 'history'; utterances: Utterance[]; complete: boolean }
  | { type: 'tokens'; tokens: SttToken[] }
  | { type: 'utterance_finalized'; utteranceId: string; text: string; translatedText?: string; speaker?: string }
  | { type: 'session_ended' }
  | { type: 'error'; message: string }
  | { type: 'tts_audio'; audio: string; format: TtsAudioFormat } // Base64 encoded audio chunk with format
  | { type: 'tts_start' } // TTS synthesis started
  | { type: 'tts_end' }; // TTS synthesis ended

// Audience → Server messages
export type AudienceToServerMessage =
  | { type: 'subscribe'; sessionId: string }
  | { type: 'unsubscribe' }
  | { type: 'metrics'; stage: string; latencyMs: number }
  | { type: 'tts_toggle'; enabled: boolean; platform?: ClientPlatform } // Enable/disable TTS with optional platform hint
  | { type: 'set_target_language'; language: string }; // Change translation/TTS target language mid-session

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
  contextTerms?: string[]; // Soniox: Special vocabulary for speech recognition (context.terms)
  sessionContext?: string; // DeepL & Soniox: Conversation topic/context (Soniox: context.text, DeepL: context parameter)
  sonioxGeneralContext?: SonioxGeneralContextItem[]; // Soniox: Structured metadata (context.general)
  ttsConfig?: {
    speed?: number;
    stability?: number;
    similarityBoost?: number;
  };
}

export interface CreateSessionResponse {
  sessionId: string;
  audienceUrl: string;
  panelCaptureUrl: string;
  session: Session;
}

export interface GetSessionResponse {
  session: Session;
  audienceUrl: string;
  panelCaptureUrl: string;
}

// ============================================================================
// STT Provider Types
// ============================================================================

// Soniox context structure (https://soniox.com/docs/stt/concepts/context)
export interface SonioxContext {
  general?: SonioxGeneralContextItem[]; // Structured key-value metadata (domain, topic, speakers, etc.)
  text?: string; // Longer free-form background text or related documents
  terms?: string[]; // Domain-specific or uncommon words
  translation_terms?: { source: string; target: string }[]; // Custom translations for specific terms
}

export interface SttSessionConfig {
  sessionId: string;
  model: string;
  audioFormat: string;
  sampleRate: number;
  numChannels: number;
  languageHints: string[];
  context?: SonioxContext; // Soniox context for improved accuracy
  enableSpeakerDiarization?: boolean;
  enableLanguageIdentification?: boolean;
  enableEndpointDetection?: boolean;
  trailing_silence_ms?: number;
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

