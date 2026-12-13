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
const SERVER_STARTED_AT = Date.now();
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
const SESSION_MAX_AGE_SEC = 400 * 24 * 60 * 60; // Max persistent browser cookie age (~400d), refreshed on activity
const TOKEN_TTL_MS = 10 * 365 * 24 * 60 * 60 * 1000; // Effectively forever until explicit logout
const otpStore = new Map();
const otpIpHits = new Map();
const otpEmailHits = new Map();
const verifyIpHits = new Map();
const googleResumeIpHits = new Map();
const adminLoginIpHits = new Map();
const userScanHits = new Map();
const ACTIVE_WINDOW_MS = 15 * 60 * 1000;

function writeJsonAtomic(filePath, data) {
  const tmpFile = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmpFile, filePath);
}

function readUsers() {
  try {
    if (!fs.existsSync(USERS_FILE)) return {};
    return JSON.parse(fs.readFileSync(USERS_FILE, "utf8")) || {};
  } catch {
    return {};
  }
}

function writeUsers(users) {
  writeJsonAtomic(USERS_FILE, users);
}

function defaultMetrics() {
  return {
    serverBootCount: 0,
    otpRequestedTotal: 0,
    otpSentGmailTotal: 0,
    otpSentPreviewTotal: 0,
    otpSendFailedTotal: 0,
    otpVerifiedTotal: 0,
    googleResumeTotal: 0,
    profileCompletedTotal: 0,
    scansTotal: 0,
    lastOtpRequestedAt: null,
    lastLoginAt: null,
    lastScanAt: null,
    requestedEmails: {},
    recentEvents: [],
  };
}

function readMetrics() {
  try {
    if (!fs.existsSync(METRICS_FILE)) return defaultMetrics();
    const parsed = JSON.parse(fs.readFileSync(METRICS_FILE, "utf8")) || {};
    return {
      ...defaultMetrics(),
      ...parsed,
      requestedEmails: parsed.requestedEmails && typeof parsed.requestedEmails === "object" ? parsed.requestedEmails : {},
      recentEvents: Array.isArray(parsed.recentEvents) ? parsed.recentEvents : [],
    };
  } catch {
    return defaultMetrics();
  }
}

let metricsState = readMetrics();
metricsState.serverBootCount = (Number(metricsState.serverBootCount) || 0) + 1;
try {
  writeJsonAtomic(METRICS_FILE, metricsState);
} catch {}

function saveMetrics() {
  try {
    writeJsonAtomic(METRICS_FILE, metricsState);
  } catch {}
}

function pushMetricEvent(type, email, detail = "") {
  metricsState.recentEvents.unshift({
    id: crypto.randomBytes(4).toString("hex"),
    ts: Date.now(),
    type,
    email: String(email || "").toLowerCase(),
    detail: sanitizeLogText(detail),
  });
  if (metricsState.recentEvents.length > 100) {
    metricsState.recentEvents = metricsState.recentEvents.slice(0, 100);
  }
}

function recordOtpRequestEvent(email, outcome, detail = "") {
  const key = String(email || "").toLowerCase();
  const now = Date.now();
  if (outcome === "requested") {
    metricsState.otpRequestedTotal = (Number(metricsState.otpRequestedTotal) || 0) + 1;
    metricsState.lastOtpRequestedAt = now;
    const prev = metricsState.requestedEmails[key] || { count: 0, lastRequestedAt: null, lastStatus: "pending" };
    metricsState.requestedEmails[key] = {
      count: (Number(prev.count) || 0) + 1,
      lastRequestedAt: now,
      lastStatus: "requested",
    };
    pushMetricEvent("OTP_REQUESTED", key, "6-digit OTP generated");
  } else if (outcome === "sent_gmail") {
    metricsState.otpSentGmailTotal = (Number(metricsState.otpSentGmailTotal) || 0) + 1;
    if (metricsState.requestedEmails[key]) metricsState.requestedEmails[key].lastStatus = "sent_gmail";
    pushMetricEvent("OTP_SENT_GMAIL", key, "Delivered via Gmail");
  } else if (outcome === "sent_preview") {
    metricsState.otpSentPreviewTotal = (Number(metricsState.otpSentPreviewTotal) || 0) + 1;
    if (metricsState.requestedEmails[key]) metricsState.requestedEmails[key].lastStatus = "sent_preview";
    pushMetricEvent("OTP_PREVIEW", key, "Generated on localhost preview");
  } else if (outcome === "failed") {
    metricsState.otpSendFailedTotal = (Number(metricsState.otpSendFailedTotal) || 0) + 1;
    if (metricsState.requestedEmails[key]) metricsState.requestedEmails[key].lastStatus = "failed";
    pushMetricEvent("OTP_SEND_FAILED", key, detail || "Email delivery failed");
  }
  saveMetrics();
}

