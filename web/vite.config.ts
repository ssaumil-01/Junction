import { defineConfig } from 'vitest/config';
import { loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Amplify Gen 3 can't set response headers for a plain Vite site, so CSP and referrer policy ship as <meta> tags.
// Build only: the dev server needs inline scripts for hot reload. (frame-ancestors can't be set from <meta>.)
function headMeta(apiUrl: string | undefined, version: string): Plugin {
  const api = apiUrl ? new URL(apiUrl).origin : '';
  const csp = [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'",
    `connect-src 'self' ${api}`.trim(), "manifest-src 'self'", "worker-src 'self'", "object-src 'none'",
    "base-uri 'self'", "form-action 'self'",
  ].join('; ');
  return {
    name: 'head-meta',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: csp }, injectTo: 'head-prepend' },
      { tag: 'meta', attrs: { name: 'referrer', content: 'no-referrer' }, injectTo: 'head-prepend' },
      { tag: 'meta', attrs: { name: 'version', content: version }, injectTo: 'head' }, // read by main.tsx to notice a new release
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

// Releases that could not update themselves on slow data. Later ones look for a new release on every open (main.tsx).
const STUCK_RELEASES = (
  '779eae9 ae770e5 0b5a7e6 140178c 0cc9905 c5b6d91 b276556 7e9d7f8 402f78f 200cf83 947ebca 5c677ee ' +
  '37be2f4 740abc9 08d9b94 0957dea f81433e 44248e4 8ad17de 1c4afd8 6409ebe 2d472ea 247e17f 500a275 ' +
  '95fedd5'
).split(' ');

// Amplify's CDN may keep any file with a fixed name for a year, one copy per compression type, and its purge after a deploy is
// best effort: phones kept getting last release's /sw.js (seen 19 Dec 2026). Only "/" is never cached. So each release's
// service worker and its push code get the release in their file names, and "/" points to them.
function versionedWorker(version: string): Plugin {
  return {
    name: 'versioned-worker',
    apply: 'build',
    generateBundle() {
      const push = readFileSync(new URL('./public/push-sw.js', import.meta.url), 'utf8');
      this.emitFile({ type: 'asset', fileName: `push-${version}.js`, source: push });
      // A phone on slow data (page slower than 3 s) was shown its saved old copy every time and never moved on (20 Dec 2026).
      // Its browser still re-reads that release's worker in the background: hand it one that saves no pages and reloads
      // (without waiting for the reload, which itself waits for this worker to be ready).
      const rescue = `${push}
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim().then(() => self.clients.matchAll({ type: 'window' })).then((all) => void all.forEach((c) => c.navigate(c.url)))));
`;
      for (const fileName of ['sw.js', ...STUCK_RELEASES.map((v) => `sw-${v}.js`)]) this.emitFile({ type: 'asset', fileName, source: rescue });
    },
  };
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
      headMeta(apiUrl, version),
      react(),
      versionedWorker(version),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: false, // registered in main.tsx
        filename: `sw-${version}.js`,
        // With injectRegister off the plugin no longer sets skipWaiting/clientsClaim itself.
        workbox: {
          importScripts: [`/push-${version}.js`], // push + notification click handlers
          skipWaiting: true,
          clientsClaim: true,
          // Opening or reloading always asks the network for the page; the saved copy of "/" is only for no internet or
          // no answer within 3 s.
          globPatterns: ['assets/*.{js,css}'],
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
        includeAssets: ['favicon.svg', 'fonts/inter.woff2'],
        manifest: {
          name: 'Junction: train connection alarm',
          short_name: 'Junction',
          description: 'Watches your two trains and warns you before you miss the second one.',
          lang: 'en',
          start_url: '/',
          display: 'standalone',
          background_color: '#ffffff',
          theme_color: '#12294f',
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
