// BiteLens – Node server.
// Serves the static site from /public, handles Email + Gmail OTP auth,
// and proxies food analysis to Gemini Vision AI so the API key never reaches the browser.
const http = require("http");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const nodemailer = require("nodemailer");

// --- Load .env (no dotenv dependency) ---
const envPath = path.join(__dirname, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
}

const PORT = Number(process.env.PORT) || 3000;
const isProdEnv = Boolean(process.env.RENDER || process.env.NODE_ENV === "production");
const DATA_DIR = path.join(__dirname, "data");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const METRICS_FILE = path.join(DATA_DIR, "metrics.json");
const SECRET_FILE = path.join(DATA_DIR, "secret.key");
const ADMIN_DASHBOARD_KEY = (process.env.ADMIN_DASHBOARD_KEY || "").trim();

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

function getSessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return process.env.SESSION_SECRET;
  }
  if (fs.existsSync(SECRET_FILE)) {
    return fs.readFileSync(SECRET_FILE, "utf8").trim();
  }
  const generated = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(SECRET_FILE, generated, { mode: 0o600 });
  return generated;
}
const SESSION_SECRET = getSessionSecret();

const GMAIL_USER = (process.env.GMAIL_USER || "").trim();
const GMAIL_APP_PASSWORD = (process.env.GMAIL_APP_PASSWORD || "").replace(/\s+/g, "").trim();
const GMAIL_WEBHOOK_URL = (process.env.GMAIL_WEBHOOK_URL || "").trim();
const GMAIL_WEBHOOK_SECRET = (process.env.GMAIL_WEBHOOK_SECRET || "").trim();
const BREVO_API_KEY = (process.env.BREVO_API_KEY || "").trim();
const RESEND_API_KEY = (process.env.RESEND_API_KEY || "").trim();

function isValidWebhookUrl(rawUrl) {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") return true;
    if (!isProdEnv && parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

const WEBHOOK_URL_VALID = isValidWebhookUrl(GMAIL_WEBHOOK_URL);
const WEBHOOK_SECRET_VALID = GMAIL_WEBHOOK_SECRET.length >= 16;
const WEBHOOK_CONFIGURED = Boolean(WEBHOOK_URL_VALID && WEBHOOK_SECRET_VALID);
const SMTP_CONFIGURED = Boolean(GMAIL_USER && GMAIL_APP_PASSWORD && !GMAIL_USER.includes("your_gmail"));
const GMAIL_CONFIGURED = Boolean(WEBHOOK_CONFIGURED || BREVO_API_KEY || RESEND_API_KEY || SMTP_CONFIGURED);

const mailTransporter = SMTP_CONFIGURED
  ? nodemailer.createTransport({
      service: "gmail",
      auth: { user: GMAIL_USER, pass: GMAIL_APP_PASSWORD },
      connectionTimeout: 9000,
      greetingTimeout: 9000,
      socketTimeout: 10000,
    })
  : null;

const GEMINI_API_KEY = (
  process.env.GEMINI_API_KEY ||
  (process.env.OPENROUTER_API_KEY && (process.env.OPENROUTER_API_KEY.startsWith("AQ.") || process.env.OPENROUTER_API_KEY.startsWith("AIza"))
    ? process.env.OPENROUTER_API_KEY
    : "")
).trim();

const GEMINI_MODELS = (process.env.GEMINI_MODELS || "gemini-3-flash-preview,gemini-3.1-flash-lite-preview,gemini-3.1-flash-lite,gemini-3.5-flash-lite")
  .split(",").map((s) => s.trim()).filter(Boolean);
const OPENROUTER_API_KEY = (
  process.env.OPENROUTER_API_KEY &&
  !process.env.OPENROUTER_API_KEY.startsWith("AQ.") &&
  !process.env.OPENROUTER_API_KEY.startsWith("AIza")
    ? process.env.OPENROUTER_API_KEY
    : ""
).trim();
const OPENROUTER_MODELS = (process.env.OPENROUTER_MODELS || "google/gemini-2.5-flash,openai/gpt-4o-mini")
  .split(",").map((s) => s.trim()).filter(Boolean);
const PUBLIC_DIR = path.join(__dirname, "public");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".webmanifest": "application/manifest+json",
};

const PROMPT_BASE = `You are an elite clinical dietitian and computer vision food analyst.
Inspect the food image using expert culinary perception:
1. Detect all visible ingredients, garnishes, seeds, nuts, and toppings.
2. Account for hidden calories: accurately estimate absorbed cooking oils, cheese, butter, dressings, sauces, and dough thickness.
3. Assess 3D plate depth, bowl curvature, and container dimensions to calculate realistic portion weight in grams. DO NOT underestimate calorie-dense meals.
4. Calculate precise USDA-standard calories, macros, and key micronutrients.`;

const PROMPT_FREE = `${PROMPT_BASE}
Respond ONLY with valid minified JSON (no markdown, no code fences) in this exact shape:
{"isFood":true,"foodName":"Concise Dish Name","description":"One concise summary sentence","servingSize":"e.g. 1 plate (~380g)","confidence":95,
"calories":number,
"macros":{"protein":grams,"carbs":grams,"fat":grams,"fiber":grams,"sugar":grams},
"micros":[{"name":"Sodium","amount":number,"unit":"mg"},{"name":"Potassium","amount":number,"unit":"mg"},{"name":"Calcium","amount":number,"unit":"mg"},{"name":"Iron","amount":number,"unit":"mg"},{"name":"Vitamin C","amount":number,"unit":"mg"},{"name":"Vitamin A","amount":number,"unit":"µg"},{"name":"Cholesterol","amount":number,"unit":"mg"}],
"items":[{"name":"string","calories":number}],
"healthScore":1-10,
"pros":["Concise health advantage 1","Concise health advantage 2"],
"cons":["Concise nutritional watchout 1","Concise nutritional watchout 2"],
"tips":["Concise practical dietitian tip 1","Concise practical dietitian tip 2"]}
If the image contains no food, respond with {"isFood":false,"message":"short explanation"}.`;

const PROMPT_PRO = `${PROMPT_BASE}
5. PRO FEATURE — Estimate the most likely cooking oil or fat used from visual cues (e.g. extra-virgin olive oil sheen, butter or ghee glaze, deep-fried vegetable/seed oil absorption, creamy dressing, or minimal added oil) and estimate calories specifically from added oil/fat.
Respond ONLY with valid minified JSON (no markdown, no code fences) in this exact shape:
{"isFood":true,"foodName":"Concise Dish Name","description":"One concise summary sentence","servingSize":"e.g. 1 plate (~380g)","confidence":95,
"calories":number,
"macros":{"protein":grams,"carbs":grams,"fat":grams,"fiber":grams,"sugar":grams},
"oilAnalysis":{"likelyType":"Concise cooking oil or fat name","estimatedCaloriesFromOil":number,"confidenceNote":"Short visual clue explanation"},
"micros":[{"name":"Sodium","amount":number,"unit":"mg"},{"name":"Potassium","amount":number,"unit":"mg"},{"name":"Calcium","amount":number,"unit":"mg"},{"name":"Iron","amount":number,"unit":"mg"},{"name":"Vitamin C","amount":number,"unit":"mg"},{"name":"Vitamin A","amount":number,"unit":"µg"},{"name":"Cholesterol","amount":number,"unit":"mg"}],
"items":[{"name":"string","calories":number}],
"healthScore":1-10,
"pros":["Concise health advantage 1","Concise health advantage 2"],
"cons":["Concise nutritional watchout 1","Concise nutritional watchout 2"],
"tips":["Concise practical dietitian tip 1","Concise practical dietitian tip 2"]}
If the image contains no food, respond with {"isFood":false,"message":"short explanation"}.`;

function getSecurityHeaders() {
  return {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    ...(isProdEnv ? { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" } : {}),
  };
}

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, ...getSecurityHeaders() });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req, limit = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { reject(new Error("Image too large (max ~10MB)")); req.destroy(); }
      else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function extractJson(text) {
  if (!text) throw new Error("Empty AI response");
  const cleaned = text.replace(/```json|```/gi, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("AI did not return JSON");
  return JSON.parse(cleaned.slice(start, end + 1));
}

async function analyze(imageDataUrl, isPro = false) {
  let lastErr;
  const activePrompt = isPro ? PROMPT_PRO : PROMPT_FREE;
  const match = imageDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  const mimeType = match ? match[1] : "image/jpeg";
  const base64Data = match ? match[2] : imageDataUrl.replace(/^data:image\/[a-zA-Z]+;base64,/, "");

  // 1. Primary: Direct Google Gemini API with model fallback
  if (GEMINI_API_KEY) {
    for (const model of GEMINI_MODELS) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const payload = {
            contents: [{
              parts: [
                { text: activePrompt },
                { inlineData: { mimeType, data: base64Data } }
              ]
            }],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 1500,
              thinkingConfig: { thinkingBudget: 0 }
            }
          };

          console.log(`[BiteLens] Analyzing food image with model: ${model} (attempt ${attempt})`);
          const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": GEMINI_API_KEY,
            },
            signal: AbortSignal.timeout(11000),
            body: JSON.stringify(payload)
          });
          const data = await r.json().catch(() => ({}));
          if (!r.ok) {
            const errMsg = data?.error?.message || `Gemini error ${r.status}`;
            if (r.status === 429) {
              console.warn(`[BiteLens] ${model} 429 quota exhausted, skipping immediately...`);
              break; // skip to next model immediately
            }
            if (r.status === 503 && attempt === 1) {
              console.warn(`[BiteLens] ${model} 503 high demand spike, backing off 500ms...`);
              await new Promise((resolve) => setTimeout(resolve, 500));
              continue; // retry this model once
            }
            throw new Error(errMsg);
          }
          const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
          const result = extractJson(text);
          result.model = `Google Gemini (${model})`;
          console.log(`[BiteLens] Successfully analyzed with ${model}`);
          return result;
        } catch (e) {
          console.warn(`[BiteLens] Gemini model ${model} attempt ${attempt} failed: ${sanitizeLogText(e && e.message)}`);
          lastErr = e;
          if (attempt === 1 && e.message && e.message.includes("503")) {
            await new Promise((resolve) => setTimeout(resolve, 500));
            continue;
          }
          break; // move to next model
        }
      }
    }
  }

  // 2. Secondary fallback: OpenRouter if configured
  if (OPENROUTER_API_KEY) {
    for (const model of OPENROUTER_MODELS) {
      try {
        const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${OPENROUTER_API_KEY}`,
            "Content-Type": "application/json",
            "HTTP-Referer": `http://localhost:${PORT}`,
            "X-Title": "BiteLens",
          },
          signal: AbortSignal.timeout(45000),
          body: JSON.stringify({
            model,
            temperature: 0.2,
            max_tokens: 1500,
              messages: [{
              role: "user",
              content: [
                { type: "text", text: activePrompt },
                { type: "image_url", image_url: { url: imageDataUrl } },
              ],
            }],
          }),
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data?.error?.message || `OpenRouter error ${r.status}`);
        const result = extractJson(data?.choices?.[0]?.message?.content);
        result.model = model;
        return result;
      } catch (e) {
        console.warn(`[BiteLens] model ${model} failed: ${sanitizeLogText(e && e.message)}`);
        lastErr = e;
      }
    }
  }

  throw lastErr || new Error("All vision models failed");
}

