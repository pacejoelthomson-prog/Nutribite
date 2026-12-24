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
const SECRET_FILE = path.join(DATA_DIR, "secret.key");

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

function recordBotBlock(req, reason) {
  console.warn(`[BiteLens BotGuard] Blocked request (${sanitizeLogText(reason)}) from ${getClientIp(req)}`);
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
      const ver = Number(user.tokenVersion) || 0;
      const refreshedToken = signSession(user.email, ver, user);
      return sendJsonWithHeaders(res, 200, {
        authenticated: true,
        gmailConfigured: GMAIL_CONFIGURED,
        botToken,
        user: publicUserView(user),
        rememberToken: signRememberToken(user.email, ver, user),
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

      try {
        const mailResult = await sendOtpEmail(email, code);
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
      const user = getOrCreateUser(email);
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
      const activeUser = user;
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

server.listen(PORT, "0.0.0.0", () => {
  console.log(`\n🔍  BiteLens running at http://localhost:${PORT}\n`);
});
