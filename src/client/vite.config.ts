import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

export default defineConfig({
  plugins: [react()],
  root: resolve(__dirname),
  publicDir: resolve(__dirname, 'public'),
  build: {
    outDir: resolve(__dirname, '../../dist/client'),
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      // HTTP API proxy for development (optional - code uses direct connection)
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
      // Note: WebSocket proxy is unreliable, so we use direct connection
      // in PanelCapturePage.tsx and AudiencePage.tsx for WebSocket connections
      // In production, frontend is served by backend, so same-origin is used
    },
  },
  resolve: {
    alias: {
      '@': resolve(__dirname),
      '@shared': resolve(__dirname, '../shared'),
    },
  },
});

