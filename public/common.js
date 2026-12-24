// Shared helpers for BiteLens: daily tracking (unlimited days), rings, toasts, nav
const NB = (() => {
  const LOG_KEY = "bitelens_log";
  const START_KEY = "bitelens_start";
  const GOAL_KEY = "bitelens_goal";
  const RESULT_KEY = "bitelens_last_result";
  const DAY_MS = 86400000;

  // Backwards compatibility helper for legacy storage keys
  const getStored = (key, fallbackKey) => {
    try {
      const val = localStorage.getItem(key);
      if (val !== null) return val;
      if (fallbackKey) {
        const oldVal = localStorage.getItem(fallbackKey);
        if (oldVal !== null) {
          localStorage.setItem(key, oldVal);
          localStorage.removeItem(fallbackKey);
          return oldVal;
        }
      }
    } catch (e) {}
    return null;
  };

  const startOfDay = (t = Date.now()) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

  // Day 1 = the day of your very first scan; Day 2, 3, 4 … follow by calendar date, forever.
  const getStart = () => Number(getStored(START_KEY, "nb_start")) || startOfDay();
  const dayOf = (t = Date.now()) => Math.round((startOfDay(t) - getStart()) / DAY_MS) + 1;
  const currentDay = () => dayOf();
  const dateOfDay = (day) => new Date(getStart() + (day - 1) * DAY_MS);
  const fmtDate = (d) => d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  const fmtTime = (t) => new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

  const getLog = () => { try { return JSON.parse(getStored(LOG_KEY, "nb_log")) || []; } catch { return []; } };
  const saveLog = (log) => localStorage.setItem(LOG_KEY, JSON.stringify(log));

  function addEntry(result) {
    if (!getStored(START_KEY, "nb_start")) localStorage.setItem(START_KEY, startOfDay());
    const log = getLog();
    const entry = {
      id: Date.now(), ts: Date.now(), day: currentDay(),
      name: result.foodName || "Food",
      calories: Math.round(+result.calories || 0),
      protein: Math.round(+result.macros?.protein || 0),
      carbs: Math.round(+result.macros?.carbs || 0),
      fat: Math.round(+result.macros?.fat || 0),
    };
    log.push(entry);
    saveLog(log);
    return entry;
  }
  const deleteEntry = (id) => saveLog(getLog().filter((e) => e.id !== id));
  function clearAll() { localStorage.removeItem(LOG_KEY); localStorage.removeItem(START_KEY); }

  function dayTotals(day) {
    const items = getLog().filter((e) => e.day === day);
    return items.reduce((t, e) => ({
      calories: t.calories + e.calories, protein: t.protein + e.protein,
      carbs: t.carbs + e.carbs, fat: t.fat + e.fat, items,
    }), { calories: 0, protein: 0, carbs: 0, fat: 0, items });
  }
  /** Day numbers that have entries, plus today */
  function activeDays() {
    const set = new Set(getLog().map((e) => e.day));
    set.add(currentDay());
    return [...set].sort((a, b) => a - b);
  }

  const getGoal = () => Number(localStorage.getItem(GOAL_KEY)) || 2000;
  const setGoal = (g) => localStorage.setItem(GOAL_KEY, g);

  function saveResult(data) {
    const json = JSON.stringify(data);
    try { sessionStorage.setItem(RESULT_KEY, json); } catch { localStorage.setItem(RESULT_KEY, json); }
  }
  function loadResult() {
    const raw = sessionStorage.getItem(RESULT_KEY) || localStorage.getItem(RESULT_KEY);
    try { return raw ? JSON.parse(raw) : null; } catch { return null; }
  }

  let ringCount = 0;
  function ring({ size = 170, stroke = 14, id = "", over = false } = {}) {
    const r = (size - stroke) / 2, c = 2 * Math.PI * r, g = `g${++ringCount}`;
    const [a, b] = over ? ["#f87171", "#ef4444"] : ["#16a34a", "#4ade80"];
    return `<svg viewBox="0 0 ${size} ${size}"><defs><linearGradient id="${g}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${a}"/><stop offset="100%" stop-color="${b}"/></linearGradient></defs>
      <circle class="ring-bg" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-width="${stroke}"/>
      <circle class="ring-fg" ${id ? `id="${id}"` : ""} cx="${size / 2}" cy="${size / 2}" r="${r}" stroke="url(#${g})" stroke-width="${stroke}" stroke-dasharray="${c}" stroke-dashoffset="${c}" data-c="${c}"/></svg>`;
  }
  function setRing(el, pct) {
    if (!el) return;
    const c = +el.dataset.c, p = Math.max(0, Math.min(1, pct));
    requestAnimationFrame(() => setTimeout(() => { el.style.strokeDashoffset = c * (1 - p); }, 60));
  }
  function countUp(el, to) {
    if (!el) return;
    el.textContent = Math.round(+to || 0).toLocaleString();
  }

  let toastTimer;
  function toast(msg, type = "") {
    let t = document.querySelector(".toast");
    if (!t) { t = document.createElement("div"); document.body.appendChild(t); }
    t.textContent = msg; t.className = `toast show ${type}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 3600);
  }
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const RATIO_KEY = "bitelens_aspect_ratio";
  const RATIO_MIN_KEY = "bitelens_ratio_min";

  // Early ratio mode setup to prevent layout flash
  try {
    const initialRatio = getStored(RATIO_KEY, "nb_aspect_ratio");
    if (initialRatio === "9-16") document.documentElement.classList.add("mode-9-16");
    else if (initialRatio === "16-9") document.documentElement.classList.add("mode-16-9");
  } catch {}

  function applyRatioMode(ratio) {
    document.documentElement.classList.remove("mode-9-16", "mode-16-9");
    if (ratio === "9-16") document.documentElement.classList.add("mode-9-16");
    else if (ratio === "16-9") document.documentElement.classList.add("mode-16-9");

    document.querySelectorAll(".ratio-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.ratio === ratio);
    });
    window.lenis?.resize();
  }

  function initRatioSwitcher() {
    let existing = document.getElementById("ratioSwitch");
    if (existing) existing.remove();

    const cur = getStored(RATIO_KEY, "nb_aspect_ratio") || "auto";
    const isMin = getStored(RATIO_MIN_KEY, "nb_ratio_min") === "1";

    const wrap = document.createElement("div");
    wrap.id = "ratioSwitch";
    wrap.className = `ratio-switch ${isMin ? "minimized" : ""}`;
    wrap.innerHTML = `
      <div class="ratio-switch-inner" role="toolbar" aria-label="Aspect Ratio Switcher">
        <span class="ratio-label">Ratio:</span>
        <button class="ratio-btn ${cur === "9-16" ? "active" : ""}" data-ratio="9-16" title="Switch to 9:16 Vertical Mobile View"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-1px;margin-right:4px"><rect x="5" y="2" width="14" height="20" rx="2"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line></svg>9:16 Mobile</button>
        <button class="ratio-btn ${cur === "16-9" ? "active" : ""}" data-ratio="16-9" title="Switch to 16:9 Widescreen Desktop View"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-1px;margin-right:4px"><rect x="2" y="3" width="20" height="14" rx="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>16:9 Desktop</button>
        <button class="ratio-btn ${cur === "auto" ? "active" : ""}" data-ratio="auto" title="Auto Responsive based on screen"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-1px;margin-right:4px"><polyline points="23 4 23 10 17 10"></polyline><polyline points="1 20 1 14 7 14"></polyline><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"></path></svg>Auto</button>
        <button class="ratio-toggle-btn" id="ratioToggleBtn" title="Minimize ratio switcher" aria-label="Minimize ratio switcher"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>
      </div>
      <button class="ratio-mini-btn" id="ratioMiniBtn" title="Switch Aspect Ratio (9:16 / 16:9)" aria-label="Open ratio switcher"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"></rect><line x1="3" y1="9" x2="21" y2="9"></line><line x1="9" y1="21" x2="9" y2="9"></line></svg></button>
    `;
    document.body.appendChild(wrap);

    applyRatioMode(cur);

    wrap.querySelectorAll(".ratio-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const val = btn.dataset.ratio;
        localStorage.setItem(RATIO_KEY, val);
        applyRatioMode(val);
      });
    });

    const toggleBtn = wrap.querySelector("#ratioToggleBtn");
    const miniBtn = wrap.querySelector("#ratioMiniBtn");
    toggleBtn?.addEventListener("click", () => {
      wrap.classList.add("minimized");
      localStorage.setItem(RATIO_MIN_KEY, "1");
    });
    miniBtn?.addEventListener("click", () => {
      wrap.classList.remove("minimized");
      localStorage.setItem(RATIO_MIN_KEY, "0");
    });
  }

  const THEME_KEY = "bitelens_theme";
  function getTheme() {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "dark" || saved === "light") return saved;
      return (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
    } catch (e) {
      return "light";
    }
  }

  function applyTheme(theme) {
    const isDark = theme === "dark";
    if (isDark) {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
    try { localStorage.setItem(THEME_KEY, theme); } catch (e) {}

    document.querySelectorAll(".theme-btn").forEach((btn) => {
      btn.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
      btn.setAttribute("title", isDark ? "Switch to light mode" : "Switch to dark mode");
    });
    document.querySelectorAll(".theme-dock-btn").forEach((btn) => {
      const isThisActive = (btn.dataset.theme === theme);
      btn.classList.toggle("active", isThisActive);
      btn.setAttribute("aria-pressed", isThisActive ? "true" : "false");
    });
    document.querySelectorAll(".theme-inline-text").forEach((el) => {
      el.textContent = isDark ? "Light mode" : "Dark mode";
    });
  }

  function toggleTheme() {
    const cur = document.documentElement.classList.contains("dark") ? "dark" : "light";
    applyTheme(cur === "dark" ? "light" : "dark");
  }

  // Initialize theme early
  try {
    applyTheme(getTheme());
  } catch (e) {}

  /** Shared glass menu bar + powered-by banner, injected on every page */
  function mountChrome(active) {
    const host = document.getElementById("chrome");
    if (!host) return;
    const link = (href, key, iconSvg, label) =>
      `<a href="${href}" class="nav-item ${active === key ? "active" : ""}" data-nav="${key}">
        <span class="nav-icon" aria-hidden="true">${iconSvg}</span>
        <span class="nav-text">${label}</span>
      </a>`;

    const iconHome = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><polyline points="9 22 9 12 15 12 15 22"></polyline></svg>`;
    const iconCamera = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle></svg>`;
    const iconChart = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line></svg>`;

    const isDark = document.documentElement.classList.contains("dark");

    host.innerHTML = `
      <div class="nav-wrap"><nav class="nav" id="nav">
        <a href="index.html" class="logo"><picture><source type="image/webp" srcset="logo.webp" /><img src="logo.png" class="logo-mark-img" alt="BiteLens Logo" width="30" height="30" decoding="async" /></picture><span>BiteLens</span></a>
        <div class="nav-links" id="navLinks">
          <span class="nav-glider" id="navGlider" aria-hidden="true"></span>
          ${link("index.html", "home", iconHome, "Home")}
          ${link("scan.html", "scan", iconCamera, "Scan Food")}
          ${link("progress.html", "progress", iconChart, "My Progress")}
          <button class="nav-theme-toggle" id="navThemeToggle" type="button" aria-label="Toggle theme">
            <span class="nav-icon" aria-hidden="true">
              <svg class="nav-sun-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>
              <svg class="nav-moon-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>
            </span>
            <span class="theme-inline-text">${isDark ? "Light mode" : "Dark mode"}</span>
          </button>
        </div>
        <div class="nav-actions">
          <div class="theme-dock" id="themeDock" role="toolbar" aria-label="Theme mode selection">
            <button class="theme-dock-btn ${!isDark ? "active" : ""}" id="themeLightBtn" type="button" data-theme="light" aria-label="Light mode" aria-pressed="${!isDark ? "true" : "false"}" title="Light mode">
              <svg class="theme-dock-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>
            </button>
            <button class="theme-dock-btn ${isDark ? "active" : ""}" id="themeDarkBtn" type="button" data-theme="dark" aria-label="Dark mode" aria-pressed="${isDark ? "true" : "false"}" title="Dark mode">
              <svg class="theme-dock-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>
            </button>
          </div>
          <div id="navAuthArea" class="nav-auth-area"></div>
          <button class="menu-btn" id="menuBtn" aria-label="Menu"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg></button>
        </div>
      </nav></div>`;

    host.querySelectorAll(".theme-dock-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        applyTheme(btn.dataset.theme);
      });
    });
    document.getElementById("navThemeToggle")?.addEventListener("click", toggleTheme);

    const links = document.getElementById("navLinks");
    const glider = document.getElementById("navGlider");
    const items = links.querySelectorAll(".nav-item");
    const activeItem = links.querySelector(".nav-item.active");

    function setGliderPos(target) {
      if (!glider || !target || window.innerWidth <= 860) return;
      items.forEach((i) => i.classList.toggle("is-glided", i === target));
      glider.style.width = target.offsetWidth + "px";
      glider.style.transform = `translateX(${target.offsetLeft}px)`;
      glider.style.opacity = "1";
    }

    function resetGlider() {
      if (window.innerWidth <= 860) {
        if (glider) glider.style.opacity = "0";
        items.forEach((i) => i.classList.remove("is-glided"));
        return;
      }
      if (activeItem) {
        setGliderPos(activeItem);
      } else {
        items.forEach((i) => i.classList.remove("is-glided"));
        if (glider) glider.style.opacity = "0";
      }
    }

    items.forEach((item) => {
      item.addEventListener("mouseenter", () => setGliderPos(item));
      item.addEventListener("focus", () => setGliderPos(item));
    });

    links.addEventListener("mouseleave", resetGlider);
    setTimeout(resetGlider, 100);
    window.addEventListener("resize", resetGlider);

    const menuBtn = document.getElementById("menuBtn");
    menuBtn?.addEventListener("click", () => links.classList.toggle("open"));
    links?.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => links.classList.remove("open")));
    const nav = document.getElementById("nav");
    const onScroll = () => nav.classList.toggle("scrolled", scrollY > 20);
    addEventListener("scroll", onScroll, { passive: true }); onScroll();
    document.addEventListener("click", (e) => {
      if (nav && !nav.contains(e.target)) links.classList.remove("open");
    });
    initRatioSwitcher();
    renderNavAuth();
    initAuth();
  }

  // --- Email + Gmail OTP Auth State, Persistent Auto-Resume & Onboarding ---
  const SAVED_ACCOUNTS_KEY = "bitelens_saved_accounts";
  const ACTIVE_ACCOUNT_KEY = "bitelens_active_account";
  let authUser = null;
  let authLoaded = false;
  let cooldownTimer = null;
  let botToken = "";

  async function ensureBotToken(forceRefresh = false) {
    if (botToken && !forceRefresh) return botToken;
    try {
      const r = await fetch("/api/bot-token", { credentials: "same-origin", cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.botToken) botToken = d.botToken;
    } catch {}
    return botToken;
  }

  function setActiveAccount(user, rememberToken) {
    if (!user?.email || !rememberToken) return;
    try {
      localStorage.setItem(ACTIVE_ACCOUNT_KEY, JSON.stringify({ email: user.email, rememberToken }));
    } catch {}
  }

  function getActiveAccount() {
    try {
      const obj = JSON.parse(localStorage.getItem(ACTIVE_ACCOUNT_KEY) || "null");
      return obj && obj.email && obj.rememberToken ? obj : null;
    } catch {
      return null;
    }
  }

  function clearActiveAccount() {
    try { localStorage.removeItem(ACTIVE_ACCOUNT_KEY); } catch {}
  }

  function pickInitials(fullName, email) {
    const clean = String(fullName || "").trim().replace(/[^a-zA-Z\s'-]/g, " ").replace(/\s+/g, " ").trim();
    if (clean) {
      const words = clean.split(" ").filter(Boolean);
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

  function getSavedAccounts() {
    try {
      const arr = JSON.parse(localStorage.getItem(SAVED_ACCOUNTS_KEY) || "[]");
      return Array.isArray(arr) ? arr.filter((a) => a && a.email && a.rememberToken) : [];
    } catch {
      return [];
    }
  }

  function saveAccountLocally(user, rememberToken) {
    if (!user?.email || !rememberToken) return;
    setActiveAccount(user, rememberToken);
    const list = getSavedAccounts().filter((a) => a.email !== user.email);
    list.unshift({
      email: user.email,
      fullName: user.fullName || "",
      initials: user.initials || pickInitials(user.fullName, user.email),
      rememberToken,
    });
    try { localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(list.slice(0, 5))); } catch {}
  }

  function removeSavedAccount(email) {
    const list = getSavedAccounts().filter((a) => a.email !== email);
    try { localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(list)); } catch {}
  }

  function renderNavAuth() {
    const area = document.getElementById("navAuthArea");
    if (!area) return;
    if (!authLoaded) {
      area.innerHTML = "";
      return;
    }
    if (authUser) {
      const initials = authUser.initials || pickInitials(authUser.fullName, authUser.email);
      const displayName = authUser.fullName || authUser.email.split("@")[0];
      const statusText = authUser.plan === "pro"
        ? "Pro · Cooking Oil & Unlimited Tracking"
        : (authUser.isTrialExpired
            ? "7-day free tracking ended"
            : `Day ${Math.min(authUser.daysUsed, authUser.trialLimitDays)} of ${authUser.trialLimitDays} Free Live Tracking`);

      area.innerHTML = `
        <div class="nav-user-cluster">
          <div class="nav-bell-wrap">
            <button type="button" class="nav-bell-btn" id="navBellBtn" aria-label="Account alerts" aria-expanded="false">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>
              <span class="nav-bell-dot" aria-hidden="true"></span>
            </button>
            <div class="nav-popover" id="navBellMenu" hidden>
              <div class="nav-popover-title">Account Status</div>
              <p class="nav-popover-sub">${esc(statusText)}</p>
              <a href="progress.html" class="nav-popover-link">View 7-day live tracking</a>
            </div>
          </div>

          <div class="nav-avatar-wrap">
            <button type="button" class="nav-avatar-btn" id="navAvatarBtn" aria-label="${esc(displayName)} account menu" aria-expanded="false" title="${esc(displayName)}">${esc(initials)}</button>
            <div class="nav-popover" id="navProfileMenu" hidden>
              <div class="nav-profile-head">
                <span class="nav-avatar-sm">${esc(initials)}</span>
                <div class="nav-profile-meta">
                  <strong>${esc(displayName)}</strong>
                  <small>${esc(authUser.email)}</small>
                </div>
              </div>
              <div class="nav-popover-badge">${esc(authUser.plan === "pro" ? "Pro Plan" : `Free · Day ${Math.min(authUser.daysUsed, authUser.trialLimitDays)}/${authUser.trialLimitDays}`)}</div>
              ${authUser.age && authUser.sex ? `<div class="nav-popover-details">${esc(authUser.age)} yrs · ${esc(authUser.sex)}</div>` : ""}
              <button type="button" class="nav-popover-item" id="navEditProfileBtn">Edit name, age &amp; sex</button>
              <button type="button" class="nav-popover-item danger" id="navLogoutBtn">Log out</button>
            </div>
          </div>
        </div>`;

      const bellBtn = document.getElementById("navBellBtn");
      const bellMenu = document.getElementById("navBellMenu");
      const avatarBtn = document.getElementById("navAvatarBtn");
      const profileMenu = document.getElementById("navProfileMenu");

      bellBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        const open = bellMenu.hidden;
        if (profileMenu) profileMenu.hidden = true;
        bellMenu.hidden = !open;
        bellBtn.setAttribute("aria-expanded", String(open));
      });
      avatarBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        const open = profileMenu.hidden;
        if (bellMenu) bellMenu.hidden = true;
        profileMenu.hidden = !open;
        avatarBtn.setAttribute("aria-expanded", String(open));
      });
      document.addEventListener("click", () => {
        if (bellMenu) bellMenu.hidden = true;
        if (profileMenu) profileMenu.hidden = true;
      });
      document.getElementById("navEditProfileBtn")?.addEventListener("click", () => {
        profileMenu.hidden = true;
        openAuthModal({ required: false, step: "profile" });
      });
      document.getElementById("navLogoutBtn")?.addEventListener("click", logout);
    } else {
      area.innerHTML = `
        <div class="nav-guest-btns">
          <button type="button" class="nav-pill-login" id="navLoginBtn">Log in</button>
          <button type="button" class="nav-pill-signup" id="navSignupBtn">Sign up for free</button>
        </div>`;
      document.getElementById("navLoginBtn")?.addEventListener("click", () => openAuthModal({ required: false, step: "start" }));
      document.getElementById("navSignupBtn")?.addEventListener("click", () => openAuthModal({ required: false, step: "start" }));
    }
  }

  function ensureAuthModal() {
    let backdrop = document.getElementById("authModalBackdrop");
    if (backdrop) return backdrop;
    backdrop = document.createElement("div");
    backdrop.id = "authModalBackdrop";
    backdrop.className = "auth-backdrop";
    backdrop.hidden = true;

    const googleSvg = `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>`;

    backdrop.innerHTML = `
      <div class="auth-modal auth-modal-sleek" role="dialog" aria-modal="true" aria-labelledby="authModalTitle">
        <button type="button" class="auth-close-btn" id="authCloseBtn" aria-label="Close">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>

        <!-- STEP 1: Login or Sign up (matches uploaded screenshot) -->
        <div id="authStepStart">
          <h2 id="authModalTitle" class="auth-center-title">Log in or sign up</h2>
          <p class="auth-center-sub">Track calories, macros, and 7-day live progress from a single meal photo.</p>

          <button type="button" class="auth-google-btn" id="authGoogleBtn">
            ${googleSvg}
            <span>Continue with Google</span>
          </button>

          <div class="auth-saved-accounts" id="authSavedAccounts" hidden></div>

          <div class="auth-or-divider"><span>OR</span></div>

          <form id="authEmailForm" class="auth-form">
            <label for="authEmailInput" class="sr-only">Email address</label>
            <input id="authEmailInput" type="email" class="auth-pill-input" placeholder="Email address" autocomplete="email" required />
            <input id="authHpInput" type="text" name="company_website" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;" />
            <p class="auth-msg" id="authEmailMsg" role="alert"></p>
            <button type="submit" class="auth-continue-btn" id="authSendBtn">Continue</button>
          </form>
        </div>

        <!-- STEP 2: 6-digit Gmail OTP Verification -->
        <form id="authOtpForm" class="auth-form" hidden>
          <h2 class="auth-center-title">Enter verification code</h2>
          <div class="auth-sent-banner" id="authSentBanner"></div>
          <div class="auth-dev-banner" id="authDevBanner" hidden></div>
          <label for="authOtpInput" class="auth-label">6-digit code</label>
          <input id="authOtpInput" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" class="auth-pill-input auth-otp-input" placeholder="000000" autocomplete="one-time-code" required />
          <p class="auth-msg" id="authOtpMsg" role="alert"></p>
          <button type="submit" class="auth-continue-btn" id="authVerifyBtn">Verify &amp; Continue</button>
          <div class="auth-otp-actions">
            <button type="button" class="auth-text-btn" id="authResendBtn" disabled>Resend OTP</button>
            <button type="button" class="auth-text-btn" id="authChangeEmailBtn">Use another email</button>
          </div>
        </form>

        <!-- STEP 3: New User Onboarding (Full Name, Age, Sex -> computes initials) -->
        <form id="authProfileForm" class="auth-form" hidden>
          <h2 class="auth-center-title">Tell us about you</h2>
          <p class="auth-center-sub">We pick your menu avatar initials from your full name and personalize your goals.</p>

          <div class="auth-name-row">
            <span class="auth-avatar-preview" id="authAvatarPreview" title="Your menu initials">U</span>
            <div class="auth-field-grow">
              <label for="authNameInput" class="auth-label">Full name</label>
              <input id="authNameInput" type="text" class="auth-pill-input" placeholder="e.g. Nikhil Mehta" autocomplete="name" maxlength="80" required />
            </div>
          </div>

          <div class="auth-two-col">
            <div>
              <label for="authAgeInput" class="auth-label">Age</label>
              <input id="authAgeInput" type="number" class="auth-pill-input" placeholder="25" min="10" max="115" required />
            </div>
            <div>
              <span class="auth-label">Sex</span>
              <div class="auth-sex-group" role="radiogroup" aria-label="Sex">
                <button type="button" class="auth-sex-btn active" data-sex="Male">Male</button>
                <button type="button" class="auth-sex-btn" data-sex="Female">Female</button>
                <button type="button" class="auth-sex-btn" data-sex="Other">Other</button>
              </div>
              <input type="hidden" id="authSexInput" value="Male" />
            </div>
          </div>

          <p class="auth-msg" id="authProfileMsg" role="alert"></p>
          <button type="submit" class="auth-continue-btn" id="authProfileSaveBtn">Save &amp; Start Tracking</button>
        </form>
      </div>
    `;
    document.body.appendChild(backdrop);

    const stepStart = document.getElementById("authStepStart");
    const emailForm = document.getElementById("authEmailForm");
    const otpForm = document.getElementById("authOtpForm");
    const profileForm = document.getElementById("authProfileForm");
    const googleBtn = document.getElementById("authGoogleBtn");
    const savedAccountsBox = document.getElementById("authSavedAccounts");
    const emailInput = document.getElementById("authEmailInput");
    const hpInput = document.getElementById("authHpInput");
    const otpInput = document.getElementById("authOtpInput");
    const nameInput = document.getElementById("authNameInput");
    const ageInput = document.getElementById("authAgeInput");
    const sexInput = document.getElementById("authSexInput");
    const avatarPreview = document.getElementById("authAvatarPreview");
    const emailMsg = document.getElementById("authEmailMsg");
    const otpMsg = document.getElementById("authOtpMsg");
    const profileMsg = document.getElementById("authProfileMsg");
    const sendBtn = document.getElementById("authSendBtn");
    const verifyBtn = document.getElementById("authVerifyBtn");
    const profileSaveBtn = document.getElementById("authProfileSaveBtn");
    const resendBtn = document.getElementById("authResendBtn");
    const changeBtn = document.getElementById("authChangeEmailBtn");
    const sentBanner = document.getElementById("authSentBanner");
    const devBanner = document.getElementById("authDevBanner");
    let pendingEmail = "";

    function showModalStep(step) {
      stepStart.hidden = step !== "start";
      otpForm.hidden = step !== "otp";
      profileForm.hidden = step !== "profile";
      if (step === "profile" && authUser) {
        nameInput.value = authUser.fullName || "";
        ageInput.value = authUser.age || "";
        const s = authUser.sex || "Male";
        sexInput.value = s;
        profileForm.querySelectorAll(".auth-sex-btn").forEach((b) => {
          b.classList.toggle("active", b.dataset.sex === s);
        });
        avatarPreview.textContent = pickInitials(nameInput.value, authUser.email);
      }
    }
    backdrop._showStep = showModalStep;

    nameInput.addEventListener("input", () => {
      avatarPreview.textContent = pickInitials(nameInput.value, authUser?.email || "");
    });
    profileForm.querySelectorAll(".auth-sex-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        sexInput.value = btn.dataset.sex;
        profileForm.querySelectorAll(".auth-sex-btn").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });

    const renderSavedAccountsList = () => {
      const saved = getSavedAccounts();
      if (!saved.length) {
        savedAccountsBox.hidden = true;
        return false;
      }
      savedAccountsBox.hidden = false;
      savedAccountsBox.innerHTML = `
        <div class="auth-saved-title">Saved Google / Email accounts</div>
        ${saved.map((acc) => `
          <button type="button" class="auth-saved-row" data-email="${esc(acc.email)}">
            <span class="nav-avatar-sm">${esc(acc.initials)}</span>
            <span class="auth-saved-info">
              <strong>${esc(acc.fullName || acc.email.split("@")[0])}</strong>
              <small>${esc(acc.email)}</small>
            </span>
            <span class="auth-saved-tag">Continue</span>
          </button>`).join("")}
        <button type="button" class="auth-text-btn auth-other-email" id="authOtherEmailBtn">Use another email address</button>
      `;
      savedAccountsBox.querySelectorAll(".auth-saved-row").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const acc = saved.find((a) => a.email === btn.dataset.email);
          if (!acc) return;
          emailMsg.textContent = "";
          btn.disabled = true;
          try {
            const res = await fetch("/api/auth/google-resume", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ rememberToken: acc.rememberToken }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
              removeSavedAccount(acc.email);
              renderSavedAccountsList();
              emailInput.value = acc.email;
              throw new Error(data.error || "Please verify your email with an OTP.");
            }
            authUser = data.user;
            authLoaded = true;
            if (data.rememberToken) saveAccountLocally(authUser, data.rememberToken);
            renderNavAuth();
            window.dispatchEvent(new CustomEvent("bitelens:auth", { detail: authUser }));
            if (!authUser.profileCompleted) {
              showModalStep("profile");
            } else {
              closeAuthModal();
              toast(`Welcome back, ${authUser.fullName || authUser.email}`);
            }
          } catch (err) {
            emailMsg.textContent = err.message;
            btn.disabled = false;
          }
        });
      });
      document.getElementById("authOtherEmailBtn")?.addEventListener("click", () => {
        savedAccountsBox.hidden = true;
        emailInput.value = "";
        emailInput.focus();
      });
      return true;
    };

    googleBtn.addEventListener("click", () => {
      emailMsg.textContent = "";
      const hasSaved = renderSavedAccountsList();
      if (!hasSaved) {
        emailMsg.style.color = "var(--green)";
        emailMsg.textContent = "First time here? Enter your Gmail address below to log in with a 6-digit code.";
        emailInput.focus();
      }
    });

    const startCooldown = (sec = 30) => {
      clearInterval(cooldownTimer);
      let left = sec;
      resendBtn.disabled = true;
      resendBtn.textContent = `Resend OTP in ${left}s`;
      cooldownTimer = setInterval(() => {
        left -= 1;
        if (left <= 0) {
          clearInterval(cooldownTimer);
          resendBtn.disabled = false;
          resendBtn.textContent = "Resend OTP";
        } else {
          resendBtn.textContent = `Resend OTP in ${left}s`;
        }
      }, 1000);
    };

    const requestOtp = async (email) => {
      emailMsg.style.color = "";
      emailMsg.textContent = "";
      otpMsg.textContent = "";
      sendBtn.disabled = true;
      sendBtn.textContent = "Sending OTP…";
      resendBtn.disabled = true;
      try {
        let token = await ensureBotToken(false);
        const sendReq = (bt) => fetch("/api/auth/request-otp", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, _gotcha: hpInput ? hpInput.value : "", botToken: bt }),
        });
        let res = await sendReq(token);
        let data = await res.json().catch(() => ({}));
        if (res.status === 403 && data.refreshBotToken) {
          token = await ensureBotToken(true);
          res = await sendReq(token);
          data = await res.json().catch(() => ({}));
        }
        if (!res.ok) throw new Error(data.error || "Could not send OTP.");
        pendingEmail = data.email || email;
        showModalStep("otp");
        sentBanner.innerHTML = data.delivery === "gmail"
          ? `We sent a 6-digit code to <strong>${esc(pendingEmail)}</strong>. Check your Gmail inbox.`
          : `OTP generated for <strong>${esc(pendingEmail)}</strong>.`;
        if (data.devOtp) {
          devBanner.hidden = false;
          devBanner.innerHTML = `Localhost preview mode (set <code>GMAIL_USER</code> &amp; <code>GMAIL_APP_PASSWORD</code> in <code>.env</code> for live Gmail delivery). Test OTP: <strong>${esc(data.devOtp)}</strong>`;
        } else {
          devBanner.hidden = true;
          devBanner.textContent = "";
        }
        otpInput.value = "";
        setTimeout(() => otpInput.focus(), 40);
        startCooldown(data.cooldownSeconds || 30);
      } catch (err) {
        emailMsg.textContent = err.message;
        otpMsg.textContent = err.message;
      } finally {
        sendBtn.disabled = false;
        sendBtn.textContent = "Continue";
      }
    };

    emailForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const em = emailInput.value.trim();
      if (!em) return;
      requestOtp(em);
    });

    resendBtn.addEventListener("click", () => {
      if (pendingEmail) requestOtp(pendingEmail);
    });

    changeBtn.addEventListener("click", () => {
      clearInterval(cooldownTimer);
      showModalStep("start");
      emailMsg.textContent = "";
      otpMsg.textContent = "";
      setTimeout(() => emailInput.focus(), 40);
    });

    otpForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = otpInput.value.replace(/\s+/g, "");
      if (!/^\d{6}$/.test(code)) {
        otpMsg.textContent = "Enter the 6-digit OTP code.";
        return;
      }
      otpMsg.textContent = "";
      verifyBtn.disabled = true;
      verifyBtn.textContent = "Verifying…";
      try {
        const res = await fetch("/api/auth/verify-otp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: pendingEmail, code }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Invalid OTP code.");
        authUser = data.user;
        authLoaded = true;
        if (data.rememberToken) saveAccountLocally(authUser, data.rememberToken);
        renderNavAuth();
        window.dispatchEvent(new CustomEvent("bitelens:auth", { detail: authUser }));

        if (!authUser.profileCompleted) {
          showModalStep("profile");
          setTimeout(() => nameInput.focus(), 50);
        } else {
          closeAuthModal();
          toast(`Welcome back, ${authUser.fullName || authUser.email}`);
        }
      } catch (err) {
        otpMsg.textContent = err.message;
      } finally {
        verifyBtn.disabled = false;
        verifyBtn.textContent = "Verify & Continue";
      }
    });

    profileForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      profileMsg.textContent = "";
      profileSaveBtn.disabled = true;
      profileSaveBtn.textContent = "Saving…";
      try {
        const res = await fetch("/api/auth/profile", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fullName: nameInput.value.trim(),
            age: Number(ageInput.value),
            sex: sexInput.value,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Could not save profile.");
        authUser = data.user;
        if (data.rememberToken) saveAccountLocally(authUser, data.rememberToken);
        renderNavAuth();
        closeAuthModal();
        toast(`Welcome, ${authUser.fullName}!`);
        window.dispatchEvent(new CustomEvent("bitelens:auth", { detail: authUser }));
      } catch (err) {
        profileMsg.textContent = err.message;
      } finally {
        profileSaveBtn.disabled = false;
        profileSaveBtn.textContent = "Save & Start Tracking";
      }
    });

    document.getElementById("authCloseBtn").addEventListener("click", () => {
      if (backdrop.dataset.required !== "true") {
        try { sessionStorage.setItem("bitelens_auth_dismissed", "1"); } catch {}
        closeAuthModal();
      }
    });
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop && backdrop.dataset.required !== "true") {
        try { sessionStorage.setItem("bitelens_auth_dismissed", "1"); } catch {}
        closeAuthModal();
      }
    });

    return backdrop;
  }

  function openAuthModal({ required = false, step = "start" } = {}) {
    const backdrop = ensureAuthModal();
    backdrop.dataset.required = required ? "true" : "false";
    const closeBtn = document.getElementById("authCloseBtn");
    if (closeBtn) closeBtn.hidden = required && step !== "profile";
    if (backdrop._showStep) backdrop._showStep(step);
    backdrop.hidden = false;
    requestAnimationFrame(() => backdrop.classList.add("open"));
    const focusEl = step === "profile"
      ? document.getElementById("authNameInput")
      : (step === "otp" ? document.getElementById("authOtpInput") : document.getElementById("authEmailInput"));
    setTimeout(() => focusEl?.focus(), 60);
  }

  function closeAuthModal() {
    const backdrop = document.getElementById("authModalBackdrop");
    if (!backdrop) return;
    backdrop.classList.remove("open");
    backdrop.hidden = true;
  }

  async function logout() {
    const loggedOutEmail = authUser?.email;
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    clearActiveAccount();
    if (loggedOutEmail) removeSavedAccount(loggedOutEmail);
    authUser = null;
    try { sessionStorage.removeItem("bitelens_auth_dismissed"); } catch {}
    renderNavAuth();
    toast("Logged out");
    window.dispatchEvent(new CustomEvent("bitelens:auth", { detail: null }));
    if (location.pathname.includes("scan") || location.pathname.includes("progress")) {
      openAuthModal({ required: true, step: "start" });
    }
  }

  let authInitPromise = null;
  function initAuth() {
    if (authInitPromise) return authInitPromise;
    authInitPromise = fetch("/api/auth/me", { credentials: "same-origin", cache: "no-store" })
      .then((r) => r.json())
      .then(async (data) => {
        if (data.botToken) botToken = data.botToken;
        if (data.authenticated && data.user) {
          authUser = data.user;
          if (data.rememberToken) saveAccountLocally(authUser, data.rememberToken);
        } else {
          const activeAcc = getActiveAccount();
          if (activeAcc) {
            try {
              const resumeRes = await fetch("/api/auth/google-resume", {
                method: "POST",
                credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ rememberToken: activeAcc.rememberToken }),
              });
              const resumed = await resumeRes.json().catch(() => ({}));
              if (resumeRes.ok && resumed.user) {
                authUser = resumed.user;
                if (resumed.rememberToken) saveAccountLocally(authUser, resumed.rememberToken);
              } else if (resumeRes.status === 401 || resumeRes.status === 400) {
                clearActiveAccount();
                removeSavedAccount(activeAcc.email);
                authUser = null;
              } else {
                authUser = null;
              }
            } catch {
              authUser = null;
            }
          } else {
            authUser = null;
          }
        }

        authLoaded = true;
        renderNavAuth();
        window.dispatchEvent(new CustomEvent("bitelens:auth", { detail: authUser }));

        const isProtectedPage = location.pathname.includes("scan") || location.pathname.includes("progress");
        let dismissed = false;
        try { dismissed = sessionStorage.getItem("bitelens_auth_dismissed") === "1"; } catch {}
        if (!authUser) {
          if (isProtectedPage) {
            openAuthModal({ required: true, step: "start" });
          } else if (!dismissed) {
            openAuthModal({ required: false, step: "start" });
          }
        } else if (!authUser.profileCompleted) {
          openAuthModal({ required: isProtectedPage, step: "profile" });
        }
        return authUser;
      })
      .catch(() => null);
    return authInitPromise;
  }

  function initKword() {
    const el = document.querySelector(".kword");
    if (!el || el._kwordInit) return;
    el._kwordInit = true;
    const inner = el.querySelector(".kword__inner");
    const footer = el.closest(".site-footer") || el;

    // Staggered letter reveal & live breathe activation matching silent-hostels
    const obs = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        el.classList.add("is-in");
        setTimeout(() => el.classList.add("is-live"), 1500);
        obs.disconnect();
      }
    }, { threshold: 0.15 });
    obs.observe(el);

    // Scroll skew physics matching silent-hostels
    let e = window.scrollY, i = 0, a = false;
    const o = () => {
      if (!a) return;
      const t = window.scrollY;
      i += (t - e - i) * 0.12;
      e = t;
      const s = Math.max(-8, Math.min(8, -i * 0.35));
      if (inner) inner.style.transform = `skewX(${s}deg)`;
      requestAnimationFrame(o);
    };

    const s = new IntersectionObserver(([t]) => {
      if (t.isIntersecting && !a) {
        a = true;
        e = window.scrollY;
        requestAnimationFrame(o);
      } else if (!t.isIntersecting) {
        a = false;
      }
    });
    s.observe(footer);
  }

  let lenisInstance = null;
  function initLenis() {
    if (typeof Lenis === "undefined") return;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    try {
      lenisInstance = new Lenis({
        lerp: 0.09,
        duration: 1.2,
        smoothWheel: true,
        wheelMultiplier: 1.0,
        touchMultiplier: 1.15,
        infinite: false,
        autoRaf: true
      });

      window.lenis = lenisInstance;

      document.querySelectorAll('a[href^="#"]').forEach((anchor) => {
        anchor.addEventListener("click", (e) => {
          const href = anchor.getAttribute("href");
          if (!href || href === "#") return;
          const target = href === "#top" ? 0 : document.querySelector(href);
          if (target !== null && target !== undefined) {
            e.preventDefault();
            lenisInstance.scrollTo(target, { offset: 0, duration: 1.2 });
          }
        });
      });
    } catch (err) {
      console.warn("Lenis init skipped:", err);
    }
  }

  document.documentElement.classList.add('js');

  const onReady = () => {
    initLenis();
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: 0.12 });
    document.querySelectorAll(".reveal, .reveal-card").forEach((el) => io.observe(el));
    initKword();

    const host = document.getElementById("chrome");
    if (host && (!host.children || host.children.length === 0)) {
      const p = location.pathname.includes("scan") ? "scan" : location.pathname.includes("progress") ? "progress" : "home";
      mountChrome(p);
    }

    document.querySelectorAll(".back-to-top").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        if (window.lenis) {
          window.lenis.scrollTo(0, { duration: 1.2 });
        } else {
          window.scrollTo({ top: 0, behavior: "smooth" });
        }
      });
    });
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", onReady);
  } else {
    onReady();
  }

  return { currentDay, dayOf, dateOfDay, fmtDate, fmtTime, getLog, addEntry, deleteEntry, clearAll, dayTotals, activeDays, getGoal, setGoal, saveResult, loadResult, ring, setRing, countUp, toast, esc, mountChrome, applyRatioMode, getTheme, setTheme: applyTheme, toggleTheme, initKword, initLenis, lenis: () => lenisInstance, getUser: () => authUser, getBotToken: ensureBotToken, openAuthModal, closeAuthModal, logout, initAuth };
})();

if (typeof window !== "undefined") {
  window.BiteLens = NB;
  window.BL = NB;
  window.NB = NB;

  const host = document.getElementById("chrome");
  if (host && (!host.children || host.children.length === 0)) {
    const p = location.pathname.includes("scan") ? "scan" : location.pathname.includes("progress") ? "progress" : "home";
    NB.mountChrome(p);
  }
}
