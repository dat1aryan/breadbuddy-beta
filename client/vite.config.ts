import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    // The browser and API use the same pure calendar module.
    fs: { allow: ['.', '../server/src/recurrence.ts'] },
    port: 5173,
    proxy: {
      '/api/ai/voice/live': {
        target: 'http://127.0.0.1:4000',
        changeOrigin: true,
        ws: true,
      },
      '/api': {
        target: 'http://127.0.0.1:4000',
        changeOrigin: true,
      },
    },
  },
});
