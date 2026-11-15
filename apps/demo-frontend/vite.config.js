import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { traceInstrumenterPlugin } from '../../packages/frontend-instrumenter/src/vite-plugin.js';
import { resolve } from 'node:path';

export default defineConfig({
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8080',
      '/__trace/backend': 'http://127.0.0.1:8080'
    }
  },
  preview: {
    proxy: {
      '/api': 'http://127.0.0.1:8080',
      '/__trace/backend': 'http://127.0.0.1:8080'
    }
  },
  plugins: [
    traceInstrumenterPlugin({
      projectRoot: resolve(__dirname, '..', '..')
    }),
    react()
  ]
});
