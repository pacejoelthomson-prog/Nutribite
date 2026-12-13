// BiteLens Owner Live Dashboard: fetches real server metrics and authenticated user lists
(() => {
  const $ = (id) => document.getElementById(id);
  const gate = $("adminGate");
  const dash = $("adminDash");
  const loginForm = $("adminLoginForm");
  const keyInput = $("adminKeyInput");
  const unlockBtn = $("adminUnlockBtn");
  const loginErr = $("adminLoginErr");
  const setupHint = $("adminSetupHint");

  const liveBadge = $("liveBadge");
  const liveBadgeText = $("liveBadgeText");
  const toggleAutoBtn = $("toggleAutoBtn");
  const refreshBtn = $("refreshBtn");
  const logoutBtn = $("adminLogoutBtn");
  const themeBtn = $("themeBtn");

  const statusStrip = $("statusStrip");
  const kpiGrid = $("kpiGrid");
  const usersCountLabel = $("usersCountLabel");
  const userSearchInput = $("userSearchInput");
  const usersTableBody = $("usersTableBody");
  const otpTableBody = $("otpTableBody");
  const eventsFeed = $("eventsFeed");
  const lastUpdatedText = $("lastUpdatedText");
  const storageNote = $("storageNote");

  let autoRefresh = true;
  let pollTimer = null;
  let latestData = null;

  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));

  function syncThemeLabel() {
    const isDark = document.documentElement.classList.contains("dark");
    themeBtn.textContent = isDark ? "Light mode" : "Dark mode";
  }
  syncThemeLabel();
  themeBtn.addEventListener("click", () => {
    const nextDark = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", nextDark);
    try { localStorage.setItem("bitelens_theme", nextDark ? "dark" : "light"); } catch {}
    syncThemeLabel();
  });

  function fmtRelative(ts) {
    if (!ts) return "Never";
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 10) return "Just now";
    if (diffSec < 60) return `${diffSec}s ago`;
    const min = Math.floor(diffSec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 48) return `${hr}h ago`;
    return new Date(ts).toLocaleDateString();
  }

  function fmtUptime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m ${s % 60}s`;
  }

  function renderUsersTable() {
    if (!latestData) return;
    const q = (userSearchInput.value || "").trim().toLowerCase();
    const list = (latestData.users || []).filter((u) => {
      if (!q) return true;
      return String(u.email || "").toLowerCase().includes(q) ||
        String(u.fullName || "").toLowerCase().includes(q);
    });
    usersCountLabel.textContent = String(latestData.users.length);
    if (!list.length) {
      usersTableBody.innerHTML = `<tr><td colspan="8" class="adm-empty">${
        latestData.users.length
          ? "No users match that filter."
          : "No users have verified &amp; logged in yet. Real users will appear here live as soon as they verify an OTP."
      }</td></tr>`;
      return;
    }

    usersTableBody.innerHTML = list.map((u) => {
      const statusHtml = u.isActiveNow
        ? `<span class="adm-badge live">Active now</span>`
        : (u.isLoggedOut
            ? `<span class="adm-badge">Signed out · ${esc(fmtRelative(u.lastSeenAt))}</span>`
            : `<span class="adm-badge">Seen ${esc(fmtRelative(u.lastSeenAt))}</span>`);
      const planText = u.plan === "pro"
        ? `<span class="adm-badge live">Pro</span>`
        : `<span class="adm-badge">Free · Day ${Math.min(u.daysUsed, u.trialLimitDays)}/${u.trialLimitDays}</span>`;
      const profileText = u.profileCompleted
        ? `${esc(u.age)} yrs · ${esc(u.sex)}`
        : `<span style="color:var(--muted)">Incomplete</span>`;

      return `
        <tr>
          <td>
            <div class="adm-user-cell">
              <span class="adm-avatar">${esc(u.initials || "U")}</span>
              <strong>${esc(u.fullName || "(No name yet)")}</strong>
            </div>
          </td>
          <td>${esc(u.email)}</td>
          <td>${statusHtml}</td>
          <td>${planText}</td>
          <td>${Number(u.loginCount) || 0}</td>
          <td>${Number(u.scansCount) || 0}</td>
          <td>${profileText}</td>
          <td>${esc(u.createdAt ? new Date(u.createdAt).toLocaleString() : "—")}</td>
        </tr>`;
    }).join("");
  }

  function renderDashboard(data) {
    latestData = data;
    const s = data.summary || {};

    lastUpdatedText.textContent = `Updated ${new Date(data.serverTime).toLocaleTimeString()} · Server uptime ${fmtUptime(data.uptimeSeconds)}`;

    statusStrip.innerHTML = `
      <span class="adm-chip"><span class="adm-chip-dot ${data.gmailConfigured ? "" : "warn"}"></span>Gmail OTP: ${data.gmailConfigured ? "Configured" : "Not configured"}</span>
      <span class="adm-chip"><span class="adm-chip-dot ${data.geminiConfigured ? "" : "warn"}"></span>Gemini AI: ${data.geminiConfigured ? "Configured" : "Missing key"}</span>
      <span class="adm-chip"><span class="adm-chip-dot ${data.sessionSecretConfigured || !data.isProdEnv ? "" : "warn"}"></span>Session Secret: ${data.sessionSecretConfigured ? "Persistent env" : (data.isProdEnv ? "Missing SESSION_SECRET env" : "Local key file")}</span>
      <span class="adm-chip">Environment: ${data.isProdEnv ? "Production (Render)" : "Localhost"}</span>
      <span class="adm-chip">Started: ${esc(new Date(data.serverStartedAt).toLocaleString())}</span>
    `;

    kpiGrid.innerHTML = `
      <div class="adm-kpi">
        <div class="adm-kpi-lbl">Signed-Up Gmail Users</div>
        <div class="adm-kpi-val">${Number(s.totalSignedUpUsers) || 0}</div>
        <div class="adm-kpi-sub">${Number(s.proUsers) || 0} Pro · ${Number(s.freeUsers) || 0} Free</div>
      </div>
      <div class="adm-kpi">
        <div class="adm-kpi-lbl">Active Users (15m)</div>
        <div class="adm-kpi-val">${Number(s.activeUsers15m) || 0}</div>
        <div class="adm-kpi-sub">${Number(s.activeUsers24h) || 0} active in last 24h</div>
      </div>
      <div class="adm-kpi">
        <div class="adm-kpi-lbl">OTP Requests Generated</div>
        <div class="adm-kpi-val">${Number(s.otpRequestedTotal) || 0}</div>
        <div class="adm-kpi-sub">${Number(s.uniqueOtpRequesters) || 0} unique emails</div>
      </div>
      <div class="adm-kpi">
        <div class="adm-kpi-lbl">Gmail OTPs Delivered</div>
        <div class="adm-kpi-val">${Number(s.otpSentGmailTotal) || 0}</div>
        <div class="adm-kpi-sub">${Number(s.otpVerifiedTotal) || 0} verified · ${Number(s.otpSendFailedTotal) || 0} failed</div>
      </div>
      <div class="adm-kpi">
        <div class="adm-kpi-lbl">Food Scans Run</div>
        <div class="adm-kpi-val">${Number(s.scansTotal) || 0}</div>
        <div class="adm-kpi-sub">${s.lastScanAt ? `Last scan ${esc(fmtRelative(s.lastScanAt))}` : "No scans yet"}</div>
      </div>
    `;

    renderUsersTable();

    const reqRows = data.otpRequestsByEmail || [];
    if (!reqRows.length) {
      otpTableBody.innerHTML = `<tr><td colspan="4" class="adm-empty">No OTP requests generated yet.</td></tr>`;
    } else {
      otpTableBody.innerHTML = reqRows.map((row) => {
        const cls = row.lastStatus === "failed" ? "err" : (row.lastStatus === "sent_gmail" ? "live" : "");
        return `
          <tr>
            <td>${esc(row.email)}</td>
            <td><strong>${Number(row.count) || 0}</strong></td>
            <td><span class="adm-badge ${cls}">${esc(row.lastStatus)}</span></td>
            <td>${esc(fmtRelative(row.lastRequestedAt))}</td>
          </tr>`;
      }).join("");
    }

    const events = data.recentEvents || [];
    if (!events.length) {
      eventsFeed.innerHTML = `<li class="adm-empty">No live events recorded yet.</li>`;
    } else {
      eventsFeed.innerHTML = events.map((ev) => `
        <li class="adm-feed-item">
          <div>
            <strong>${esc(ev.type)}</strong>
            ${ev.email ? ` · <span>${esc(ev.email)}</span>` : ""}
            ${ev.detail ? `<div style="color:var(--muted);font-size:0.8rem">${esc(ev.detail)}</div>` : ""}
          </div>
          <small style="color:var(--muted);white-space:nowrap">${esc(fmtRelative(ev.ts))}</small>
        </li>`).join("");
    }

    storageNote.textContent = data.isProdEnv
      ? "All figures above are real server data stored in data/users.json and data/metrics.json on this Render instance. Note: Render Free Tier uses temporary storage, so counters and users reset if Render restarts or redeploys."
      : "All figures above are real server data stored locally in data/users.json and data/metrics.json.";
  }

  async function fetchLiveStats() {
    try {
      const res = await fetch("/api/admin/live", { cache: "no-store" });
      if (res.status === 401) {
        stopPolling();
        showGate(true);
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load metrics.");
      renderDashboard(data);
    } catch (err) {
      lastUpdatedText.textContent = `Refresh error: ${err.message}`;
    }
  }

  function startPolling() {
    stopPolling();
    if (!autoRefresh) return;
    pollTimer = setInterval(fetchLiveStats, 5000);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function showGate(configured) {
    gate.hidden = false;
    dash.hidden = true;
    liveBadge.hidden = true;
    toggleAutoBtn.hidden = true;
    refreshBtn.hidden = true;
    logoutBtn.hidden = true;
    setupHint.hidden = configured;
  }

  function showDash() {
    gate.hidden = true;
    dash.hidden = false;
    liveBadge.hidden = false;
    toggleAutoBtn.hidden = false;
    refreshBtn.hidden = false;
    logoutBtn.hidden = false;
    fetchLiveStats();
    startPolling();
  }

  toggleAutoBtn.addEventListener("click", () => {
    autoRefresh = !autoRefresh;
    toggleAutoBtn.textContent = autoRefresh ? "Pause" : "Resume";
    liveBadge.classList.toggle("paused", !autoRefresh);
    liveBadgeText.textContent = autoRefresh ? "Live · 5s" : "Paused";
    if (autoRefresh) {
      fetchLiveStats();
      startPolling();
    } else {
      stopPolling();
    }
  });

  refreshBtn.addEventListener("click", fetchLiveStats);
  userSearchInput.addEventListener("input", renderUsersTable);

  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    loginErr.textContent = "";
    unlockBtn.disabled = true;
    unlockBtn.textContent = "Unlocking…";
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: keyInput.value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Login failed.");
      keyInput.value = "";
      showDash();
    } catch (err) {
      loginErr.textContent = err.message;
    } finally {
      unlockBtn.disabled = false;
      unlockBtn.textContent = "Unlock Dashboard";
    }
  });

  logoutBtn.addEventListener("click", async () => {
    stopPolling();
    await fetch("/api/admin/logout", { method: "POST" }).catch(() => {});
    showGate(true);
  });

  async function init() {
    try {
      const res = await fetch("/api/admin/session", { cache: "no-store" });
      const data = await res.json();
      if (data.authenticated) showDash();
      else showGate(Boolean(data.configured));
    } catch {
      showGate(true);
    }
  }

  init();
})();
