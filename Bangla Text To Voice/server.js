import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { extname, join, resolve, sep } from "node:path";

const APP_ID = "bangla-text-to-voice";
const ROOT_DIR = import.meta.dir;
const PUBLIC_DIR = join(ROOT_DIR, "public");
const RUN_DIR = join(ROOT_DIR, ".run");

const HOST = process.env.HOST || "127.0.0.1";
const parsedPort = Number.parseInt(process.env.PORT ?? "3000", 10);
const BASE_PORT =
  Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort < 65536
    ? parsedPort
    : 3000;

const MAX_TEXT_LENGTH = 5000;
const MAX_CHUNK_LENGTH = 180; // Google Translate TTS rejects queries longer than ~200 chars.
const MAX_BODY_BYTES = 64 * 1024;
const MAX_CACHE_ENTRIES = 40;
const MAX_CACHE_BYTES = 96 * 1024 * 1024;
const WORKER_COUNT = 3;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
};

const TTS_ENDPOINTS = [
  {
    name: "google-apis-gtx",
    buildUrl: (text) =>
      `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=bn&q=${encodeURIComponent(text)}`,
  },
  {
    name: "google-translate-tw-ob",
    buildUrl: (text) =>
      `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=bn&q=${encodeURIComponent(text)}`,
  },
];

const UPSTREAM_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "audio/mpeg,audio/*;q=0.9,*/*;q=0.5",
  "Accept-Language": "bn-BD,bn;q=0.9,en;q=0.7",
  Referer: "https://translate.google.com/",
};

/* -------------------------------------------------------------------------- */
/*                                  Caching                                   */
/* -------------------------------------------------------------------------- */

const audioCache = new Map();
let audioCacheBytes = 0;

function cacheGet(key) {
  return audioCache.get(key);
}

function cacheSet(key, value) {
  const existing = audioCache.get(key);
  if (existing) {
    audioCache.delete(key);
    audioCacheBytes -= existing.audio.byteLength;
  }

  audioCache.set(key, value);
  audioCacheBytes += value.audio.byteLength;

  while (
    audioCache.size > MAX_CACHE_ENTRIES ||
    audioCacheBytes > MAX_CACHE_BYTES
  ) {
    const oldestKey = audioCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = audioCache.get(oldestKey);
    audioCache.delete(oldestKey);
    audioCacheBytes -= oldest?.audio.byteLength ?? 0;
  }
}

/* -------------------------------------------------------------------------- */
/*                              Text preparation                              */
/* -------------------------------------------------------------------------- */