// --- User store, Email OTP & Signed Cookie Sessions ---
const FREE_TRIAL_DAYS = 7;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_COOLDOWN_MS = 30 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_WINDOW_MS = 15 * 60 * 1000;
const OTP_IP_MAX_REQUESTS = 8;
const OTP_EMAIL_MAX_REQUESTS = 5;
const VERIFY_IP_MAX_ATTEMPTS = 20;
const GOOGLE_RESUME_IP_MAX_ATTEMPTS = 60;
const OTP_GLOBAL_HOURLY_MAX = Number(process.env.OTP_GLOBAL_HOURLY_MAX) || 120;
const SCAN_GLOBAL_DAILY_MAX = Number(process.env.SCAN_GLOBAL_DAILY_MAX) || 500;
const BOT_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const BOT_JAIL_MS = 15 * 60 * 1000;
const SESSION_MAX_AGE_SEC = 400 * 24 * 60 * 60; // Max persistent browser cookie age (~400d), refreshed on activity
const TOKEN_TTL_MS = 10 * 365 * 24 * 60 * 60 * 1000; // Effectively forever until explicit logout
const otpStore = new Map();
const otpIpHits = new Map();
const otpEmailHits = new Map();
const verifyIpHits = new Map();
const googleResumeIpHits = new Map();
const userScanHits = new Map();
const globalOtpHits = [];
const globalScanHits = [];
const botTokenIpHits = new Map();
const botJail = new Map();
const adminLoginHits = new Map();
const adminLoginFailures = new Map(); // ip -> { count, lockedUntil, lastFailedAt }
const ADMIN_LOGIN_MAX_FAILURES = 5;
const ADMIN_LOGIN_LOCKOUT_MS = 15 * 60 * 1000;
// Strict CSP for the owner admin page only: scripts/connect/images stay
// same-origin, Google Fonts is allowed for Urbanist, and the admin page's
// own <style> block is the only reason style-src keeps 'unsafe-inline'.
const ADMIN_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "style-src 'self' https://fonts.googleapis.com 'unsafe-inline'",
  "font-src 'self' https://fonts.gstatic.com",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join("; ");

function writeJsonAtomic(filePath, data) {
  const tmpFile = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmpFile, filePath);
}

// --- Storage layer: PostgreSQL when DATABASE_URL is set, JSON files otherwise ---
// The rest of the server uses synchronous readUsers/writeUsers/readMetrics/
// writeMetrics. In PostgreSQL mode those operate on an in-memory cache that is
// loaded before the server starts listening, with every write queued through
// to the database (serialized, retried once). JSON files are still written as
// a local backup. Without DATABASE_URL behaviour is exactly as before.
const DATABASE_URL = (process.env.DATABASE_URL || "").trim();
let storageMode = "json"; // "json" | "postgresql"
let pgPool = null;
let usersCache = null;
let metricsCache = null;
let pgWriteQueue = Promise.resolve();

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function readUsersFromDisk() {
  try {
    if (!fs.existsSync(USERS_FILE)) return {};
    return JSON.parse(fs.readFileSync(USERS_FILE, "utf8")) || {};
  } catch {
    return {};
  }
}

function readUsers() {
  if (storageMode === "postgresql" && usersCache) return cloneJson(usersCache);
  return readUsersFromDisk();
}

function enqueuePgWrite(label, task) {
  pgWriteQueue = pgWriteQueue.then(async () => {
    try {
      await task();
    } catch (firstError) {
      try {
        await new Promise((resolve) => setTimeout(resolve, 500));
        await task();
      } catch (secondError) {
        // Never crash a request on a DB write failure; the in-memory cache and
        // JSON backup still hold the data. Never log the connection string.
        console.error(`[BiteLens DB] ${label} write failed: ${sanitizeLogText(secondError && secondError.message)}`);
      }
    }
  });
  return pgWriteQueue;
}

async function syncUsersToPg(usersSnapshot) {
  const client = await pgPool.connect();
  try {
    await client.query("BEGIN");
    const emails = Object.keys(usersSnapshot);
    for (const email of emails) {
      await client.query(
        "INSERT INTO bitelens_users (email, data, updated_at) VALUES ($1, $2::jsonb, now()) " +
          "ON CONFLICT (email) DO UPDATE SET data = EXCLUDED.data, updated_at = now()",
        [email, JSON.stringify(usersSnapshot[email])]
      );
    }
    if (emails.length) {
      await client.query("DELETE FROM bitelens_users WHERE email <> ALL($1::text[])", [emails]);
    } else {
      await client.query("DELETE FROM bitelens_users");
    }
    await client.query("COMMIT");
  } catch (e) {
    try { await client.query("ROLLBACK"); } catch {}
    throw e;
  } finally {
    client.release();
  }
}

async function syncMetricsToPg(metricsSnapshot) {
  await pgPool.query(
    "INSERT INTO bitelens_metrics (id, data, updated_at) VALUES (1, $1::jsonb, now()) " +
      "ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()",
    [JSON.stringify(metricsSnapshot)]
  );
}

function writeUsers(users) {
  if (storageMode === "postgresql") {
    usersCache = cloneJson(users);
    try { writeJsonAtomic(USERS_FILE, users); } catch {}
    const snapshot = cloneJson(users);
    enqueuePgWrite("users", () => syncUsersToPg(snapshot));
    return;
  }
  writeJsonAtomic(USERS_FILE, users);
}

function pgSslConfig(connectionString) {
  let host = "";
  let sslmode = "";
  try {
    const parsed = new URL(connectionString);
    host = parsed.hostname.toLowerCase();
    sslmode = (parsed.searchParams.get("sslmode") || "").toLowerCase();
  } catch {}
  const envSslMode = (process.env.PGSSLMODE || "").trim().toLowerCase();
  const hosted = /(^|\.)supabase\.co$/.test(host) || /(^|\.)neon\.tech$/.test(host) || /(^|\.)render\.com$/.test(host);
  if (sslmode === "disable" || envSslMode === "disable") return false;
  if (sslmode || envSslMode === "require" || hosted) {
    // Hosted Postgres poolers (Supabase/Neon/Render) present certificates that
    // Node cannot verify against its default CA bundle, so verification is
    // relaxed while the connection stays encrypted.
    return { rejectUnauthorized: false };
  }
  return false;
}

