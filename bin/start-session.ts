#!/usr/bin/env node
/**
 * CLI for creating Live Audio Translation sessions
 * 
 * Usage:
 *   npm run start-session -- --input-lang en --target-lang el --session-name "AI Panel"
 * 
 * Options:
 *   --input-lang, -i    Input/spoken language (ISO code, e.g., "en")
 *   --target-lang, -t   Target translation language (ISO code, e.g., "el")
 *   --session-name, -n  Session name/title
 *   --terms             Comma-separated context terms (names, brands, technical vocab)
 *   --two-way           Enable two-way translation (requires --lang-a and --lang-b)
 *   --lang-a            First language for two-way translation
 *   --lang-b            Second language for two-way translation
 *   --server-url        Backend server URL (default: http://localhost:3000)
 *   --no-qr             Don't generate QR code
 *   --qr-terminal       Also print QR code to terminal
 */

import { program } from 'commander';
import QRCode from 'qrcode';
// @ts-expect-error - no types available for qrcode-terminal
import qrcodeTerminal from 'qrcode-terminal';
import { mkdir } from 'fs/promises';
import { join } from 'path';
import type { CreateSessionRequest, CreateSessionResponse } from '../src/shared/types.js';

// Dynamic import for chalk (ESM)
const chalk = await import('chalk').then(m => m.default);

// Parse command line arguments
program
  .name('start-session')
  .description('Create a new Live Audio Translation session')
  .requiredOption('-i, --input-lang <code>', 'Input/spoken language (ISO code, e.g., "en")')
  .option('-t, --target-lang <code>', 'Target translation language (ISO code, e.g., "el")')
  .option('-n, --session-name <name>', 'Session name/title', 'Live Session')
  .option('--terms <terms>', 'Comma-separated context terms')
  .option('--two-way', 'Enable two-way translation')
  .option('--lang-a <code>', 'First language for two-way translation')
  .option('--lang-b <code>', 'Second language for two-way translation')
  .option('--server-url <url>', 'Backend server URL', 'http://localhost:3000')
  .option('--no-qr', 'Don\'t generate QR code')
  .option('--qr-terminal', 'Also print QR code to terminal')
  .parse();

const options = program.opts();

async function main(): Promise<void> {
  console.log('');
  console.log(chalk.bold.cyan('╔════════════════════════════════════════════════════════════╗'));
  console.log(chalk.bold.cyan('║         Live Audio Translation - Session Creator           ║'));
  console.log(chalk.bold.cyan('╚════════════════════════════════════════════════════════════╝'));
  console.log('');

  // Validate options
  if (options.twoWay && (!options.langA || !options.langB)) {
    console.error(chalk.red('Error: Two-way translation requires --lang-a and --lang-b'));
    process.exit(1);
  }

  if (!options.twoWay && !options.targetLang) {
    console.log(chalk.yellow('Note: No target language specified. Transcription only (no translation).'));
  }

  // Build request
  const request: CreateSessionRequest = {
    name: options.sessionName,
    inputLanguage: options.inputLang,
    translationType: options.twoWay ? 'TWO_WAY' : (options.targetLang ? 'ONE_WAY' : 'NONE'),
    targetLanguage: options.targetLang,
    languageA: options.langA,
    languageB: options.langB,
    contextTerms: options.terms ? options.terms.split(',').map((t: string) => t.trim()) : undefined,
  };

  console.log(chalk.gray('Creating session with configuration:'));
  console.log(chalk.gray(`  Name: ${request.name}`));
  console.log(chalk.gray(`  Input Language: ${request.inputLanguage}`));
  console.log(chalk.gray(`  Translation: ${request.translationType}`));
  if (request.targetLanguage) {
    console.log(chalk.gray(`  Target Language: ${request.targetLanguage}`));
  }
  if (request.languageA && request.languageB) {
    console.log(chalk.gray(`  Languages: ${request.languageA} ↔ ${request.languageB}`));
  }
  if (request.contextTerms && request.contextTerms.length > 0) {
    console.log(chalk.gray(`  Context Terms: ${request.contextTerms.join(', ')}`));
  }
  console.log('');

  // Create session via API
  try {
    const response = await fetch(`${options.serverUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      const errorData = await response.json() as { error?: string };
      throw new Error(errorData.error || `HTTP ${response.status}`);
    }

    const data = await response.json() as CreateSessionResponse;

    console.log(chalk.green('✓ Session created successfully!'));
    console.log('');
    console.log(chalk.bold('Session Details:'));
    console.log(chalk.white(`  Session ID: ${chalk.cyan(data.sessionId)}`));
    console.log(chalk.white(`  Status: ${chalk.yellow(data.session.status)}`));
    console.log('');
    console.log(chalk.bold('URLs:'));
    console.log(chalk.white(`  Audience URL: ${chalk.blue.underline(data.audienceUrl)}`));
    console.log(chalk.white(`  Panel Capture URL: ${chalk.blue.underline(data.panelCaptureUrl)}`));
    console.log('');

    // Generate QR code
    if (options.qr !== false) {
      await generateQRCode(data.sessionId, data.audienceUrl, options.qrTerminal);
    }

    // Print next steps
    console.log(chalk.bold.yellow('Next Steps:'));
    console.log(chalk.white('  1. Display the QR code on the panel screen for audience to scan'));
    console.log(chalk.white('  2. Open the Panel Capture URL on the panel machine'));
    console.log(chalk.white('  3. Grant microphone permission and start streaming'));
    console.log('');
    console.log(chalk.gray('To end the session, run:'));
    console.log(chalk.gray(`  curl -X POST ${options.serverUrl}/api/sessions/${data.sessionId}/end`));
    console.log('');

  } catch (err) {
    const error = err as Error;
    if (error.message?.includes('ECONNREFUSED')) {
      console.error(chalk.red('Error: Cannot connect to server. Is the server running?'));
      console.error(chalk.gray(`  Expected server at: ${options.serverUrl}`));
      console.error(chalk.gray('  Start the server with: npm run dev'));
    } else {
      console.error(chalk.red(`Error: ${error.message || 'Unknown error'}`));
    }
    process.exit(1);
  }
}

async function generateQRCode(sessionId: string, url: string, printToTerminal: boolean): Promise<void> {
  // Create qr directory if it doesn't exist
  const qrDir = join(process.cwd(), 'qr');
  await mkdir(qrDir, { recursive: true });

  // Generate PNG file
  const pngPath = join(qrDir, `${sessionId}.png`);
  await QRCode.toFile(pngPath, url, {
    type: 'png',
    width: 400,
    margin: 2,
    color: {
      dark: '#000000',
      light: '#FFFFFF',
    },
  });

  console.log(chalk.green(`✓ QR code saved to: ${chalk.white(pngPath)}`));

  // Print to terminal if requested
  if (printToTerminal) {
    console.log('');
    console.log(chalk.bold('QR Code (scan with phone):'));
    qrcodeTerminal.generate(url, { small: true }, (qr: string) => {
      console.log(qr);
    });
  }

  console.log('');
}

// Run main function
main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});