function recordAuthActivityEvent(type, email, detail = "") {
  const now = Date.now();
  if (type === "OTP_VERIFIED") {
    metricsState.otpVerifiedTotal = (Number(metricsState.otpVerifiedTotal) || 0) + 1;
    metricsState.lastLoginAt = now;
  } else if (type === "GOOGLE_RESUME") {
    metricsState.googleResumeTotal = (Number(metricsState.googleResumeTotal) || 0) + 1;
    metricsState.lastLoginAt = now;
  } else if (type === "PROFILE_SAVED") {
    metricsState.profileCompletedTotal = (Number(metricsState.profileCompletedTotal) || 0) + 1;
  } else if (type === "FOOD_SCAN") {
    metricsState.scansTotal = (Number(metricsState.scansTotal) || 0) + 1;
    metricsState.lastScanAt = now;
  }
  pushMetricEvent(type, email, detail);
  saveMetrics();
}

function touchUserActivity(email, { isLogin = false, isProfile = false } = {}) {
  const key = String(email || "").toLowerCase();
  const users = readUsers();
  const target = users[key] || getOrCreateUser(key);
  const now = Date.now();
  const shouldWrite = isLogin || isProfile || target.isLoggedOut || !target.lastSeenAt || (now - target.lastSeenAt >= 60 * 1000);
  if (!shouldWrite) return target;
  target.lastSeenAt = now;
  target.isLoggedOut = false;
  if (isLogin) {
    target.lastLoginAt = now;
    target.loginCount = (Number(target.loginCount) || 0) + 1;
  }
  users[key] = target;
  writeUsers(users);
  return target;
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

function verifyAdminKey(candidate) {
  if (!ADMIN_DASHBOARD_KEY || ADMIN_DASHBOARD_KEY.length < 8 || typeof candidate !== "string") {
    return false;
  }
  const a = crypto.createHash("sha256").update(candidate.trim()).digest();
  const b = crypto.createHash("sha256").update(ADMIN_DASHBOARD_KEY).digest();
  return crypto.timingSafeEqual(a, b);
}

function signAdminSession() {
  const payload = Buffer.from(JSON.stringify({
    role: "admin",
    iat: Date.now(),
    exp: Date.now() + 12 * 60 * 60 * 1000,
  })).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(`admin:${payload}`).digest("base64url");
  return `${payload}.${sig}`;
}

function verifyAdminSessionToken(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return false;
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(`admin:${payload}`).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.role === "admin" && Boolean(data.exp) && Date.now() <= data.exp;
  } catch {
    return false;
  }
}

