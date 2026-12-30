import type { FastifyInstance, FastifyRequest } from "fastify";
import type { UiConfig } from "@/app/api/uiConfig";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { readFile, stat } from "node:fs/promises";
import { warn } from "@/utils/logging/log";
import { createReadStream, existsSync } from "node:fs";
import { isServerApiPathname } from "./serverApiPath";

type AnyFastifyInstance = FastifyInstance<any, any, any, any, any>;
type UiEncoding = 'br' | 'gzip';
type UiFile = Readonly<{ path: string; encoding: UiEncoding | null; size: number; ctimeMs: number }>;

function isWithinRoot(root: string, candidate: string): boolean {
    const rel = relative(root, candidate);
    return rel === '' || (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel));
}

function parseAcceptedEncodings(header: unknown): Map<string, number> {
    const raw = Array.isArray(header) ? header.join(',') : typeof header === 'string' ? header : '';
    const result = new Map<string, number>();
    for (const part of raw.split(',')) {
        const [encodingRaw, ...params] = part.trim().split(';');
        const encoding = encodingRaw.trim().toLowerCase();
        if (!encoding) continue;
        let q = 1;
        for (const param of params) {
            const [key, value] = param.trim().split('=');
            if (key?.toLowerCase() !== 'q') continue;
            const parsed = Number.parseFloat(value ?? '');
            q = Number.isFinite(parsed) ? parsed : 0;
        }
        result.set(encoding, Math.max(0, Math.min(1, q)));
    }
    return result;
}

function acceptedQuality(accepted: Map<string, number>, encoding: UiEncoding): number {
    return accepted.get(encoding) ?? accepted.get('*') ?? 0;
}

async function statFile(path: string) {
    const info = await stat(path).catch(() => null);
    return info?.isFile() ? info : null;
}

async function selectPrecompressedSidecar(
    candidate: string,
    request: FastifyRequest,
): Promise<UiFile | null> {
    const accepted = parseAcceptedEncodings(request.headers['accept-encoding']);
    const candidates = [
        { encoding: 'br' as const, quality: acceptedQuality(accepted, 'br'), path: `${candidate}.br`, preference: 0 },
        { encoding: 'gzip' as const, quality: acceptedQuality(accepted, 'gzip'), path: `${candidate}.gz`, preference: 1 },
    ].filter((entry) => entry.quality > 0)
        .sort((a, b) => b.quality - a.quality || a.preference - b.preference);

    for (const entry of candidates) {
        const info = await statFile(entry.path);
        if (info) {
            return { path: entry.path, encoding: entry.encoding, size: info.size, ctimeMs: info.ctimeMs };
        }
    }
    return null;
}

/** The kinds of files a web build holds. A path with any other ending is an address inside the app. */
const UI_FILE_CONTENT_TYPES: ReadonlyMap<string, string> = new Map([
    ['.html', 'text/html; charset=utf-8'],
    ['.js', 'text/javascript; charset=utf-8'],
    ['.css', 'text/css; charset=utf-8'],
    ['.json', 'application/json; charset=utf-8'],
    ['.map', 'application/json; charset=utf-8'],
    ['.webmanifest', 'application/manifest+json; charset=utf-8'],
    ['.svg', 'image/svg+xml'],
    ['.ico', 'image/x-icon'],
    ['.wasm', 'application/wasm'],
    ['.ttf', 'font/ttf'],
    ['.woff', 'font/woff'],
    ['.woff2', 'font/woff2'],
    ['.png', 'image/png'],
    ['.jpg', 'image/jpeg'],
    ['.jpeg', 'image/jpeg'],
    ['.webp', 'image/webp'],
    ['.gif', 'image/gif'],
]);

/** The export puts a hash of the content into these names, as in `index-<hash>.js` and `logo.<hash>@2x.png`. */
const CONTENT_HASH_IN_NAME = /[-.][0-9a-f]{32}(?:@[\d.]+x)?(?:\.[a-z0-9]+)+$/i;

function namesEtag(header: string | undefined, etag: string): boolean {
    return header !== undefined && header.split(',').some((named) => named.trim() === etag);
}