async function initStorage() {
  if (!DATABASE_URL) {
    console.log("[BiteLens DB] DATABASE_URL not set — using local JSON storage (data/users.json, data/metrics.json).");
    return;
  }
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const { Pool } = require("pg");
      pgPool = new Pool({
        connectionString: DATABASE_URL,
        ssl: pgSslConfig(DATABASE_URL),
        max: 5,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000,
      });
      pgPool.on("error", (e) => {
        console.error(`[BiteLens DB] Pool error: ${sanitizeLogText(e && e.message)}`);
      });
      await pgPool.query(
        "CREATE TABLE IF NOT EXISTS bitelens_users (" +
          "email TEXT PRIMARY KEY, data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())"
      );
      await pgPool.query(
        "CREATE TABLE IF NOT EXISTS bitelens_metrics (" +
          "id INT PRIMARY KEY CHECK (id = 1), data JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())"
      );
      const userRows = await pgPool.query("SELECT email, data FROM bitelens_users");
      const metricsRows = await pgPool.query("SELECT data FROM bitelens_metrics WHERE id = 1");

      usersCache = {};
      for (const row of userRows.rows) {
        if (row && row.email && row.data) usersCache[row.email] = row.data;
      }
      metricsCache = metricsRows.rows.length ? normalizeMetrics(metricsRows.rows[0].data) : null;

      // First DB start: migrate any existing local JSON data into PostgreSQL.
      if (!userRows.rows.length) {
        const diskUsers = readUsersFromDisk();
        if (Object.keys(diskUsers).length) {
          usersCache = diskUsers;
          await syncUsersToPg(cloneJson(diskUsers));
          console.log(`[BiteLens DB] Migrated ${Object.keys(diskUsers).length} user(s) from data/users.json to PostgreSQL.`);
        }
      }
      if (!metricsCache) {
        metricsCache = readMetricsFromDisk();
        if (fs.existsSync(METRICS_FILE)) {
          await syncMetricsToPg(cloneJson(metricsCache));
          console.log("[BiteLens DB] Migrated metrics from data/metrics.json to PostgreSQL.");
        }
      }
      storageMode = "postgresql";
      console.log("[BiteLens DB] PostgreSQL storage active — users/metrics persist across restarts.");
      return;
    } catch (e) {
      lastError = e;
      if (pgPool) {
        try { await pgPool.end(); } catch {}
        pgPool = null;
      }
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }
  // Tradeoff: keep the site up on JSON rather than refusing to start. Data
  // written during the outage lives in JSON/cache and migrates on a later
  // successful DB start only if the DB tables are still empty.
  storageMode = "json";
  usersCache = null;
  metricsCache = null;
  console.error(
    `[BiteLens DB] WARNING: DATABASE_URL is set but PostgreSQL is unreachable (${sanitizeLogText(lastError && lastError.message)}). ` +
      "Falling back to local JSON storage so the site stays up; fix DATABASE_URL and redeploy for permanent history."
  );
}

// --- Owner admin metrics (live server data only; never stores OTP codes/secrets) ---
const ADMIN_EVENT_TYPES = new Set([
  "OTP_REQUESTED",
  "OTP_SENT_GMAIL",
  "OTP_FAILED",
  "OTP_VERIFIED",
  "FOOD_SCAN",
  "BOT_BLOCKED",
  "LOGOUT",
]);
const ADMIN_EVENTS_CAP = 500;

function defaultMetrics() {
  return {
    version: 1,
    counters: {
      otpRequests: 0,
      otpDeliveredGmail: 0,
      otpVerified: 0,
      otpFailed: 0,
      foodScans: 0,
      botBlocked: 0,
    },
    otpByEmail: {},
    events: [],
  };
}

function normalizeMetrics(parsed) {
  const safe = parsed && typeof parsed === "object" ? parsed : {};
  const base = defaultMetrics();
  return {
    version: 1,
    counters: { ...base.counters, ...(safe.counters || {}) },
    otpByEmail: safe.otpByEmail && typeof safe.otpByEmail === "object" ? safe.otpByEmail : {},
    events: Array.isArray(safe.events) ? safe.events.slice(-ADMIN_EVENTS_CAP) : [],
  };
}

function readMetricsFromDisk() {
  try {
    if (!fs.existsSync(METRICS_FILE)) return defaultMetrics();
    return normalizeMetrics(JSON.parse(fs.readFileSync(METRICS_FILE, "utf8")) || {});
  } catch {
    return defaultMetrics();
  }
}

function readMetrics() {
  if (storageMode === "postgresql" && metricsCache) return cloneJson(metricsCache);
  return readMetricsFromDisk();
}

function writeMetrics(metrics) {
  if (storageMode === "postgresql") {
    metricsCache = normalizeMetrics(cloneJson(metrics));
    try { writeJsonAtomic(METRICS_FILE, metricsCache); } catch {}
    const snapshot = cloneJson(metricsCache);
    enqueuePgWrite("metrics", () => syncMetricsToPg(snapshot));
    return;
  }
  writeJsonAtomic(METRICS_FILE, metrics);
}

function scrubAdminText(value, maxLen = 120) {
  return sanitizeLogText(String(value || "")).slice(0, maxLen);
}

function recordAdminEvent(type, email = "", status = "", reason = "") {
  if (!ADMIN_EVENT_TYPES.has(type)) return;
  try {
    const metrics = readMetrics();
    const now = Date.now();
    const cleanEmail = isValidEmailAddress(String(email || "").trim().toLowerCase())
      ? String(email).trim().toLowerCase()
      : "";
    const cleanStatus = scrubAdminText(status, 48);
    const cleanReason = scrubAdminText(reason, 120);

    if (type === "OTP_REQUESTED") metrics.counters.otpRequests += 1;
    if (type === "OTP_SENT_GMAIL") metrics.counters.otpDeliveredGmail += 1;
    if (type === "OTP_FAILED") metrics.counters.otpFailed += 1;
    if (type === "OTP_VERIFIED") metrics.counters.otpVerified += 1;
    if (type === "FOOD_SCAN") metrics.counters.foodScans += 1;
    if (type === "BOT_BLOCKED") metrics.counters.botBlocked += 1;

    if (cleanEmail && type.startsWith("OTP_")) {
      const row = metrics.otpByEmail[cleanEmail] || {
        email: cleanEmail,
        count: 0,
        delivered: 0,
        verified: 0,
        failed: 0,
        latestStatus: "",
        latestAt: null,
      };
      if (type === "OTP_REQUESTED") row.count += 1;
      if (type === "OTP_SENT_GMAIL") row.delivered += 1;
      if (type === "OTP_VERIFIED") row.verified += 1;
      if (type === "OTP_FAILED") row.failed += 1;
      row.latestStatus = cleanStatus || type.toLowerCase();
      row.latestAt = now;
      metrics.otpByEmail[cleanEmail] = row;
    }

    metrics.events.push({
      id: crypto.randomBytes(6).toString("hex"),
      type,
      ...(cleanEmail ? { email: cleanEmail } : {}),
      ...(cleanStatus ? { status: cleanStatus } : {}),
      ...(cleanReason ? { reason: cleanReason } : {}),
      at: now,
    });
    metrics.events = metrics.events.slice(-ADMIN_EVENTS_CAP);
    writeMetrics(metrics);
  } catch {
    // Metrics must never break auth, scans, or bot protection.
  }
}

function updateUserActivity(email, { login = false } = {}) {
  try {
    const key = String(email || "").trim().toLowerCase();
    if (!key) return null;
    const users = readUsers();
    const target = users[key];
    if (!target) return null;
    const now = Date.now();
    const stale = !target.lastSeenAt || now - Number(target.lastSeenAt) >= 60000;
    if (!login && !stale && target.isLoggedOut === false) return target;
    target.lastSeenAt = now;
    target.isLoggedOut = false;
    if (login) {
      target.loginCount = (Number(target.loginCount) || 0) + 1;
      target.lastLoginAt = now;
    } else if (!target.lastLoginAt) {
      target.lastLoginAt = now;
    }
    users[key] = target;
    writeUsers(users);
    return target;
  } catch {
    return null;
  }
}

function isAdminConfigured() {
  return typeof ADMIN_DASHBOARD_KEY === "string" && ADMIN_DASHBOARD_KEY.length >= 8;
}

function adminKeyMatches(candidate) {
  if (!isAdminConfigured() || typeof candidate !== "string" || !candidate) return false;
  const candidateDigest = crypto.createHash("sha256").update(candidate).digest();
  const configuredDigest = crypto.createHash("sha256").update(ADMIN_DASHBOARD_KEY).digest();
  return crypto.timingSafeEqual(candidateDigest, configuredDigest);
}

function adminLoginLockoutRemainingMs(req) {
  const ip = getClientIp(req);
  const entry = adminLoginFailures.get(ip);
  if (!entry || !entry.lockedUntil) return 0;
  const remaining = entry.lockedUntil - Date.now();
  if (remaining <= 0) {
    adminLoginFailures.delete(ip);
    return 0;
  }
  return remaining;
}

