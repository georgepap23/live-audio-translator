/**
 * Server configuration loaded from environment variables
 */

import dotenv from 'dotenv';
import { networkInterfaces } from 'os';

// Load environment variables from .env file
dotenv.config();

/**
 * Get the local network IP address (for QR codes and network access)
 * Returns the first non-internal IPv4 address found
 */
function getNetworkIP(): string {
  const nets = networkInterfaces();
  
  // Look for the first non-internal IPv4 address
  for (const name of Object.keys(nets)) {
    const net = nets[name];
    if (!net) continue;
    
    for (const addr of net) {
      // Skip internal (loopback) and non-IPv4 addresses
      if (addr.family === 'IPv4' && !addr.internal) {
        return addr.address;
      }
    }
  }
  
  // Fallback to localhost if no network IP found
  return 'localhost';
}

// Get network IP for QR codes and network access
const networkIP = getNetworkIP();

// Check if ngrok URL is provided (for HTTPS access on mobile)
const ngrokUrl = process.env.NGROK_URL;

export const config = {
  // Server
  port: parseInt(process.env.PORT || '3000', 10),
  host: process.env.HOST || 'localhost',
  appUrl: process.env.APP_URL || `http://localhost:${process.env.PORT || '3000'}`,
  
  // Frontend URLs
  // localFrontendUrl: for Panel page (needs localhost for microphone access)
  localFrontendUrl: process.env.LOCAL_FRONTEND_URL || (process.env.NODE_ENV === 'production' 
    ? (process.env.APP_URL || `http://localhost:${process.env.PORT || '3000'}`)
    : 'http://localhost:5173'),
  
  // frontendUrl: for Audience page
  // Priority: NGROK_URL (HTTPS for mobile) > FRONTEND_URL > network IP
  frontendUrl: ngrokUrl || process.env.FRONTEND_URL || (process.env.NODE_ENV === 'production' 
    ? (process.env.APP_URL || `http://localhost:${process.env.PORT || '3000'}`)
    : `http://${networkIP}:5173`),

  // Soniox
  soniox: {
    apiKey: process.env.SONIOX_API_KEY || '',
    model: process.env.SONIOX_MODEL || 'stt-rt-preview',
    websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
  },

  // STT Provider selection
  sttProvider: process.env.STT_PROVIDER || 'soniox',

  // ElevenLabs TTS (optional)
  elevenlabs: {
    apiKey: process.env.ELEVENLABS_API_KEY || '',
    defaultVoiceId: '21m00Tcm4TlvDq8ikWAM', // Rachel (multilingual, free tier)
    model: 'eleven_flash_v2_5',
    // Speech speed multiplier (1.0 = normal)
    // Note: Higher speeds (>1.0) may increase TTS latency on ElevenLabs
    // Keeping at 1.0 for consistent, low-latency response times
    speed: 1.05,
    // Language-specific voice mapping (ISO 639-1 codes)
    // Format: '{lang}_f' and '{lang}_m' for language-specific female/male voices
    // Notes:
    // - For languages where you don't have dedicated voices yet, we fall back to defaultVoiceId.
    // - You can replace these IDs with your preferred ElevenLabs voices later.
    voiceMap: {
      // English
      'en_f': '21m00Tcm4TlvDq8ikWAM', // Rachel (multilingual)
      'en_m': '21m00Tcm4TlvDq8ikWAM', // TODO: replace with a male English voice if desired

      // Greek
      'el_f': 'aTP4J5SJLQl74WTSRXKW', // Eleni (female)
      'el_m': '20zUtLxCwVzsFDWub4sB', // Stefanos (male)

      // Spanish
      'es_f': '21m00Tcm4TlvDq8ikWAM',
      'es_m': '21m00Tcm4TlvDq8ikWAM',

      // French
      'fr_f': '21m00Tcm4TlvDq8ikWAM',
      'fr_m': '21m00Tcm4TlvDq8ikWAM',

      // German
      'de_f': '21m00Tcm4TlvDq8ikWAM',
      'de_m': '21m00Tcm4TlvDq8ikWAM',

      // Italian
      'it_f': '21m00Tcm4TlvDq8ikWAM',
      'it_m': '21m00Tcm4TlvDq8ikWAM',

      // Portuguese
      'pt_f': '21m00Tcm4TlvDq8ikWAM',
      'pt_m': '21m00Tcm4TlvDq8ikWAM',

      // Russian
      'ru_f': '21m00Tcm4TlvDq8ikWAM',
      'ru_m': '21m00Tcm4TlvDq8ikWAM',

      // Chinese
      'zh_f': '21m00Tcm4TlvDq8ikWAM',
      'zh_m': '21m00Tcm4TlvDq8ikWAM',

      // Japanese
      'ja_f': '21m00Tcm4TlvDq8ikWAM',
      'ja_m': '21m00Tcm4TlvDq8ikWAM',
    } as Record<string, string>,
  },

  // TTS Provider selection
  ttsProvider: process.env.TTS_PROVIDER || 'elevenlabs',

  // Translation engine selection
  translationEngine:'deepl',

  // DeepL translation service (optional - used when translationEngine === 'deepl')
  deepl: {
    apiKey: process.env.DEEPL_API_KEY || '',
    endpoint: process.env.DEEPL_API_URL || 'https://api-free.deepl.com/v2/translate',
    // Request defaults (mirroring DeepL API options)
    defaults: {
      show_billed_characters: true,
      split_sentences: '1' as const, // '0' = no splitting, '1' = default, 'nonewlines' = no splitting on newlines
      preserve_formatting: false,
      formality: 'default' as const, // 'default', 'more', 'less', 'prefer_more', 'prefer_less'
      model_type: 'quality_optimized' as const, // 'quality_optimized' or 'latency_optimized'
      tag_handling: undefined as string | undefined, // 'html' or 'xml'
      tag_handling_version: undefined as string | undefined, // 'v1'
      outline_detection: true,
      enable_beta_languages: false,
      // Optional advanced features (set to undefined if not used)
      glossary_id: undefined as string | undefined,
      style_id: undefined as string | undefined,
      custom_instructions: undefined as string[] | undefined,
      non_splitting_tags: undefined as string[] | undefined,
      splitting_tags: undefined as string[] | undefined,
      ignore_tags: undefined as string[] | undefined,
    },
  },

  // Database
  databaseUrl: process.env.DATABASE_URL || '',
};

// Validate required configuration
export function validateConfig(): void {
  const errors: string[] = [];

  if (!config.soniox.apiKey) {
    errors.push('SONIOX_API_KEY is required');
  }

  if (!config.databaseUrl) {
    errors.push('DATABASE_URL is required');
  }

  if (errors.length > 0) {
    console.error('Configuration errors:');
    errors.forEach((e) => console.error(`  - ${e}`));
    process.exit(1);
  }
}

