(function () {
  "use strict";

  function detectAlbumKey() {
    const pathMatch = window.location.pathname.match(/^\/g\/([^/]+)\/?$/);
    if (pathMatch) return decodeURIComponent(pathMatch[1]);
    const params = new URLSearchParams(window.location.search);
    return params.get("album") || "";
  }

  let requestedAlbumKey = detectAlbumKey();
  let activeAlbumId = "";
  let currentFiles = [];
  let displayedFiles = [];
  let matchDistances = new Map(); // fileId -> best Euclidean distance
  let isFaceFilterActive = false;
  let selectedIds = new Set();
  let lightboxIndex = -1;

  // Face search state
  let fsStream = null;
  let fsQueryFaces = [];
  let fsSelectedFaceIdx = 0;
  let fsStopRequested = false;
  let fsScanning = false;
  let fsCachedDescriptors = null; // Map<fileId, Float32Array[]>
  let fsCachedAlbumId = "";

  const signinView = document.getElementById("signin-view");
  const galleryView = document.getElementById("gallery-view");
  const signinError = document.getElementById("signin-error");
  const signinForm = document.getElementById("signin-form");
  const signinBtn = document.getElementById("signin-btn");
  const galleryGrid = document.getElementById("gallery-grid");
  const galleryStatus = document.getElementById("gallery-status");
  const downloadSelectedBtn = document.getElementById("download-selected-btn");
  const selectedCountEl = document.getElementById("selected-count");
  const downloadAllBtn = document.getElementById("download-all-btn");

  const openFaceSearchBtn = document.getElementById("open-face-search-btn");
  const faceSearchPanel = document.getElementById("face-search-panel");
  const closeFaceSearchBtn = document.getElementById("close-face-search-btn");
  const fsPlaceholder = document.getElementById("fs-placeholder");
  const fsVideo = document.getElementById("fs-video");
  const fsPreviewImg = document.getElementById("fs-preview-img");
  const fsCamBtn = document.getElementById("fs-cam-btn");
  const fsCaptureBtn = document.getElementById("fs-capture-btn");
  const fsCancelCamBtn = document.getElementById("fs-cancel-cam-btn");
  const fsFileInput = document.getElementById("fs-file-input");
  const fsMultiFaces = document.getElementById("fs-multi-faces");
  const fsFaceCrops = document.getElementById("fs-face-crops");
  const fsThresholdSlider = document.getElementById("fs-threshold-slider");
  const fsSensitivityLabel = document.getElementById("fs-sensitivity-label");
  const fsStatus = document.getElementById("fs-status");
  const fsProgressWrap = document.getElementById("fs-progress-wrap");
  const fsProgressBar = document.getElementById("fs-progress-bar");
  const fsProgressText = document.getElementById("fs-progress-text");
  const fsSearchBtn = document.getElementById("fs-search-btn");
  const fsStopBtn = document.getElementById("fs-stop-btn");
  const fsClearBtn = document.getElementById("fs-clear-btn");

  function setLogoVersion(ver) {
    const src = `/api/logo?v=${encodeURIComponent(ver || Date.now())}`;
    document.getElementById("signin-logo-img").src = src;
    document.getElementById("studio-logo-img").src = src;
  }

  function showError(msg) {
    signinError.textContent = msg;
    signinError.classList.remove("hidden");
  }

  function clearError() {
    signinError.textContent = "";
    signinError.classList.add("hidden");
  }

  async function init() {
    const pubRes = await fetch(`/api/public-info?album=${encodeURIComponent(requestedAlbumKey)}`);
    const pub = await pubRes.json();
    setLogoVersion(pub.logoUpdatedAt);

    if (!pubRes.ok || !pub.active) {
      document.getElementById("signin-studio-name").textContent = pub.studioName || "Sourav Photography";
      document.getElementById("signin-album-title").textContent = "Gallery Not Found";
      showError(pub.error || "This gallery is currently unavailable.");
      signinBtn.disabled = true;
      return;
    }

    activeAlbumId = pub.albumId;
    document.getElementById("signin-studio-name").textContent = pub.studioName || "Sourav Photography";
    document.getElementById("signin-album-title").textContent =
      pub.albumNumber ? `#${pub.albumNumber} — ${pub.albumTitle}` : pub.albumTitle;

    const evEl = document.getElementById("signin-event-details");
    if (pub.eventDetails) {
      evEl.textContent = pub.eventDetails;
      evEl.classList.remove("hidden");
    } else {
      evEl.classList.add("hidden");
    }

    const sessRes = await fetch(`/api/session?album=${encodeURIComponent(activeAlbumId)}`);
    if (sessRes.ok) {
      const sess = await sessRes.json();
      if (sess.signedIn) {
        renderSignedIn(sess);
        return;
      }
    }
    signinView.classList.remove("hidden");
    galleryView.classList.add("hidden");
  }

  function renderSignedIn(sess) {
    signinView.classList.add("hidden");
    galleryView.classList.remove("hidden");

    const s = sess.studio || {};
    setLogoVersion(s.logoUpdatedAt);

    const welcomeBanner = document.getElementById("welcome-banner");
    if (sess.welcomeMessage) {
      const autoTag =
        sess.welcomeStatus === "sent"
          ? " (A welcome message was also sent to your WhatsApp!)"
          : "";
      welcomeBanner.textContent = `${sess.welcomeMessage}${autoTag}`;
      welcomeBanner.classList.remove("hidden");
    }

    document.getElementById("studio-name-heading").textContent = s.studioName || "Sourav Photography";
    document.getElementById("studio-tagline").textContent = s.tagline || "";
    document.getElementById("detail-photographer").textContent = s.photographerName || "Sourav";
    document.getElementById("detail-studio").textContent = s.studioName || "Sourav Photography";
    document.getElementById("detail-whatsapp").textContent = s.whatsapp || "";
    document.getElementById("detail-address").textContent = s.address || "";

    const igWrap = document.getElementById("detail-instagram-wrap");
    if (s.instagram) {
      document.getElementById("detail-instagram").textContent = s.instagram;
      igWrap.classList.remove("hidden");
    } else {
      igWrap.classList.add("hidden");
    }

    const digits = String(s.whatsapp || "").replace(/[^\d]/g, "");
    const waLink = document.getElementById("whatsapp-chat-link");
    if (digits.length >= 10) {
      const waNum = digits.length === 10 ? `91${digits}` : digits;
      waLink.href = `https://wa.me/${waNum}`;
      waLink.classList.remove("hidden");
    } else {
      waLink.classList.add("hidden");
    }

    document.getElementById("customer-badge").textContent =
      `Signed in: ${sess.customer.name} (${sess.customer.whatsapp})`;

    activeAlbumId = sess.album.id;
    document.getElementById("album-heading").textContent = sess.album.number
      ? `#${sess.album.number} — ${sess.album.title}`
      : sess.album.title || "Your Photos";
    document.getElementById("album-event-details").textContent = sess.album.eventDetails || "";
    document.getElementById("album-desc").textContent = sess.album.description || "";

    loadFiles(false);
  }

  async function loadFiles(forceRefresh) {
    galleryGrid.innerHTML = "";
    selectedIds.clear();
    updateSelectionUI();
    galleryStatus.textContent = "Loading photos from studio gallery...";
    galleryStatus.classList.remove("hidden");

    try {
      const res = await fetch(
        `/api/albums/${encodeURIComponent(activeAlbumId)}/files${forceRefresh ? "?refresh=1" : ""}`
      );
      const data = await res.json();
      if (!res.ok) {
        galleryStatus.textContent = data.error || "Could not load photos.";
        return;
      }
      if (!data.configured) {
        galleryStatus.textContent =
          "The photographer has not linked the Google Drive folder to this gallery yet.";
        downloadAllBtn.classList.add("hidden");
        return;
      }

      currentFiles = data.files || [];
      displayedFiles = currentFiles;
      isFaceFilterActive = false;
      matchDistances.clear();
      if (fsCachedAlbumId !== activeAlbumId) {
        fsCachedDescriptors = null;
        fsCachedAlbumId = activeAlbumId;
      }
      fsClearBtn.classList.add("hidden");
      if (currentFiles.length === 0) {
        galleryStatus.textContent =
          "No downloadable photos found yet. Please ensure the Google Drive folder is shared as 'Anyone with the link'.";
        downloadAllBtn.classList.add("hidden");
        return;
      }

      downloadAllBtn.classList.remove("hidden");
      downloadAllBtn.textContent = "Download All Photos";
      galleryStatus.textContent = `${currentFiles.length} item(s) ready to view & download`;
      renderGalleryGrid();
    } catch (err) {
      galleryStatus.textContent = "Failed to load gallery: " + err.message;
    }
  }

  function distanceToPercent(dist) {
    // Euclidean ~0.30 is near-identical, ~0.60 is loose match
    const pct = Math.round(Math.max(55, Math.min(99, (1 - (dist - 0.25) / 0.55) * 100)));
    return pct;
  }

  function renderGalleryGrid() {
    galleryGrid.innerHTML = "";
    const list = displayedFiles;
    list.forEach((file, index) => {
      const card = document.createElement("div");
      card.className = "photo-card";

      const thumbUrl = `/api/albums/${encodeURIComponent(activeAlbumId)}/thumb/${encodeURIComponent(file.id)}`;
      const downloadUrl = `/api/albums/${encodeURIComponent(activeAlbumId)}/download/${encodeURIComponent(file.id)}`;

      const thumbWrap = document.createElement("div");
      thumbWrap.className = "photo-thumb-wrap";
      thumbWrap.addEventListener("click", (e) => {
        if (e.target.tagName === "INPUT") return;
        openLightbox(index);
      });

      const img = document.createElement("img");
      img.loading = "lazy";
      img.src = thumbUrl;
      img.alt = file.name;

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "select-check";
      checkbox.checked = selectedIds.has(file.id);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) selectedIds.add(file.id);
        else selectedIds.delete(file.id);
        updateSelectionUI();
      });

      thumbWrap.appendChild(img);
      thumbWrap.appendChild(checkbox);

      if (isFaceFilterActive && matchDistances.has(file.id)) {
        const badge = document.createElement("span");
        badge.className = "match-badge";
        badge.textContent = `${distanceToPercent(matchDistances.get(file.id))}% match`;
        thumbWrap.appendChild(badge);
      }

      const footer = document.createElement("div");
      footer.className = "photo-footer";

      const nameEl = document.createElement("span");
      nameEl.className = "photo-name";
      nameEl.title = file.name;
      nameEl.textContent = file.name;

      const dlBtn = document.createElement("a");
      dlBtn.className = "btn btn-primary btn-sm";
      dlBtn.href = downloadUrl;
      dlBtn.download = file.name;
      dlBtn.textContent = "Download";

      footer.appendChild(nameEl);
      footer.appendChild(dlBtn);

      card.appendChild(thumbWrap);
      card.appendChild(footer);
      galleryGrid.appendChild(card);
    });
  }

  function updateSelectionUI() {
    selectedCountEl.textContent = String(selectedIds.size);
    if (selectedIds.size > 0) downloadSelectedBtn.classList.remove("hidden");
    else downloadSelectedBtn.classList.add("hidden");
  }

  async function downloadSequentially(fileList) {
    for (const file of fileList) {
      const a = document.createElement("a");
      a.href = `/api/albums/${encodeURIComponent(activeAlbumId)}/download/${encodeURIComponent(file.id)}`;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      await new Promise((r) => setTimeout(r, 450));
    }
  }

  function openLightbox(idx) {
    if (idx < 0 || idx >= displayedFiles.length) return;
    lightboxIndex = idx;
    const file = displayedFiles[idx];
    document.getElementById("lightbox-img").src =
      `/api/albums/${encodeURIComponent(activeAlbumId)}/thumb/${encodeURIComponent(file.id)}`;
    document.getElementById("lb-name").textContent = file.name;
    const dl = document.getElementById("lb-download");
    dl.href = `/api/albums/${encodeURIComponent(activeAlbumId)}/download/${encodeURIComponent(file.id)}`;
    dl.download = file.name;
    document.getElementById("lightbox").classList.remove("hidden");
  }

  // --- Face Search Controller ---
  function setFsStatus(msg, tone) {
    fsStatus.textContent = msg;
    fsStatus.classList.remove("ok", "err");
    if (tone === "ok" || tone === "err") fsStatus.classList.add(tone);
  }

  function updateSensitivityLabel() {
    const val = Number(fsThresholdSlider.value);
    if (val <= 0.46) fsSensitivityLabel.textContent = "Strict";
    else if (val <= 0.56) fsSensitivityLabel.textContent = "Balanced";
    else fsSensitivityLabel.textContent = "Broad";
  }

  function stopFsCamera() {
    if (fsStream) {
      fsStream.getTracks().forEach((t) => t.stop());
      fsStream = null;
    }
    fsVideo.srcObject = null;
    fsVideo.classList.add("hidden");
    fsCaptureBtn.classList.add("hidden");
    fsCancelCamBtn.classList.add("hidden");
    fsCamBtn.classList.remove("hidden");
  }

  function renderFsFaceCrops() {
    fsFaceCrops.innerHTML = "";
    if (fsQueryFaces.length <= 1) {
      fsMultiFaces.classList.add("hidden");
      return;
    }
    fsMultiFaces.classList.remove("hidden");
    fsQueryFaces.forEach((f, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `fs-crop-btn${idx === fsSelectedFaceIdx ? " selected" : ""}`;
      btn.title = `Select face #${idx + 1}`;
      const img = document.createElement("img");
      img.src = f.cropDataUrl;
      img.alt = `Face ${idx + 1}`;
      btn.appendChild(img);
      btn.addEventListener("click", () => {
        fsSelectedFaceIdx = idx;
        renderFsFaceCrops();
        if (isFaceFilterActive && fsCachedDescriptors) {
          applyFaceFilterFromCache();
        }
      });
      fsFaceCrops.appendChild(btn);
    });
  }

  async function processQuerySource(sourceEl, previewDataUrl) {
    fsPlaceholder.classList.add("hidden");
    fsPreviewImg.src = previewDataUrl;
    fsPreviewImg.classList.remove("hidden");
    fsSearchBtn.disabled = true;
    fsQueryFaces = [];
    fsSelectedFaceIdx = 0;
    renderFsFaceCrops();
    setFsStatus("Detecting your face in this photo...");

    try {
      await window.SouravFaceSearch.loadModels((msg) => setFsStatus(msg));
      const faces = await window.SouravFaceSearch.extractQueryFaces(sourceEl);
      if (!faces.length) {
        setFsStatus(
          "No clear face detected in that photo. Please try a closer, well-lit front-facing photo.",
          "err"
        );
        return;
      }
      fsQueryFaces = faces;
      fsSelectedFaceIdx = 0;
      renderFsFaceCrops();
      fsSearchBtn.disabled = false;
      setFsStatus(
        faces.length === 1
          ? "Face detected! Click 'Search My Photos' to find every photo containing your face."
          : `${faces.length} faces detected — select yours above, then click 'Search My Photos'.`,
        "ok"
      );
    } catch (err) {
      setFsStatus("Could not analyze face: " + err.message, "err");
    }
  }

  function applyFaceFilterFromCache() {
    if (!fsQueryFaces.length || !fsCachedDescriptors) return;
    const queryDesc = fsQueryFaces[fsSelectedFaceIdx].descriptor;
    const threshold = Number(fsThresholdSlider.value);
    const nextDistances = new Map();
    const matched = [];

    for (const file of currentFiles) {
      const descs = fsCachedDescriptors.get(file.id);
      if (!descs || !descs.length) continue;
      let best = Infinity;
      for (const d of descs) {
        const dist = window.SouravFaceSearch.euclideanDistance(queryDesc, d);
        if (dist < best) best = dist;
      }
      if (best <= threshold) {
        nextDistances.set(file.id, best);
        matched.push(file);
      }
    }

    matched.sort((a, b) => (nextDistances.get(a.id) || 1) - (nextDistances.get(b.id) || 1));
    matchDistances = nextDistances;
    displayedFiles = matched;
    isFaceFilterActive = true;
    selectedIds.clear();
    updateSelectionUI();
    fsClearBtn.classList.remove("hidden");

    if (matched.length > 0) {
      downloadAllBtn.classList.remove("hidden");
      downloadAllBtn.textContent = `Download Matching (${matched.length})`;
      galleryStatus.textContent = `Found ${matched.length} matching photo(s) out of ${currentFiles.length}`;
    } else {
      downloadAllBtn.classList.add("hidden");
      galleryStatus.textContent = `No matching photos found yet at "${fsSensitivityLabel.textContent}" sensitivity (try sliding right to "Broader").`;
    }
    renderGalleryGrid();
  }

  function resetFaceFilter() {
    isFaceFilterActive = false;
    matchDistances.clear();
    displayedFiles = currentFiles;
    selectedIds.clear();
    updateSelectionUI();
    fsClearBtn.classList.add("hidden");
    if (currentFiles.length > 0) {
      downloadAllBtn.classList.remove("hidden");
      downloadAllBtn.textContent = "Download All Photos";
      galleryStatus.textContent = `${currentFiles.length} item(s) ready to view & download`;
    }
    renderGalleryGrid();
  }

  async function runFaceSearch() {
    if (!fsQueryFaces.length || fsScanning || !currentFiles.length) return;
    fsScanning = true;
    fsStopRequested = false;
    fsSearchBtn.disabled = true;
    fsStopBtn.classList.remove("hidden");
    fsProgressWrap.classList.remove("hidden");
    fsProgressBar.style.width = "0%";

    try {
      const api = window.SouravFaceSearch;
      await api.loadModels((msg) => setFsStatus(msg));

      // 1. Load shared server face index + local browser cache
      if (!fsCachedDescriptors || fsCachedAlbumId !== activeAlbumId) {
        setFsStatus("Loading studio face index...");
        const rawEntries = {};

        try {
          const idxRes = await fetch(`/api/albums/${encodeURIComponent(activeAlbumId)}/face-index`);
          if (idxRes.ok) {
            const idxData = await idxRes.json();
            Object.assign(rawEntries, idxData.entries || {});
          }
        } catch {
          // Proceed with browser cache / live scan
        }

        const localEntries = await api.idbGetAlbum(activeAlbumId);
        for (const [fid, arr] of Object.entries(localEntries || {})) {
          if (!(fid in rawEntries) && Array.isArray(arr)) {
            rawEntries[fid] = arr;
          }
        }

        fsCachedDescriptors = new Map();
        for (const [fid, arr] of Object.entries(rawEntries)) {
          if (Array.isArray(arr)) {
            fsCachedDescriptors.set(fid, arr.map((b64) => api.decodeDescriptor(b64)));
          }
        }
        fsCachedAlbumId = activeAlbumId;
      }

      // Immediately show any matches already in the index
      applyFaceFilterFromCache();

      // 2. Find remaining unindexed photos
      const unindexed = currentFiles.filter((f) => !fsCachedDescriptors.has(f.id));
      const total = currentFiles.length;
      const alreadyDone = total - unindexed.length;

      if (unindexed.length === 0) {
        fsProgressBar.style.width = "100%";
        fsProgressText.textContent = `Searched all ${total} photo(s) instantly.`;
        setFsStatus(
          displayedFiles.length > 0
            ? `Done! Found ${displayedFiles.length} matching photo(s). Adjust the slider above to fine-tune results.`
            : "Search complete. No matching faces found — try sliding sensitivity to 'Broader' or using a different selfie.",
          displayedFiles.length > 0 ? "ok" : ""
        );
        return;
      }

      setFsStatus(
        `Searching ${unindexed.length} unindexed photo(s) (${alreadyDone} already ready)... Matches appear live!`
      );

      let scanned = alreadyDone;
      const newEncodedEntries = {};
      const CONCURRENCY = 4;
      let cursor = 0;

      const worker = async () => {
        while (!fsStopRequested) {
          const myIdx = cursor++;
          if (myIdx >= unindexed.length) break;
          const file = unindexed[myIdx];
          const url = `/api/albums/${encodeURIComponent(activeAlbumId)}/thumb/${encodeURIComponent(file.id)}`;
          try {
            const img = await api.loadImageElement(url, 15000);
            const encoded = await api.detectAllFacesEncoded(img);
            newEncodedEntries[file.id] = encoded;
            fsCachedDescriptors.set(file.id, encoded.map((b64) => api.decodeDescriptor(b64)));
          } catch {
            // Skip unreadable image for this run (don't permanently mark empty)
          }
          scanned += 1;
          const pct = Math.round((scanned / total) * 100);
          fsProgressBar.style.width = `${pct}%`;
          fsProgressText.textContent = `Scanning ${scanned} / ${total} photos (${pct}%) • ${displayedFiles.length} match(es) so far`;

          // Refresh live grid every 6 scanned photos so user sees matches right away
          if ((scanned - alreadyDone) % 6 === 0 || scanned === total) {
            applyFaceFilterFromCache();
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, unindexed.length) }, worker));

      // Save newly scanned descriptors to browser IndexedDB cache for instant repeat searches
      if (Object.keys(newEncodedEntries).length > 0) {
        const existingLocal = await api.idbGetAlbum(activeAlbumId);
        await api.idbSaveAlbum(activeAlbumId, { ...existingLocal, ...newEncodedEntries });
      }

      applyFaceFilterFromCache();
      if (fsStopRequested) {
        setFsStatus(
          `Scan stopped at ${scanned} / ${total}. Showing ${displayedFiles.length} match(es) found so far.`
        );
      } else {
        fsProgressBar.style.width = "100%";
        fsProgressText.textContent = `Finished scanning all ${total} photo(s).`;
        setFsStatus(
          displayedFiles.length > 0
            ? `Done! Found ${displayedFiles.length} matching photo(s). Adjust the slider to fine-tune results.`
            : "No matching photos found — try sliding sensitivity to 'Broader' or uploading a clearer front-facing photo.",
          displayedFiles.length > 0 ? "ok" : ""
        );
      }
    } catch (err) {
      setFsStatus("Face search failed: " + err.message, "err");
    } finally {
      fsScanning = false;
      fsStopRequested = false;
      fsStopBtn.classList.add("hidden");
      fsSearchBtn.disabled = fsQueryFaces.length === 0;
    }
  }

  openFaceSearchBtn.addEventListener("click", () => {
    faceSearchPanel.classList.toggle("hidden");
    if (!faceSearchPanel.classList.contains("hidden")) {
      faceSearchPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } else {
      stopFsCamera();
    }
  });

  closeFaceSearchBtn.addEventListener("click", () => {
    fsStopRequested = true;
    stopFsCamera();
    faceSearchPanel.classList.add("hidden");
  });

  fsCamBtn.addEventListener("click", async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setFsStatus(
        "Live camera isn't available here (HTTPS required). Please tap 'Upload Photo' instead.",
        "err"
      );
      return;
    }
    try {
      stopFsCamera();
      fsStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 640 } },
        audio: false,
      });
      fsVideo.srcObject = fsStream;
      await fsVideo.play();
      fsPlaceholder.classList.add("hidden");
      fsPreviewImg.classList.add("hidden");
      fsVideo.classList.remove("hidden");
      fsCamBtn.classList.add("hidden");
      fsCaptureBtn.classList.remove("hidden");
      fsCancelCamBtn.classList.remove("hidden");
      setFsStatus("Center your face and tap 'Capture'.");
    } catch {
      stopFsCamera();
      setFsStatus("Camera permission denied or unavailable. Please tap 'Upload Photo'.", "err");
    }
  });

  fsCancelCamBtn.addEventListener("click", () => {
    stopFsCamera();
    if (!fsPreviewImg.src) fsPlaceholder.classList.remove("hidden");
    else fsPreviewImg.classList.remove("hidden");
  });

  fsCaptureBtn.addEventListener("click", () => {
    if (!fsStream || !fsVideo.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = fsVideo.videoWidth;
    canvas.height = fsVideo.videoHeight;
    const ctx = canvas.getContext("2d");
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(fsVideo, 0, 0);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
    stopFsCamera();
    processQuerySource(canvas, dataUrl);
  });

  fsFileInput.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/i.test(file.type)) {
      setFsStatus("Please upload a JPG, PNG, or WEBP photo.", "err");
      fsFileInput.value = "";
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => processQuerySource(img, reader.result);
      img.onerror = () => setFsStatus("Could not read that image.", "err");
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });

  fsThresholdSlider.addEventListener("input", () => {
    updateSensitivityLabel();
    if (isFaceFilterActive && fsCachedDescriptors) {
      applyFaceFilterFromCache();
    }
  });

  fsSearchBtn.addEventListener("click", runFaceSearch);
  fsStopBtn.addEventListener("click", () => {
    fsStopRequested = true;
  });
  fsClearBtn.addEventListener("click", resetFaceFilter);
  window.addEventListener("pagehide", stopFsCamera);

  signinForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearError();
    signinBtn.disabled = true;
    signinBtn.textContent = "Signing in...";
    try {
      const res = await fetch("/api/signin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: document.getElementById("cust-name").value,
          countryCode: document.getElementById("cust-cc").value,
          whatsapp: document.getElementById("cust-whatsapp").value,
          albumId: activeAlbumId || requestedAlbumKey,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showError(data.error || "Sign in failed.");
        return;
      }
      const sessRes = await fetch(`/api/session?album=${encodeURIComponent(data.albumId)}`);
      const sess = await sessRes.json();
      renderSignedIn(sess);
    } catch (err) {
      showError("Network error: " + err.message);
    } finally {
      signinBtn.disabled = false;
      signinBtn.textContent = "Sign In with WhatsApp & View Photos";
    }
  });

  document.getElementById("signout-btn").addEventListener("click", async () => {
    await fetch("/api/signout", { method: "POST" });
    window.location.reload();
  });

  document.getElementById("refresh-btn").addEventListener("click", () => loadFiles(true));

  document.getElementById("select-all-btn").addEventListener("click", () => {
    if (selectedIds.size === displayedFiles.length) {
      selectedIds.clear();
    } else {
      displayedFiles.forEach((f) => selectedIds.add(f.id));
    }
    renderGalleryGrid();
    updateSelectionUI();
  });

  downloadSelectedBtn.addEventListener("click", () => {
    const list = displayedFiles.filter((f) => selectedIds.has(f.id));
    downloadSequentially(list);
  });

  downloadAllBtn.addEventListener("click", () => {
    downloadSequentially(displayedFiles);
  });

  document.getElementById("lb-close").addEventListener("click", () => {
    document.getElementById("lightbox").classList.add("hidden");
  });
  document.getElementById("lb-prev").addEventListener("click", () => {
    openLightbox((lightboxIndex - 1 + displayedFiles.length) % displayedFiles.length);
  });
  document.getElementById("lb-next").addEventListener("click", () => {
    openLightbox((lightboxIndex + 1) % displayedFiles.length);
  });

  init();
})();