function isAdminAuthenticated(req) {
  if (!ADMIN_DASHBOARD_KEY || ADMIN_DASHBOARD_KEY.length < 8) return false;
  const cookies = parseCookies(req);
  if (verifyAdminSessionToken(cookies.bl_admin)) return true;
  const authHdr = String(req.headers.authorization || "");
  if (authHdr.startsWith("Bearer ")) {
    return verifyAdminKey(authHdr.slice(7));
  }
  const headerKey = req.headers["x-admin-key"];
  if (typeof headerKey === "string") {
    return verifyAdminKey(headerKey);
  }
  return false;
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
    ADMIN_DASHBOARD_KEY,
    BREVO_API_KEY,
    RESEND_API_KEY,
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

    if (req.method === "GET" && reqPath === "/admin") {
      res.writeHead(302, { Location: "/admin.html", ...getSecurityHeaders() });
      return res.end();
    }

    // --- Admin Live Dashboard Routes ---
    if (req.method === "GET" && reqPath === "/api/admin/session") {
      return sendJsonWithHeaders(res, 200, {
        configured: ADMIN_DASHBOARD_KEY.length >= 8,
        authenticated: isAdminAuthenticated(req),
      }, { "Cache-Control": "no-store" });
    }

    if (req.method === "POST" && reqPath === "/api/admin/login") {
      if (!isSameOriginRequest(req)) {
        return send(res, 403, { error: "Cross-origin request blocked." });
      }
      if (!ADMIN_DASHBOARD_KEY || ADMIN_DASHBOARD_KEY.length < 8) {
        return send(res, 503, {
          error: "Admin dashboard is locked: set ADMIN_DASHBOARD_KEY (minimum 8 characters) in .env or Render Environment Variables.",
        });
      }
      if (isSlidingWindowLimited(adminLoginIpHits, getClientIp(req), 10, OTP_WINDOW_MS)) {
        return send(res, 429, { error: "Too many admin login attempts. Please wait 15 minutes." });
      }
      let key;
      try {
        ({ key } = JSON.parse(await readBody(req, 8 * 1024)));
      } catch {
        return send(res, 400, { error: "Invalid request payload." });
      }
      if (!verifyAdminKey(key)) {
        return send(res, 401, { error: "Incorrect admin key." });
      }
      const adminCookie = [
        `bl_admin=${encodeURIComponent(signAdminSession())}`,
        "HttpOnly",
        "Path=/",
        "SameSite=Lax",
        "Max-Age=43200",
        ...(isProdEnv ? ["Secure"] : []),
      ].join("; ");
      return sendJsonWithHeaders(res, 200, { ok: true }, {
        "Set-Cookie": adminCookie,
        "Cache-Control": "no-store",
      });
    }

    if (req.method === "POST" && reqPath === "/api/admin/logout") {
      if (!isSameOriginRequest(req)) {
        return send(res, 403, { error: "Cross-origin request blocked." });
      }
      const clearAdminCookie = [
        "bl_admin=",
        "HttpOnly",
        "Path=/",
        "SameSite=Lax",
        "Max-Age=0",
        ...(isProdEnv ? ["Secure"] : []),
      ].join("; ");
      return sendJsonWithHeaders(res, 200, { ok: true }, {
        "Set-Cookie": clearAdminCookie,
        "Cache-Control": "no-store",
      });
    }

    if (req.method === "GET" && reqPath === "/api/admin/live") {
      if (!isAdminAuthenticated(req)) {
        return send(res, 401, { error: "Admin authentication required." });
      }
      const now = Date.now();
      const usersMap = readUsers();
      const usersList = Object.values(usersMap).map((u) => {
        const view = publicUserView(u);
        const lastSeenAt = u.lastSeenAt || u.lastLoginAt || u.createdAt || null;
        const isActiveNow = Boolean(!u.isLoggedOut && lastSeenAt && (now - lastSeenAt <= ACTIVE_WINDOW_MS));
        return {
          ...view,
          lastLoginAt: u.lastLoginAt || null,
          lastSeenAt,
          loginCount: Number(u.loginCount) || 0,
          isLoggedOut: Boolean(u.isLoggedOut),
          isActiveNow,
        };
      }).sort((a, b) => (b.lastSeenAt || b.createdAt || 0) - (a.lastSeenAt || a.createdAt || 0));

      const activeUsers15m = usersList.filter((u) => u.isActiveNow).length;
      const activeUsers24h = usersList.filter((u) => u.lastSeenAt && (now - u.lastSeenAt <= 24 * 60 * 60 * 1000)).length;
      const proUsers = usersList.filter((u) => u.plan === "pro").length;
      const otpRequestsByEmail = Object.entries(metricsState.requestedEmails || {})
        .map(([email, info]) => ({
          email,
          count: Number(info.count) || 0,
          lastRequestedAt: info.lastRequestedAt || null,
          lastStatus: info.lastStatus || "unknown",
        }))
        .sort((a, b) => (b.lastRequestedAt || 0) - (a.lastRequestedAt || 0))
        .slice(0, 100);

      return sendJsonWithHeaders(res, 200, {
        serverTime: now,
        serverStartedAt: SERVER_STARTED_AT,
        uptimeSeconds: Math.floor((now - SERVER_STARTED_AT) / 1000),
        isProdEnv,
        gmailConfigured: GMAIL_CONFIGURED,
        geminiConfigured: Boolean(GEMINI_API_KEY || OPENROUTER_API_KEY),
        sessionSecretConfigured: Boolean(process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16),
        summary: {
          totalSignedUpUsers: usersList.length,
          activeUsers15m,
          activeUsers24h,
          proUsers,
          freeUsers: Math.max(0, usersList.length - proUsers),
          otpRequestedTotal: Number(metricsState.otpRequestedTotal) || 0,
          otpSentGmailTotal: Number(metricsState.otpSentGmailTotal) || 0,
          otpSentPreviewTotal: Number(metricsState.otpSentPreviewTotal) || 0,
          otpSendFailedTotal: Number(metricsState.otpSendFailedTotal) || 0,
          otpVerifiedTotal: Number(metricsState.otpVerifiedTotal) || 0,
          googleResumeTotal: Number(metricsState.googleResumeTotal) || 0,
          profileCompletedTotal: Number(metricsState.profileCompletedTotal) || 0,
          scansTotal: Number(metricsState.scansTotal) || 0,
          uniqueOtpRequesters: Object.keys(metricsState.requestedEmails || {}).length,
          lastOtpRequestedAt: metricsState.lastOtpRequestedAt || null,
          lastLoginAt: metricsState.lastLoginAt || null,
          lastScanAt: metricsState.lastScanAt || null,
        },
        users: usersList,
        otpRequestsByEmail,
        recentEvents: (metricsState.recentEvents || []).slice(0, 80),
      }, { "Cache-Control": "no-store" });
    }

    // --- Auth Routes ---
    if (req.method === "GET" && reqPath === "/api/auth/me") {
      const user = getAuthenticatedUser(req);
      if (!user) {
        return send(res, 200, { authenticated: false, gmailConfigured: GMAIL_CONFIGURED });
      }
      const updatedUser = touchUserActivity(user.email);
      const ver = Number(updatedUser.tokenVersion) || 0;
      const refreshedToken = signSession(updatedUser.email, ver, updatedUser);
      return sendJsonWithHeaders(res, 200, {
        authenticated: true,
        gmailConfigured: GMAIL_CONFIGURED,
        user: publicUserView(updatedUser),
        rememberToken: signRememberToken(updatedUser.email, ver, updatedUser),
      }, { "Set-Cookie": buildSessionCookie(refreshedToken), "Cache-Control": "no-store" });
    }

    if (req.method === "POST" && reqPath === "/api/auth/request-otp") {
      if (!isSameOriginRequest(req)) {
        return send(res, 403, { error: "Cross-origin request blocked." });
      }
      if (otpIpLimited(req)) {
        return send(res, 429, { error: "Too many OTP requests. Please wait 15 minutes and try again." });
      }
      let emailRaw;
      try {
        ({ email: emailRaw } = JSON.parse(await readBody(req, 16 * 1024)));
      } catch {
        return send(res, 400, { error: "Invalid request payload." });
      }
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

      const code = String(crypto.randomInt(100000, 1000000));
      otpStore.set(email, {
        hash: hashOtp(email, code),
        expiresAt: Date.now() + OTP_TTL_MS,
        lastSentAt: Date.now(),
        attempts: 0,
      });
      recordOtpRequestEvent(email, "requested");

      try {
        const mailResult = await sendOtpEmail(email, code);
        recordOtpRequestEvent(email, mailResult.delivery === "gmail" ? "sent_gmail" : "sent_preview");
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
        recordOtpRequestEvent(email, "failed", safeMsg);
        console.error("[BiteLens Auth] Failed to send OTP email:", safeMsg);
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
      const user = touchUserActivity(email, { isLogin: true });
      recordAuthActivityEvent("OTP_VERIFIED", email, "Signed in with Gmail OTP");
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
      const activeUser = touchUserActivity(parsed.email, { isLogin: true });
      recordAuthActivityEvent("GOOGLE_RESUME", parsed.email, "Resumed saved account");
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
      target.isLoggedOut = false;
      users[user.email] = target;
      writeUsers(users);
      recordAuthActivityEvent("PROFILE_SAVED", user.email, `${cleanName} (${ageNum}, ${cleanSex})`);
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
        recordAuthActivityEvent("LOGOUT", user.email, "Signed out");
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
      let image;
      try {
        ({ image } = JSON.parse(await readBody(req)));
      } catch (e) {
        const tooBig = /too large/i.test(e.message);
        return send(res, tooBig ? 413 : 400, { error: tooBig ? e.message : "Invalid request." });
      }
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
          recordAuthActivityEvent("FOOD_SCAN", user.email, result.foodName || "Food analyzed");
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
        ...(path.basename(filePath) === "admin.html" ? { "X-Robots-Tag": "noindex, nofollow" } : {}),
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

server.listen(PORT, "0.0.0.0", () => {
  console.log(`\n🔍  BiteLens running at http://localhost:${PORT}\n`);
});
