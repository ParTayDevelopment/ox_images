// resources/[assets]/ox_images/server/server.js
// Features:
// - Automatic cache invalidation via ETag-based URL versioning (?v=<etag>)
// - Fallback image if requested file not found
// - Extension auto-resolution: foo -> foo.webp/png/jpg/jpeg
// - HEAD support for fast health checks
// - Strong client caching on versioned URLs (1y immutable)
// - Safe path handling; blocks traversal
// - Simple 404 logging

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

const RESOURCE_NAME = GetCurrentResourceName();
const defaultDir = path.join(GetResourcePath(RESOURCE_NAME), 'images');

// Configurable via server.cfg (examples below):
const imagesDir = (GetConvar('ox_images_dir', '') || '').trim() || defaultDir;
const fallbackName = (GetConvar('ox_images_fallback', 'default.png') || '').trim(); // must exist in imagesDir
const allowedExts = (GetConvar('ox_images_exts', 'webp,png,jpg,jpeg') || 'webp,png,jpg,jpeg')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
};

// Build a deterministic ETag from file stats
function buildEtag(stats) {
  return `"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;
}
function stripEtagQuotes(etag) {
  return (etag || '').replace(/^"|"$/g, '');
}

// Return absolute normalized file path if it exists and is a file; else null
function statFile(absPath) {
  return new Promise(resolve => {
    fs.stat(absPath, (err, stats) => {
      if (err || !stats.isFile()) return resolve(null);
      resolve({ absPath, stats });
    });
  });
}

// Try to resolve a request path to an existing file, with auto-extension
async function resolveImage(candidateRel) {
  // Normalize rel path
  let rel = candidateRel.replace(/^[/\\]+/, '');       // strip leading slashes
  rel = rel.replace(/[/\\]+/g, path.sep);              // normalize separators

  const baseDir = path.normalize(imagesDir);
  const requested = path.normalize(path.join(baseDir, rel));

  // Safety: candidate must remain under imagesDir
  if (!requested.startsWith(baseDir)) return null;

  // If request already has an extension, try it directly
  const ext = path.extname(requested).toLowerCase();
  if (ext) {
    const direct = await statFile(requested);
    if (direct) return direct;
  } else {
    // Try allowed extensions in order (prefers WEBP)
    for (const e of allowedExts) {
      const withExt = await statFile(requested + '.' + e);
      if (withExt) return withExt;
    }
  }

  // Not found
  return null;
}

function write200(res, { type, length, etag, isFallback = false }) {
  // Long cache for versioned URLs; fallback uses shorter cache
  const cache = isFallback
    ? 'public, max-age=86400'                  // 1 day for fallback
    : 'public, max-age=31536000, immutable';   // 1 year for real files

  const headers = {
    'Content-Type': type,
    'Cache-Control': cache,
    'Access-Control-Allow-Origin': '*'
  };
  if (etag) headers['ETag'] = etag;
  if (typeof length === 'number') headers['Content-Length'] = length;

  res.writeHead(200, headers);
}

function redirectToVersion(req, res, etag) {
  const parsed = url.parse(req.url, true);
  parsed.search = null; // will be rebuilt from query
  parsed.query = parsed.query || {};
  parsed.query.v = stripEtagQuotes(etag);

  const location = url.format(parsed);

  res.writeHead(302, {
    'Location': location,
    'Cache-Control': 'no-store',  // do not cache the redirect itself
    'Access-Control-Allow-Origin': '*'
  });
  res.end();
}

async function serveFallback(req, res) {
  if (!fallbackName) {
    res.writeHead(404);
    return res.end('Not Found');
  }
  const fbPath = path.normalize(path.join(imagesDir, fallbackName));
  if (!fbPath.startsWith(path.normalize(imagesDir))) {
    res.writeHead(404);
    return res.end('Not Found');
  }
  fs.stat(fbPath, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404);
      return res.end('Not Found');
    }
    const type = MIME[path.extname(fbPath).toLowerCase()] || 'application/octet-stream';
    if (req.method === 'HEAD') {
      write200(res, { type, isFallback: true });
      return res.end();
    }
    write200(res, { type, length: st.size, isFallback: true });
    fs.createReadStream(fbPath)
      .on('error', () => { res.writeHead(500); res.end('Internal Server Error'); })
      .pipe(res);
  });
}

SetHttpHandler(http.createServer(async (req, res) => {
  try {
    // Parse URL (keep path and query)
    const parsed = url.parse(req.url || '/', true);
    const pathOnly = decodeURIComponent((parsed.pathname || ''));

    const prefix = '/ox_images/';
    if (!pathOnly.startsWith(prefix)) {
      res.writeHead(404);
      return res.end('Not Found');
    }

    // Disallow directory requests
    if (pathOnly.endsWith('/')) {
      res.writeHead(404);
      return res.end('Not Found');
    }

    const relPath = pathOnly.substring(prefix.length); // e.g., "water.png" or "water"
    const resolved = await resolveImage(relPath);

    if (!resolved) {
      console.warn(`[ox_images] 404 ${relPath}`);
      return serveFallback(req, res);
    }

    const { absPath, stats } = resolved;
    const type = MIME[path.extname(absPath).toLowerCase()] || 'application/octet-stream';
    const etag = buildEtag(stats);
    const version = parsed.query && parsed.query.v ? String(parsed.query.v) : '';

    // If missing or stale ?v, redirect to versioned URL
    if (stripEtagQuotes(etag) !== version) {
      return redirectToVersion(req, res, etag);
    }

    // Client-side revalidation (rare due to immutable, but safe)
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, {
        'Cache-Control': 'public, max-age=31536000, immutable',
        'ETag': etag,
        'Access-Control-Allow-Origin': '*'
      });
      return res.end();
    }

    // HEAD support
    if (req.method === 'HEAD') {
      write200(res, { type, etag });
      return res.end();
    }

    write200(res, { type, length: stats.size, etag });
    const stream = fs.createReadStream(absPath);
    stream.on('error', () => {
      res.writeHead(500);
      res.end('Internal Server Error');
    });
    stream.pipe(res);
  } catch (e) {
    res.writeHead(500);
    res.end('Internal Server Error');
  }
}));

console.log(`[ox_images] Serving images from: ${imagesDir}`);
console.log(`[ox_images] URL path prefix: /ox_images/<filename or name without ext>`);
console.log(`[ox_images] Allowed extensions (auto-resolution order): ${allowedExts.join(', ')}`);
console.log(`[ox_images] Fallback image: ${fallbackName || '(disabled)'}`);
console.log(`[ox_images] Automatic cache-busting: enabled (ETag redirect ?v=<etag>)`);
