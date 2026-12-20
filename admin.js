(function () {
  "use strict";

  const loginView = document.getElementById("admin-login-view");
  const dashView = document.getElementById("admin-dash-view");
  const loginErr = document.getElementById("admin-login-err");
  const dashMsg = document.getElementById("dash-msg");
  const dashErr = document.getElementById("dash-err");

  let state = null;
  let pollTimer = null;
  let indexingAlbumId = "";
  let stopIndexRequested = false;

  function showBanner(el, msg) {
    dashMsg.classList.add("hidden");
    dashErr.classList.add("hidden");
    el.textContent = msg;
    el.classList.remove("hidden");
  }

  function updateLogos(ver) {
    const src = `/api/logo?v=${encodeURIComponent(ver || Date.now())}`;
    ["admin-login-logo", "admin-header-logo", "studio-preview-logo"].forEach((id) => {
      const img = document.getElementById(id);
      if (img) img.src = src;
    });
  }

  async function loadAdminState() {
    const res = await fetch("/api/admin/state");
    if (res.status === 401) {
      loginView.classList.remove("hidden");
      dashView.classList.add("hidden");
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      return;
    }
    state = await res.json();
    loginView.classList.add("hidden");
    dashView.classList.remove("hidden");
    renderState();

    if (state.tunnel && state.tunnel.status === "starting") {
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = setTimeout(loadAdminState, 2000);
    }
  }

  function getShareOrigin() {
    if (state && state.tunnel && state.tunnel.publicUrl) {
      return state.tunnel.publicUrl.replace(/\/+$/, "");
    }
    if (
      window.location.hostname !== "localhost" &&
      window.location.hostname !== "127.0.0.1"
    ) {
      return window.location.origin;
    }
    return "";
  }

  function renderTunnelBox() {
    const t = (state && state.tunnel) || {};
    const badge = document.getElementById("tunnel-badge");
    const statusText = document.getElementById("tunnel-status-text");
    const urlInput = document.getElementById("public-url-input");
    const copyBtn = document.getElementById("copy-public-url-btn");
    const openBtn = document.getElementById("open-public-url-btn");

    const origin = getShareOrigin();
    if (origin) {
      badge.textContent = "Live Online";
      badge.style.color = "#86efac";
      statusText.textContent = "Online! Each client gallery below has its own public link:";
      urlInput.value = origin + "/";
      copyBtn.disabled = false;
      openBtn.href = origin + "/";
      openBtn.classList.remove("hidden");
    } else if (t.status === "starting") {
      badge.textContent = "Starting...";
      badge.style.color = "#fde68a";
      statusText.textContent = "Connecting to Cloudflare Tunnel to create your public customer links...";
      urlInput.value = "Creating public link (takes ~3-5 seconds)...";
      copyBtn.disabled = true;
      openBtn.classList.add("hidden");
    } else {
      badge.textContent = t.status === "error" ? "Offline" : "Local Only";
      badge.style.color = "#fca5a5";
      statusText.textContent =
        t.lastError ||
        "Public tunnel is not active. Click 'New Link' to start a public link.";
      urlInput.value = "No public link active yet — click 'New Link'";
      copyBtn.disabled = true;
      openBtn.classList.add("hidden");
    }
  }

  function getNextAlbumNumber() {
    const albums = (state && state.albums) || [];
    const maxNum = albums.reduce((m, a) => Math.max(m, Number(a.number) || 0), 0);
    return maxNum + 1;
  }

  function resetAlbumFormToNew() {
    const nextNum = getNextAlbumNumber();
    document.getElementById("album-id").value = "";
    document.getElementById("album-number").value = String(nextNum);
    document.getElementById("album-title").value = "";
    document.getElementById("album-drive-url").value = "";
    document.getElementById("album-event-details").value = "";
    document.getElementById("album-desc").value = "";
    document.getElementById("album-whitelist-mode").value = "open";
    document.getElementById("album-allowed").value = "";
    document.getElementById("album-default").checked = false;
    document.getElementById("album-form-heading").textContent = `Add New Client Gallery (#${nextNum})`;
    document.getElementById("album-submit-btn").textContent = `Save Client #${nextNum}`;
    toggleWhitelistBox();
  }

  function buildWelcomePreviewText(custName, albumTitle) {
    const s = (state && state.studio) || {};
    const w = (state && state.whatsappWelcome) || {};
    const tpl =
      w.templateText ||
      "Hello {name}! Welcome to {studioName}. Thank you for signing in to view your '{albumTitle}' photos. Contact us: {whatsapp} ({address}).";
    return tpl
      .replace(/\{name\}/gi, custName || "Guest")
      .replace(/\{studioName\}/gi, s.studioName || "Sourav Photography")
      .replace(/\{photographerName\}/gi, s.photographerName || "Sourav")
      .replace(/\{albumTitle\}/gi, albumTitle || "Photo Gallery")
      .replace(/\{whatsapp\}/gi, s.whatsapp || "")
      .replace(/\{address\}/gi, s.address || "");
  }

  function renderState() {
    if (!state) return;
    renderTunnelBox();

    const s = state.studio || {};
    updateLogos(s.logoUpdatedAt);
    document.getElementById("admin-header-title").textContent = `${s.studioName || "Sourav Photography"} — Admin`;
    document.getElementById("st-photographer").value = s.photographerName || "";
    document.getElementById("st-studio").value = s.studioName || "";
    document.getElementById("st-whatsapp").value = s.whatsapp || "";
    document.getElementById("st-address").value = s.address || "";
    document.getElementById("st-instagram").value = s.instagram || "";
    document.getElementById("st-tagline").value = s.tagline || "";

    const w = state.whatsappWelcome || {};
    document.getElementById("wm-template-text").value = w.templateText || "";
    document.getElementById("wm-provider").value = w.provider || "none";
    document.getElementById("wm-meta-phone-id").value = w.metaPhoneNumberId || "";
    document.getElementById("wm-meta-template").value = w.metaTemplateName || "";
    document.getElementById("wm-meta-token").value = w.metaAccessToken || "";
    document.getElementById("wm-webhook-url").value = w.webhookUrl || "";
    document.getElementById("wm-webhook-auth").value = w.webhookAuthHeader || "";
    toggleWelcomeBoxes();

    const shareOrigin = getShareOrigin();
    const albums = [...(state.albums || [])].sort(
      (a, b) => (Number(a.number) || 999) - (Number(b.number) || 999)
    );
    const albumsList = document.getElementById("albums-list");
    albumsList.innerHTML = "";

    albums.forEach((album) => {
      const isDef = album.id === state.defaultAlbumId;
      const clientPath = `/g/${encodeURIComponent(album.number || album.id)}`;
      const shareUrl = shareOrigin
        ? `${shareOrigin}${clientPath}`
        : `${window.location.origin}${clientPath}`;
      const isLocalOnly = !shareOrigin;

      const idxInfo = (state.faceIndexSummary && state.faceIndexSummary[album.id]) || {
        indexedCount: 0,
        faceCount: 0,
      };
      const idxText =
        idxInfo.indexedCount > 0
          ? `${idxInfo.indexedCount} photo(s) indexed (${idxInfo.faceCount} faces)`
          : "Not indexed yet (click 'Index Faces' for instant customer search)";

      const div = document.createElement("div");
      div.className = "album-item";
      div.innerHTML = `
        <div style="display:flex; justify-content:space-between; gap:12px; flex-wrap:wrap; align-items:center;">
          <div style="flex:1; min-width:240px;">
            <span class="pill-tag" style="margin-right:8px;">#${escapeHtml(album.number)}</span>
            <strong style="font-size:1.05rem;">${escapeHtml(album.title)}</strong>
            ${isDef ? '<span style="margin-left:8px; font-size:0.8rem; color:var(--blue);">(Default /)</span>' : ""}
            ${album.eventDetails ? `<div style="font-size:0.86rem; color:var(--blue); margin-top:4px;">${escapeHtml(album.eventDetails)}</div>` : ""}
            <div style="font-size:0.84rem; color:var(--muted); margin-top:4px;">
              Drive Link: ${album.driveUrl ? escapeHtml(album.driveUrl) : "<em>Not set yet</em>"}
            </div>
            <div style="font-size:0.84rem; color:var(--muted); margin-top:2px;">
              Separate Client Link: <code>${isLocalOnly ? "Waiting for public link..." : escapeHtml(shareUrl)}</code>
            </div>
            <div style="font-size:0.82rem; color:${idxInfo.indexedCount > 0 ? "#86efac" : "var(--muted)"}; margin-top:4px;">
              Face Search Index: <span class="idx-summary-text">${escapeHtml(idxText)}</span>
            </div>
            <div class="admin-index-bar hidden">
              <div class="fs-progress-track"><div class="fs-progress-bar idx-bar"></div></div>
              <div class="fs-progress-text idx-prog-text"></div>
            </div>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-whatsapp btn-sm copy-btn" style="width:auto;" ${isLocalOnly ? "disabled" : ""}>Copy Link #${escapeHtml(album.number)}</button>
            <a class="btn btn-secondary btn-sm wa-share-btn ${isLocalOnly ? "hidden" : ""}" target="_blank" rel="noopener">Share on WhatsApp</a>
            <button type="button" class="btn btn-primary btn-sm index-faces-btn" ${!album.driveUrl || (indexingAlbumId && indexingAlbumId !== album.id) ? "disabled" : ""}>${indexingAlbumId === album.id ? "Stop Indexing" : "Index Faces"}</button>
            <a class="btn btn-secondary btn-sm" href="${escapeHtml(clientPath)}" target="_blank" rel="noopener">Preview</a>
            <button type="button" class="btn btn-primary btn-sm edit-btn">Edit</button>
            ${
              albums.length > 1
                ? '<button type="button" class="btn btn-danger btn-sm del-btn">Delete</button>'
                : ""
            }
          </div>
        </div>
      `;

      const idxBtn = div.querySelector(".index-faces-btn");
      idxBtn.addEventListener("click", () => {
        if (indexingAlbumId === album.id) {
          stopIndexRequested = true;
          idxBtn.disabled = true;
          idxBtn.textContent = "Stopping...";
          return;
        }
        runAdminFaceIndex(album, div);
      });

      const waMsg = `Hello! Your photos (${album.title}) from ${s.studioName || "Sourav Photography"} are ready. Open this link and sign in with your WhatsApp number to view and download them: ${shareUrl}`;
      div.querySelector(".wa-share-btn").href = `https://wa.me/?text=${encodeURIComponent(waMsg)}`;

      div.querySelector(".copy-btn").addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(shareUrl);
          showBanner(dashMsg, `Copied Client #${album.number} link: ${shareUrl}`);
        } catch {
          showBanner(dashMsg, `Client #${album.number} link: ${shareUrl}`);
        }
      });

      div.querySelector(".edit-btn").addEventListener("click", () => {
        fillAlbumForm(album, isDef);
        document.getElementById("album-form-heading").scrollIntoView({ behavior: "smooth" });
      });

      const delBtn = div.querySelector(".del-btn");
      if (delBtn) {
        delBtn.addEventListener("click", async () => {
          if (!confirm(`Delete Client #${album.number} (${album.title})?`)) return;
          const r = await fetch(`/api/admin/albums/${encodeURIComponent(album.id)}`, {
            method: "DELETE",
          });
          const d = await r.json();
          if (!r.ok) return showBanner(dashErr, d.error || "Failed to delete");
          showBanner(dashMsg, `Deleted gallery #${album.number}.`);
          if (document.getElementById("album-id").value === album.id) {
            resetAlbumFormToNew();
          }
          loadAdminState();
        });
      }

      albumsList.appendChild(div);
    });

    if (!document.getElementById("album-id").value) {
      resetAlbumFormToNew();
    }

    const signins = state.signins || [];
    document.getElementById("signin-count").textContent = String(signins.length);
    const tbody = document.getElementById("signins-tbody");
    tbody.innerHTML = "";
    if (signins.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="6" style="color:var(--muted);">No customers have signed in yet.</td></tr>';
    } else {
      signins.forEach((si) => {
        const tr = document.createElement("tr");
        const dt = new Date(si.signedInAt).toLocaleString();
        const digits = String(si.digits || si.whatsapp || "").replace(/[^\d]/g, "");
        const waNum = digits.length === 10 ? `91${digits}` : digits;
        const msg = buildWelcomePreviewText(si.name, si.albumTitle);
        const waHref = waNum ? `https://wa.me/${waNum}?text=${encodeURIComponent(msg)}` : "#";
        const statusBadge =
          si.welcomeStatus === "sent"
            ? '<span class="pill-tag">Auto-Sent</span>'
            : si.welcomeStatus === "failed"
            ? `<span style="color:#fca5a5;" title="${escapeHtml(si.welcomeDetail)}">Failed</span>`
            : '<span style="color:var(--muted);">Ready</span>';

        tr.innerHTML = `
          <td>${escapeHtml(dt)}</td>
          <td>${escapeHtml(si.name)}</td>
          <td><strong>${escapeHtml(si.whatsapp)}</strong></td>
          <td>#${escapeHtml(si.albumNumber || "")} ${escapeHtml(si.albumTitle)}</td>
          <td>${statusBadge}</td>
          <td>
            <a class="btn btn-whatsapp btn-sm" style="width:auto;" href="${escapeHtml(waHref)}" target="_blank" rel="noopener">Send Welcome</a>
          </td>
        `;
        tbody.appendChild(tr);
      });
    }
  }

  async function runAdminFaceIndex(album, cardEl) {
    if (indexingAlbumId) return;
    indexingAlbumId = album.id;
    stopIndexRequested = false;

    const btn = cardEl.querySelector(".index-faces-btn");
    const barWrap = cardEl.querySelector(".admin-index-bar");
    const barEl = cardEl.querySelector(".idx-bar");
    const textEl = cardEl.querySelector(".idx-prog-text");
    const summaryEl = cardEl.querySelector(".idx-summary-text");

    btn.textContent = "Stop Indexing";
    barWrap.classList.remove("hidden");
    barEl.style.width = "0%";
    textEl.textContent = "Loading photo list and AI face models...";

    try {
      const [filesRes, idxRes] = await Promise.all([
        fetch(`/api/albums/${encodeURIComponent(album.id)}/files`),
        fetch(`/api/albums/${encodeURIComponent(album.id)}/face-index`),
      ]);
      const filesData = await filesRes.json();
      if (!filesRes.ok) throw new Error(filesData.error || "Could not load gallery files.");
      const files = filesData.files || [];
      if (!files.length) {
        textEl.textContent = "No photos found in this Google Drive folder.";
        return;
      }

      const idxData = idxRes.ok ? await idxRes.json() : { entries: {} };
      const existing = idxData.entries || {};
      const remaining = files.filter((f) => !(f.id in existing));
      const total = files.length;
      let done = total - remaining.length;

      if (remaining.length === 0) {
        barEl.style.width = "100%";
        textEl.textContent = `All ${total} photo(s) are already indexed!`;
        showBanner(dashMsg, `Client #${album.number} (${album.title}) is fully indexed for instant face search.`);
        return;
      }

      const api = window.SouravFaceSearch;
      await api.loadModels((msg) => {
        textEl.textContent = msg;
      });

      let pendingBatch = {};
      let pendingCount = 0;
      let faceTotal = Object.values(existing).reduce(
        (sum, arr) => sum + (Array.isArray(arr) ? arr.length : 0),
        0
      );

      async function flushBatch() {
        if (pendingCount === 0) return;
        const payload = pendingBatch;
        pendingBatch = {};
        pendingCount = 0;
        const saveRes = await fetch(
          `/api/admin/albums/${encodeURIComponent(album.id)}/face-index`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ entries: payload }),
          }
        );
        if (saveRes.ok) {
          const saved = await saveRes.json();
          summaryEl.textContent = `${saved.indexedCount} photo(s) indexed (${saved.faceCount} faces)`;
        }
      }

      const CONCURRENCY = 4;
      let cursor = 0;

      const worker = async () => {
        while (!stopIndexRequested) {
          const i = cursor++;
          if (i >= remaining.length) break;
          const file = remaining[i];
          const url = `/api/albums/${encodeURIComponent(album.id)}/thumb/${encodeURIComponent(file.id)}`;
          try {
            const img = await api.loadImageElement(url, 15000);
            const encoded = await api.detectAllFacesEncoded(img);
            pendingBatch[file.id] = encoded;
            pendingCount += 1;
            faceTotal += encoded.length;
          } catch {
            // Skip failed thumbnails so they can be retried later
          }
          done += 1;
          const pct = Math.round((done / total) * 100);
          barEl.style.width = `${pct}%`;
          textEl.textContent = `Indexing ${done} / ${total} photos (${pct}%) • ${faceTotal} faces found`;
          if (pendingCount >= 12) {
            await flushBatch();
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, remaining.length) }, worker));
      await flushBatch();

      if (stopIndexRequested) {
        showBanner(
          dashMsg,
          `Paused face indexing for Client #${album.number} at ${done}/${total} photos. Progress is saved — click 'Index Faces' anytime to continue.`
        );
      } else {
        barEl.style.width = "100%";
        showBanner(
          dashMsg,
          `Completed! Client #${album.number} (${album.title}) is indexed (${total} photos, ${faceTotal} faces). Customers now get instant face search!`
        );
      }
    } catch (err) {
      showBanner(dashErr, "Face indexing error: " + err.message);
      textEl.textContent = "Error: " + err.message;
    } finally {
      indexingAlbumId = "";
      stopIndexRequested = false;
      loadAdminState();
    }
  }

  function fillAlbumForm(album, isDef) {
    document.getElementById("album-id").value = album.id || "";
    document.getElementById("album-number").value = String(album.number || 1);
    document.getElementById("album-title").value = album.title || "";
    document.getElementById("album-drive-url").value = album.driveUrl || "";
    document.getElementById("album-event-details").value = album.eventDetails || "";
    document.getElementById("album-desc").value = album.description || "";
    document.getElementById("album-whitelist-mode").value = album.requireWhitelist
      ? "whitelist"
      : "open";
    document.getElementById("album-allowed").value = (album.allowedNumbers || []).join("\n");
    document.getElementById("album-default").checked = Boolean(isDef);
    document.getElementById("album-form-heading").textContent = `Edit Client Gallery #${album.number} (${album.title})`;
    document.getElementById("album-submit-btn").textContent = `Update Client #${album.number}`;
    toggleWhitelistBox();
  }

  function toggleWhitelistBox() {
    const mode = document.getElementById("album-whitelist-mode").value;
    const box = document.getElementById("whitelist-box");
    if (mode === "whitelist") box.classList.remove("hidden");
    else box.classList.add("hidden");
  }

  function toggleWelcomeBoxes() {
    const provider = document.getElementById("wm-provider").value;
    const metaBox = document.getElementById("wm-meta-box");
    const hookBox = document.getElementById("wm-webhook-box");
    metaBox.classList.toggle("hidden", provider !== "meta");
    hookBox.classList.toggle("hidden", provider !== "webhook");
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  document.getElementById("copy-public-url-btn").addEventListener("click", async () => {
    const val = document.getElementById("public-url-input").value;
    if (!val.startsWith("http")) return;
    try {
      await navigator.clipboard.writeText(val);
      showBanner(dashMsg, `Copied public customer link: ${val}`);
    } catch {
      showBanner(dashMsg, `Public link: ${val}`);
    }
  });

  document.getElementById("restart-tunnel-btn").addEventListener("click", async () => {
    const res = await fetch("/api/admin/tunnel/restart", { method: "POST" });
    if (res.ok) {
      showBanner(dashMsg, "Generating a new public link... please wait a few seconds.");
      setTimeout(loadAdminState, 1500);
    }
  });

  document.getElementById("new-gallery-scroll-btn").addEventListener("click", () => {
    resetAlbumFormToNew();
    document.getElementById("album-form-heading").scrollIntoView({ behavior: "smooth" });
    document.getElementById("album-title").focus();
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const target = btn.getAttribute("data-tab");
      ["albums", "studio", "welcome", "signins", "security"].forEach((t) => {
        const el = document.getElementById(`tab-${t}`);
        if (t === target) el.classList.remove("hidden");
        else el.classList.add("hidden");
      });
    });
  });

  document.getElementById("admin-login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    loginErr.classList.add("hidden");
    const password = document.getElementById("admin-pass").value;
    const res = await fetch("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const data = await res.json();
    if (!res.ok) {
      loginErr.textContent = data.error || "Login failed.";
      loginErr.classList.remove("hidden");
      return;
    }
    document.getElementById("admin-pass").value = "";
    loadAdminState();
  });

  document.getElementById("admin-logout-btn").addEventListener("click", async () => {
    await fetch("/api/admin/logout", { method: "POST" });
    loadAdminState();
  });

  document.getElementById("album-whitelist-mode").addEventListener("change", toggleWhitelistBox);
  document.getElementById("wm-provider").addEventListener("change", toggleWelcomeBoxes);

  document.getElementById("album-reset-btn").addEventListener("click", resetAlbumFormToNew);

  document.getElementById("album-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      id: document.getElementById("album-id").value || undefined,
      number: Number(document.getElementById("album-number").value),
      title: document.getElementById("album-title").value,
      driveUrl: document.getElementById("album-drive-url").value,
      eventDetails: document.getElementById("album-event-details").value,
      description: document.getElementById("album-desc").value,
      requireWhitelist: document.getElementById("album-whitelist-mode").value === "whitelist",
      allowedNumbers: document.getElementById("album-allowed").value,
      setAsDefault: document.getElementById("album-default").checked,
    };
    const res = await fetch("/api/admin/albums", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) return showBanner(dashErr, data.error || "Failed to save gallery.");
    showBanner(
      dashMsg,
      `Saved Client #${data.album.number} (${data.album.title})! Copy Link #${data.album.number} above to share.`
    );
    await loadAdminState();
    resetAlbumFormToNew();
  });

  document.getElementById("upload-logo-btn").addEventListener("click", () => {
    const fileInput = document.getElementById("logo-file-input");
    const file = fileInput.files && fileInput.files[0];
    if (!file) {
      return showBanner(dashErr, "Please choose a logo image file first.");
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const res = await fetch("/api/admin/logo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, dataUrl: reader.result }),
      });
      const data = await res.json();
      if (!res.ok) return showBanner(dashErr, data.error || "Failed to upload logo.");
      fileInput.value = "";
      showBanner(dashMsg, "Studio logo updated!");
      loadAdminState();
    };
    reader.readAsDataURL(file);
  });

  document.getElementById("reset-logo-btn").addEventListener("click", async () => {
    const res = await fetch("/api/admin/logo", { method: "DELETE" });
    const data = await res.json();
    if (!res.ok) return showBanner(dashErr, data.error || "Failed to reset logo.");
    showBanner(dashMsg, "Logo reset to default.");
    loadAdminState();
  });

  document.getElementById("studio-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = await fetch("/api/admin/studio", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        photographerName: document.getElementById("st-photographer").value,
        studioName: document.getElementById("st-studio").value,
        whatsapp: document.getElementById("st-whatsapp").value,
        address: document.getElementById("st-address").value,
        instagram: document.getElementById("st-instagram").value,
        tagline: document.getElementById("st-tagline").value,
      }),
    });
    const data = await res.json();
    if (!res.ok) return showBanner(dashErr, data.error || "Failed to save studio details.");
    showBanner(dashMsg, "Studio details updated!");
    loadAdminState();
  });

  document.getElementById("welcome-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = await fetch("/api/admin/whatsapp-welcome", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        templateText: document.getElementById("wm-template-text").value,
        provider: document.getElementById("wm-provider").value,
        metaPhoneNumberId: document.getElementById("wm-meta-phone-id").value,
        metaTemplateName: document.getElementById("wm-meta-template").value,
        metaAccessToken: document.getElementById("wm-meta-token").value,
        webhookUrl: document.getElementById("wm-webhook-url").value,
        webhookAuthHeader: document.getElementById("wm-webhook-auth").value,
      }),
    });
    const data = await res.json();
    if (!res.ok) return showBanner(dashErr, data.error || "Failed to save WhatsApp settings.");
    showBanner(dashMsg, "WhatsApp welcome message settings saved!");
    loadAdminState();
  });

  document.getElementById("refresh-signins-btn").addEventListener("click", loadAdminState);

  document.getElementById("pass-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const newPassword = document.getElementById("new-admin-pass").value;
    const res = await fetch("/api/admin/password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ newPassword }),
    });
    const data = await res.json();
    if (!res.ok) return showBanner(dashErr, data.error || "Failed to update password.");
    document.getElementById("new-admin-pass").value = "";
    showBanner(dashMsg, "Admin password updated!");
  });

  loadAdminState();
})();
