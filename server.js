import { Elysia } from "elysia";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";
import { cors } from "@elysiajs/cors";
import { staticPlugin } from "@elysiajs/static";
import { UAParser } from "ua-parser-js";
import { randomUUID } from "crypto";
import logger from "./logger/logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3333);

const PUBLIC_DATA_DIR = path.join(__dirname, "public", "data");

// Konfigurasi Kurir CRUD sebagai sumber data utama (SQLite)
const COURIER_URL = process.env.COURIER_URL || "http://127.0.0.1:4100";
const COURIER_KEY = process.env.COURIER_KEY || "ganti_kunci_kurir_lokal";

const ALLOWED_DIALOG_FILES = {
  dialog: "dialog.json",
  tentang: "dialog_tentang.json",
  proyek: "dialog_proyek.json",
  afk: "afk.json",
  afkspecial: "afkspecial.json",
  quotes: "quotes.json",
  projects: "projects.json",
};

// --- UTILITY: Komunikasi ke Kurir CRUD ---
async function callCourier(endpoint, method = "GET", body = null) {
  try {
    const res = await fetch(`${COURIER_URL}${endpoint}`, {
      method,
      headers: {
        "x-courier-key": COURIER_KEY,
        ...(body !== null ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });

    if (!res.ok) {
      logger.warn(`[COURIER HTTP ${res.status}] ${method} ${endpoint}`);
      return null;
    }

    return await res.json();
  } catch (err) {
    logger.warn(`[COURIER UNREACHABLE] ${method} ${endpoint}: ${err.message}`);
    return null;
  }
}

async function getVisitorsFromCourier() {
  const res = await callCourier("/crud/repp/visitors", "GET");
  if (res?.ok && res.data && typeof res.data === "object") {
    return res.data;
  }
  return {};
}

async function upsertVisitorToCourier(sessionId, payload) {
  return await callCourier("/crud/repp/visitors", "POST", {
    sessionId,
    ...payload,
  });
}

async function updateVisitorToCourier(sessionId, payload) {
  return await callCourier("/crud/repp/visitors", "PUT", {
    sessionId,
    ...payload,
  });
}

function readLocalDialogFallback(filename) {
  const localPath = path.join(PUBLIC_DATA_DIR, filename);
  if (!fs.existsSync(localPath)) return null;
  const raw = fs.readFileSync(localPath, "utf-8");
  return raw.trim() ? JSON.parse(raw) : null;
}

// --- SIMPLE RATE LIMITER ---
const rateLimitStore = new Map();
const RATE_LIMIT_WINDOW = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX = 100;

function checkRateLimit(ip) {
  const now = Date.now();
  const record = rateLimitStore.get(ip);

  if (!record) {
    rateLimitStore.set(ip, { count: 1, resetTime: now + RATE_LIMIT_WINDOW });
    return { allowed: true, remaining: RATE_LIMIT_MAX - 1 };
  }

  if (now > record.resetTime) {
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
  // Decorator to get real IP
  .derive(({ request }) => {
    const forwarded = request.headers.get("x-forwarded-for");
    const ip = forwarded
      ? forwarded.split(",")[0].trim()
      : request.headers.get("x-real-ip") || "127.0.0.1";
    return { ip };
  })

  // Fungsi derive untuk mengambil Session ID dari Query Parameter, Header, atau Cookie
  .derive(({ request, cookie }) => {
    let sessionId = null;
    const url = new URL(request.url);

    // 1. Prioritas Utama: Query Parameter
    sessionId = url.searchParams.get("sessionId");

    // 2. Fallback: Authorization Header
    if (!sessionId) {
      const authHeader = request.headers.get("Authorization");
      if (authHeader && authHeader.startsWith("Bearer ")) {
        sessionId = authHeader.substring(7).trim();
      }
    }

    // 3. Fallback Terakhir: Cookie lama (Hanya untuk backward compatibility)
    if (!sessionId) {
      sessionId = cookie.sessionId?.value;
    }

    return { extractedSessionId: sessionId };
  })

  // CORS
  .use(
    cors({
      origin: true,
      credentials: true,
    })
  )

  // Rate Limiter Hook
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

  // Request Logger
  .onRequest(({ request }) => {
    logger.info(`[${request.method}] ${new URL(request.url).pathname}`);
  })

  // Cache Control for JS and HTML
  .onBeforeHandle(({ request, set }) => {
    const url = new URL(request.url);
    if (url.pathname.endsWith(".js") || url.pathname.endsWith(".html")) {
      set.headers["Cache-Control"] = "no-store";
    }
  })

  // Static Files
  .use(
    staticPlugin({
      assets: path.join(__dirname, "public"),
      prefix: "/",
    })
  )

  // GET /api/dialogs?type=dialog|tentang|proyek|afk|afkspecial|quotes|projects
  .get("/api/dialogs", async ({ query, set }) => {
    const typeKey = String(query?.type || "dialog").toLowerCase();
    const filename = ALLOWED_DIALOG_FILES[typeKey];

    if (!filename) {
      set.status = 400;
      return { ok: false, error: "Tipe dialog tidak dikenal" };
    }

    const courierRes = await callCourier(
      `/crud/repp/dialogs?file=${encodeURIComponent(filename)}`
    );
    if (courierRes?.ok && courierRes.data !== undefined && courierRes.data !== null) {
      return courierRes.data;
    }

    const fallbackData = readLocalDialogFallback(filename);
    if (fallbackData !== null) {
      return fallbackData;
    }

    set.status = 404;
    return { ok: false, error: `Data ${filename} tidak ditemukan` };
  })

  // POST /api/visit
  .post("/api/visit", async ({ body, cookie, set, ip, request, extractedSessionId }) => {
    const name = body?.name;

    if (!name) {
      set.status = 400;
      return { error: "name required" };
    }

    const visitors = await getVisitorsFromCourier();
    let sessionId = extractedSessionId;
    const isExistingSession = Boolean(sessionId && visitors[sessionId]);

    if (!isExistingSession) {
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
      const geo = await fetch(`https://ipwho.is/${ip}`).then((r) => r.json());
      if (geo && geo.success) {
        location = `${geo.city}, ${geo.region}, ${geo.country}`;
        coords = `${geo.latitude},${geo.longitude}`;
        maps = `https://www.google.com/maps?q=${coords}`;
      }
    } catch (_err) {
      logger.warn("ipwho.is failed", { ip });
    }

    const visitorData = {
      ip,
      name: String(name).trim(),
      timestamp: isExistingSession ? visitors[sessionId].timestamp : now,
      seenIntro: isExistingSession ? Boolean(visitors[sessionId].seenIntro) : true,
      location,
      coords,
      maps,
      browser,
      os,
      device,
    };

    const savedRes = await upsertVisitorToCourier(sessionId, visitorData);
    if (!savedRes?.ok) {
      set.status = 502;
      return { ok: false, error: "Gagal menyimpan data pengunjung ke database via kurir" };
    }

    if (isExistingSession) {
      logger.info(`[REVISIT - Session] ${sessionId} -> "${visitorData.name}"`);
    } else {
      logger.info(`[VISIT - Session] ${sessionId} -> "${visitorData.name}"`);
    }

    // Hapus Cookie lama (Hanya untuk cleanup)
    if (cookie.sessionId) cookie.sessionId.maxAge = -1;
    if (cookie.name) cookie.name.maxAge = -1;
    if (cookie.seenIntro) cookie.seenIntro.maxAge = -1;

    return { ok: true, sessionId };
  })

  // GET /api/whoami
  .get("/api/whoami", async ({ extractedSessionId, cookie, request }) => {
    const url = new URL(request.url);
    logger.info(
      `[WHOAMI CHECK] Received sessionId: ${
        extractedSessionId ? extractedSessionId : "NO - Session will reset"
      }. Source: ${url.searchParams.has("sessionId") ? "QUERY_PARAM" : "OTHER"}`
    );

    if (!extractedSessionId) {
      return { name: null, seenIntro: false };
    }

    const visitors = await getVisitorsFromCourier();
    const user = visitors[extractedSessionId];

    if (!user) {
      if (cookie.sessionId?.value === extractedSessionId) {
        cookie.sessionId = { maxAge: -1 };
        logger.warn(
          `[STALE COOKIE] Session ID ${extractedSessionId} tidak ditemukan di database. Cookie dihapus.`
        );
      }
      return { name: null, seenIntro: false };
    }

    return {
      name: user.name,
      seenIntro: Boolean(user.seenIntro),
      location: user.location,
    };
  })

  // POST /api/introDone
  .post("/api/introDone", async ({ extractedSessionId }) => {
    const sessionId = extractedSessionId;

    if (!sessionId) {
      return { ok: false, error: "No session ID found" };
    }

    const visitors = await getVisitorsFromCourier();
    const v = visitors[sessionId];

    if (v) {
      await updateVisitorToCourier(sessionId, {
        name: v.name,
        seenIntro: true,
        location: v.location,
      });
      logger.info(`[INTRO DONE] Session ${sessionId}`);
    }

    return { ok: true };
  })

  // POST /
  .post("/", () => {
    return { message: "POST request berhasil" };
  })

  // Start Server
  .listen(PORT);

console.log(`Server berjalan pada http://localhost:${PORT}`);