function recordAdminLoginFailure(req) {
  const ip = getClientIp(req);
  const now = Date.now();
  if (adminLoginFailures.size > 5000) {
    for (const [k, v] of adminLoginFailures.entries()) {
      if ((!v.lockedUntil || now > v.lockedUntil) && now - (v.lastFailedAt || 0) > ADMIN_LOGIN_LOCKOUT_MS) {
        adminLoginFailures.delete(k);
      }
    }
  }
  let entry = adminLoginFailures.get(ip);
  // A stale, unlocked failure streak expires instead of accumulating forever.
  if (!entry || (!entry.lockedUntil && now - (entry.lastFailedAt || 0) > ADMIN_LOGIN_LOCKOUT_MS)) {
    entry = { count: 0, lockedUntil: 0, lastFailedAt: 0 };
  }
  entry.count += 1;
  entry.lastFailedAt = now;
  if (entry.count >= ADMIN_LOGIN_MAX_FAILURES) {
    entry.lockedUntil = now + ADMIN_LOGIN_LOCKOUT_MS;
  }
  adminLoginFailures.set(ip, entry);
  return entry;
}

function clearAdminLoginFailures(req) {
  adminLoginFailures.delete(getClientIp(req));
}

const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function signAdminSession() {
  const payload = Buffer.from(JSON.stringify({
    type: "admin",
    iat: Date.now(),
    exp: Date.now() + ADMIN_SESSION_TTL_MS,
  })).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(`admin:${payload}`).digest("base64url");
  return `${payload}.${sig}`;
}

function verifyAdminSession(token) {
  if (!isAdminConfigured() || !token || typeof token !== "string" || !token.includes(".")) return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return false;
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(`admin:${payload}`).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.type === "admin" && Number(data.exp) > Date.now();
  } catch {
    return false;
  }
}

function buildAdminCookie(token) {
  return [
    `bl_admin=${encodeURIComponent(token)}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${Math.floor(ADMIN_SESSION_TTL_MS / 1000)}`,
    ...(isProdEnv ? ["Secure"] : []),
  ].join("; ");
}

function clearAdminCookie() {
  return [
    "bl_admin=",
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    "Max-Age=0",
    ...(isProdEnv ? ["Secure"] : []),
  ].join("; ");
}

function buildAdminLivePayload() {
  const now = Date.now();
  const metrics = readMetrics();
  const users = Object.values(readUsers()).filter((u) => u && u.email);
  const activeWindowMs = 15 * 60 * 1000;
  const dayMs = 24 * 60 * 60 * 1000;

  const userRows = users.map((u) => {
    const view = publicUserView(u);
    const lastSeenAt = Number(u.lastSeenAt) || Number(u.lastLoginAt) || null;
    const signedOut = u.isLoggedOut === true;
    const status = signedOut
      ? "signed_out"
      : lastSeenAt && now - lastSeenAt <= activeWindowMs
        ? "active_now"
        : "seen";
    return {
      email: u.email,
      fullName: u.fullName || "",
      initials: computeInitials(u.fullName, u.email),
      status,
      lastSeenAt,
      isLoggedOut: signedOut,
      plan: view.plan,
      trialDay: view.plan === "pro" ? null : Math.min(view.daysUsed, FREE_TRIAL_DAYS),
      trialLimitDays: FREE_TRIAL_DAYS,
      isTrialExpired: view.isTrialExpired,
      loginCount: Number(u.loginCount) || 0,
      scansCount: Number(u.scansCount) || 0,
      age: u.age || null,
      sex: u.sex || "",
      joinedAt: Number(u.createdAt) || null,
    };
  }).sort((a, b) => (b.lastSeenAt || b.joinedAt || 0) - (a.lastSeenAt || a.joinedAt || 0));

  const otpByEmail = Object.values(metrics.otpByEmail)
    .filter((row) => row && row.email)
    .map((row) => ({
      email: row.email,
      count: Number(row.count) || 0,
      delivered: Number(row.delivered) || 0,
      verified: Number(row.verified) || 0,
      failed: Number(row.failed) || 0,
      latestStatus: row.latestStatus || "",
      latestAt: Number(row.latestAt) || null,
    }))
    .sort((a, b) => (b.latestAt || 0) - (a.latestAt || 0));

  const scansFromUsers = userRows.reduce((sum, u) => sum + u.scansCount, 0);

  return {
    ok: true,
    generatedAt: now,
    storage: storageMode,
    storageNote: storageMode === "postgresql"
      ? "Permanent history is active: users and metrics are stored in PostgreSQL (via DATABASE_URL) and survive Render sleeps, restarts, and redeploys."
      : "Metrics reflect the current server instance and its local data files (data/users.json, data/metrics.json). On Render Free Tier they can reset when the instance sleeps, restarts, or redeploys. To make history permanent, add a PostgreSQL DATABASE_URL in Render Environment and redeploy — the code migration is already done, see the checklist below.",
    kpis: {
      totalUsers: userRows.length,
      proUsers: userRows.filter((u) => u.plan === "pro").length,
      freeUsers: userRows.filter((u) => u.plan !== "pro").length,
      activeNow: userRows.filter((u) => u.status === "active_now").length,
      active24h: userRows.filter((u) => !u.isLoggedOut && u.lastSeenAt && now - u.lastSeenAt <= dayMs).length,
      otpRequests: Number(metrics.counters.otpRequests) || 0,
      uniqueOtpEmails: otpByEmail.length,
      otpDeliveredGmail: Number(metrics.counters.otpDeliveredGmail) || 0,
      otpVerified: Number(metrics.counters.otpVerified) || 0,
      otpFailed: Number(metrics.counters.otpFailed) || 0,
      foodScans: Math.max(Number(metrics.counters.foodScans) || 0, scansFromUsers),
      botBlocked: Number(metrics.counters.botBlocked) || 0,
    },
    users: userRows,
    otpByEmail,
    events: metrics.events.slice(-100).reverse().map((event) => ({
      id: event.id || "",
      type: ADMIN_EVENT_TYPES.has(event.type) ? event.type : "EVENT",
      email: event.email || "",
      status: scrubAdminText(event.status || "", 48),
      reason: scrubAdminText(event.reason || "", 120),
      at: Number(event.at) || null,
    })),
  };
}

