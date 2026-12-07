import { Elysia } from "elysia";
import path from "node:path";
import fs from "node:fs";
import { cors } from "@elysiajs/cors";
import { staticPlugin } from "@elysiajs/static";
import { UAParser } from "ua-parser-js";
import { randomUUID } from "node:crypto";
import logger from "./logger/logger.js";

// Deteksi root proyek: jika file berjalan dari dalam folder `dist/`, naik 1 tingkat
const baseDir = import.meta.dir ?? process.cwd();
const PROJECT_ROOT =
  path.basename(baseDir) === "dist" ? path.resolve(baseDir, "..") : baseDir;

const PUBLIC_DIR = fs.existsSync(path.join(PROJECT_ROOT, "public"))
  ? path.join(PROJECT_ROOT, "public")
  : path.resolve(process.cwd(), "public");

const DATA_DIR = path.join(PROJECT_ROOT, "data");
const VIS_PATH = path.join(DATA_DIR, "visitors.json");
const PORT = Number(process.env.PORT) || 3333;
const HOST = process.env.HOST || "0.0.0.0";

const safeLog = {
  info: (msg, meta) => {
    try {
      logger.info(msg, meta);
    } catch {
      console.log(msg, meta ?? "");
    }
  },
  warn: (msg, meta) => {
    try {
      logger.warn(msg, meta);
    } catch {
      console.warn(msg, meta ?? "");
    }
  },
  error: (msg, meta) => {
    try {
      logger.error(msg, meta);
    } catch {
      console.error(msg, meta ?? "");
    }
  },
};

// Pastikan direktori dan file ada saat startup (aman untuk proot)
try {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(VIS_PATH)) {
    fs.writeFileSync(VIS_PATH, "{}", "utf-8");
  }
} catch (err) {
  safeLog.error(`[STARTUP FS ERROR] Gagal menyiapkan ${DATA_DIR}: ${err.message}`);
}

safeLog.info(`[FS DEBUG] PROJECT_ROOT: ${PROJECT_ROOT}`);
safeLog.info(`[FS DEBUG] PUBLIC_DIR: ${PUBLIC_DIR}`);
safeLog.info(`[FS DEBUG] Path visitors.json: ${VIS_PATH}`);

// --- UTILITY: Read/Write Visitors ---

const readVisitors = () => {
  try {
    if (!fs.existsSync(VIS_PATH)) return {};
    const content = fs.readFileSync(VIS_PATH, "utf-8");
    if (!content.trim()) return {};
    return JSON.parse(content);
  } catch (e) {
    safeLog.error(`[FATAL READ ERROR] Gagal membaca atau mem-parsing ${VIS_PATH}.`, e);
    return {};
  }
};

const formatVisitorsJSON = (data) => {
  const entries = Object.entries(data);

  if (entries.length === 0) {
    return "{}";
  }

  const formattedEntries = entries.map(([sessionId, visitorData]) => {
    const visitorJSON = JSON.stringify(visitorData, null, 4)
      .split("\n")
      .map((line) => "    " + line)
      .join("\n");

    return `  "${sessionId}": ${visitorJSON.trim()}`;
  });

  return "{\n" + formattedEntries.join(",\n\n") + "\n}";
};

const writeVisitors = async (data) => {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    safeLog.info(
      `[FS ACTION] Mencoba menulis ${Object.keys(data).length} sesi ke visitors.json (FORCE SYNC WRITE)...`
    );

    const jsonString = formatVisitorsJSON(data);
    fs.writeFileSync(VIS_PATH, jsonString, "utf-8");

    const confirmationRead = fs.readFileSync(VIS_PATH, "utf-8");
    const writtenLength = confirmationRead.length;

    safeLog.info(
      `[FS SUCCESS] visitors.json berhasil diupdate. (Panjang file SYNC terkonfirmasi: ${writtenLength} byte)`
    );

    if (writtenLength <= 2) {
      safeLog.error(
        `[CRITICAL DIAGNOSTIC] Panjang file hanya ${writtenLength} byte. Cek izin atau path.`
      );
    }
  } catch (e) {
    safeLog.error(`[FATAL SYNC WRITE ERROR] Gagal menulis ke ${VIS_PATH}: ${e.message}`);
  }
};

// --- SIMPLE RATE LIMITER ---
const rateLimitStore = new Map();
const RATE_LIMIT_WINDOW = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX = 100;

function checkRateLimit(ip) {
  const now = Date.now();
  const record = rateLimitStore.get(ip);

  if (!record || now > record.resetTime) {
    rateLimitStore.set(ip, { count: 1, resetTime: now + RATE_LIMIT_WINDOW });
    return { allowed: true, remaining: RATE_LIMIT_MAX - 1 };
  }

  if (record.count >= RATE_LIMIT_MAX) {
    return { allowed: false, remaining: 0, resetTime: record.resetTime };
  }

  record.count++;
  return { allowed: true, remaining: RATE_LIMIT_MAX - record.count };
}