function normalizeText(input) {
  return input
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\u00A0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

const graphemeSegmenter = new Intl.Segmenter("bn", { granularity: "grapheme" });

function splitGraphemes(value) {
  return Array.from(graphemeSegmenter.segment(value), (part) => part.segment);
}

/**
 * Split Bangla text into chunks that fit the upstream TTS limit while keeping
 * sentence and word boundaries intact wherever possible.
 */
function chunkText(text, maxLength = MAX_CHUNK_LENGTH) {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return [];

  const sentences = [];
  let current = "";

  for (const char of flat) {
    current += char;
    if ("।॥?!.".includes(char)) {
      const sentence = current.trim();
      if (sentence) sentences.push(sentence);
      current = "";
    }
  }
  if (current.trim()) sentences.push(current.trim());

  const chunks = [];
  let buffer = "";

  const flush = () => {
    if (buffer) {
      chunks.push(buffer);
      buffer = "";
    }
  };

  const appendSentence = (sentence) => {
    if (!buffer) {
      buffer = sentence;
    } else if (buffer.length + 1 + sentence.length <= maxLength) {
      buffer += ` ${sentence}`;
    } else {
      flush();
      buffer = sentence;
    }
  };

  const appendLongSentence = (sentence) => {
    for (const rawWord of sentence.split(" ")) {
      const word = rawWord.trim();
      if (!word) continue;

      if (word.length <= maxLength) {
        if (!buffer) {
          buffer = word;
        } else if (buffer.length + 1 + word.length <= maxLength) {
          buffer += ` ${word}`;
        } else {
          flush();
          buffer = word;
        }
        continue;
      }

      // A single "word" longer than the limit (e.g. a long URL or no spaces):
      // split by grapheme clusters so Bangla conjuncts stay readable.
      flush();
      let piece = "";
      for (const grapheme of splitGraphemes(word)) {
        if (piece && piece.length + grapheme.length > maxLength) {
          chunks.push(piece);
          piece = "";
        }
        piece += grapheme;
      }
      buffer = piece;
    }
  };

  for (const sentence of sentences) {
    if (sentence.length <= maxLength) {
      appendSentence(sentence);
    } else {
      appendLongSentence(sentence);
    }
  }
  flush();

  return chunks.filter(Boolean);
}

/* -------------------------------------------------------------------------- */
/*                              Speech synthesis                              */
/* -------------------------------------------------------------------------- */

async function fetchChunk(chunk, index) {
  let lastError = null;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const endpoint = TTS_ENDPOINTS[attempt % TTS_ENDPOINTS.length];

    try {
      const response = await fetch(endpoint.buildUrl(chunk), {
        headers: UPSTREAM_HEADERS,
        signal: AbortSignal.timeout(20_000),
      });
      const contentType = (
        response.headers.get("content-type") || ""
      ).toLowerCase();

      if (!response.ok || !contentType.startsWith("audio/")) {
        const body = await response.text().catch(() => "");
        const error = new Error(
          `Upstream ${endpoint.name} returned ${response.status} (${contentType || "unknown content type"})`,
        );
        error.status = response.status;
        error.bodyPreview = body.slice(0, 160);
        throw error;
      }

      const audio = new Uint8Array(await response.arrayBuffer());
      if (audio.byteLength < 256) {
        throw new Error(`Upstream ${endpoint.name} returned an empty audio body`);
      }
      return audio;
    } catch (error) {
      lastError = error;
      const nonRetryable =
        error?.status === 400 ||
        error?.status === 404 ||
        error?.status === 413;

      if (nonRetryable || attempt === 3) break;

      const delay = 350 * 2 ** attempt + Math.floor(Math.random() * 150);
      await Bun.sleep(delay);
    }
  }

  const reason = lastError?.message || "unknown error";
  throw new Error(`Audio chunk ${index + 1} failed: ${reason}`);
}

async function synthesizeSpeech(text) {
  const chunks = chunkText(text);
  if (chunks.length === 0) {
    throw new Error("No speakable text was found.");
  }

  const parts = new Array(chunks.length);
  let cursor = 0;
  let failed = false;

  const worker = async () => {
    while (!failed) {
      const index = cursor;
      cursor += 1;
      if (index >= chunks.length) return;

      try {
        parts[index] = await fetchChunk(chunks[index], index);
      } catch (error) {
        failed = true;
        throw error;
      }

      // A tiny pause keeps parallel requests polite to the upstream service.
      if (cursor < chunks.length) await Bun.sleep(60);
    }
  };

  const workers = Array.from(
    { length: Math.min(WORKER_COUNT, chunks.length) },
    () => worker(),
  );
  await Promise.all(workers);

  const totalBytes = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const audio = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of parts) {
    audio.set(part, offset);
    offset += part.byteLength;
  }

  return { audio, chunks: chunks.length };
}

/* -------------------------------------------------------------------------- */
/*                              HTTP utilities                                */
/* -------------------------------------------------------------------------- */

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

function textResponse(body, status = 200, extraHeaders = {}) {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

async function readTtsText(request, url) {
  if (request.method === "GET") {
    return {
      rawText: url.searchParams.get("text"),
      method: "GET",
    };
  }

  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return { error: "অনুরোধটি অনেক বড়। ছোট করে আবার চেষ্টা করুন।", status: 413 };
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("application/json")) {
    return { error: "Content-Type অবশ্যই application/json হতে হবে।", status: 415 };
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return { error: "অনুরোধের JSON পড়া যায়নি।", status: 400 };
  }

  return {
    rawText: body?.text,
    method: "POST",
  };
}

