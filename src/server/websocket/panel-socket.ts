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
      // Try to parse as JSON first (control messages)
      const dataStr = Buffer.isBuffer(data) ? data.toString('utf8') : data;
      
      // Attempt JSON parse - if it fails, treat as binary audio
      let message: PanelToServerMessage | null = null;
      try {
        if (dataStr.startsWith('{')) {
          message = JSON.parse(dataStr) as PanelToServerMessage;
          console.log(`[PanelSocket] Received JSON message for session ${sessionId}:`, dataStr);
        }
      } catch (jsonError) {
        // Not valid JSON - treat as binary audio data
        if (Buffer.isBuffer(data)) {
          sessionManager.sendAudio(sessionId, data);
          return;
        }
        // If it's a string that's not JSON, that's an error
        throw jsonError;
      }
      
      // If no valid message was parsed, treat as binary audio
      if (!message) {
        if (Buffer.isBuffer(data)) {
          sessionManager.sendAudio(sessionId, data);
          return;
        }
        // Invalid message format
        console.warn(`[PanelSocket] Received non-JSON, non-binary message for session ${sessionId}`);
        return;
      }
      
      // Handle the parsed JSON message
      {
        // Use block scope to redefine 'message' locally

        switch (message.type) {
          case 'start_streaming':
            console.log(`[PanelSocket] Processing start_streaming for session ${sessionId}`);
            // Audio format: pcm_s16le is required by Soniox real-time API
            const audioFormat = (message as { audioFormat?: string }).audioFormat || 'pcm_s16le';
            await handleStartStreaming(ws, sessionId, audioFormat);
            break;

          case 'stop_streaming':
            console.log(`[PanelSocket] Processing stop_streaming for session ${sessionId}`);
            await handleStopStreaming(ws, sessionId);
            break;

          case 'audio_chunk':
            // Base64 encoded audio chunk (from useBase64 option)
            try {
              const audioBuffer = Buffer.from(message.chunk, 'base64');
              sessionManager.sendAudio(sessionId, audioBuffer);
              // Log only first chunk to avoid spam
              if (!session.dbSession.status || session.dbSession.status === 'CREATED') {
                console.log(`[PanelSocket] Receiving base64 audio chunks (${audioBuffer.length} bytes)`);
              }
            } catch (error) {
              console.error(`[PanelSocket] Failed to decode base64 audio:`, error);
              sendError(ws, 'Invalid base64 audio data');
            }
            break;

          default:
            console.warn(`[PanelSocket] Unknown message type:`, message);
        }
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
async function handleStartStreaming(
  ws: WebSocket, 
  sessionId: string,
  audioFormat: string = 'webm_opus'
): Promise<void> {
  try {
    await sessionManager.startStreaming(sessionId, ws, audioFormat);
    sendMessage(ws, { type: 'streaming_started' });
    console.log(`[PanelSocket] Streaming started for session ${sessionId} (format: ${audioFormat})`);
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

