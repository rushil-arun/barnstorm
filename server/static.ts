/** Static files for the built client: compression, ETags, and immutable caching for hashed bundles. */
import { createReadStream, promises as fs } from 'node:fs';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary',
  '.hdr': 'image/vnd.radiance',
  '.ktx2': 'image/ktx2',
  '.woff2': 'font/woff2',
};
const COMPRESS = new Set(['.html', '.js', '.css', '.json', '.svg', '.txt', '.wasm']);
const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);
const packed = new Map<string, Buffer>();

/** Resolves a URL to a file inside root, or null. */
export function resolveFile(root: string, url: string): string | null {
  let rel: string;
  try {
    rel = decodeURIComponent(url.split('?')[0]);
  } catch {
    return null;
  }
  if (rel.includes('\0')) return null;
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(root, '.' + path.posix.normalize('/' + rel));
  return file.startsWith(root + path.sep) ? file : null;
}
const caching = (file: string) => {
  if (/[\\/]assets[\\/][^\\/]+-[\w-]{8}\.(js|css|wasm)$/.test(file)) return 'public, max-age=31536000, immutable';
  return file.endsWith('.html') ? 'no-cache' : 'public, max-age=3600, stale-while-revalidate=604800';
};
const encoding = (ext: string, size: number, accept: string) => {
  if (!COMPRESS.has(ext) || size < 900) return null;
  return /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
};
async function compressed(file: string, tag: string, enc: 'br' | 'gzip'): Promise<Buffer> {
  const key = file + tag + enc;
  let b = packed.get(key);
  if (!b) {
    const raw = await fs.readFile(file);
    b = enc === 'br' ? await brotli(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } }) : await gzip(raw);
    if (packed.size > 200) packed.clear();
    packed.set(key, b);
  }
  return b;
}
export async function serveStatic(root: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const fail = (code: number, m: string) => {
    res.writeHead(code, { 'content-type': 'text/plain' });
    res.end(m);
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405, 'Method not allowed');
  const file = resolveFile(root, req.url ?? '/');
  const st = file && (await fs.stat(file).catch(() => null));
  if (!file || !st || !st.isFile()) return fail(404, 'Not found');
  const ext = path.extname(file);
  const tag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
  const headers: OutgoingHttpHeaders = {
    'content-type': TYPES[ext] ?? 'application/octet-stream',
    'cache-control': caching(file),
    etag: tag,
    vary: 'accept-encoding',
    'x-content-type-options': 'nosniff',
  };
  if (req.headers['if-none-match'] === tag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const head = req.method === 'HEAD';
  const enc = encoding(ext, st.size, String(req.headers['accept-encoding'] ?? ''));
  if (enc) {
    const b = await compressed(file, tag, enc);
    res.writeHead(200, { ...headers, 'content-encoding': enc, 'content-length': b.length });
    res.end(head ? undefined : b);
    return;
  }
  res.writeHead(200, { ...headers, 'content-length': st.size });
  if (head) res.end();
  else
    createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res);
}