// --- INITIALIZE ELYSIA APP ---
const app = new Elysia()
  .derive(({ request }) => {
    const forwarded = request.headers.get("x-forwarded-for");
    const ip = forwarded
      ? forwarded.split(",")[0].trim()
      : request.headers.get("x-real-ip") || "127.0.0.1";
    return { ip };
  })

  .derive(({ request, cookie }) => {
    let sessionId = null;
    const url = new URL(request.url);

    sessionId = url.searchParams.get("sessionId");

    if (!sessionId) {
      const authHeader = request.headers.get("Authorization");
      if (authHeader && authHeader.startsWith("Bearer ")) {
        sessionId = authHeader.substring(7).trim();
      }
    }

    if (!sessionId) {
      sessionId = cookie.sessionId?.value;
    }

    return { extractedSessionId: sessionId };
  })

  .use(
    cors({
      origin: true,
      credentials: true,
    })
  )

  .onBeforeHandle(({ ip, set }) => {
    const result = checkRateLimit(ip);

    set.headers["X-RateLimit-Limit"] = RATE_LIMIT_MAX.toString();
    set.headers["X-RateLimit-Remaining"] = result.remaining.toString();

    if (!result.allowed) {
      set.status = 429;
      const retryAfter = Math.ceil((result.resetTime - Date.now()) / 1000);
      set.headers["Retry-After"] = retryAfter.toString();
      return { error: "Too many requests" };
    }
  })

  .onRequest(({ request }) => {
    safeLog.info(`[${request.method}] ${new URL(request.url).pathname}`);
  })

  .onBeforeHandle(({ request, set }) => {
    const url = new URL(request.url);
    if (url.pathname.endsWith(".js") || url.pathname.endsWith(".html")) {
      set.headers["Cache-Control"] = "no-store";
    }
  })

  .use(
    staticPlugin({
      assets: PUBLIC_DIR,
      prefix: "/",
    })
  )

  .post("/api/visit", async ({ body, cookie, set, ip, request, extractedSessionId }) => {
    const name = body?.name;

    if (!name) {
      set.status = 400;
      return { error: "name required" };
    }

    let sessionId = extractedSessionId;
    const visitors = readVisitors();
    const isExistingSession = !!visitors[sessionId];

    if (!sessionId || !isExistingSession) {
      sessionId = randomUUID();
    }

    const ua = request.headers.get("user-agent") || "";
    const now = new Date().toISOString();

    const parser = new UAParser(ua);
    const browser = parser.getBrowser().name || "Unknown";
    const os = parser.getOS().name || "Unknown";
    const device = parser.getDevice().type || "desktop";

    let location = "Unknown",
      coords = "",
      maps = "";
    try {
      const geo = await fetch(`https://ipwho.is/${ip}`, {
        signal: AbortSignal.timeout(3000),
      }).then((r) => r.json());

      if (geo && geo.success) {
        location = `${geo.city}, ${geo.region}, ${geo.country}`;
        coords = `${geo.latitude},${geo.longitude}`;
        maps = `https://www.google.com/maps?q=${coords}`;
      }
    } catch {
      safeLog.warn("ipwho.is failed", { ip });
    }

    const visitorData = {
      ip,
      name,
      timestamp: now,
      seenIntro: visitors[sessionId]?.seenIntro ?? true,
      location,
      coords,
      maps,
      browser,
      os,
      device,
    };

    visitors[sessionId] = visitorData;
    await writeVisitors(visitors);

    if (isExistingSession) {
      safeLog.info(`[REVISIT - Session] ${sessionId} -> "${name}"`);
    } else {
      safeLog.info(`[VISIT - Session] ${sessionId} -> "${name}"`);
    }

    if (cookie.sessionId) cookie.sessionId.maxAge = -1;
    if (cookie.name) cookie.name.maxAge = -1;
    if (cookie.seenIntro) cookie.seenIntro.maxAge = -1;

    return { ok: true, sessionId };
  })

  .get("/api/whoami", ({ extractedSessionId, cookie, request }) => {
    const url = new URL(request.url);
    safeLog.info(
      `[WHOAMI CHECK] Received sessionId: ${
        extractedSessionId ? extractedSessionId : "NO - Session will reset"
      }. Source: ${url.searchParams.has("sessionId") ? "QUERY_PARAM" : "OTHER"}`
    );

    if (!extractedSessionId) {
      return { name: null, seenIntro: false };
    }

    const visitors = readVisitors();
    const user = visitors[extractedSessionId];

    if (!user) {
      if (cookie.sessionId?.value === extractedSessionId) {
        cookie.sessionId = { maxAge: -1 };
        safeLog.warn(
          `[STALE COOKIE] Session ID ${extractedSessionId} tidak ditemukan di server. Cookie dihapus.`
        );
      }
      return { name: null, seenIntro: false };
    }

    return {
      name: user.name,
      seenIntro: user.seenIntro,
      location: user.location,
    };
  })

  .post("/api/introDone", async ({ extractedSessionId }) => {
    const sessionId = extractedSessionId;

    if (!sessionId) {
      return { ok: false, error: "No session ID found" };
    }

    const visitors = readVisitors();
    const v = visitors[sessionId];

    if (v) {
      v.seenIntro = true;
      await writeVisitors(visitors);
      safeLog.info(`[INTRO DONE] Session ${sessionId}`);
    }

    return { ok: true };
  })

  .post("/", () => {
    return { message: "POST request berhasil" };
  })

  .listen({ hostname: HOST, port: PORT });

console.log(`Server berjalan pada http://${HOST}:${PORT}`);