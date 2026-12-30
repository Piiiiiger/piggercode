import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { applyEnvValues, restoreEnv, snapshotEnv } from "../testkit/env";
import { enableServeUi } from './enableServeUi';

async function withTempDir(prefix: string, run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Writes a file the way a release package does: every file in it has the same time. */
async function installFile(dir: string, name: string, content: string) {
  // A file system's clock moves in steps of some milliseconds; a replaced file has to get a later time.
  await new Promise((done) => setTimeout(done, 20));
  const path = join(dir, name);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, 'utf-8');
  await utimes(path, 0, 0);
}

async function withApp(run: (app: ReturnType<typeof Fastify>) => Promise<void>) {
  const app = Fastify();
  try {
    await run(app);
  } finally {
    await app.close().catch(() => {});
  }
}

describe('enableServeUi (mountRoot)', () => {
  it('serves an opaque no-store deployment identity and stays silent when it is absent', async () => {
    await withTempDir('happier-ui-deployment-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');
      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false, deploymentId: 'j6mhK5tE-2mV_8YwQ9fZaA' });
        await app.ready();
        const res = await app.inject({ method: 'GET', url: '/.well-known/happier-ui-deployment' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.json()).toEqual({ deploymentId: 'j6mhK5tE-2mV_8YwQ9fZaA' });
      });
      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();
        const res = await app.inject({ method: 'GET', url: '/.well-known/happier-ui-deployment' });
        expect(res.statusCode).toBe(204);
      });
    });
  });

  it('serves index.html for SPA routes when mounted at root', async () => {
    await withTempDir('happier-ui-root-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({ method: 'GET', url: '/terminal/connect' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toMatch(/text\/html/i);
        expect(res.body).toContain('ok');
        expect(res.body).toContain('PiggerCode relay');
      });
    });
  });

  it('serves index.html for SPA routes that contain dots in the path', async () => {
    await withTempDir('happier-ui-root-dots-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({ method: 'GET', url: '/user.profile' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toMatch(/text\/html/i);
        expect(res.body).toContain('ok');
        expect(res.body).toContain('PiggerCode relay');
      });
    });
  });

  it('shows helpful HTML when index.html is missing', async () => {
    await withTempDir('happier-ui-missing-', async (dir) => {
      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({ method: 'GET', url: '/' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toMatch(/text\/html/i);
        expect(res.body).toContain('piggercode relay host install');
        expect(res.body).toContain('PIGGERCODE_SERVER_UI_DIR');
        expect(res.body).toContain('PiggerCode relay');
      });
    });
  });

  it('does not leak absolute index.html path when NODE_ENV=production', async () => {
    const envSnapshot = snapshotEnv();
    await withTempDir('happier-ui-missing-prod-', async (dir) => {
      try {
        applyEnvValues({
          NODE_ENV: 'production',
        });
        await withApp(async (app) => {
          enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
          await app.ready();

          const res = await app.inject({ method: 'GET', url: '/' });
          expect(res.statusCode).toBe(200);
          expect(res.headers['content-type']).toMatch(/text\/html/i);
          expect(res.body).toContain('its web app is missing');
          expect(res.body).not.toContain(join(dir, 'index.html'));
        });
      } finally {
        restoreEnv(envSnapshot);
      }
    });
  });

  it('serves .map files with application/json content-type', async () => {
    await withTempDir('happier-ui-root-map-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');
      await writeFile(join(dir, 'main.js.map'), JSON.stringify({ version: 3 }) + '\n', 'utf-8');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({ method: 'GET', url: '/main.js.map' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toMatch(/application\/json/i);
        expect(res.body).toContain('"version":3');
      });
    });
  });

  it('serves a Brotli sidecar for static assets when accepted', async () => {
    await withTempDir('happier-ui-root-br-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');
      await writeFile(join(dir, 'main.js'), 'console.log("original");\n', 'utf-8');
      await writeFile(join(dir, 'main.js.br'), 'brotli-sidecar\n', 'utf-8');
      await writeFile(join(dir, 'main.js.gz'), 'gzip-sidecar\n', 'utf-8');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({
          method: 'GET',
          url: '/main.js',
          headers: { 'accept-encoding': 'gzip, br' },
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['content-encoding']).toBe('br');
        expect(res.headers['vary']).toMatch(/accept-encoding/i);
        expect(res.headers['content-type']).toMatch(/text\/javascript/i);
        expect(res.body).toBe('brotli-sidecar\n');
      });
    });
  });

  it('falls back to a gzip sidecar when Brotli is not accepted', async () => {
    await withTempDir('happier-ui-root-gz-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');
      await writeFile(join(dir, 'main.js'), 'console.log("original");\n', 'utf-8');
      await writeFile(join(dir, 'main.js.gz'), 'gzip-sidecar\n', 'utf-8');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({
          method: 'GET',
          url: '/main.js',
          headers: { 'accept-encoding': 'gzip' },
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['content-encoding']).toBe('gzip');
        expect(res.body).toBe('gzip-sidecar\n');
      });
    });
  });

  it('serves the original asset when no accepted sidecar exists', async () => {
    await withTempDir('happier-ui-root-identity-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');
      await writeFile(join(dir, 'main.js'), 'console.log("original");\n', 'utf-8');
      await writeFile(join(dir, 'main.js.gz'), 'gzip-sidecar\n', 'utf-8');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({
          method: 'GET',
          url: '/main.js',
          headers: { 'accept-encoding': 'deflate' },
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['content-encoding']).toBeUndefined();
        expect(res.body).toBe('console.log("original");\n');
      });
    });
  });

  it('serves the web app manifest, which a browser needs to install the page as an app', async () => {
    await withTempDir('happier-ui-root-manifest-', async (dir) => {
      await installFile(dir, 'index.html', '<!doctype html><html><body>ok</body></html>\n');
      await installFile(dir, 'manifest.webmanifest', JSON.stringify({ name: 'PiggerCode' }));

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({ method: 'GET', url: '/manifest.webmanifest' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toMatch(/application\/manifest\+json/i);
        expect(res.json()).toEqual({ name: 'PiggerCode' });
      });
    });
  });

  it('lets browsers keep a file only when its name changes with its content', async () => {
    const hash = '747f118b5ce67188f7e83483d54d158c';
    const kept = [`_expo/static/js/web/index-${hash}.js`, `assets/images/logo.${hash}.png`, `assets/images/logo.${hash}@2x.png`];
    const askedAgain = ['favicon.ico', 'icons/icon-192.png', 'manifest.webmanifest', 'canvaskit.wasm', 'monaco/vs/loader.js', 'assets/plain.png'];

    await withTempDir('happier-ui-root-cache-', async (dir) => {
      await installFile(dir, 'index.html', '<!doctype html><html><body>ok</body></html>\n');
      for (const name of [...kept, ...askedAgain]) await installFile(dir, name, name);

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();
        const cacheControlOf = async (name: string) => {
          const res = await app.inject({ method: 'GET', url: `/${name}` });
          expect(res.body, name).toBe(name);
          return res.headers['cache-control'];
        };

        for (const name of kept) expect(await cacheControlOf(name), name).toBe('public, max-age=31536000, immutable');
        for (const name of askedAgain) expect(await cacheControlOf(name), name).toBe('no-cache');
      });
    });
  });

  it('answers a repeated request with 304 until the file is replaced, even by one of the same size and time', async () => {
    await withTempDir('happier-ui-root-etag-', async (dir) => {
      await installFile(dir, 'index.html', '<!doctype html><html><body>ok</body></html>\n');
      await installFile(dir, 'pierre-diff-worker.js', 'version 1');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();
        const request = async (etag?: string) => await app.inject({
          method: 'GET',
          url: '/pierre-diff-worker.js',
          headers: etag ? { 'if-none-match': `"another", ${etag}` } : {},
        });

        const first = await request();
        expect(first.body).toBe('version 1');
        const repeated = await request(String(first.headers.etag));
        expect(repeated.statusCode).toBe(304);
        expect(repeated.body).toBe('');
        expect(repeated.headers).toMatchObject({ etag: first.headers.etag, 'cache-control': 'no-cache', vary: 'Accept-Encoding' });

        await installFile(dir, 'pierre-diff-worker.js', 'version 2');
        const replaced = await request(String(first.headers.etag));
        expect(replaced.statusCode).toBe(200);
        expect(replaced.body).toBe('version 2');
        expect(replaced.headers.etag).not.toBe(first.headers.etag);
      });
    });
  });

  it('goes by the compressed file it sends, not by the original that was replaced before it', async () => {
    await withTempDir('happier-ui-root-etag-br-', async (dir) => {
      await installFile(dir, 'index.html', '<!doctype html><html><body>ok</body></html>\n');
      await installFile(dir, 'canvaskit.wasm', 'original 1');
      await installFile(dir, 'canvaskit.wasm.br', 'brotli 1');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();
        const request = async (headers: Record<string, string>) =>
          await app.inject({ method: 'GET', url: '/canvaskit.wasm', headers: { 'accept-encoding': 'br', ...headers } });

        await installFile(dir, 'canvaskit.wasm', 'original 2');
        const between = await request({});
        expect(between.body).toBe('brotli 1');
        expect((await request({ 'if-none-match': String(between.headers.etag) })).statusCode).toBe(304);

        await installFile(dir, 'canvaskit.wasm.br', 'brotli 2');
        const after = await request({ 'if-none-match': String(between.headers.etag) });
        expect(after.statusCode).toBe(200);
        expect(after.body).toBe('brotli 2');

        const uncompressed = await request({ 'accept-encoding': 'identity' });
        expect(uncompressed.body).toBe('original 2');
        expect(uncompressed.headers.etag).not.toBe(after.headers.etag);
      });
    });
  });

  it('does not rewrite unknown API routes to index.html when mounted at root', async () => {
    await withTempDir('happier-ui-root-api-404-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        for (const url of [
          '/v1/unknown-route',
          '/v2/connect/openai-codex/profiles/work/refresh-lease',
          '/v3/connect/openai-codex/groups/happier',
        ]) {
          const res = await app.inject({ method: 'GET', url });
          expect(res.statusCode).toBe(404);
          expect(res.headers['content-type']).toMatch(/application\/json/i);
          expect(res.body).toContain('Not found');
        }
      });
    });
  });

  it('fails closed at startup when UI is required and index.html is missing', async () => {
    await withTempDir('happier-ui-missing-required-', async (dir) => {
      await withApp(async (app) => {
        expect(() => enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: true })).toThrow(/index\.html/i);
      });
    });
  });
});
