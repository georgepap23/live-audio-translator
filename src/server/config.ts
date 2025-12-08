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
    // Format: 'language_speakerNumber' for speaker-specific voices
    voiceMap: {
      'en_1': '21m00Tcm4TlvDq8ikWAM', // Rachel - English/multilingual (fallback)
      'el_1': 'aTP4J5SJLQl74WTSRXKW', // Eleni - Greek speaker 2 (female)
      'el_2': '20zUtLxCwVzsFDWub4sB', // Stefanos - Greek speaker 1 (male)
      // Add more voices for additional speakers:
      // 'el_3': 'VOICE_ID_HERE', // Greek speaker 3
      // 'el_4': 'VOICE_ID_HERE', // Greek speaker 4
    } as Record<string, string>,
  },

  // TTS Provider selection
  ttsProvider: process.env.TTS_PROVIDER || 'elevenlabs',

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

