import { defineConfig, loadEnv } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  
  // Validation for ON-PREM vs DEVELOPMENT
  let traceServerUrl = env.VITE_TRACE_SERVER_URL;
  let allowedOrigins = env.VITE_TRACE_ALLOWED_APP_ORIGINS;
  let hostPermissions = [];
  
  if (traceServerUrl) {
      // ON-PREM MODE
      if (!allowedOrigins) {
          throw new Error('VITE_TRACE_ALLOWED_APP_ORIGINS must be configured when VITE_TRACE_SERVER_URL is provided');
      }
      const origins = allowedOrigins.split(',').map(s => s.trim()).filter(Boolean);
      for (const origin of origins) {
          if (origin.includes('*') || origin.includes('?')) {
              throw new Error('Wildcards not allowed in VITE_TRACE_ALLOWED_APP_ORIGINS: ' + origin);
          }
          const u = new URL(origin);
          if (u.origin !== origin || (u.protocol !== 'http:' && u.protocol !== 'https:')) {
              throw new Error('Invalid exact origin format: ' + origin);
          }
          hostPermissions.push(origin + '/*');
      }
      
      const su = new URL(traceServerUrl);
      if (su.origin !== traceServerUrl || (su.protocol !== 'http:' && su.protocol !== 'https:')) {
          throw new Error('Invalid TRACE_SERVER_URL exact origin format: ' + traceServerUrl);
      }
      if (!hostPermissions.includes(traceServerUrl + '/*')) {
          hostPermissions.push(traceServerUrl + '/*');
      }
  } else {
      // DEVELOPMENT MODE
      traceServerUrl = ''; // Falsy means fallback to inspected origin
      hostPermissions = ['http://localhost/*', 'http://127.0.0.1/*'];
      allowedOrigins = ''; // Means use regex validation for localhost/127.0.0.1
  }

  return {
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      rollupOptions: {
        input: {
          devtools: resolve(__dirname, 'devtools.html'),
          panel: resolve(__dirname, 'panel.html'),
          background: resolve(__dirname, 'background.js')
        },
        output: {
          entryFileNames: '[name].js',
          chunkFileNames: '[name]-[hash].js',
          assetFileNames: '[name]-[hash][extname]'
        }
      }
    },
    define: {
      'import.meta.env.VITE_TRACE_SERVER_URL': JSON.stringify(traceServerUrl),
      'import.meta.env.VITE_TRACE_ALLOWED_APP_ORIGINS': JSON.stringify(allowedOrigins)
    },
    plugins: [
      {
        name: 'normalize-html-newlines',
        transformIndexHtml: {
          order: 'pre',
          handler(html) {
            return html.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n');
          }
        }
      },
      {
        name: 'process-manifest',
        closeBundle() {
          if (!existsSync('dist')) mkdirSync('dist');
          const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
          
          manifest.host_permissions = hostPermissions;
          
          writeFileSync('dist/manifest.json', JSON.stringify(manifest, null, 2));
        }
      }
    ]
  };
});
