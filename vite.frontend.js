import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { apiOrigin } from './frontend/src/api.js';

export const envDir = fileURLToPath(new URL('./', import.meta.url));

export default function frontend({ mode }) {
  const origin = apiOrigin(loadEnv(mode, envDir, 'VITE_').VITE_API_URL);
  if (process.env.VERCEL && !origin.startsWith('https://')) {
    throw new Error('Set VITE_API_URL to the HTTPS Railway origin before deploying.');
  }
  return {
    root: fileURLToPath(new URL('./frontend/', import.meta.url)),
    envDir,
    build: { outDir: '../dist', emptyOutDir: true },
    esbuild: { jsx: 'automatic' },
  };
}
