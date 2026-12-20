"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const defaultDrive = require("./drive");
const { PortalStore, normalizePhoneDigits } = require("./store");
const { TunnelManager } = require("./tunnel");
const defaultWhatsapp = require("./whatsapp");

const PUBLIC_DIR = path.join(__dirname, "public");
const DEFAULT_LOGO_PATH = path.join(__dirname, "public", "logo.jpeg");
const INDEX_HTML_PATH = path.join(__dirname, "public", "index.html");
const ADMIN_HTML_PATH = path.join(__dirname, "public", "admin.html");
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".bin": "application/octet-stream",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  }
  return out;
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, limitBytes = 7 * 1024 * 1024) {
  if (req.body !== undefined) {
    if (Buffer.isBuffer(req.body)) {
      if (req.body.length > limitBytes) {
        return Promise.reject(new Error("Request body too large"));
      }
      try {
        return Promise.resolve(req.body.length ? JSON.parse(req.body.toString("utf8")) : {});
      } catch {
        return Promise.reject(new Error("Invalid JSON body"));
      }
    }
    if (typeof req.body === "string") {
      if (Buffer.byteLength(req.body, "utf8") > limitBytes) {
        return Promise.reject(new Error("Request body too large"));
      }
      try {
        return Promise.resolve(req.body ? JSON.parse(req.body) : {});
      } catch {
        return Promise.reject(new Error("Invalid JSON body"));
      }
    }
    if (typeof req.body === "object" && req.body !== null) {
      return Promise.resolve(req.body);
    }
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limitBytes) {
        req.destroy();
        reject(new Error("Request body too large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function isHttpsRequest(req) {
  const proto = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
  return proto === "https" || Boolean(req.socket && req.socket.encrypted);
}

function setCookieHeader(name, value, maxAgeSec, isSecure = false) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (typeof maxAgeSec === "number") {
    parts.push(`Max-Age=${maxAgeSec}`);
  }
  if (isSecure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

function sanitizeFilename(name) {
  return (
    String(name || "photo.jpg")
      .replace(/[\r\n"\\/:*?<>|]+/g, "_")
      .trim() || "photo.jpg"
  );
}

function pipeStreamToResponse(stream, res) {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    stream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(500);
        res.end("Failed to read file");
      } else if (!res.writableEnded) {
        res.end();
      }
      done();
    });
    res.on("finish", done);
    res.on("close", done);
    stream.pipe(res);
  });
}

function createAppServer(options = {}) {
  const store = new PortalStore(options.dataDir, {
    redisClient: options.redisClient,
  });
  const drive = options.driveClient || defaultDrive;
  const tunnel = options.tunnelManager || new TunnelManager();
  const whatsappClient = options.whatsappClient || defaultWhatsapp;
  const albumFilesCache = new Map(); // albumId -> { fetchedAt, driveUrl, files }

  function invalidateCache(albumId) {
    if (albumId) albumFilesCache.delete(albumId);
    else albumFilesCache.clear();
  }

  async function getAlbumFilesCached(album, forceRefresh = false) {
    if (!album || !album.driveUrl) {
      return [];
    }
    const cached = albumFilesCache.get(album.id);
    if (
      !forceRefresh &&
      cached &&
      cached.driveUrl === album.driveUrl &&
      Date.now() - cached.fetchedAt < 60 * 1000
    ) {
      return cached.files;
    }
    const files = await drive.listDriveFiles(album.driveUrl, album.title);
    albumFilesCache.set(album.id, {
      fetchedAt: Date.now(),
      driveUrl: album.driveUrl,
      files,
    });
    return files;
  }

  function getCustomerSession(req) {
    const cookies = parseCookies(req);
    const token = cookies.sourav_customer;
    const payload = store.verifyToken(token);
    if (!payload || payload.role !== "customer") return null;
    return payload;
  }

  function getAdminSession(req) {
    const cookies = parseCookies(req);
    const token = cookies.sourav_admin;
    const payload = store.verifyToken(token);
    if (!payload || payload.role !== "admin") return null;
    return payload;
  }

  async function handleRequest(req, res) {
    try {
      const urlObj = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const pathname = urlObj.pathname;
      const method = req.method.toUpperCase();
      const secureCookie = isHttpsRequest(req);

      if (pathname.startsWith("/api/")) {
        await store.syncFromCloud(method !== "GET");
      }

      // --- Studio Logo (serves custom uploaded logo if present, else default logo.jpeg) ---
      if (method === "GET" && (pathname === "/api/logo" || pathname === "/logo.jpeg")) {
        const customPath = store.getCustomLogoPath();
        const filePath = customPath || DEFAULT_LOGO_PATH;
        if (fs.existsSync(filePath)) {
          const ext = path.extname(filePath).toLowerCase();
          res.writeHead(200, {
            "Content-Type": MIME_TYPES[ext] || "image/jpeg",
            "Cache-Control": "no-store",
          });
          return await pipeStreamToResponse(fs.createReadStream(filePath), res);
        }
        res.writeHead(404);
        return res.end("Logo not found");
      }

      // --- Public branding (never leaks Drive link or studio contact details before login) ---
      if (method === "GET" && pathname === "/api/public-info") {
        const albumKey = urlObj.searchParams.get("album") || "";
        const album = store.getAlbum(albumKey);
        if (!album) {
          return sendJson(res, 404, {
            studioName: store.config.studio.studioName,
            logoUpdatedAt: store.config.studio.logoUpdatedAt || 0,
            active: false,
            error: "Client gallery not found.",
          });
        }
        return sendJson(res, 200, {
          studioName: store.config.studio.studioName,
          logoUpdatedAt: store.config.studio.logoUpdatedAt || 0,
          albumId: album.id,
          albumNumber: album.number,
          albumTitle: album.title,
          eventDetails: album.eventDetails || "",
          albumDescription: album.description || "",
          requireWhitelist: Boolean(album.requireWhitelist),
          active: Boolean(album.active),
          configured: Boolean(album.driveUrl),
        });
      }

      // --- Customer WhatsApp Sign-In ---
      if (method === "POST" && pathname === "/api/signin") {
        const body = await readJsonBody(req);
        const name = String(body.name || "").trim();
        const countryCode = String(body.countryCode || "+91").trim();
        const rawWhatsapp = String(body.whatsapp || "").trim();
        const album = store.getAlbum(String(body.albumId || "").trim());

        if (!album || !album.active) {
          return sendJson(res, 404, { error: "This photo gallery is currently unavailable." });
        }
        if (name.length < 2) {
          return sendJson(res, 400, { error: "Please enter your full name." });
        }
        const digits = normalizePhoneDigits(rawWhatsapp);
        if (digits.length < 6 || digits.length > 15) {
          return sendJson(res, 400, {
            error: "Please enter a valid WhatsApp mobile number.",
          });
        }
        if (!store.isWhatsappAllowed(album, countryCode, rawWhatsapp)) {
          return sendJson(res, 403, {
            error:
              "This WhatsApp number is not authorized for this private album. Please contact Sourav Photography.",
          });
        }

        const fullDigits = normalizePhoneDigits(`${countryCode}${rawWhatsapp}`);
        const welcomeRes = await whatsappClient.sendWelcomeMessage(
          store.config.whatsappWelcome,
          {
            toDigits: fullDigits || digits,
            name,
            studio: store.config.studio,
            album,
          }
        );

        const record = store.recordSignin({
          name,
          countryCode,
          rawWhatsapp,
          album,
          welcomeStatus: welcomeRes.status,
          welcomeDetail: welcomeRes.detail,
          userAgent: req.headers["user-agent"],
          ip:
            req.headers["cf-connecting-ip"] ||
            req.headers["x-forwarded-for"] ||
            req.socket.remoteAddress,
        });
        await store.flushCloud();

        const token = store.signToken({
          role: "customer",
          signinId: record.id,
          name: record.name,
          whatsapp: record.whatsapp,
          albumId: album.id,
          signedInAt: record.signedInAt,
          welcomeStatus: welcomeRes.status,
          exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
        });

        return sendJson(
          res,
          200,
          {
            ok: true,
            albumId: album.id,
            welcomeStatus: welcomeRes.status,
          },
          { "Set-Cookie": setCookieHeader("sourav_customer", token, 7 * 24 * 3600, secureCookie) }
        );
      }

      if (method === "POST" && pathname === "/api/signout") {
        return sendJson(
          res,
          200,
          { ok: true },
          { "Set-Cookie": setCookieHeader("sourav_customer", "", 0, secureCookie) }
        );
      }

      // --- Authenticated Customer Session & Studio Details ---
      if (method === "GET" && pathname === "/api/session") {
        const sess = getCustomerSession(req);
        if (!sess) {
          return sendJson(res, 401, { signedIn: false });
        }
        const requestedKey = urlObj.searchParams.get("album") || sess.albumId;
        const album = store.getAlbum(requestedKey);
        if (!album || !album.active || sess.albumId !== album.id) {
          return sendJson(res, 401, { signedIn: false });
        }
        const welcomeMessage = whatsappClient.buildWelcomeMessage(
          store.config.whatsappWelcome?.templateText,
          {
            name: sess.name,
            studio: store.config.studio,
            album,
          }
        );
        return sendJson(res, 200, {
          signedIn: true,
          customer: {
            name: sess.name,
            whatsapp: sess.whatsapp,
            signedInAt: sess.signedInAt,
          },
          welcomeStatus: sess.welcomeStatus || "manual",
          welcomeMessage,
          studio: {
            photographerName: store.config.studio.photographerName,
            studioName: store.config.studio.studioName,
            whatsapp: store.config.studio.whatsapp,
            address: store.config.studio.address,
            instagram: store.config.studio.instagram,
            tagline: store.config.studio.tagline,
            logoUpdatedAt: store.config.studio.logoUpdatedAt || 0,
          },
          album: {
            id: album.id,
            number: album.number,
            title: album.title,
            eventDetails: album.eventDetails || "",
            description: album.description || "",
            configured: Boolean(album.driveUrl),
          },
        });
      }

      // --- Authenticated Album File List (hides raw Drive URL) ---
      const filesMatch = pathname.match(/^\/api\/albums\/([^/]+)\/files$/);
      if (method === "GET" && filesMatch) {
        const albumId = decodeURIComponent(filesMatch[1]);
        const sess = getCustomerSession(req);
        const admin = getAdminSession(req);
        if (!admin && (!sess || sess.albumId !== albumId)) {
          return sendJson(res, 401, { error: "Please sign in with your WhatsApp number first." });
        }
        const album = store.getAlbum(albumId);
        if (!album || album.id !== albumId || !album.active) {
          return sendJson(res, 404, { error: "Album not found." });
        }
        if (!album.driveUrl) {
          return sendJson(res, 200, { configured: false, files: [] });
        }
        const forceRefresh = urlObj.searchParams.get("refresh") === "1";
        const files = await getAlbumFilesCached(album, forceRefresh);
        return sendJson(res, 200, { configured: true, files });
      }

      // --- Authenticated Face Search Index (read-only for signed-in customers & admin) ---
      const faceIdxMatch = pathname.match(/^\/api\/albums\/([^/]+)\/face-index$/);
      if (method === "GET" && faceIdxMatch) {
        const albumId = decodeURIComponent(faceIdxMatch[1]);
        const sess = getCustomerSession(req);
        const admin = getAdminSession(req);
        if (!admin && (!sess || sess.albumId !== albumId)) {
          return sendJson(res, 401, { error: "Please sign in with your WhatsApp number first." });
        }
        const album = store.getAlbum(albumId);
        if (!album || album.id !== albumId || !album.active) {
          return sendJson(res, 404, { error: "Album not found." });
        }
        const idx = await store.getFaceIndex(albumId);
        const summary = store._summarizeFaceIndex(idx);
        return sendJson(res, 200, {
          albumId: album.id,
          modelVersion: idx.modelVersion || "faceapi-ssd-r34-v1",
          updatedAt: idx.updatedAt,
          indexedCount: summary.indexedCount,
          faceCount: summary.faceCount,
          entries: idx.entries || {},
        });
      }

      // --- Authenticated Thumbnail Proxy ---
      const thumbMatch = pathname.match(/^\/api\/albums\/([^/]+)\/thumb\/([^/]+)$/);
      if (method === "GET" && thumbMatch) {
        const albumId = decodeURIComponent(thumbMatch[1]);
        const fileId = decodeURIComponent(thumbMatch[2]);
        const sess = getCustomerSession(req);
        const admin = getAdminSession(req);
        if (!admin && (!sess || sess.albumId !== albumId)) {
          res.writeHead(401);
          return res.end("Unauthorized");
        }
        if (!drive.VALID_DRIVE_ID.test(fileId)) {
          res.writeHead(400);
          return res.end("Invalid file ID");
        }
        const album = store.getAlbum(albumId);
        if (!album || album.id !== albumId) {
          res.writeHead(404);
          return res.end("Not found");
        }
        const files = await getAlbumFilesCached(album);
        if (!files.some((f) => f.id === fileId)) {
          res.writeHead(404);
          return res.end("File not in album");
        }
        const thumb = await drive.fetchDriveThumbnail(fileId);
        res.writeHead(200, {
          "Content-Type": thumb.headers["content-type"] || "image/jpeg",
          "Cache-Control": "private, max-age=1800",
        });
        return res.end(thumb.body);
      }

      // --- Authenticated File Download Proxy (streams from Drive without revealing Drive link) ---
      const dlMatch = pathname.match(/^\/api\/albums\/([^/]+)\/download\/([^/]+)$/);
      if (method === "GET" && dlMatch) {
        const albumId = decodeURIComponent(dlMatch[1]);
        const fileId = decodeURIComponent(dlMatch[2]);
        const sess = getCustomerSession(req);
        const admin = getAdminSession(req);
        if (!admin && (!sess || sess.albumId !== albumId)) {
          return sendJson(res, 401, { error: "Please sign in with your WhatsApp number first." });
        }
        if (!drive.VALID_DRIVE_ID.test(fileId)) {
          return sendJson(res, 400, { error: "Invalid file ID." });
        }
        const album = store.getAlbum(albumId);
        if (!album || album.id !== albumId) {
          return sendJson(res, 404, { error: "Album not found." });
        }
        const files = await getAlbumFilesCached(album);
        const entry = files.find((f) => f.id === fileId);
        if (!entry) {
          return sendJson(res, 404, { error: "File not found in this album." });
        }

        const upstream = await drive.fetchDriveDownload(fileId);
        const contentLength = Number(upstream.headers["content-length"] || 0);
        const isVercel = Boolean(process.env.VERCEL || options.vercelMode);
        if (isVercel && contentLength > 4 * 1024 * 1024 && upstream.finalUrl) {
          if (upstream.stream && typeof upstream.stream.destroy === "function") {
            upstream.stream.destroy();
          }
          res.writeHead(302, {
            Location: upstream.finalUrl,
            "Cache-Control": "no-store",
          });
          res.end();
          return;
        }

        const filename = sanitizeFilename(entry.name);
        const headers = {
          "Content-Type": upstream.headers["content-type"] || "application/octet-stream",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Cache-Control": "no-store",
        };
        if (upstream.headers["content-length"]) {
          headers["Content-Length"] = upstream.headers["content-length"];
        }
        res.writeHead(200, headers);
        await pipeStreamToResponse(upstream.stream, res);
        return;
      }

      // --- Admin Auth & Management APIs ---
      if (method === "POST" && pathname === "/api/admin/login") {
        const body = await readJsonBody(req);
        if (!store.verifyAdminPassword(body.password)) {
          return sendJson(res, 401, { error: "Incorrect admin password." });
        }
        const token = store.signToken({
          role: "admin",
          exp: Date.now() + 24 * 60 * 60 * 1000,
        });
        return sendJson(
          res,
          200,
          { ok: true },
          { "Set-Cookie": setCookieHeader("sourav_admin", token, 24 * 3600, secureCookie) }
        );
      }

      if (method === "POST" && pathname === "/api/admin/logout") {
        return sendJson(
          res,
          200,
          { ok: true },
          { "Set-Cookie": setCookieHeader("sourav_admin", "", 0, secureCookie) }
        );
      }

      if (pathname.startsWith("/api/admin/")) {
        const admin = getAdminSession(req);
        if (!admin) {
          return sendJson(res, 401, { error: "Admin login required." });
        }

        if (method === "GET" && pathname === "/api/admin/state") {
          const faceIndexSummary = {};
          for (const a of store.config.albums || []) {
            faceIndexSummary[a.id] = store.getFaceIndexSummarySync(a.id);
          }
          return sendJson(res, 200, {
            studio: store.config.studio,
            whatsappWelcome: store.config.whatsappWelcome,
            defaultAlbumId: store.config.defaultAlbumId,
            albums: store.config.albums,
            faceIndexSummary,
            signins: store.signins,
            tunnel: tunnel.getStatus(),
            storageMode: store.storageMode,
          });
        }

        const adminFaceIdxMatch = pathname.match(/^\/api\/admin\/albums\/([^/]+)\/face-index$/);
        if (adminFaceIdxMatch) {
          const albumId = decodeURIComponent(adminFaceIdxMatch[1]);
          const album = store.getAlbum(albumId);
          if (!album || album.id !== albumId) {
            return sendJson(res, 404, { error: "Album not found." });
          }
          if (method === "POST") {
            const body = await readJsonBody(req, 7 * 1024 * 1024);
            const result = await store.saveFaceIndexPatch(
              albumId,
              body.entries || {},
              Boolean(body.replace)
            );
            await store.flushCloud();
            return sendJson(res, 200, { ok: true, ...result });
          }
          if (method === "DELETE") {
            store.clearFaceIndex(albumId);
            await store.flushCloud();
            return sendJson(res, 200, { ok: true });
          }
        }

        if (method === "POST" && pathname === "/api/admin/tunnel/restart") {
          if (process.env.VERCEL || options.disableTunnel) {
            return sendJson(res, 200, { ok: true, tunnel: tunnel.getStatus() });
          }
          const port = server.address()?.port || Number(process.env.PORT || 3000);
          tunnel.restart(port);
          return sendJson(res, 200, { ok: true, tunnel: tunnel.getStatus() });
        }

        if (method === "PUT" && pathname === "/api/admin/studio") {
          const body = await readJsonBody(req);
          const studio = store.updateStudio(body);
          await store.flushCloud();
          return sendJson(res, 200, { ok: true, studio });
        }

        if (method === "POST" && pathname === "/api/admin/logo") {
          const body = await readJsonBody(req, 7 * 1024 * 1024);
          const dataUrl = String(body.dataUrl || "");
          const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i);
          if (!match) {
            return sendJson(res, 400, {
              error: "Please upload a valid PNG, JPG, or WEBP image.",
            });
          }
          const ext = match[1].toLowerCase() === "jpeg" ? ".jpg" : `.${match[1].toLowerCase()}`;
          const buf = Buffer.from(match[2], "base64");
          if (buf.length > 5 * 1024 * 1024) {
            return sendJson(res, 400, { error: "Logo image must be under 5 MB." });
          }
          const studio = store.saveCustomLogo(ext, buf);
          await store.flushCloud();
          return sendJson(res, 200, { ok: true, studio });
        }

        if (method === "DELETE" && pathname === "/api/admin/logo") {
          const studio = store.resetCustomLogo();
          await store.flushCloud();
          return sendJson(res, 200, { ok: true, studio });
        }

        if (method === "PUT" && pathname === "/api/admin/whatsapp-welcome") {
          const body = await readJsonBody(req);
          const whatsappWelcome = store.updateWhatsappWelcome(body);
          await store.flushCloud();
          return sendJson(res, 200, { ok: true, whatsappWelcome });
        }

        if (method === "POST" && pathname === "/api/admin/albums") {
          const body = await readJsonBody(req);
          if (body.driveUrl && !drive.parseDriveUrl(body.driveUrl)) {
            return sendJson(res, 400, {
              error: "Please enter a valid Google Drive folder or file link.",
            });
          }
          const album = store.upsertAlbum(body);
          await store.flushCloud();
          invalidateCache(album.id);
          return sendJson(res, 200, {
            ok: true,
            album,
            defaultAlbumId: store.config.defaultAlbumId,
          });
        }

        const adminAlbumMatch = pathname.match(/^\/api\/admin\/albums\/([^/]+)$/);
        if (method === "DELETE" && adminAlbumMatch) {
          const id = decodeURIComponent(adminAlbumMatch[1]);
          store.deleteAlbum(id);
          await store.flushCloud();
          invalidateCache(id);
          return sendJson(res, 200, {
            ok: true,
            defaultAlbumId: store.config.defaultAlbumId,
          });
        }

        if (method === "POST" && pathname === "/api/admin/password") {
          const body = await readJsonBody(req);
          store.setAdminPassword(String(body.newPassword || ""));
          await store.flushCloud();
          return sendJson(res, 200, { ok: true });
        }

        if (method === "GET" && pathname === "/api/admin/signins.csv") {
          const escapeCsv = (v) => `"${String(v || "").replace(/"/g, '""')}"`;
          const rows = [
            [
              "Signed In At",
              "Customer Name",
              "WhatsApp Number",
              "Client #",
              "Gallery",
              "Welcome Status",
            ],
            ...store.signins.map((s) => [
              s.signedInAt,
              s.name,
              s.whatsapp,
              s.albumNumber || "",
              s.albumTitle,
              s.welcomeStatus || "",
            ]),
          ]
            .map((r) => r.map(escapeCsv).join(","))
            .join("\r\n");

          res.writeHead(200, {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="sourav_customer_signins.csv"',
          });
          return res.end(rows);
        }

        return sendJson(res, 404, { error: "Admin endpoint not found." });
      }

      // --- Static files & clean client gallery routes (/g/1, /g/2, /g/3, etc.) ---
      let relPath = pathname;
      let explicitFilePath = null;
      if (pathname === "/" || /^\/g\/[^/]+\/?$/.test(pathname)) {
        relPath = "/index.html";
        explicitFilePath = INDEX_HTML_PATH;
      } else if (pathname === "/admin") {
        relPath = "/admin.html";
        explicitFilePath = ADMIN_HTML_PATH;
      }

      const safePath = explicitFilePath || path.normalize(path.join(PUBLIC_DIR, relPath));
      if (!safePath.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        return res.end("Forbidden");
      }
      if (fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
        const ext = path.extname(safePath).toLowerCase();
        const staticHeaders = {
          "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
        };
        if (pathname.startsWith("/models/") || pathname.startsWith("/vendor/")) {
          staticHeaders["Cache-Control"] = "public, max-age=604800";
        }
        res.writeHead(200, staticHeaders);
        return await pipeStreamToResponse(fs.createReadStream(safePath), res);
      }

      res.writeHead(404);
      res.end("Not found");
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err.message || "Internal server error" });
      } else {
        res.end();
      }
    }
  }

  const server = options.skipHttpServer ? null : http.createServer(handleRequest);

  return { server, handler: handleRequest, store, tunnel };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const { server, tunnel } = createAppServer();
  server.listen(port, "0.0.0.0", () => {
    console.log(`Sourav Photography Gallery Portal running locally at http://localhost:${port}`);
    console.log(`Admin Panel: http://localhost:${port}/admin`);
    if (!process.env.NO_TUNNEL) {
      console.log("Starting public customer link (Cloudflare Tunnel)...");
      tunnel.start(port);
    }
  });
  const shutdown = () => {
    tunnel.stop();
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

let defaultVercelHandler = null;
function vercelEntry(req, res) {
  if (!defaultVercelHandler) {
    defaultVercelHandler = createAppServer({
      skipHttpServer: true,
      disableTunnel: true,
      vercelMode: true,
    }).handler;
  }
  return defaultVercelHandler(req, res);
}

vercelEntry.createAppServer = createAppServer;

module.exports = vercelEntry;
