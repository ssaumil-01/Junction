import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ command, mode }) => {
  // Amplify sets AWS_APP_ID; fail its build instead of shipping a site that calls itself for the API.
  if (command === 'build' && process.env.AWS_APP_ID && !loadEnv(mode, process.cwd()).VITE_API_URL) {
    throw new Error('VITE_API_URL is not set. Add it in Amplify → Hosting → Environment variables.');
  }
  return {
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['favicon.svg', 'fonts/public-sans.woff2'],
        manifest: {
          name: 'Junction: train connection alarm',
          short_name: 'Junction',
          description: 'Watches your two trains and warns you before you miss the second one.',
          lang: 'en',
          start_url: '/',
          display: 'standalone',
          background_color: '#ffffff',
          theme_color: '#14407a',
          icons: [
            { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
      }),
    ],
    test: { environment: 'jsdom', globals: false },
  };
});
