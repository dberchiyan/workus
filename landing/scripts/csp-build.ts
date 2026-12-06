import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AstroIntegration } from 'astro';

const STYLE_ATTRIBUTE = /\sstyle="([^"]*)"/g;
const INLINE_SCRIPT =
  /<script(?![^>]*\ssrc=)(?![^>]*type="application\/ld\+json")[^>]*>([\s\S]*?)<\/script>/g;
const NGINX_CONF = new URL('../deploy/nginx.conf', import.meta.url);

/** Decodes the entities Astro writes inside an attribute value back to the CSS text. */
function decodeAttribute(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&#x27;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');
}

/** A short stable id for a declaration block. */
function shortHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 8);
}

/** Lists every built HTML file under a directory. */
async function htmlFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
    .map((entry) => join(entry.parentPath, entry.name));
}

/**
 * Makes the built pages pass the proxy's CSP (`style-src 'self'`, scripts by hash): every `style=""` attribute
 * becomes a `data-s` hook styled from one hashed stylesheet under `/_landing/` (the selector is doubled so it
 * outranks a single utility class, as the attribute did), and the build fails when an executable inline script is
 * not allowed by a hash in `deploy/nginx.conf`. That file is local only (excluded from git), so a build without
 * it, as in CI, skips the hash check with a warning; the deploy builds with it.
 */
export function cspBuild(): AstroIntegration {
  return {
    name: 'workus-csp-build',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const root = fileURLToPath(dir);
        const files = await htmlFiles(root);
        const rules = new Map<string, string>();
        const pages = new Map<string, string>();

        for (const file of files) {
          const html = await readFile(file, 'utf8');
          pages.set(
            file,
            html.replace(STYLE_ATTRIBUTE, (_match, raw: string) => {
              const css = decodeAttribute(raw).trim();
              const id = shortHash(css);
              rules.set(id, css);
              return ` data-s="${id}"`;
            }),
          );
        }

        const sheet = [...rules]
          .map(([id, css]) => `[data-s="${id}"][data-s="${id}"]{${css}}`)
          .join('\n');
        const sheetName = `_landing/inline.${shortHash(sheet)}.css`;
        await writeFile(join(root, sheetName), sheet);

        const nginx = await readFile(NGINX_CONF, 'utf8').catch(() => null);
        if (nginx === null) {
          logger.warn(
            'deploy/nginx.conf not found (it is local only): inline script hashes not checked',
          );
        }
        const missing = new Set<string>();
        for (const [file, html] of pages) {
          for (const match of html.matchAll(INLINE_SCRIPT)) {
            const hash = createHash('sha256')
              .update(match[1] ?? '')
              .digest('base64');
            if (nginx !== null && !nginx.includes(`'sha256-${hash}'`)) {
              missing.add(`sha256-${hash}`);
            }
          }
          const linked =
            rules.size > 0
              ? html.replace('</head>', `<link rel="stylesheet" href="/${sheetName}"></head>`)
              : html;
          await writeFile(file, linked);
        }

        if (missing.size > 0) {
          throw new Error(
            `Inline scripts not allowed by deploy/nginx.conf's CSP: ${[...missing].join(', ')}`,
          );
        }
        logger.info(`${rules.size} inline styles moved to /${sheetName}`);
      },
    },
  };
}
