'use strict';
/**
 * Realtime Image Tool — zero-dependency Node.js server.
 *
 * Serves the static frontend and proxies generation requests to the
 * configured provider, with an in-memory LRU cache so re-typing the same
 * prompt/seed is instant.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { normalizeRequest, generate } = require('./providers');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png' };
const CACHE_MAX = 50;
const cache = new Map(); // key -> {buffer, contentType, provider}

function cacheKey(req) {
  return crypto.createHash('sha256').update(JSON.stringify(req)).digest('hex');
}
function cacheGet(key) {
  const hit = cache.get(key);
  if (hit) { cache.delete(key); cache.set(key, hit); } // refresh LRU order
  return hit;
}
function cacheSet(key, value) {
  cache.set(key, value);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

// Simple per-IP rate limit: generous, because realtime typing is bursty.
const buckets = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const bucket = (buckets.get(ip) || []).filter((t) => now - t < 60000);
  bucket.push(now);
  buckets.set(ip, bucket);
  return bucket.length > 120;
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

async function handleGenerate(req, res) {
  if (rateLimited(req.socket.remoteAddress || 'unknown')) {
    return sendJson(res, 429, { error: 'rate limit exceeded, slow down' });
  }
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 16384) return sendJson(res, 413, { error: 'request too large' });
  }
  let parsed;
  try { parsed = JSON.parse(body || '{}'); } catch { return sendJson(res, 400, { error: 'invalid JSON' }); }

  let normalized;
  try { normalized = normalizeRequest(parsed); } catch (err) { return sendJson(res, err.status || 400, { error: err.message }); }

  const key = cacheKey(normalized);
  const hit = cacheGet(key);
  if (hit) {
    res.writeHead(200, { 'Content-Type': hit.contentType, 'X-Provider': hit.provider, 'X-Seed': String(normalized.seed), 'X-Cache': 'hit' });
    return res.end(hit.buffer);
  }

  // Abort the upstream request if the browser cancels (user kept typing).
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 180000);
  req.on('close', () => controller.abort());
  try {
    const result = await generate(normalized, controller.signal);
    cacheSet(key, result);
    res.writeHead(200, { 'Content-Type': result.contentType, 'X-Provider': result.provider, 'X-Seed': String(normalized.seed), 'X-Cache': 'miss' });
    res.end(result.buffer);
  } catch (err) {
    if (!res.headersSent) sendJson(res, err.status || 502, { error: err.name === 'AbortError' ? 'generation aborted or timed out' : err.message });
  } finally {
    clearTimeout(timeout);
  }
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const relative = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const filePath = path.join(PUBLIC_DIR, relative);
  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    return sendJson(res, 404, { error: 'not found' });
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/api/health') {
    return sendJson(res, 200, { ok: true, provider: process.env.PROVIDER || 'pollinations', cacheSize: cache.size });
  }
  if (req.method === 'POST' && req.url === '/api/generate') return handleGenerate(req, res);
  if (req.method === 'GET') return serveStatic(req, res);
  return sendJson(res, 405, { error: 'method not allowed' });
});

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  server.listen(port, () => console.log(`Realtime Image Tool: http://localhost:${port} (provider: ${process.env.PROVIDER || 'pollinations'})`));
}

module.exports = { server, cacheKey };
