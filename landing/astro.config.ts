import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';
import { cspBuild } from './scripts/csp-build';

/**
 * The landing shares the app's origin: nginx serves it at `/` to visitors without a session and
 * the app everywhere else. Its own files live under `/_landing/`, apart from the app's `/assets/`.
 */
const SITE_URL = process.env.SITE_URL ?? 'https://workus.dberchiyan.com';

export default defineConfig({
  site: SITE_URL,
  output: 'static',
  trailingSlash: 'never',
  build: { assets: '_landing', format: 'file' },
  compressHTML: true,
  integrations: [sitemap(), cspBuild()],
  // Scripts always as files: the proxy's CSP allows only the one hashed inline script.
  vite: { plugins: [tailwindcss()], build: { assetsInlineLimit: 0 } },
});
