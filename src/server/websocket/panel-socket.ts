/**
 * Panel WebSocket Handler
 * 
 * Handles WebSocket connections from the panel capture client.
 * Receives audio chunks and forwards them to the STT provider.
 */

import type WebSocket from 'ws';
import type { IncomingMessage } from 'http';
import { sessionManager } from '../sessions/session-manager.js';
import type { PanelToServerMessage, ServerToPanelMessage } from '../../shared/types.js';

/**
 * Handle panel WebSocket connection
 */
export function handlePanelSocket(ws: WebSocket, request: IncomingMessage): void {
  // Extract session ID from URL path: /ws/panel/:sessionId
  const url = new URL(request.url || '', `http://${request.headers.host}`);
  const pathParts = url.pathname.split('/');
  const sessionId = pathParts[pathParts.length - 1];

  if (!sessionId) {
    sendError(ws, 'Session ID required');
    ws.close();
    return;
  }

  console.log(`[PanelSocket] Connection from panel for session ${sessionId}`);

  // Verify session exists
  const session = sessionManager.getSession(sessionId);
  if (!session) {
    sendError(ws, `Session ${sessionId} not found`);
    ws.close();
    return;
  }

  // Send connected confirmation
  sendMessage(ws, { type: 'connected', sessionId });

  // Handle messages
  ws.on('message', async (data: Buffer | string) => {
    try {
      // Check if it's binary audio data
      if (Buffer.isBuffer(data)) {
        // Direct binary audio chunk
        sessionManager.sendAudio(sessionId, data);
        return;
      }

      // Parse JSON message
      const message = JSON.parse(data.toString()) as PanelToServerMessage;

      switch (message.type) {
        case 'start_streaming':
          await handleStartStreaming(ws, sessionId);
          break;

        case 'stop_streaming':
          await handleStopStreaming(ws, sessionId);
          break;

        case 'audio_chunk':
          // Base64 encoded audio chunk
          const audioBuffer = Buffer.from(message.chunk, 'base64');
          sessionManager.sendAudio(sessionId, audioBuffer);
          break;

        default:
          console.warn(`[PanelSocket] Unknown message type:`, message);
      }
    } catch (error) {
      console.error(`[PanelSocket] Error handling message:`, error);
      sendError(ws, error instanceof Error ? error.message : 'Unknown error');
    }
  });

  ws.on('close', () => {
    console.log(`[PanelSocket] Panel disconnected from session ${sessionId}`);
    // Don't stop streaming immediately - allow reconnection
  });

  ws.on('error', (error) => {
    console.error(`[PanelSocket] WebSocket error for session ${sessionId}:`, error);
  });
}

/**
 * Handle start streaming request
 */
async function handleStartStreaming(ws: WebSocket, sessionId: string): Promise<void> {
  try {
    await sessionManager.startStreaming(sessionId, ws);
    sendMessage(ws, { type: 'streaming_started' });
    console.log(`[PanelSocket] Streaming started for session ${sessionId}`);
  } catch (error) {
    console.error(`[PanelSocket] Failed to start streaming:`, error);
    sendError(ws, error instanceof Error ? error.message : 'Failed to start streaming');
  }
}

/**
 * Handle stop streaming request
 */
async function handleStopStreaming(ws: WebSocket, sessionId: string): Promise<void> {
  try {
    await sessionManager.stopStreaming(sessionId);
    sendMessage(ws, { type: 'streaming_stopped' });
    console.log(`[PanelSocket] Streaming stopped for session ${sessionId}`);
  } catch (error) {
    console.error(`[PanelSocket] Failed to stop streaming:`, error);
    sendError(ws, error instanceof Error ? error.message : 'Failed to stop streaming');
  }
}

/**
 * Send typed message to panel client
 */
function sendMessage(ws: WebSocket, message: ServerToPanelMessage): void {
  if (ws.readyState === 1) { // WebSocket.OPEN
    ws.send(JSON.stringify(message));
  }
}

/**
 * Send error message to panel client
 */
function sendError(ws: WebSocket, message: string): void {
  sendMessage(ws, { type: 'error', message });
}

