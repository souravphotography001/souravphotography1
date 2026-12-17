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
  let selectedIds = new Set();
  let lightboxIndex = -1;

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
      if (currentFiles.length === 0) {
        galleryStatus.textContent =
          "No downloadable photos found yet. Please ensure the Google Drive folder is shared as 'Anyone with the link'.";
        downloadAllBtn.classList.add("hidden");
        return;
      }

      downloadAllBtn.classList.remove("hidden");
      galleryStatus.textContent = `${currentFiles.length} item(s) ready to view & download`;
      renderGalleryGrid();
    } catch (err) {
      galleryStatus.textContent = "Failed to load gallery: " + err.message;
    }
  }

  function renderGalleryGrid() {
    galleryGrid.innerHTML = "";
    currentFiles.forEach((file, index) => {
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
    if (idx < 0 || idx >= currentFiles.length) return;
    lightboxIndex = idx;
    const file = currentFiles[idx];
    document.getElementById("lightbox-img").src =
      `/api/albums/${encodeURIComponent(activeAlbumId)}/thumb/${encodeURIComponent(file.id)}`;
    document.getElementById("lb-name").textContent = file.name;
    const dl = document.getElementById("lb-download");
    dl.href = `/api/albums/${encodeURIComponent(activeAlbumId)}/download/${encodeURIComponent(file.id)}`;
    dl.download = file.name;
    document.getElementById("lightbox").classList.remove("hidden");
  }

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
    if (selectedIds.size === currentFiles.length) {
      selectedIds.clear();
    } else {
      currentFiles.forEach((f) => selectedIds.add(f.id));
    }
    renderGalleryGrid();
    updateSelectionUI();
  });

  downloadSelectedBtn.addEventListener("click", () => {
    const list = currentFiles.filter((f) => selectedIds.has(f.id));
    downloadSequentially(list);
  });

  downloadAllBtn.addEventListener("click", () => {
    downloadSequentially(currentFiles);
  });

  document.getElementById("lb-close").addEventListener("click", () => {
    document.getElementById("lightbox").classList.add("hidden");
  });
  document.getElementById("lb-prev").addEventListener("click", () => {
    openLightbox((lightboxIndex - 1 + currentFiles.length) % currentFiles.length);
  });
  document.getElementById("lb-next").addEventListener("click", () => {
    openLightbox((lightboxIndex + 1) % currentFiles.length);
  });

  init();
})();
