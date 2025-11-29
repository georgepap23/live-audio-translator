#!/usr/bin/env node
/**
 * Test script for Soniox STT connection
 * 
 * This script tests the Soniox WebSocket connection by sending audio from a file
 * and printing the transcription/translation results to the terminal.
 * 
 * Usage:
 *   npm run test-soniox -- --audio path/to/audio.wav
 *   npm run test-soniox -- --audio path/to/audio.pcm --input-lang en --target-lang el
 * 
 * For testing without an audio file, you can use the microphone test:
 *   npm run test-soniox -- --mic
 */

import { program } from 'commander';
import { createReadStream, existsSync } from 'fs';
import { config, validateConfig } from '../src/server/config.js';
import { SonioxSttProvider } from '../src/server/services/stt/soniox-stt-service.js';
import type { SttSessionConfig, SttToken } from '../src/shared/types.js';

// Dynamic import for chalk (ESM)
const chalk = await import('chalk').then(m => m.default);

program
  .name('test-soniox')
  .description('Test Soniox STT connection')
  .option('-a, --audio <path>', 'Path to audio file (WAV or raw PCM)')
  .option('-i, --input-lang <code>', 'Input language', 'en')
  .option('-t, --target-lang <code>', 'Target translation language')
  .option('--sample-rate <rate>', 'Sample rate for raw PCM files', '16000')
  .parse();

const options = program.opts();

async function main(): Promise<void> {
  console.log('');
  console.log(chalk.bold.cyan('╔════════════════════════════════════════════════════════════╗'));
  console.log(chalk.bold.cyan('║              Soniox STT Connection Test                    ║'));
  console.log(chalk.bold.cyan('╚════════════════════════════════════════════════════════════╝'));
  console.log('');

  // Validate config
  try {
    validateConfig();
  } catch (error) {
    console.error(chalk.red('Configuration error. Make sure SONIOX_API_KEY is set in .env'));
    process.exit(1);
  }

  if (!options.audio) {
    console.log(chalk.yellow('No audio file specified. Running connection test only.'));
    console.log('');
    await testConnection();
    return;
  }

  // Check if audio file exists
  if (!existsSync(options.audio)) {
    console.error(chalk.red(`Audio file not found: ${options.audio}`));
    process.exit(1);
  }

  console.log(chalk.gray('Configuration:'));
  console.log(chalk.gray(`  Audio file: ${options.audio}`));
  console.log(chalk.gray(`  Input language: ${options.inputLang}`));
  if (options.targetLang) {
    console.log(chalk.gray(`  Target language: ${options.targetLang}`));
  }
  console.log(chalk.gray(`  Sample rate: ${options.sampleRate} Hz`));
  console.log('');

  await testWithAudioFile(options.audio, options.inputLang, options.targetLang, parseInt(options.sampleRate));
}

async function testConnection(): Promise<void> {
  console.log(chalk.gray('Testing Soniox WebSocket connection...'));
  
  const provider = new SonioxSttProvider();
  
  const sttConfig: SttSessionConfig = {
    sessionId: 'test-connection',
    model: config.soniox.model,
    audioFormat: 'pcm_s16le',
    sampleRate: 16000,
    numChannels: 1,
    languageHints: ['en'],
    enableSpeakerDiarization: true,
    enableLanguageIdentification: true,
    enableEndpointDetection: true,
  };

  try {
    const session = await provider.createSession(sttConfig);
    console.log(chalk.green('✓ Successfully connected to Soniox WebSocket'));
    console.log(chalk.gray('  Closing connection...'));
    await session.close();
    console.log(chalk.green('✓ Connection test passed'));
  } catch (error) {
    console.error(chalk.red('✗ Connection test failed:'), error);
    process.exit(1);
  }
}