function computeInitials(fullName, email) {
  const cleanName = String(fullName || "").trim().replace(/[^a-zA-Z\s'-]/g, " ").replace(/\s+/g, " ").trim();
  if (cleanName) {
    const words = cleanName.split(" ").filter(Boolean);
    if (words.length >= 2) {
      return (words[0][0] + words[words.length - 1][0]).toUpperCase();
    }
    return words[0].slice(0, 2).toUpperCase();
  }
  const local = String(email || "").split("@")[0] || "U";
  const parts = local.split(/[._-]+/).filter((p) => /[a-zA-Z]/.test(p));
  if (parts.length >= 2) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }
  return local.replace(/[^a-zA-Z]/g, "").slice(0, 2).toUpperCase() || "U";
}

function getOrCreateUser(email, seed = null) {
  const users = readUsers();
  const key = email.toLowerCase();
  let changed = false;
  if (!users[key]) {
    users[key] = {
      email: key,
      plan: "free",
      createdAt: (seed && Number(seed.ca)) || Date.now(),
      lastLoginAt: null,
      lastSeenAt: null,
      loginCount: 0,
      isLoggedOut: false,
      scansCount: 0,
      tokenVersion: 0,
      fullName: (seed && typeof seed.fn === "string" ? seed.fn : "") || "",
      age: (seed && Number.isInteger(Number(seed.age)) ? Number(seed.age) : null),
      sex: (seed && typeof seed.sex === "string" ? seed.sex : "") || "",
    };
    changed = true;
  } else if (seed && !users[key].fullName && seed.fn) {
    users[key].fullName = String(seed.fn).slice(0, 80);
    if (Number.isInteger(Number(seed.age))) users[key].age = Number(seed.age);
    if (typeof seed.sex === "string" && seed.sex) users[key].sex = seed.sex;
    if (Number(seed.ca) && Number(seed.ca) < Number(users[key].createdAt || Date.now())) {
      users[key].createdAt = Number(seed.ca);
    }
    changed = true;
  }
  if (changed) writeUsers(users);
  return users[key];
}

function publicUserView(u) {
  const daysUsed = Math.max(1, Math.floor((Date.now() - u.createdAt) / 86400000) + 1);
  const daysRemaining = u.plan === "pro" ? null : Math.max(0, FREE_TRIAL_DAYS - daysUsed + 1);
  const isTrialExpired = u.plan !== "pro" && daysUsed > FREE_TRIAL_DAYS;
  const profileCompleted = Boolean(u.fullName && u.age && u.sex);
  return {
    email: u.email,
    plan: u.plan || "free",
    createdAt: u.createdAt,
    daysUsed,
    daysRemaining,
    trialLimitDays: FREE_TRIAL_DAYS,
    isTrialExpired,
    scansCount: u.scansCount || 0,
    fullName: u.fullName || "",
    age: u.age || null,
    sex: u.sex || "",
    initials: computeInitials(u.fullName, u.email),
    profileCompleted,
  };
}

function buildTokenSeed(u) {
  if (!u) return {};
  return {
    fn: u.fullName || "",
    age: u.age || null,
    sex: u.sex || "",
    ca: u.createdAt || Date.now(),
  };
}

function buildSessionCookie(token) {
  return [
    `bl_session=${encodeURIComponent(token)}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax",
    `Max-Age=${SESSION_MAX_AGE_SEC}`,
    ...(isProdEnv ? ["Secure"] : []),
  ].join("; ");
}

function signRememberToken(email, tokenVersion = 0, userSeed = null) {
  const payload = Buffer.from(JSON.stringify({
    email,
    type: "remember",
    ver: Number(tokenVersion) || 0,
    ...(userSeed ? buildTokenSeed(userSeed) : {}),
    exp: Date.now() + TOKEN_TTL_MS,
  })).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function verifyRememberToken(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (data.type !== "remember" || !data.email || !data.exp || Date.now() > data.exp) return null;
    return {
      email: data.email,
      ver: Number(data.ver) || 0,
      seed: { fn: data.fn || "", age: data.age || null, sex: data.sex || "", ca: data.ca || null },
    };
  } catch {
    return null;
  }
}

function hashOtp(email, code) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(`${email}:${code}`).digest();
}

function signSession(email, tokenVersion = 0, userSeed = null) {
  const payload = Buffer.from(JSON.stringify({
    email,
    ver: Number(tokenVersion) || 0,
    ...(userSeed ? buildTokenSeed(userSeed) : {}),
    iat: Date.now(),
    exp: Date.now() + TOKEN_TTL_MS,
  })).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data.email || !data.exp || Date.now() > data.exp) return null;
    return {
      email: data.email,
      ver: Number(data.ver) || 0,
      seed: { fn: data.fn || "", age: data.age || null, sex: data.sex || "", ca: data.ca || null },
    };
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      // ignore malformed percent-encoded cookie values
    }
  }
  return out;
}

function getAuthenticatedUser(req) {
  const cookies = parseCookies(req);
  const parsed = verifySessionToken(cookies.bl_session);
  if (!parsed) return null;
  const user = getOrCreateUser(parsed.email, parsed.seed);
  if (parsed.ver !== (Number(user.tokenVersion) || 0)) return null;
  return user;
}

function sendJsonWithHeaders(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    ...getSecurityHeaders(),
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

function getUserAgentFp(req) {
  const ua = String(req.headers["user-agent"] || "").trim();
  return crypto.createHash("sha256").update(ua).digest("base64url").slice(0, 12);
}

function isLikelyAutomatedUa(req) {
  const ua = String(req.headers["user-agent"] || "").trim();
  if (!ua || ua.length < 10) return true;
  return /^(curl|wget|python|aiohttp|httpx|go-http-client|scrapy|libwww-perl|java\/|postmanruntime|insomnia)/i.test(ua);
}

function signBotToken(req) {
  const payload = Buffer.from(JSON.stringify({
    type: "bot",
    ua: getUserAgentFp(req),
    nonce: crypto.randomBytes(6).toString("hex"),
    iat: Date.now(),
    exp: Date.now() + BOT_TOKEN_TTL_MS,
  })).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(`bot:${payload}`).digest("base64url");
  return `${payload}.${sig}`;
}

function verifyBotToken(req, token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return false;
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(`bot:${payload}`).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (data.type !== "bot" || !data.exp || Date.now() > data.exp) return false;
    return data.ua === getUserAgentFp(req);
  } catch {
    return false;
  }
}

function recordBotBlock(req, reason, email = "") {
  console.warn(`[BiteLens BotGuard] Blocked request (${sanitizeLogText(reason)}) from ${getClientIp(req)}`);
  recordAdminEvent("BOT_BLOCKED", email, "blocked", reason);
}

function jailBotIp(req) {
  const ip = getClientIp(req);
  if (botJail.size > 5000) {
    const now = Date.now();
    for (const [k, exp] of botJail.entries()) {
      if (now > exp) botJail.delete(k);
    }
  }
  botJail.set(ip, Date.now() + BOT_JAIL_MS);
}

function isIpJailed(req) {
  const ip = getClientIp(req);
  const exp = botJail.get(ip);
  if (!exp) return false;
  if (Date.now() > exp) {
    botJail.delete(ip);
    return false;
  }
  return true;
}

function checkGlobalCircuit(hitsArr, maxHits, windowMs) {
  const now = Date.now();
  while (hitsArr.length && now - hitsArr[0] >= windowMs) {
    hitsArr.shift();
  }
  if (hitsArr.length >= maxHits) return true;
  hitsArr.push(now);
  return false;
}

function checkBotGuard(req, bodyPayload) {
  if (isIpJailed(req)) {
    recordBotBlock(req, "Temporarily blocked IP", bodyPayload?.email || "");
    return { status: 403, error: "Too many automated attempts from this network. Please try again in 15 minutes." };
  }
  if (bodyPayload && typeof bodyPayload._gotcha === "string" && bodyPayload._gotcha.trim().length > 0) {
    jailBotIp(req);
    recordBotBlock(req, "Honeypot trap triggered", bodyPayload?.email || "");
    return { status: 400, error: "Invalid form submission." };
  }
  if (isLikelyAutomatedUa(req)) {
    recordBotBlock(req, "Automated client blocked", bodyPayload?.email || "");
    return { status: 403, error: "Automated scripts are not allowed. Please open the website in a browser." };
  }
  if (!verifyBotToken(req, bodyPayload?.botToken)) {
    recordBotBlock(req, "Missing or invalid browser challenge token", bodyPayload?.email || "");
    return { status: 403, refreshBotToken: true, error: "Security check expired. Refreshing session — please try again." };
  }
  return null;
}

function isSameOriginRequest(req) {
  const secFetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if (secFetchSite === "cross-site") return false;

  const host = String(req.headers.host || "").toLowerCase();
  const origin = req.headers.origin;
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      return Boolean(host && originHost === host);
    } catch {
      return false;
    }
  }

  const referer = req.headers.referer;
  if (referer) {
    try {
      const refHost = new URL(referer).host.toLowerCase();
      return Boolean(host && refHost === host);
    } catch {
      return false;
    }
  }

  return true;
}

function getClientIp(req) {
  const forwarded = isProdEnv && req.headers["x-forwarded-for"]
    ? String(req.headers["x-forwarded-for"]).split(",")[0].trim()
    : "";
  return forwarded || req.socket.remoteAddress || "unknown";
}

function isSlidingWindowLimited(store, key, maxHits, windowMs) {
  const now = Date.now();
  if (store.size > 5000) {
    for (const [k, hits] of store.entries()) {
      if (!hits.some((t) => now - t < windowMs)) store.delete(k);
    }
  }
  const recent = (store.get(key) || []).filter((t) => now - t < windowMs);
  if (recent.length >= maxHits) {
    store.set(key, recent);
    return true;
  }
  recent.push(now);
  store.set(key, recent);
  return false;
}

function otpIpLimited(req) {
  return isSlidingWindowLimited(otpIpHits, getClientIp(req), OTP_IP_MAX_REQUESTS, OTP_WINDOW_MS);
}

function isValidEmailAddress(raw) {
  if (typeof raw !== "string") return false;
  const email = raw.trim();
  if (!email || email.length > 180) return false;
  if (/[\r\n,;<>\s]/.test(email)) return false;
  const parts = email.split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || local.length > 64 || !domain || domain.length > 120) return false;
  return /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) &&
    /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/.test(domain);
}

function sanitizeLogText(msg) {
  let out = String(msg || "Unknown error").replace(/[\r\n]/g, " ").slice(0, 160);
  for (const secretVal of [
    GMAIL_WEBHOOK_SECRET,
    GEMINI_API_KEY,
    OPENROUTER_API_KEY,
    SESSION_SECRET,
    BREVO_API_KEY,
    RESEND_API_KEY,
    ADMIN_DASHBOARD_KEY,
  ]) {
    if (secretVal) {
      out = out.split(secretVal).join("[REDACTED]");
    }
  }
  return out.replace(/\b\d{6}\b/g, "[OTP]");
}

async function sendOtpEmail(toEmail, code) {
  if (!isValidEmailAddress(toEmail)) {
    throw new Error("Invalid recipient email address.");
  }
  if (!/^\d{6}$/.test(String(code || ""))) {
    throw new Error("Invalid OTP format.");
  }

  const subject = `Your BiteLens verification code: ${code}`;
  const textBody = `Your BiteLens verification code is ${code}. It expires in 10 minutes.\n\nSign in to access your 7-day live calorie tracking.\nIf you did not request this code, you can ignore this email.`;
  const htmlBody = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 28px; background: #f8faf9; border-radius: 16px; border: 1px solid #e2e8f0; color: #0f172a;">
        <div style="font-weight: 700; font-size: 18px; color: #16a34a; margin-bottom: 12px;">BiteLens AI</div>
        <h2 style="margin: 0 0 10px; font-size: 22px; color: #0f172a;">Your verification code</h2>
        <p style="margin: 0 0 20px; font-size: 15px; line-height: 1.5; color: #475569;">Enter this 6-digit code in BiteLens to verify your email and start your <strong>7-day live tracking</strong>:</p>
        <div style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 32px; font-weight: 700; letter-spacing: 8px; text-align: center; padding: 18px; background: #ffffff; border: 1px solid #cbd5e1; border-radius: 12px; color: #0f172a; margin-bottom: 20px;">${code}</div>
        <p style="margin: 0; font-size: 13px; color: #64748b;">This code expires in 10 minutes. Never share this code with anyone.</p>
      </div>
    `;

  // 1. HTTPS Google Apps Script Gmail bridge (works on Render Free Tier & sends straight from your Gmail)
  if (GMAIL_WEBHOOK_URL) {
    if (!WEBHOOK_URL_VALID) {
      throw new Error("GMAIL_WEBHOOK_URL must be a valid HTTPS URL.");
    }
    if (!WEBHOOK_SECRET_VALID) {
      throw new Error("GMAIL_WEBHOOK_SECRET is missing or shorter than 16 characters.");
    }

    const r = await fetch(GMAIL_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(12000),
      body: JSON.stringify({
        secret: GMAIL_WEBHOOK_SECRET,
        to: toEmail,
        subject,
        html: htmlBody,
        text: textBody,
      }),
    });

    const rawText = await r.text().catch(() => "");
    let respData = null;
    try {
      respData = rawText ? JSON.parse(rawText) : null;
    } catch {
      respData = null;
    }

    if (!r.ok || !respData || respData.ok !== true) {
      const reason = respData && typeof respData.error === "string"
        ? sanitizeLogText(respData.error)
        : (r.ok ? "Invalid webhook response" : `HTTP ${r.status}`);
      throw new Error(`Gmail webhook rejected request: ${reason}`);
    }
    return { delivery: "gmail" };
  }

  // 2. Brevo HTTP API (Port 443 - works on Render Free Tier, sends from your Gmail)
  if (BREVO_API_KEY) {
    const senderEmail = GMAIL_USER || "noreply@bitelens.app";
    const r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": BREVO_API_KEY,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        sender: { name: "BiteLens AI", email: senderEmail },
        to: [{ email: toEmail }],
        subject,
        htmlContent: htmlBody,
        textContent: textBody,
      }),
    });
    if (!r.ok) {
      const errData = await r.json().catch(() => ({}));
      throw new Error(errData.message || `Brevo API error (${r.status})`);
    }
    return { delivery: "gmail" };
  }

  // 3. Resend HTTP API (Port 443 - works on Render Free Tier)
  if (RESEND_API_KEY) {
    const fromAddr = process.env.RESEND_FROM || "BiteLens AI <onboarding@resend.dev>";
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ from: fromAddr, to: [toEmail], subject, html: htmlBody, text: textBody }),
    });
    if (!r.ok) {
      const errData = await r.json().catch(() => ({}));
      throw new Error(errData.message || `Resend API error (${r.status})`);
    }
    return { delivery: "gmail" };
  }

  // 4. Direct Gmail SMTP via Nodemailer (works on Localhost & Render Starter+)
  if (mailTransporter) {
    await mailTransporter.sendMail({
      from: `"BiteLens AI" <${GMAIL_USER}>`,
      to: toEmail,
      subject,
      text: textBody,
      html: htmlBody,
    });
    return { delivery: "gmail" };
  }

  if (isProdEnv) {
    throw new Error("Email OTP sender is not configured on Render yet. Set GMAIL_WEBHOOK_URL + GMAIL_WEBHOOK_SECRET or BREVO_API_KEY in Render Dashboard.");
  }
  console.log("[BiteLens Localhost OTP] Preview OTP generated (no external email provider configured).");
  return { delivery: "localhost-preview", devOtp: code };
}

