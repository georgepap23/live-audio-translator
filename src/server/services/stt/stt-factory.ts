/**
 * STT Provider Factory
 * 
 * Creates the appropriate STT provider based on configuration.
 * Currently supports Soniox, but designed to be extensible.
 */

import { config } from '../../config.js';
import type { SttProvider } from './stt-provider.js';
import { SonioxSttProvider } from './soniox-stt-service.js';

/**
 * Get the configured STT provider
 * @returns The STT provider instance
 * @throws Error if the configured provider is not supported
 */
export function getSttProvider(): SttProvider {
  const providerName = config.sttProvider.toLowerCase();

  switch (providerName) {
    case 'soniox':
      return new SonioxSttProvider();

    // TODO: Add more providers here
    // case 'openai':
    //   return new OpenAiSttProvider();
    // case 'deepgram':
    //   return new DeepgramSttProvider();

    default:
      throw new Error(`Unsupported STT provider: ${providerName}. Supported: soniox`);
  }
}

/**
 * Validate that the configured STT provider is available
 */
export function validateSttProvider(): void {
  const providerName = config.sttProvider.toLowerCase();
  const supportedProviders = ['soniox'];

  if (!supportedProviders.includes(providerName)) {
    throw new Error(
      `Invalid STT_PROVIDER: ${providerName}. Supported providers: ${supportedProviders.join(', ')}`
    );
  }

  console.log(`✓ STT provider configured: ${providerName}`);
}