async function handleTts(request, url) {
  const parsed = await readTtsText(request, url);
  if (parsed.error) {
    return jsonResponse({ error: parsed.error }, parsed.status);
  }

  if (typeof parsed.rawText !== "string") {
    return jsonResponse(
      { error: "টেক্সট পাওয়া যায়নি। অনুগ্রহ করে কিছু বাংলা লেখা দিন।" },
      400,
    );
  }

  const trimmed = parsed.rawText.trim();
  if (!trimmed) {
    return jsonResponse(
      { error: "অনুগ্রহ করে কিছু বাংলা লেখা টাইপ করুন।" },
      400,
    );
  }

  if (trimmed.length > MAX_TEXT_LENGTH) {
    return jsonResponse(
      {
        error: `একবারে সর্বোচ্চ ৫,০০০ অক্ষর পর্যন্ত ভয়েস তৈরি করা যায়।`,
      },
      400,
    );
  }

  const text = normalizeText(trimmed);
  if (!text) {
    return jsonResponse(
      { error: "লেখাটি খালি মনে হচ্ছে। অনুগ্রহ করে কিছু বাংলা লেখা দিন।" },
      400,
    );
  }

  const cacheKey = createHash("sha256").update(text).digest("hex");
  let cached = cacheGet(cacheKey);
  let synthesized = null;

  if (!cached) {
    const startedAt = performance.now();
    try {
      synthesized = await synthesizeSpeech(text);
    } catch (error) {
      console.error(`[tts] ${error.message}`);
      if (error?.cause) console.error("[tts] cause:", error.cause);
      return jsonResponse(
        {
          error:
            "ভয়েস তৈরি করা যায়নি। ইন্টারনেট সংযোগ যাচাই করুন এবং একটু পরে আবার চেষ্টা করুন।",
        },
        502,
      );
    }

    cached = {
      audio: synthesized.audio,
      chunks: synthesized.chunks,
    };
    cacheSet(cacheKey, cached);
    console.log(
      `[tts] generated ${synthesized.audio.byteLength} bytes in ${synthesized.chunks} chunk(s), ${Math.round(performance.now() - startedAt)} ms`,
    );
  }

  const headers = {
    "Content-Type": "audio/mpeg",
    "Content-Length": String(cached.audio.byteLength),
    "Cache-Control": "public, max-age=86400",
    "X-Content-Type-Options": "nosniff",
    "X-TTS-Chunks": String(cached.chunks),
    "X-TTS-Cache": synthesized ? "MISS" : "HIT",
    "Content-Disposition": 'inline; filename="bangla-voice.mp3"',
  };

  return new Response(cached.audio, { status: 200, headers });
}

const NOT_FOUND_HTML = `<!doctype html>
<html lang="bn">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>৪০৪ — পাতা খুঁজে পাওয়া যায়নি</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5efe3; color: #122b27; font-family: "Noto Sans Bengali", "Hind Siliguri", sans-serif; text-align: center; padding: 24px; }
    h1 { font-size: clamp(2.5rem, 8vw, 5rem); margin: 0 0 8px; color: #e4572e; }
    p { margin: 0 0 24px; color: #40544f; }
    a { display: inline-block; padding: 12px 22px; border-radius: 999px; background: #0e2f28; color: #fff8ea; text-decoration: none; font-weight: 600; }
  </style>
</head>
<body>
  <main>
    <h1>৪০৪</h1>
    <p>দুঃখিত, পাতাটি খুঁজে পাওয়া যায়নি।</p>
    <a href="/">হোমপেজে ফিরে যান</a>
  </main>
</body>
</html>`;

function notFoundResponse() {
  return new Response(NOT_FOUND_HTML, {
    status: 404,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function serveStatic(pathname, headOnly) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return textResponse("Bad Request", 400);
  }

  if (decoded === "/") decoded = "/index.html";
  if (decoded.includes("\0")) return textResponse("Bad Request", 400);

  const filePath = resolve(PUBLIC_DIR, `.${decoded}`);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + sep)) {
    return textResponse("Forbidden", 403);
  }

  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    return notFoundResponse();
  }

  const contentType = MIME_TYPES[extname(filePath).toLowerCase()];
  if (!contentType) return notFoundResponse();

  const headers = {
    "Content-Type": contentType,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY",
  };

  if (headOnly) {
    return new Response(null, { status: 200, headers });
  }

  return new Response(Bun.file(filePath), { status: 200, headers });
}

