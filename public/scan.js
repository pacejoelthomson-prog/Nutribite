// BiteLens scan page: camera scanner, photo upload fallback, AI analysis
(() => {
  const $ = (s) => document.querySelector(s);
  const video = $("#video"), canvas = $("#canvas"), camMsg = $("#camMsg"), liveLine = $("#liveLine");
  const btnCapture = $("#capture"), btnFlip = $("#flipCam"), btnStop = $("#stopCam");
  const fileInput = $("#fileInput"), dropzone = $("#dropzone");
  const loading = $("#loading"), loadingText = $("#loadingText");
  let stream = null, facing = "environment";

  function setTab(name) {
    document.querySelectorAll(".seg button").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
    $("#cameraPane").hidden = name !== "camera";
    $("#uploadPane").hidden = name !== "upload";
    if (name === "upload") stopCamera();
  }
  document.querySelectorAll(".seg button").forEach((t) => t.addEventListener("click", () => setTab(t.dataset.tab)));

  const SVG_CAM = `<svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle></svg>`;
  const SVG_BLOCKED = `<svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line></svg>`;
  const SVG_WAIT = `<svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="spin-icon"><path d="M21 12a9 9 0 1 1-6.219-8.56"></path></svg>`;
  const SVG_ALERT = `<svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>`;

  function showMsg(icon, text, action) {
    camMsg.hidden = false;
    camMsg.classList.remove("hide");
    camMsg.style.display = "grid";
    camMsg.innerHTML = `<div><div class="big">${icon}</div><p>${text}</p>
      ${action ? `<button class="btn btn-green btn-sm" data-act="${action.key}">${action.label}</button>` : ""}</div>`;
    camMsg.querySelector("[data-act=start]")?.addEventListener("click", startCamera);
    camMsg.querySelector("[data-act=upload]")?.addEventListener("click", () => setTab("upload"));
  }
  const idle = () => showMsg(SVG_CAM, "Allow camera access to scan your food live.", { key: "start", label: "Start Camera" });

  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      showMsg(SVG_BLOCKED, "Camera isn't available in this browser (it requires HTTPS or localhost). Please upload a photo instead.", { key: "upload", label: "Upload a Photo" });
      return NB.toast("Camera not available — please upload a photo.", "error");
    }
    stopCamera(true);
    showMsg(SVG_WAIT, "Starting camera…");

    // Ensure video element properties for mobile & Safari autoplay
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    video.setAttribute("autoplay", "");
    video.setAttribute("muted", "");

    try {
      let mediaStream;
      // 1. Try with preferred facingMode
      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facing } },
          audio: false
        });
      } catch (errFacing) {
        console.warn("Facing constraint failed, falling back to basic video constraint:", errFacing);
        // 2. Fallback to basic video constraint (guarantees webcam access on laptops)
        mediaStream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false
        });
      }

      stream = mediaStream;
      video.srcObject = stream;

      const revealVideo = () => {
        video.hidden = false;
        video.style.display = "block";
        camMsg.hidden = true;
        camMsg.classList.add("hide");
        camMsg.style.display = "none";
        liveLine.hidden = false;
        btnCapture.disabled = btnFlip.disabled = btnStop.disabled = false;
      };

      video.onloadedmetadata = revealVideo;
      video.onloadeddata = revealVideo;
      video.oncanplay = revealVideo;

      try {
        const playPromise = video.play();
        if (playPromise !== undefined) {
          playPromise.then(revealVideo).catch(console.warn);
        }
      } catch (e) {
        console.warn("video.play error:", e);
      }

      // Safety timeout: reveal video within 250ms so UI never hangs
      setTimeout(revealVideo, 250);
    } catch (err) {
      console.error("Camera access failed:", err);
      showMsg(SVG_ALERT, `Could not access camera (${err.name || "Access Denied"}). Please check browser permissions or upload a photo.`, { key: "upload", label: "Upload a Photo" });
      NB.toast(`Camera error: ${err.message || err.name || "Denied"}`, "error");
    }
  }

  function stopCamera(silent) {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    video.srcObject = null;
    video.hidden = true;
    video.style.display = "none";
    liveLine.hidden = true;
    btnCapture.disabled = btnFlip.disabled = btnStop.disabled = true;
    if (!silent) idle();
  }
  btnStop.addEventListener("click", () => stopCamera());
  btnFlip.addEventListener("click", () => { facing = facing === "environment" ? "user" : "environment"; startCamera(); });
  btnCapture.addEventListener("click", () => {
    if (!stream) return;
    const img = toDataUrl(video, video.videoWidth, video.videoHeight);
    stopCamera(true); analyze(img);
  });

  fileInput.addEventListener("change", () => fileInput.files[0] && handleFile(fileInput.files[0]));
  ["dragenter", "dragover"].forEach((ev) => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add("drag"); }));
  ["dragleave", "drop"].forEach((ev) => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove("drag"); }));
  dropzone.addEventListener("drop", (e) => e.dataTransfer.files[0] && handleFile(e.dataTransfer.files[0]));

  function handleFile(file) {
    if (!file.type.startsWith("image/")) return NB.toast("Please choose an image file.", "error");
    const img = new Image();
    img.onload = () => { analyze(toDataUrl(img, img.naturalWidth, img.naturalHeight)); URL.revokeObjectURL(img.src); };
    img.onerror = () => NB.toast("Couldn't read that image. Try a JPG or PNG.", "error");
    img.src = URL.createObjectURL(file);
    fileInput.value = "";
  }
  function toDataUrl(src, w, h, max = 1024) {
    const s = Math.min(1, max / Math.max(w, h));
    canvas.width = Math.round(w * s); canvas.height = Math.round(h * s);
    canvas.getContext("2d").drawImage(src, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  }

  const steps = ["Identifying ingredients", "Estimating portion size", "Calculating calories", "Measuring nutrients", "Weighing pros & cons"];
  async function analyze(image) {
    loading.classList.add("show");
    let i = 0; loadingText.textContent = steps[0];
    const timer = setInterval(() => { i = Math.min(i + 1, steps.length - 1); loadingText.textContent = steps[i]; }, 1600);
    try {
      let bt = window.NB?.getBotToken ? await window.NB.getBotToken(false) : "";
      const sendScan = (token) => fetch("/api/analyze", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image, botToken: token }),
      });
      let res = await sendScan(bt);
      let data = await res.json().catch(() => ({}));
      if (res.status === 403 && data.refreshBotToken && window.NB?.getBotToken) {
        bt = await window.NB.getBotToken(true);
        res = await sendScan(bt);
        data = await res.json().catch(() => ({}));
      }
      if (res.status === 401 && data.requireAuth) {
        if (window.NB?.openAuthModal) window.NB.openAuthModal({ required: true });
        throw new Error(data.error || "Please sign in with your Email ID first.");
      }
      if (!res.ok) throw new Error(data.error || `Server error (${res.status})`);
      if (data.isFood === false) throw new Error(data.message || "No food detected. Try another photo.");
      const entry = NB.addEntry(data);
      NB.saveResult({ ...data, image, day: entry.day, entryId: entry.id, scannedAt: entry.ts });
      location.href = "results.html";
    } catch (err) {
      console.error(err);
      NB.toast(err.message, "error");
      loading.classList.remove("show");
      if (!stream) idle();
    } finally { clearInterval(timer); }
  }

  idle();
  const mode = new URLSearchParams(location.search).get("mode");
  if (mode === "upload") setTab("upload"); else if (mode === "camera") startCamera();
  addEventListener("pagehide", () => stopCamera(true));
})();
