(function () {
  "use strict";

  // Theme init lives here (not inline in admin.html) so the admin page can
  // run under a strict script-src 'self' Content-Security-Policy.
  try {
    var savedTheme = localStorage.getItem("bitelens_theme");
    if (!savedTheme && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) savedTheme = "dark";
    if (savedTheme === "dark") document.documentElement.classList.add("dark");
  } catch (e) {}

  var POLL_MS = 5000;
  var state = {
    data: null,
    paused: false,
    timer: null,
    loading: false,
  };

  function $(id) { return document.getElementById(id); }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtNumber(value) {
    return Number(value || 0).toLocaleString("en-IN");
  }

  function fmtDateTime(ts) {
    if (!ts) return "—";
    var d = new Date(Number(ts));
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleString("en-IN", {
      day: "2-digit", month: "short", year: "numeric",
      hour: "numeric", minute: "2-digit",
    });
  }

  function fmtDate(ts) {
    if (!ts) return "—";
    var d = new Date(Number(ts));
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  }

  function seenAgo(ts) {
    if (!ts) return "Seen —";
    var diff = Math.max(0, Date.now() - Number(ts));
    var mins = Math.floor(diff / 60000);
    if (mins < 1) return "Seen just now";
    if (mins < 60) return "Seen " + mins + "m ago";
    var hours = Math.floor(mins / 60);
    if (hours < 24) return "Seen " + hours + "h ago";
    var days = Math.floor(hours / 24);
    return "Seen " + days + "d ago";
  }

  function statusLabel(user) {
    if (user.status === "active_now") return "Active now";
    if (user.status === "signed_out" || user.isLoggedOut) return "Signed out";
    return seenAgo(user.lastSeenAt);
  }

  function planLabel(user) {
    if (user.plan === "pro") return "Pro";
    var day = Number(user.trialDay) || 1;
    var limit = Number(user.trialLimitDays) || 7;
    return "Free Day " + day + "/" + limit + (user.isTrialExpired ? " (ended)" : "");
  }

  function kpiCard(label, value, detail) {
    return '<article class="kpi-card"><small>' + esc(label) + '</small><strong>' +
      esc(fmtNumber(value)) + '</strong><span>' + esc(detail) + "</span></article>";
  }

  function renderKpis(kpis) {
    $("kpiGrid").innerHTML = [
      kpiCard("Signed-up users", kpis.totalUsers, fmtNumber(kpis.proUsers) + " Pro · " + fmtNumber(kpis.freeUsers) + " Free"),
      kpiCard("Active now", kpis.activeNow, fmtNumber(kpis.active24h) + " active in last 24 hours"),
      kpiCard("OTP requests", kpis.otpRequests, fmtNumber(kpis.uniqueOtpEmails) + " unique emails"),
      kpiCard("Gmail OTPs delivered", kpis.otpDeliveredGmail, fmtNumber(kpis.otpVerified) + " verified · " + fmtNumber(kpis.otpFailed) + " failed"),
      kpiCard("AI food scans", kpis.foodScans, fmtNumber(kpis.botBlocked) + " blocked bot attempts"),
    ].join("");
  }

  function renderUsers() {
    var users = (state.data && state.data.users) || [];
    var query = $("userSearch").value.trim().toLowerCase();
    var filtered = users.filter(function (user) {
      if (!query) return true;
      return String(user.email || "").toLowerCase().includes(query) ||
        String(user.fullName || "").toLowerCase().includes(query);
    });

    $("usersBody").innerHTML = filtered.map(function (user) {
      var name = user.fullName || "Name not set";
      var ageSex = [user.age || "—", user.sex || "—"].join(" / ");
      var liveClass = user.status === "active_now" ? " pill-live" : "";
      return "<tr>" +
        '<td><div class="user-cell"><span class="avatar" aria-hidden="true">' + esc(user.initials || "U") + "</span><strong>" + esc(name) + "</strong></div></td>" +
        "<td>" + esc(user.email) + "</td>" +
        '<td><span class="pill' + liveClass + '">' + esc(statusLabel(user)) + "</span></td>" +
        "<td>" + esc(planLabel(user)) + "</td>" +
        "<td>" + esc(fmtNumber(user.loginCount)) + "</td>" +
        "<td>" + esc(fmtNumber(user.scansCount)) + "</td>" +
        "<td>" + esc(ageSex) + "</td>" +
        "<td>" + esc(fmtDate(user.joinedAt)) + "</td>" +
        "</tr>";
    }).join("");

    $("usersEmpty").hidden = users.length !== 0;
    $("usersNoMatch").hidden = !(users.length > 0 && filtered.length === 0);
  }

  function renderOtp() {
    var rows = (state.data && state.data.otpByEmail) || [];
    $("otpBody").innerHTML = rows.map(function (row) {
      return "<tr><td>" + esc(row.email) + "</td><td>" + esc(fmtNumber(row.count)) +
        '</td><td><span class="pill">' + esc(row.latestStatus || "—") + "</span></td><td>" +
        esc(fmtDateTime(row.latestAt)) + "</td></tr>";
    }).join("");
    $("otpEmpty").hidden = rows.length !== 0;
  }

  function renderEvents() {
    var events = (state.data && state.data.events) || [];
    $("eventList").innerHTML = events.map(function (event) {
      var meta = [event.email, event.status, event.reason, fmtDateTime(event.at)]
        .filter(Boolean).join(" · ");
      return '<article class="event-item"><strong>' + esc(event.type) +
        '</strong><div class="event-meta">' + esc(meta) + "</div></article>";
    }).join("");
    $("eventsEmpty").hidden = events.length !== 0;
  }

  function render() {
    if (!state.data) return;
    renderKpis(state.data.kpis || {});
    $("storageNote").textContent = state.data.storageNote || "";
    $("updatedAt").textContent = "Updated " + fmtDateTime(state.data.generatedAt);
    $("liveStatus").textContent = state.paused ? "Paused" : "Live · refreshes every 5 seconds";
    renderUsers();
    renderOtp();
    renderEvents();
  }

  function showLogin(message) {
    stopPolling();
    $("dashboard").hidden = true;
    $("loginCard").hidden = false;
    $("pauseBtn").hidden = true;
    $("refreshBtn").hidden = true;
    $("logoutBtn").hidden = true;
    if (message) $("loginError").textContent = message;
  }

  function showDashboard() {
    $("loginCard").hidden = true;
    $("dashboard").hidden = false;
    $("pauseBtn").hidden = false;
    $("refreshBtn").hidden = false;
    $("logoutBtn").hidden = false;
    $("pauseBtn").textContent = state.paused ? "Resume" : "Pause";
  }

  function stopPolling() {
    if (state.timer) window.clearInterval(state.timer);
    state.timer = null;
  }

  function startPolling() {
    stopPolling();
    if (state.paused) return;
    state.timer = window.setInterval(function () { loadLive(); }, POLL_MS);
  }

  async function loadLive() {
    if (state.loading) return;
    state.loading = true;
    try {
      var response = await fetch("/api/admin/live", {
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      var data = await response.json().catch(function () { return {}; });
      if (response.status === 401) {
        showLogin("");
        return;
      }
      if (!response.ok) throw new Error(data.error || "Could not load live data.");
      state.data = data;
      showDashboard();
      render();
      startPolling();
    } catch (err) {
      if (!$("dashboard").hidden) {
        $("liveStatus").textContent = err.message || "Could not refresh live data.";
      } else {
        showLogin(err.message || "Could not load live data.");
      }
    } finally {
      state.loading = false;
    }
  }

  $("loginForm").addEventListener("submit", async function (event) {
    event.preventDefault();
    var button = $("loginBtn");
    button.disabled = true;
    $("loginError").textContent = "";
    try {
      var response = await fetch("/api/admin/login", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ key: $("adminKey").value }),
      });
      var data = await response.json().catch(function () { return {}; });
      if (!response.ok) throw new Error(data.error || "Admin login failed.");
      $("adminKey").value = "";
      state.paused = false;
      await loadLive();
    } catch (err) {
      $("loginError").textContent = err.message || "Admin login failed.";
    } finally {
      button.disabled = false;
    }
  });

  $("pauseBtn").addEventListener("click", function () {
    state.paused = !state.paused;
    $("pauseBtn").textContent = state.paused ? "Resume" : "Pause";
    if (state.paused) stopPolling();
    else {
      loadLive();
      startPolling();
    }
    render();
  });

  $("refreshBtn").addEventListener("click", function () { loadLive(); });
  $("userSearch").addEventListener("input", renderUsers);

  $("logoutBtn").addEventListener("click", async function () {
    try {
      await fetch("/api/admin/logout", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
    } finally {
      state.data = null;
      showLogin("");
    }
  });

  $("themeToggle").addEventListener("click", function () {
    var isDark = document.documentElement.classList.toggle("dark");
    try { localStorage.setItem("bitelens_theme", isDark ? "dark" : "light"); } catch (e) {}
  });

  loadLive();
})();
