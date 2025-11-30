/**
 * Server configuration loaded from environment variables
 */

import dotenv from 'dotenv';

// Load environment variables from .env file
dotenv.config();

export const config = {
  // Server
  port: parseInt(process.env.PORT || '3000', 10),
  host: process.env.HOST || 'localhost',
  appUrl: process.env.APP_URL || `http://localhost:${process.env.PORT || '3000'}`,
  // Frontend URL - defaults to Vite dev server in development, same as appUrl in production
  frontendUrl: process.env.FRONTEND_URL || (process.env.NODE_ENV === 'production' 
    ? (process.env.APP_URL || `http://localhost:${process.env.PORT || '3000'}`)
    : 'http://localhost:5173'),

  // Soniox
  soniox: {
    apiKey: process.env.SONIOX_API_KEY || '',
    model: process.env.SONIOX_MODEL || 'stt-rt-preview',
    websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
  },

  // STT Provider selection
  sttProvider: process.env.STT_PROVIDER || 'soniox',

  // Database
  databaseUrl: process.env.DATABASE_URL || '',
} as const;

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