async function testWithAudioFile(
  audioPath: string,
  inputLang: string,
  targetLang: string | undefined,
  sampleRate: number
): Promise<void> {
  console.log(chalk.gray('Starting STT session...'));
  
  const provider = new SonioxSttProvider();
  
  const sttConfig: SttSessionConfig = {
    sessionId: 'test-audio',
    model: config.soniox.model,
    audioFormat: 'pcm_s16le',
    sampleRate,
    numChannels: 1,
    languageHints: [inputLang],
    enableSpeakerDiarization: true,
    enableLanguageIdentification: true,
    enableEndpointDetection: true,
    translation: targetLang ? {
      type: 'one_way',
      targetLanguage: targetLang,
    } : undefined,
  };

  try {
    const session = await provider.createSession(sttConfig);
    console.log(chalk.green('✓ STT session started'));
    console.log('');
    console.log(chalk.bold('Transcription output:'));
    console.log(chalk.gray('─'.repeat(60)));

    // Collect all tokens for final summary
    const allTokens: SttToken[] = [];

    // Handle tokens
    session.on('tokens', (tokens: SttToken[]) => {
      allTokens.push(...tokens);
      
      for (const token of tokens) {
        const speakerLabel = token.speaker ? chalk.blue(`[S${parseInt(token.speaker) + 1}]`) : '';
        const finalLabel = token.isFinal ? chalk.green('✓') : chalk.yellow('○');
        const translationLabel = token.translationStatus === 'TRANSLATION' ? chalk.magenta('🌐') : '';
        const langLabel = token.language ? chalk.gray(`(${token.language})`) : '';
        
        process.stdout.write(`${finalLabel} ${speakerLabel} ${translationLabel}${langLabel} ${token.text}`);
        if (token.isFinal) {
          process.stdout.write('\n');
        } else {
          process.stdout.write(' ');
        }
      }
    });

    session.on('error', (error: Error) => {
      console.error(chalk.red('\nError:'), error.message);
    });

    session.on('finished', () => {
      console.log('');
      console.log(chalk.gray('─'.repeat(60)));
      console.log(chalk.green('✓ Transcription complete'));
      
      // Print summary
      const finalTokens = allTokens.filter(t => t.isFinal);
      const originalTokens = finalTokens.filter(t => t.translationStatus !== 'TRANSLATION');
      const translationTokens = finalTokens.filter(t => t.translationStatus === 'TRANSLATION');
      
      console.log('');
      console.log(chalk.bold('Summary:'));
      console.log(chalk.gray(`  Total tokens: ${allTokens.length}`));
      console.log(chalk.gray(`  Final tokens: ${finalTokens.length}`));
      if (translationTokens.length > 0) {
        console.log(chalk.gray(`  Original text tokens: ${originalTokens.length}`));
        console.log(chalk.gray(`  Translation tokens: ${translationTokens.length}`));
      }
      
      // Print full transcription
      console.log('');
      console.log(chalk.bold('Full transcription:'));
      console.log(chalk.white(originalTokens.map(t => t.text).join('')));
      
      if (translationTokens.length > 0) {
        console.log('');
        console.log(chalk.bold('Full translation:'));
        console.log(chalk.magenta(translationTokens.map(t => t.text).join('')));
      }
    });

    // Read and send audio file
    console.log(chalk.gray('Streaming audio file...'));
    
    const audioStream = createReadStream(audioPath);
    const chunkSize = 3200; // 100ms at 16kHz, 16-bit mono
    
    let buffer = Buffer.alloc(0);
    
    audioStream.on('data', (data: Buffer | string) => {
      const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
      buffer = Buffer.concat([buffer, chunk]);
      
      // Send chunks of appropriate size
      while (buffer.length >= chunkSize) {
        const audioChunk = buffer.subarray(0, chunkSize);
        buffer = buffer.subarray(chunkSize);
        session.sendAudio(audioChunk);
      }
    });

    audioStream.on('end', async () => {
      // Send remaining buffer
      if (buffer.length > 0) {
        session.sendAudio(buffer);
      }
      
      console.log(chalk.gray('Audio file sent. Waiting for final results...'));
      
      // Wait a bit for final tokens, then close
      await new Promise(resolve => setTimeout(resolve, 2000));
      await session.close();
    });

    audioStream.on('error', (error) => {
      console.error(chalk.red('Error reading audio file:'), error);
      process.exit(1);
    });

    // Keep process alive until session ends
    await new Promise<void>((resolve) => {
      session.on('end', () => {
        resolve();
      });
    });

  } catch (error) {
    console.error(chalk.red('Failed to start STT session:'), error);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});

