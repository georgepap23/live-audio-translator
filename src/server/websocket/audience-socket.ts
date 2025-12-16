/**
 * Audience WebSocket Handler
 * 
 * Handles WebSocket connections from audience clients.
 * Sends real-time transcription and translation updates.
 */

import type WebSocket from 'ws';
import type { IncomingMessage } from 'http';
import { sessionManager } from '../sessions/session-manager.js';
import type { AudienceToServerMessage, ServerToAudienceMessage } from '../../shared/types.js';
import { metricsCollector } from '../metrics/metrics-collector.js';

const ALLOWED_TARGET_LANGUAGES = new Set([
  'en', 'el', 'es', 'fr', 'de', 'it', 'pt', 'ru', 'zh', 'ja',
]);

/**
 * Handle audience WebSocket connection
 */
export function handleAudienceSocket(ws: WebSocket, request: IncomingMessage): void {
  // Extract session ID from URL path: /ws/audience/:sessionId
  const url = new URL(request.url || '', `http://${request.headers.host}`);
  const pathParts = url.pathname.split('/');
  const sessionId = pathParts[pathParts.length - 1];

  let subscribedSessionId: string | null = null;

  if (sessionId && sessionId !== 'audience') {
    // Direct connection with session ID in URL
    subscribedSessionId = sessionId;
    subscribeToSession(ws, sessionId);
  }

  console.log(`[AudienceSocket] New audience connection${subscribedSessionId ? ` for session ${subscribedSessionId}` : ''}`);

  // Handle messages
  ws.on('message', (data: Buffer | string) => {
    try {
      const message = JSON.parse(data.toString()) as AudienceToServerMessage;

      switch (message.type) {
        case 'subscribe':
          if (subscribedSessionId) {
            // Unsubscribe from current session first
            sessionManager.removeAudienceClient(subscribedSessionId, ws);
          }
          subscribedSessionId = message.sessionId;
          subscribeToSession(ws, message.sessionId);
          break;

        case 'unsubscribe':
          if (subscribedSessionId) {
            sessionManager.removeAudienceClient(subscribedSessionId, ws);
            subscribedSessionId = null;
          }
          break;

        case 'metrics':
          // Record frontend metrics
          if (subscribedSessionId && message.stage && typeof message.latencyMs === 'number') {
            metricsCollector.recordMeasurement(
              subscribedSessionId,
              message.stage,
              message.latencyMs
            );
          }
          break;

        case 'tts_toggle':
          // Update TTS preference for this client
          console.log(`[AudienceSocket] Received tts_toggle message:`, message);
          if (subscribedSessionId) {
            const toggleMessage = message as { enabled: boolean; platform?: 'ios' | 'desktop' | 'android' };
            const enabled = toggleMessage.enabled;
            const platform = toggleMessage.platform;
            console.log(`[AudienceSocket] Processing TTS toggle for session ${subscribedSessionId}: ${enabled ? 'enabled' : 'disabled'}, platform: ${platform || 'not specified'}`);
            sessionManager.setClientTtsPreference(subscribedSessionId, ws, enabled, platform);
            console.log(`[AudienceSocket] TTS preference set successfully`);
          } else {
            console.warn(`[AudienceSocket] Cannot set TTS preference - no subscribed session`);
          }
          break;

        case 'set_target_language':
          if (!subscribedSessionId) {
            console.warn(`[AudienceSocket] Cannot set target language - no subscribed session`);
            break;
          }
          {
            const lang = (message as { language: string }).language;
            const normalized = (lang || '').trim().toLowerCase();
            if (!ALLOWED_TARGET_LANGUAGES.has(normalized)) {
              console.warn(`[AudienceSocket] Unsupported target language requested: "${normalized}"`);
              sendError(ws, `Unsupported target language: ${normalized}`);
              break;
            }
            sessionManager.setTargetLanguage(subscribedSessionId, normalized).catch((err) => {
              console.error(`[AudienceSocket] Failed to update target language:`, err);
              sendError(ws, err instanceof Error ? err.message : 'Failed to update target language');
            });
          }
          break;

        default:
          console.warn(`[AudienceSocket] Unknown message type:`, message);
      }
    } catch (error) {
      console.error(`[AudienceSocket] Error handling message:`, error);
      sendError(ws, error instanceof Error ? error.message : 'Unknown error');
    }
  });

  ws.on('close', () => {
    console.log(`[AudienceSocket] Audience disconnected${subscribedSessionId ? ` from session ${subscribedSessionId}` : ''}`);
    if (subscribedSessionId) {
      sessionManager.removeAudienceClient(subscribedSessionId, ws);
    }
  });

  ws.on('error', (error) => {
    console.error(`[AudienceSocket] WebSocket error:`, error);
  });
}

/**
 * Subscribe client to a session
 */
function subscribeToSession(ws: WebSocket, sessionId: string): void {
  try {
    sessionManager.addAudienceClient(sessionId, ws);
    console.log(`[AudienceSocket] Client subscribed to session ${sessionId}`);
  } catch (error) {
    console.error(`[AudienceSocket] Failed to subscribe to session:`, error);
    sendError(ws, error instanceof Error ? error.message : 'Failed to subscribe');
  }
}

/**
 * Send error message to audience client
 */
function sendError(ws: WebSocket, message: string): void {
  const errorMessage: ServerToAudienceMessage = { type: 'error', message };
  if (ws.readyState === 1) { // WebSocket.OPEN
    ws.send(JSON.stringify(errorMessage));
  }
}

