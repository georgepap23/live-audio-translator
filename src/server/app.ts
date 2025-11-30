/**
 * Live Audio Translation Server
 * 
 * Main application entry point.
 * Sets up Express HTTP server with WebSocket upgrade handling.
 */

import express from 'express';
import { createServer } from 'http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { IncomingMessage } from 'http';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { config, validateConfig } from './config.js';
import { connectDatabase } from './db/client.js';
import { validateSttProvider } from './services/stt/index.js';
import { sessionsRouter } from './routes/sessions.js';
import { handlePanelSocket } from './websocket/panel-socket.js';
import { handleAudienceSocket } from './websocket/audience-socket.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Validate configuration
validateConfig();
validateSttProvider();

// Create Express app
const app = express();
app.use(express.json());

// CORS middleware for development (frontend on different port)
app.use((_req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  if (_req.method === 'OPTIONS') {
    res.sendStatus(200);
  } else {
    next();
  }
});

// Serve static files in production
const clientDistPath = join(__dirname, '../client');
app.use(express.static(clientDistPath));

// Health check endpoint
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// API routes
app.use('/api/sessions', sessionsRouter);

// SPA fallback - serve index.html for client-side routes
app.get(['/', '/session/*', '/panel/*'], (_req, res) => {
  res.sendFile(join(clientDistPath, 'index.html'));
});

// Create HTTP server
const server = createServer(app);

// Create WebSocket servers (noServer mode for manual upgrade handling)
const panelWss = new WebSocketServer({ noServer: true });
const audienceWss = new WebSocketServer({ noServer: true });

// Handle WebSocket connections
panelWss.on('connection', handlePanelSocket);
audienceWss.on('connection', handleAudienceSocket);

// Handle HTTP upgrade requests for WebSocket
server.on('upgrade', (request: IncomingMessage, socket, head) => {
  const url = new URL(request.url || '', `http://${request.headers.host}`);
  const pathname = url.pathname;

  // Route to appropriate WebSocket server based on path
  if (pathname.startsWith('/ws/panel/')) {
    panelWss.handleUpgrade(request, socket, head, (ws: WebSocket) => {
      panelWss.emit('connection', ws, request);
    });
  } else if (pathname.startsWith('/ws/audience/')) {
    audienceWss.handleUpgrade(request, socket, head, (ws: WebSocket) => {
      audienceWss.emit('connection', ws, request);
    });
  } else {
    // Unknown WebSocket path
    socket.destroy();
  }
});

// Start server
async function start(): Promise<void> {
  try {
    // Connect to database
    await connectDatabase();

    // Start HTTP server
    server.listen(config.port, config.host, () => {
      console.log('');
      console.log('╔════════════════════════════════════════════════════════════╗');
      console.log('║           Live Audio Translation Server                    ║');
      console.log('╠════════════════════════════════════════════════════════════╣');
      console.log(`║  HTTP Server:    http://${config.host}:${config.port}                   ║`);
      console.log(`║  Panel WS:       ws://${config.host}:${config.port}/ws/panel/:sessionId  ║`);
      console.log(`║  Audience WS:    ws://${config.host}:${config.port}/ws/audience/:sessionId║`);
      console.log('╠════════════════════════════════════════════════════════════╣');
      console.log('║  Endpoints:                                                ║');
      console.log('║    GET  /health              - Health check                ║');
      console.log('║    POST /api/sessions        - Create session              ║');
      console.log('║    GET  /api/sessions/:id    - Get session                 ║');
      console.log('║    POST /api/sessions/:id/end - End session                ║');
      console.log('╚════════════════════════════════════════════════════════════╝');
      console.log('');
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

// Handle graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down...');
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  console.log('SIGINT received, shutting down...');
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});

// Start the server
start();