async function handleRequest(request) {
  const url = new URL(request.url);
  const { pathname } = url;

  if (pathname === "/api/health") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse(
        { error: "এই এন্ডপয়েন্টে শুধু GET অনুরোধ গ্রহণ করা হয়।" },
        405,
        { Allow: "GET, HEAD" },
      );
    }
    return jsonResponse({
      ok: true,
      app: APP_ID,
      name: "Bangla Text To Voice",
      uptimeSeconds: Math.round(process.uptime()),
      maxTextLength: MAX_TEXT_LENGTH,
    });
  }

  if (pathname === "/api/tts") {
    if (request.method === "GET" || request.method === "POST") {
      return handleTts(request, url);
    }
    return jsonResponse(
      { error: "এই এন্ডপয়েন্টে শুধু GET ও POST অনুরোধ গ্রহণ করা হয়।" },
      405,
      { Allow: "GET, POST" },
    );
  }

  if (pathname.startsWith("/api/")) {
    return jsonResponse({ error: "API এন্ডপয়েন্টটি খুঁজে পাওয়া যায়নি।" }, 404);
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return textResponse("Method Not Allowed", 405, { Allow: "GET, HEAD" });
  }

  return serveStatic(pathname, request.method === "HEAD");
}

/* -------------------------------------------------------------------------- */
/*                              Server bootstrap                              */
/* -------------------------------------------------------------------------- */

mkdirSync(RUN_DIR, { recursive: true });

let server = null;
let lastStartupError = null;
const highestPort = Math.min(65535, BASE_PORT + 20);

for (let port = BASE_PORT; port <= highestPort; port += 1) {
  try {
    server = Bun.serve({
      port,
      hostname: HOST,
      idleTimeout: 60,
      maxRequestBodySize: MAX_BODY_BYTES,
      fetch: handleRequest,
      error(error) {
        console.error("[server] unhandled request error:", error);
        return jsonResponse(
          { error: "সার্ভারে একটি অনাকাঙ্ক্ষিত সমস্যা হয়েছে। আবার চেষ্টা করুন।" },
          500,
        );
      },
    });
    break;
  } catch (error) {
    lastStartupError = error;
    if (error?.code === "EADDRINUSE") continue;
    throw error;
  }
}

if (!server) {
  console.error(
    `[bangla-voice] কোনো পোর্টে সার্ভার চালু করা যায়নি (${BASE_PORT}-${highestPort}): ${lastStartupError?.message ?? "unknown error"}`,
  );
  process.exit(1);
}

const serverUrl = `http://localhost:${server.port}`;

function writeRunFiles() {
  writeFileSync(join(RUN_DIR, "server.pid"), `${process.pid}\n`);
  writeFileSync(join(RUN_DIR, "server.url"), `${serverUrl}\n`);
  writeFileSync(
    join(RUN_DIR, "server.json"),
    `${JSON.stringify(
      {
        app: APP_ID,
        pid: process.pid,
        host: HOST,
        port: server.port,
        url: serverUrl,
        startedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );
}

function cleanupRunFiles() {
  try {
    const pidFile = join(RUN_DIR, "server.pid");
    if (!existsSync(pidFile)) return;
    const recordedPid = readFileSync(pidFile, "utf8").trim();
    if (recordedPid !== String(process.pid)) return;
    rmSync(join(RUN_DIR, "server.url"), { force: true });
    rmSync(join(RUN_DIR, "server.json"), { force: true });
    rmSync(pidFile, { force: true });
  } catch {
    // Cleanup failures should never keep the process alive.
  }
}

writeRunFiles();

console.log(`[bangla-voice] ${APP_ID} is running`);
console.log(`[bangla-voice] Local URL: ${serverUrl}`);
console.log(`[bangla-voice] Static files: ${PUBLIC_DIR}`);
console.log(`[bangla-voice] PID: ${process.pid}`);

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[bangla-voice] ${signal} received. Shutting down...`);
  cleanupRunFiles();
  try {
    server.stop(true);
  } catch {
    // Ignore errors while stopping.
  }
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
