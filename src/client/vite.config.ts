import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

export default defineConfig(({ mode }) => {
  // Load env file from project root (parent directory)
  const env = loadEnv(mode, resolve(__dirname, '../..'), '');
  
  return {
    plugins: [react()],
    root: resolve(__dirname),
    publicDir: resolve(__dirname, 'public'),
    // Make VITE_ prefixed variables from root .env available
    define: {
      'import.meta.env.VITE_BACKEND_URL': JSON.stringify(env.VITE_BACKEND_URL),
    },
    build: {
      outDir: resolve(__dirname, '../../dist/client'),
      emptyOutDir: true,
    },
    server: {
      port: 5173,
      host: '0.0.0.0', // Allow connections from other devices on the network
      allowedHosts: [
        '.ngrok-free.dev',  // Allow all ngrok free domains
        '.ngrok-free.app',  // Allow all ngrok free app domains
        '.ngrok.io',        // Allow all ngrok legacy domains
        'localhost',        // Allow localhost
      ],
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
  };
});