// --- Per-IP and per-user scan rate limits ---
const RATE_LIMIT = Number(process.env.RATE_LIMIT) || 40; // scans per hour per IP
const USER_SCAN_LIMIT = Number(process.env.USER_SCAN_LIMIT) || 25; // scans per hour per user
const hits = new Map();
function rateLimited(req) {
  return isSlidingWindowLimited(hits, getClientIp(req), RATE_LIMIT, 3600000);
}

const server = http.createServer(async (req, res) => {
  try {
    const reqPath = (req.url || "/").split("?")[0];
    if (reqPath === "/healthz" || reqPath === "/api/health" || reqPath === "/health") return send(res, 200, { status: "ok" });

    // --- Owner Admin Dashboard ---
    if ((req.method === "GET" || req.method === "HEAD") && (reqPath === "/admin" || reqPath === "/admin.html")) {
      const adminHtmlPath = path.join(PUBLIC_DIR, "admin.html");
      let adminHtml;
      try {
        adminHtml = fs.readFileSync(adminHtmlPath);
      } catch {
        return send(res, 404, "Not found", "text/plain");
      }
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
        "Content-Security-Policy": ADMIN_CONTENT_SECURITY_POLICY,
        "Content-Length": adminHtml.length,
        ...getSecurityHeaders(),
      });
      return res.end(req.method === "HEAD" ? undefined : adminHtml);
    }

    if (reqPath.startsWith("/api/admin/")) {
      const adminHeaders = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" };

      if (req.method === "POST" && reqPath === "/api/admin/login") {
        if (!isSameOriginRequest(req)) {
          return sendJsonWithHeaders(res, 403, { error: "Cross-origin request blocked." }, adminHeaders);
        }
        if (!isAdminConfigured()) {
          return sendJsonWithHeaders(res, 503, { error: "Admin dashboard is not configured. Set ADMIN_DASHBOARD_KEY (minimum 8 characters) on the server." }, adminHeaders);
        }
        const lockoutRemainingMs = adminLoginLockoutRemainingMs(req);
        if (lockoutRemainingMs > 0) {
          return sendJsonWithHeaders(res, 429, { error: "Too many incorrect admin key attempts. This IP is temporarily locked out — please try again in 15 minutes." }, {
            ...adminHeaders,
            "Retry-After": String(Math.ceil(lockoutRemainingMs / 1000)),
          });
        }
        if (isSlidingWindowLimited(adminLoginHits, getClientIp(req), 10, 15 * 60 * 1000)) {
          return sendJsonWithHeaders(res, 429, { error: "Too many admin login attempts. Please wait 15 minutes and try again." }, { ...adminHeaders, "Retry-After": String(15 * 60) });
        }
        let payload;
        try {
          payload = JSON.parse(await readBody(req, 16 * 1024));
        } catch {
          return sendJsonWithHeaders(res, 400, { error: "Invalid request payload." }, adminHeaders);
        }
        if (!adminKeyMatches(payload?.key)) {
          recordAdminLoginFailure(req);
          return sendJsonWithHeaders(res, 401, { error: "Incorrect admin key." }, adminHeaders);
        }
        clearAdminLoginFailures(req);
        return sendJsonWithHeaders(res, 200, { ok: true }, {
          ...adminHeaders,
          "Set-Cookie": buildAdminCookie(signAdminSession()),
        });
      }

      if (req.method === "POST" && reqPath === "/api/admin/logout") {
        if (!isSameOriginRequest(req)) {
          return sendJsonWithHeaders(res, 403, { error: "Cross-origin request blocked." }, adminHeaders);
        }
        return sendJsonWithHeaders(res, 200, { ok: true }, {
          ...adminHeaders,
          "Set-Cookie": clearAdminCookie(),
        });
      }

      if (req.method === "GET" && reqPath === "/api/admin/live") {
        const cookies = parseCookies(req);
        if (!verifyAdminSession(cookies.bl_admin)) {
          return sendJsonWithHeaders(res, 401, { error: "Admin login required." }, adminHeaders);
        }
        return sendJsonWithHeaders(res, 200, buildAdminLivePayload(), adminHeaders);
      }

      return sendJsonWithHeaders(res, 404, { error: "Not found." }, adminHeaders);
    }

    // --- Bot Challenge Token Route ---
    if (req.method === "GET" && reqPath === "/api/bot-token") {
      if (isSlidingWindowLimited(botTokenIpHits, getClientIp(req), 120, OTP_WINDOW_MS)) {
        return send(res, 429, { error: "Too many requests. Please wait a moment." });
      }
      if (isIpJailed(req) || isLikelyAutomatedUa(req)) {
        recordBotBlock(req, "Bot token denied");
        return send(res, 403, { error: "Automated requests are not allowed." });
      }
      return sendJsonWithHeaders(res, 200, { botToken: signBotToken(req) }, { "Cache-Control": "no-store" });
    }

    // --- Auth Routes ---
    if (req.method === "GET" && reqPath === "/api/auth/me") {
      const botToken = !isIpJailed(req) && !isLikelyAutomatedUa(req) ? signBotToken(req) : "";
      const user = getAuthenticatedUser(req);
      if (!user) {
        return sendJsonWithHeaders(res, 200, {
          authenticated: false,
          gmailConfigured: GMAIL_CONFIGURED,
          botToken,
        }, { "Cache-Control": "no-store" });
      }
      const activeUser = updateUserActivity(user.email) || user;
      const ver = Number(activeUser.tokenVersion) || 0;
      const refreshedToken = signSession(activeUser.email, ver, activeUser);
      return sendJsonWithHeaders(res, 200, {
        authenticated: true,
        gmailConfigured: GMAIL_CONFIGURED,
        botToken,
        user: publicUserView(activeUser),
        rememberToken: signRememberToken(activeUser.email, ver, activeUser),
      }, { "Set-Cookie": buildSessionCookie(refreshedToken), "Cache-Control": "no-store" });
    }

    if (req.method === "POST" && reqPath === "/api/auth/request-otp") {
      if (!isSameOriginRequest(req)) {
        return send(res, 403, { error: "Cross-origin request blocked." });
      }
      if (otpIpLimited(req)) {
        return send(res, 429, { error: "Too many OTP requests. Please wait 15 minutes and try again." });
      }
      let payload;
      try {
        payload = JSON.parse(await readBody(req, 16 * 1024));
      } catch {
        return send(res, 400, { error: "Invalid request payload." });
      }
      const botBlock = checkBotGuard(req, payload);
      if (botBlock) {
        return send(res, botBlock.status, {
          error: botBlock.error,
          ...(botBlock.refreshBotToken ? { refreshBotToken: true } : {}),
        });
      }
      const emailRaw = payload?.email;
      if (typeof emailRaw !== "string") {
        return send(res, 400, { error: "Please enter a valid email address." });
      }
      const email = emailRaw.trim().toLowerCase();
      if (!isValidEmailAddress(email)) {
        return send(res, 400, { error: "Please enter a valid email address." });
      }

      const existing = otpStore.get(email);
      if (existing && Date.now() - existing.lastSentAt < OTP_COOLDOWN_MS) {
        const waitSec = Math.ceil((OTP_COOLDOWN_MS - (Date.now() - existing.lastSentAt)) / 1000);
        return send(res, 429, { error: `Please wait ${waitSec}s before requesting another OTP.` });
      }
      if (isSlidingWindowLimited(otpEmailHits, email, OTP_EMAIL_MAX_REQUESTS, OTP_WINDOW_MS)) {
        return send(res, 429, { error: "Too many OTP requests for this email. Please wait 15 minutes and try again." });
      }
      if (checkGlobalCircuit(globalOtpHits, OTP_GLOBAL_HOURLY_MAX, 3600000)) {
        return send(res, 429, { error: "Server OTP capacity is temporarily busy. Please try again shortly." });
      }

      const code = String(crypto.randomInt(100000, 1000000));
      otpStore.set(email, {
        hash: hashOtp(email, code),
        expiresAt: Date.now() + OTP_TTL_MS,
        lastSentAt: Date.now(),
        attempts: 0,
      });
      recordAdminEvent("OTP_REQUESTED", email, "requested");

      try {
        const mailResult = await sendOtpEmail(email, code);
        if (mailResult.delivery === "gmail") {
          recordAdminEvent("OTP_SENT_GMAIL", email, "sent_gmail");
        }
        return send(res, 200, {
          ok: true,
          email,
          delivery: mailResult.delivery,
          gmailConfigured: GMAIL_CONFIGURED,
          cooldownSeconds: Math.round(OTP_COOLDOWN_MS / 1000),
          ...(mailResult.devOtp ? { devOtp: mailResult.devOtp } : {}),
        });
      } catch (err) {
        const safeMsg = sanitizeLogText(err && err.message);
        console.error("[BiteLens Auth] Failed to send OTP email:", safeMsg);
        recordAdminEvent("OTP_FAILED", email, "failed");
        otpStore.delete(email);
        return send(res, 502, { error: `Could not send email OTP: ${safeMsg}` });
      }
    }

    if (req.method === "POST" && reqPath === "/api/auth/verify-otp") {
      if (!isSameOriginRequest(req)) {
        return send(res, 403, { error: "Cross-origin request blocked." });
      }
      if (isSlidingWindowLimited(verifyIpHits, getClientIp(req), VERIFY_IP_MAX_ATTEMPTS, OTP_WINDOW_MS)) {
        return send(res, 429, { error: "Too many verification attempts. Please wait 15 minutes and try again." });
      }
      let emailRaw, codeRaw;
      try {
        ({ email: emailRaw, code: codeRaw } = JSON.parse(await readBody(req, 16 * 1024)));
      } catch {
        return send(res, 400, { error: "Invalid request payload." });
      }
      if (typeof emailRaw !== "string") {
        return send(res, 400, { error: "Enter a valid email and 6-digit OTP code." });
      }
      const email = emailRaw.trim().toLowerCase();
      const code = String(codeRaw || "").replace(/\s+/g, "");
      if (!isValidEmailAddress(email) || !/^\d{6}$/.test(code)) {
        return send(res, 400, { error: "Enter a valid email and 6-digit OTP code." });
      }

      const record = otpStore.get(email);
      if (!record) {
        return send(res, 400, { error: "No active OTP for this email. Request a new code." });
      }
      if (Date.now() > record.expiresAt) {
        otpStore.delete(email);
        return send(res, 400, { error: "This OTP has expired. Please request a new code." });
      }
      record.attempts += 1;
      if (record.attempts > OTP_MAX_ATTEMPTS) {
        otpStore.delete(email);
        return send(res, 429, { error: "Too many wrong attempts. Please request a new OTP." });
      }

      const candidateHash = hashOtp(email, code);
      if (candidateHash.length !== record.hash.length || !crypto.timingSafeEqual(candidateHash, record.hash)) {
        const left = OTP_MAX_ATTEMPTS - record.attempts;
        return send(res, 400, { error: left > 0 ? `Incorrect OTP. ${left} attempts remaining.` : "Too many wrong attempts." });
      }

      otpStore.delete(email);
      getOrCreateUser(email);
      const user = updateUserActivity(email, { login: true }) || getOrCreateUser(email);
      recordAdminEvent("OTP_VERIFIED", email, "verified");
      const ver = Number(user.tokenVersion) || 0;
      const token = signSession(email, ver, user);

      return sendJsonWithHeaders(res, 200, {
        ok: true,
        user: publicUserView(user),
        rememberToken: signRememberToken(email, ver, user),
      }, { "Set-Cookie": buildSessionCookie(token) });
    }

    if (req.method === "POST" && reqPath === "/api/auth/google-resume") {
      if (!isSameOriginRequest(req)) {
        return send(res, 403, { error: "Cross-origin request blocked." });
      }
      if (isSlidingWindowLimited(googleResumeIpHits, getClientIp(req), GOOGLE_RESUME_IP_MAX_ATTEMPTS, OTP_WINDOW_MS)) {
        return send(res, 429, { error: "Too many sign-in attempts. Please wait 15 minutes and try again." });
      }
      let rememberToken;
      try {
        ({ rememberToken } = JSON.parse(await readBody(req, 16 * 1024)));
      } catch {
        return send(res, 400, { error: "Invalid request payload." });
      }
      const parsed = verifyRememberToken(rememberToken);
      if (!parsed) {
        return send(res, 401, { error: "Saved Google session expired. Please verify with your email." });
      }
      const user = getOrCreateUser(parsed.email, parsed.seed);
      const currentVer = Number(user.tokenVersion) || 0;
      if (parsed.ver !== currentVer) {
        return send(res, 401, { error: "Session was signed out. Please verify with your email." });
      }
      const activeUser = updateUserActivity(parsed.email) || user;
      const token = signSession(parsed.email, currentVer, activeUser);
      return sendJsonWithHeaders(res, 200, {
        ok: true,
        user: publicUserView(activeUser),
        rememberToken: signRememberToken(parsed.email, currentVer, activeUser),
      }, { "Set-Cookie": buildSessionCookie(token) });
    }

    if (req.method === "POST" && reqPath === "/api/auth/profile") {
      if (!isSameOriginRequest(req)) {
        return send(res, 403, { error: "Cross-origin request blocked." });
      }
      const user = getAuthenticatedUser(req);
      if (!user) {
        return send(res, 401, { error: "Please sign in first." });
      }
      let fullName, age, sex;
      try {
        ({ fullName, age, sex } = JSON.parse(await readBody(req, 16 * 1024)));
      } catch {
        return send(res, 400, { error: "Invalid profile payload." });
      }
      const cleanName = String(fullName || "").trim().replace(/\s+/g, " ");
      const ageNum = Number(age);
      const cleanSex = String(sex || "").trim();
      if (cleanName.length < 2 || cleanName.length > 80) {
        return send(res, 400, { error: "Please enter your full name (2–80 characters)." });
      }
      if (!Number.isInteger(ageNum) || ageNum < 10 || ageNum > 115) {
        return send(res, 400, { error: "Please enter a valid age between 10 and 115." });
      }
      if (!["Male", "Female", "Other"].includes(cleanSex)) {
        return send(res, 400, { error: "Please select Male, Female, or Other." });
      }
      const users = readUsers();
      const target = users[user.email] || user;
      target.fullName = cleanName;
      target.age = ageNum;
      target.sex = cleanSex;
      target.lastSeenAt = Date.now();
      if (!target.lastLoginAt) target.lastLoginAt = target.lastSeenAt;
      target.isLoggedOut = false;
      users[user.email] = target;
      writeUsers(users);
      const ver = Number(target.tokenVersion) || 0;
      const refreshedToken = signSession(user.email, ver, target);
      return sendJsonWithHeaders(res, 200, {
        ok: true,
        user: publicUserView(target),
        rememberToken: signRememberToken(user.email, ver, target),
      }, { "Set-Cookie": buildSessionCookie(refreshedToken) });
    }

    if (req.method === "POST" && reqPath === "/api/auth/logout") {
      if (!isSameOriginRequest(req)) {
        return send(res, 403, { error: "Cross-origin request blocked." });
      }
      const user = getAuthenticatedUser(req);
      if (user) {
        const users = readUsers();
        const target = users[user.email] || user;
        target.tokenVersion = (Number(target.tokenVersion) || 0) + 1;
        target.isLoggedOut = true;
        target.lastSeenAt = Date.now();
        users[user.email] = target;
        writeUsers(users);
        recordAdminEvent("LOGOUT", user.email, "signed_out");
      }
      const clearCookie = [
        "bl_session=",
        "HttpOnly",
        "Path=/",
        "SameSite=Lax",
        "Max-Age=0",
        ...(isProdEnv ? ["Secure"] : []),
      ].join("; ");
      return sendJsonWithHeaders(res, 200, { ok: true }, { "Set-Cookie": clearCookie });
    }

    if (req.method === "POST" && reqPath === "/api/analyze") {
      if (!isSameOriginRequest(req)) {
        return send(res, 403, { error: "Cross-origin request blocked." });
      }
      const user = getAuthenticatedUser(req);
      if (!user) {
        return send(res, 401, { error: "Please sign in with your Email ID first.", requireAuth: true });
      }
      const userView = publicUserView(user);
      if (userView.isTrialExpired) {
        return send(res, 403, {
          error: "Your 7-day free live tracking period has ended. Upgrade to Pro ($4.99/mo) for unlimited tracking and cooking oil analysis.",
          upgradeRequired: true,
        });
      }

      if (!GEMINI_API_KEY && !OPENROUTER_API_KEY) return send(res, 500, { error: "GEMINI_API_KEY is not set on the server." });
      if (rateLimited(req)) return send(res, 429, { error: "Too many scans. Please try again in a while." });
      if (isSlidingWindowLimited(userScanHits, user.email, USER_SCAN_LIMIT, 3600000)) {
        return send(res, 429, { error: "Hourly scan limit reached for your account. Please try again later." });
      }
      let scanPayload;
      try {
        scanPayload = JSON.parse(await readBody(req));
      } catch (e) {
        const tooBig = /too large/i.test(e.message);
        return send(res, tooBig ? 413 : 400, { error: tooBig ? e.message : "Invalid request." });
      }
      const botBlock = checkBotGuard(req, { ...scanPayload, email: user.email });
      if (botBlock) {
        return send(res, botBlock.status, {
          error: botBlock.error,
          ...(botBlock.refreshBotToken ? { refreshBotToken: true } : {}),
        });
      }
      if (checkGlobalCircuit(globalScanHits, SCAN_GLOBAL_DAILY_MAX, 86400000)) {
        return send(res, 429, { error: "Daily scan limit reached across the server. Please try again tomorrow." });
      }
      const image = scanPayload?.image;
      if (!image || !/^data:image\/(png|jpe?g|webp|gif);base64,/.test(image)) {
        return send(res, 400, { error: "Please provide a valid image." });
      }
      try {
        const isPro = userView.plan === "pro";
        const result = await analyze(image, isPro);
        if (result.isFood !== false) {
          const users = readUsers();
          if (users[user.email]) {
            users[user.email].scansCount = (users[user.email].scansCount || 0) + 1;
            users[user.email].lastSeenAt = Date.now();
            users[user.email].isLoggedOut = false;
            writeUsers(users);
          }
          recordAdminEvent("FOOD_SCAN", user.email, "completed");
          if (!isPro) {
            delete result.oilAnalysis;
            result.oilLocked = true;
          }
        }
        return send(res, 200, result);
      } catch (e) {
        const safeErr = sanitizeLogText(e && e.message);
        console.error("[BiteLens Analyze] Failed:", safeErr);
        return send(res, 502, { error: `AI analysis failed: ${safeErr}` });
      }
    }

    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "Method not allowed" });

    // Static files
    const [rawPath, queryString] = req.url.split("?");
    let urlPath;
    try {
      urlPath = decodeURIComponent(rawPath);
    } catch {
      return send(res, 400, "Bad request", "text/plain");
    }
    if (urlPath === "/") urlPath = "/index.html";
    let filePath = path.normalize(path.join(PUBLIC_DIR, urlPath));
    if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, "Forbidden", "text/plain");

    // In production, prefer minified .min.css or .min.js if available
    const isProd = Boolean(process.env.RENDER || process.env.NODE_ENV === "production");
    if (isProd) {
      const initialExt = path.extname(filePath).toLowerCase();
      if (initialExt === ".css" && !filePath.endsWith(".min.css")) {
        const minCandidate = filePath.replace(/\.css$/, ".min.css");
        if (fs.existsSync(minCandidate)) filePath = minCandidate;
      } else if (initialExt === ".js" && !filePath.endsWith(".min.js")) {
        const minCandidate = filePath.replace(/\.js$/, ".min.js");
        if (fs.existsSync(minCandidate)) filePath = minCandidate;
      }
    }

    fs.stat(filePath, (statErr, stat) => {
      if (statErr || !stat.isFile()) return send(res, 404, "Not found", "text/plain");

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME[ext] || "application/octet-stream";
      const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
      const lastModified = stat.mtime.toUTCString();

      // Caching header policy: on localhost/development, avoid aggressive immutable caching
      let cacheControl;
      if (!isProd || ext === ".html") {
        cacheControl = "no-cache, no-store, must-revalidate";
      } else if (queryString && /(?:^|[?&])v=/.test(queryString)) {
        cacheControl = "public, max-age=31536000, immutable";
      } else if (/\.(webp|avif|png|jpe?g|ico|woff2?|ttf)$/.test(ext)) {
        cacheControl = "public, max-age=31536000, immutable";
      } else {
        cacheControl = "public, max-age=86400, stale-while-revalidate=604800";
      }

      const headers = {
        "Content-Type": contentType,
        "Cache-Control": cacheControl,
        "ETag": etag,
        "Last-Modified": lastModified,
        "Vary": "Accept-Encoding",
        ...getSecurityHeaders(),
      };

      // 304 conditional revalidation check
      const ifNoneMatch = req.headers["if-none-match"];
      const ifModifiedSince = req.headers["if-modified-since"];
      if (ifNoneMatch === etag || (ifModifiedSince && new Date(ifModifiedSince) >= stat.mtime)) {
        res.writeHead(304, headers);
        return res.end();
      }

      if (req.method === "HEAD") {
        res.writeHead(200, headers);
        return res.end();
      }

      fs.readFile(filePath, (readErr, buf) => {
        if (readErr) return send(res, 500, "Error reading file", "text/plain");

        const acceptEncoding = req.headers["accept-encoding"] || "";
        const isCompressible = /^(text\/|application\/(javascript|json|xml)|image\/svg\+xml)/.test(contentType);

        if (isCompressible && buf.length > 256) {
          if (/\bbr\b/.test(acceptEncoding) && typeof zlib.brotliCompressSync === "function") {
            try {
              const compressed = zlib.brotliCompressSync(buf);
              headers["Content-Encoding"] = "br";
              headers["Content-Length"] = compressed.length;
              res.writeHead(200, headers);
              return res.end(compressed);
            } catch (e) {}
          } else if (/\bgzip\b/.test(acceptEncoding)) {
            try {
              const compressed = zlib.gzipSync(buf);
              headers["Content-Encoding"] = "gzip";
              headers["Content-Length"] = compressed.length;
              res.writeHead(200, headers);
              return res.end(compressed);
            } catch (e) {}
          }
        }

        headers["Content-Length"] = buf.length;
        res.writeHead(200, headers);
        res.end(buf);
      });
    });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: e.message || "Server error" });
  }
});

initStorage()
  .catch((e) => {
    console.error(`[BiteLens DB] Storage init failed: ${sanitizeLogText(e && e.message)} — continuing with JSON storage.`);
    storageMode = "json";
  })
  .finally(() => {
    server.listen(PORT, "0.0.0.0", () => {
      console.log(`\n🔍  BiteLens running at http://localhost:${PORT} (storage: ${storageMode})\n`);
    });
  });
