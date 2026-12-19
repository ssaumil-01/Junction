import { defineConfig } from 'vitest/config';
import { loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { execSync } from 'node:child_process';

// Amplify Gen 3 can't set response headers for a plain Vite site, so CSP and referrer policy ship as <meta> tags.
// Build only: the dev server needs inline scripts for hot reload. (frame-ancestors can't be set from <meta>.)
function securityMeta(apiUrl: string | undefined): Plugin {
  const api = apiUrl ? new URL(apiUrl).origin : '';
  const csp = [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'",
    `connect-src 'self' ${api}`.trim(), "manifest-src 'self'", "worker-src 'self'", "object-src 'none'",
    "base-uri 'self'", "form-action 'self'",
  ].join('; ');
  return {
    name: 'security-meta',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: csp }, injectTo: 'head-prepend' },
      { tag: 'meta', attrs: { name: 'referrer', content: 'no-referrer' }, injectTo: 'head-prepend' },
    ],
  };
}

// Short commit id shown in the footer, so we can tell which version a phone is running.
function appVersion(): string {
  if (process.env.AWS_COMMIT_ID) return process.env.AWS_COMMIT_ID.slice(0, 7);
  try {
    return execSync('git rev-parse --short HEAD').toString().trim();
  } catch {
    return 'dev';
  }
}

export default defineConfig(({ command, mode }) => {
  const apiUrl = loadEnv(mode, process.cwd()).VITE_API_URL;
  const version = appVersion();
  // Amplify sets AWS_APP_ID; fail its build instead of shipping a site that calls itself for the API.
  if (command === 'build' && process.env.AWS_APP_ID && !apiUrl) {
    throw new Error('VITE_API_URL is not set. Add it in Amplify → Environment variables.');
  }
  return {
    define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify(version) },
    plugins: [
      securityMeta(apiUrl),
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: false, // registered in main.tsx so an update reloads the page
        // push-sw.js: push + notification click handlers. With injectRegister off the plugin no longer sets skipWaiting/clientsClaim itself.
        workbox: {
          importScripts: ['/push-sw.js'],
          skipWaiting: true,
          clientsClaim: true,
          // Amplify's CDN may serve an old copy of every file except "/" (which is no-cache), sw.js included, so a phone can miss
          // a new version. Opening or reloading therefore always asks the network for the page; the saved copy of "/" is only
          // for no internet or no answer within 3 s.
          globPatterns: ['**/*.{js,css}'],
          // "?saved" keeps the saved copy from answering for "/" itself (saved files are matched before runtimeCaching).
          additionalManifestEntries: [{ url: '/?saved', revision: version }],
          navigateFallback: null,
          runtimeCaching: [{
            urlPattern: ({ request }) => request.mode === 'navigate',
            // Copied as text into sw.js, so it can only use what a service worker has.
            handler: async ({ request }) => {
              try {
                return await fetch(request.url, { signal: AbortSignal.timeout(3000) });
              } catch {
                return (await caches.match('/', { ignoreSearch: true })) ?? Response.error();
              }
            },
          }],
        },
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