export function enableServeUi(app: AnyFastifyInstance, ui: UiConfig) {
    const uiDir = ui.dir;
    if (!uiDir) {
        return;
    }

    const root = resolve(uiDir);
    if (ui.required) {
        const indexPath = resolve(root, 'index.html');
        if (!existsSync(indexPath)) {
            throw new Error(`UI index.html not found at ${indexPath}`);
        }
    }

    async function sendUiFile(relPath: string, request: FastifyRequest, reply: any) {
        const candidate = resolve(root, relPath);
        if (!isWithinRoot(root, candidate)) {
            return reply.code(404).send({ error: 'Not found' });
        }

        const original = await statFile(candidate);
        if (!original) {
            return reply.code(404).send({ error: 'Not found' });
        }
        const file: UiFile = await selectPrecompressedSidecar(candidate, request)
            ?? { path: candidate, encoding: null, size: original.size, ctimeMs: original.ctimeMs };

        reply.header('content-type', UI_FILE_CONTENT_TYPES.get(extname(candidate).toLowerCase()) ?? 'application/octet-stream');
        reply.header('vary', 'Accept-Encoding');
        if (CONTENT_HASH_IN_NAME.test(candidate)) {
            reply.header('cache-control', 'public, max-age=31536000, immutable');
        } else {
            // The time the file was put here: the release packages give every file the same modification time.
            const etag = `W/"${file.size}-${file.ctimeMs}${file.encoding ? `-${file.encoding}` : ''}"`;
            reply.header('cache-control', 'no-cache');
            reply.header('etag', etag);
            if (namesEtag(request.headers['if-none-match'], etag)) {
                return reply.code(304).send();
            }
        }

        if (file.encoding) {
            reply.header('content-encoding', file.encoding);
        }
        reply.header('content-length', String(file.size));
        return reply.send(createReadStream(file.path));
    }

    async function sendIndexHtml(reply: any) {
        const indexPath = resolve(root, 'index.html');
        let html: string;
        try {
            html = (await readFile(indexPath, 'utf-8')) + '\n<!-- PiggerCode relay -->\n';
        } catch (err) {
            warn({ err, indexPath }, 'UI index.html not found (check UI build dir configuration)');
            const isProduction = process.env.NODE_ENV === "production";
            const revealPathInFallback = !isProduction || process.env.PIGGERCODE_SERVER_UI_DEBUG_PATH === "1";
            const escapedIndexPath = String(indexPath)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;');
            const missingBundleDetails = revealPathInFallback
                ? `<p>The relay is running, but its web app is missing:</p>\n  <pre>${escapedIndexPath}</pre>\n`
                : `<p>The relay is running, but its web app is missing.</p>\n`;
            html =
                `<!doctype html>\n` +
                `<html>\n` +
                `<head>\n` +
                `  <meta charset="utf-8" />\n` +
                `  <meta name="viewport" content="width=device-width, initial-scale=1" />\n` +
                `  <title>PiggerCode: web app missing</title>\n` +
                `  <style>body{font-family:ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial;line-height:1.45;padding:24px;max-width:840px;margin:0 auto}code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}pre{background:#f6f8fa;padding:12px;border-radius:8px;overflow:auto}</style>\n` +
                `</head>\n` +
                `<body>\n` +
                `  <h1>The web app is missing</h1>\n` +
                `  ${missingBundleDetails}` +
                `  <p>An installed relay brings its web app along. Install it again on this computer:</p>\n` +
                `  <pre>piggercode relay host install</pre>\n` +
                `  <p>A relay started from the source code needs the web app to be built, and <code>PIGGERCODE_SERVER_UI_DIR</code> set to the folder with the result:</p>\n` +
                `  <pre>cd apps/ui\nAPP_ENV=production PIGGERCODE_EMBEDDED_POLICY_ENV=production EXPO_UNSTABLE_WEB_MODAL=1 \\\n  yarn -s expo export --platform web --output-dir dist</pre>\n` +
                `</body>\n` +
                `</html>\n` +
                `<!-- PiggerCode relay -->\n`;
        }
        reply.header('content-type', 'text/html; charset=utf-8');
        reply.header('cache-control', 'no-cache');
        return reply.send(html);
    }

    app.get('/.well-known/happier-ui-deployment', async (_request, reply) => {
        reply.header('cache-control', 'no-store');
        if (!ui.deploymentId) return reply.code(204).send();
        return reply.send({ deploymentId: ui.deploymentId });
    });

    if (ui.mountRoot) {
        app.get('/', async (_request, reply) => await sendIndexHtml(reply));
        // SPA deep links (e.g. /terminal/connect) should render the same index.html bundle.
        // Exact API/static routes should still win routing precedence.
        app.get('/*', async (request, reply) => {
            try {
                const rawUrl = typeof request.url === 'string' ? request.url : '';
                const pathname = rawUrl ? new URL(rawUrl, 'http://localhost').pathname : '/';
                if (isServerApiPathname(pathname)) {
                    return reply.code(404).send({ error: 'Not found' });
                }
                const decoded = decodeURIComponent(pathname || '/').replace(/^\/+/, '');
                if (!decoded) {
                    return await sendIndexHtml(reply);
                }
                // Best-effort: if it looks like a UI asset request, try serving the file.
                // (Avoid treating dot-containing SPA routes like "/user.profile" as static files.)
                if (UI_FILE_CONTENT_TYPES.has(extname(decoded).toLowerCase())) {
                    return await sendUiFile(decoded, request, reply);
                }
                return await sendIndexHtml(reply);
            } catch {
                return reply.code(404).send({ error: 'Not found' });
            }
        });
        app.get('/ui', async (_request, reply) => reply.redirect('/', 302));
        app.get('/ui/', async (_request, reply) => reply.redirect('/', 302));
        app.get('/ui/*', async (request, reply) => {
            const raw = (request.params as { '*': string | undefined })['*'] || '';
            const decoded = decodeURIComponent(raw).replace(/^\/+/, '');
            return reply.redirect(`/${decoded}`, 302);
        });
    } else {
        const prefix = ui.prefix;
        app.get(prefix, async (_request, reply) => reply.redirect(`${prefix}/`, 302));
        app.get(`${prefix}/*`, async (request, reply) => {
            try {
                const raw = (request.params as { '*': string | undefined })['*'] || '';
                const decoded = decodeURIComponent(raw);
                const rel = decoded.replace(/^\/+/, '');

                const candidate = resolve(root, rel || 'index.html');
                if (!isWithinRoot(root, candidate)) {
                    return reply.code(404).send({ error: 'Not found' });
                }

                let filePath = candidate;
                try {
                    const st = await stat(filePath);
                    if (st.isDirectory()) {
                        filePath = resolve(root, 'index.html');
                    }
                } catch {
                    filePath = resolve(root, 'index.html');
                }

                const relPath = filePath.slice(root.length + 1);
                if (relPath === 'index.html') {
                    return await sendIndexHtml(reply);
                }
                return await sendUiFile(relPath, request, reply);
            } catch {
                return reply.code(404).send({ error: 'Not found' });
            }
        });
    }

    // Expo export (metro) emits absolute URLs like `/_expo/...` and `/favicon.ico` even when served from a subpath.
    // To keep `/ui` working without rewriting builds, also serve these static assets from the root.
    app.get('/_expo/*', async (request, reply) => {
        try {
            const raw = (request.params as { '*': string | undefined })['*'] || '';
            const decoded = decodeURIComponent(raw).replace(/^\/+/, '');
            return await sendUiFile(`_expo/${decoded}`, request, reply);
        } catch {
            return reply.code(404).send({ error: 'Not found' });
        }
    });
    app.get('/assets/*', async (request, reply) => {
        try {
            const raw = (request.params as { '*': string | undefined })['*'] || '';
            const decoded = decodeURIComponent(raw).replace(/^\/+/, '');
            return await sendUiFile(`assets/${decoded}`, request, reply);
        } catch {
            return reply.code(404).send({ error: 'Not found' });
        }
    });
    app.get('/.well-known/*', async (request, reply) => {
        try {
            const raw = (request.params as { '*': string | undefined })['*'] || '';
            const decoded = decodeURIComponent(raw).replace(/^\/+/, '');
            return await sendUiFile(`.well-known/${decoded}`, request, reply);
        } catch {
            return reply.code(404).send({ error: 'Not found' });
        }
    });
    app.get('/favicon.ico', async (request, reply) => {
        try {
            return await sendUiFile('favicon.ico', request, reply);
        } catch {
            return reply.code(404).send({ error: 'Not found' });
        }
    });
    app.get('/favicon-active.ico', async (request, reply) => {
        try {
            return await sendUiFile('favicon-active.ico', request, reply);
        } catch {
            return reply.code(404).send({ error: 'Not found' });
        }
    });
    app.get('/canvaskit.wasm', async (request, reply) => {
        try {
            return await sendUiFile('canvaskit.wasm', request, reply);
        } catch {
            return reply.code(404).send({ error: 'Not found' });
        }
    });
    app.get('/metadata.json', async (request, reply) => {
        try {
            return await sendUiFile('metadata.json', request, reply);
        } catch {
            return reply.code(404).send({ error: 'Not found' });
        }
    });
}
