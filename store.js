"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

function resolveDefaultDataDir() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  if (process.env.VERCEL) return path.join(os.tmpdir(), "sourav-gallery-data");
  return path.join(__dirname, "data");
}

const DEFAULT_DATA_DIR = resolveDefaultDataDir();

/**
 * Lightweight Upstash / Vercel KV REST client using built-in fetch (zero dependencies).
 */
function createRedisClientFromEnv() {
  const url = (
    process.env.UPSTASH_REDIS_REST_URL ||
    process.env.KV_REST_API_URL ||
    ""
  ).replace(/\/+$/, "");
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.KV_REST_API_TOKEN ||
    "";
  if (!url || !token) return null;

  async function command(cmd) {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(cmd),
    });
    if (!res.ok) {
      throw new Error(`Redis REST error (${res.status})`);
    }
    const json = await res.json();
    if (json && json.error) {
      throw new Error(`Redis error: ${json.error}`);
    }
    return json ? json.result : null;
  }

  async function pipeline(commands) {
    const res = await fetch(`${url}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(commands),
    });
    if (!res.ok) {
      throw new Error(`Redis REST pipeline error (${res.status})`);
    }
    const json = await res.json();
    return Array.isArray(json) ? json.map((item) => item?.result ?? null) : [];
  }

  return {
    get: (key) => command(["GET", key]),
    set: (key, value) => command(["SET", key, value]),
    mget: (keys) => pipeline(keys.map((k) => ["GET", k])),
    mset: (entries) => pipeline(entries.map(([k, v]) => ["SET", k, v])),
  };
}

function hashPassword(password, saltHex) {
  const salt = saltHex || crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(":")) return false;
  const [salt, expectedHex] = storedHash.split(":");
  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Normalize a WhatsApp number to digits (preserving optional leading country code digits).
 */
function normalizePhoneDigits(raw) {
  return String(raw || "").replace(/[^\d]/g, "");
}

function formatWhatsappDisplay(countryCode, rawNumber) {
  const cc = String(countryCode || "").replace(/[^\d+]/g, "");
  const cleaned = String(rawNumber || "").trim();
  if (!cc || cleaned.startsWith("+")) return cleaned;
  return `${cc} ${cleaned}`;
}

class PortalStore {
  constructor(dataDir = DEFAULT_DATA_DIR, options = {}) {
    this.dataDir = dataDir || resolveDefaultDataDir();
    this.configPath = path.join(this.dataDir, "config.json");
    this.signinsPath = path.join(this.dataDir, "signins.json");
    this.secretPath = path.join(this.dataDir, "secret.key");
    this.faceIndexDir = path.join(this.dataDir, "face-index");
    this.redis = options.redisClient || createRedisClientFromEnv();
    this.keyPrefix = process.env.REDIS_KEY_PREFIX || "sourav_portal";
    this.storageMode = this.redis
      ? "redis"
      : process.env.VERCEL
        ? "ephemeral"
        : "local";
    this._pendingCloudWrites = new Map();
    this._lastCloudSyncAt = 0;

    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.faceIndexDir, { recursive: true });
    this.secret = this._loadOrCreateSecret();
    this.config = this._loadOrCreateConfig();
    this._migrateConfig();
    this.signins = this._loadOrCreateSignins();
  }

  _cloudKey(name) {
    return `${this.keyPrefix}:${name}`;
  }

  _queueCloudWrite(name, value) {
    if (!this.redis) return;
    this._pendingCloudWrites.set(this._cloudKey(name), value);
  }

  async flushCloud() {
    if (!this.redis || this._pendingCloudWrites.size === 0) return;
    const entries = Array.from(this._pendingCloudWrites.entries());
    this._pendingCloudWrites.clear();
    if (typeof this.redis.mset === "function") {
      await this.redis.mset(entries);
    } else {
      for (const [k, v] of entries) {
        await this.redis.set(k, v);
      }
    }
    this._lastCloudSyncAt = Date.now();
  }

  async syncFromCloud(force = false) {
    if (!this.redis) return;
    if (!force && Date.now() - this._lastCloudSyncAt < 2000) {
      return;
    }

    const keys = [
      this._cloudKey("secret"),
      this._cloudKey("config"),
      this._cloudKey("signins"),
      this._cloudKey("logo"),
    ];
    const [cloudSecret, cloudConfigRaw, cloudSigninsRaw, cloudLogoRaw] =
      typeof this.redis.mget === "function"
        ? await this.redis.mget(keys)
        : await Promise.all(keys.map((k) => this.redis.get(k)));

    const toSeed = [];

    if (!process.env.SESSION_SECRET) {
      if (typeof cloudSecret === "string" && cloudSecret.trim()) {
        this.secret = cloudSecret.trim();
        fs.writeFileSync(this.secretPath, this.secret, "utf8");
      } else {
        toSeed.push([this._cloudKey("secret"), this.secret]);
      }
    }

    if (typeof cloudConfigRaw === "string" && cloudConfigRaw.trim()) {
      try {
        this.config = JSON.parse(cloudConfigRaw);
        this._migrateConfig(true);
        fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), "utf8");
      } catch {
        // Keep local config if cloud payload is malformed
      }
    } else {
      toSeed.push([this._cloudKey("config"), JSON.stringify(this.config)]);
    }

    if (typeof cloudSigninsRaw === "string" && cloudSigninsRaw.trim()) {
      try {
        const parsed = JSON.parse(cloudSigninsRaw);
        if (Array.isArray(parsed)) {
          this.signins = parsed;
          fs.writeFileSync(this.signinsPath, JSON.stringify(this.signins, null, 2), "utf8");
        }
      } catch {
        // Keep local signins if cloud payload is malformed
      }
    } else {
      toSeed.push([this._cloudKey("signins"), JSON.stringify(this.signins)]);
    }

    if (typeof cloudLogoRaw === "string") {
      if (cloudLogoRaw.trim()) {
        try {
          const parsed = JSON.parse(cloudLogoRaw);
          if (parsed && parsed.ext && parsed.base64) {
            const safeExt = [".png", ".jpg", ".jpeg", ".webp"].includes(parsed.ext)
              ? parsed.ext
              : ".png";
            const filename = `custom-logo${safeExt}`;
            fs.writeFileSync(
              path.join(this.dataDir, filename),
              Buffer.from(parsed.base64, "base64")
            );
            this.config.studio.customLogoFile = filename;
          }
        } catch {
          // Ignore malformed cloud logo
        }
      } else if (this.config.studio?.customLogoFile) {
        this.config.studio.customLogoFile = "";
      }
    }

    if (toSeed.length > 0) {
      if (typeof this.redis.mset === "function") {
        await this.redis.mset(toSeed);
      } else {
        for (const [k, v] of toSeed) {
          await this.redis.set(k, v);
        }
      }
    }

    this._lastCloudSyncAt = Date.now();
  }

  _loadOrCreateSecret() {
    if (process.env.SESSION_SECRET) {
      return process.env.SESSION_SECRET;
    }
    if (fs.existsSync(this.secretPath)) {
      return fs.readFileSync(this.secretPath, "utf8").trim();
    }
    const secret = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(this.secretPath, secret, "utf8");
    return secret;
  }

  _loadOrCreateConfig() {
    if (fs.existsSync(this.configPath)) {
      try {
        return JSON.parse(fs.readFileSync(this.configPath, "utf8"));
      } catch {
        // Fall through to recreate default if corrupted
      }
    }
    const initialPassword = process.env.ADMIN_PASSWORD || "sourav123";
    const defaultConfig = {
      studio: {
        photographerName: "Sourav",
        studioName: "Sourav Photography",
        whatsapp: "736589 39",
        address: "Mejia",
        instagram: "souravphotography01",
        tagline: "Capturing Your Timeless Moments",
        customLogoFile: "",
        logoUpdatedAt: Date.now(),
      },
      whatsappWelcome: {
        provider: "none",
        templateText:
          "Hello {name}! Welcome to {studioName}. Thank you for signing in to view your '{albumTitle}' photos. Contact us: {whatsapp} ({address}).",
        metaPhoneNumberId: "",
        metaAccessToken: "",
        metaTemplateName: "",
        webhookUrl: "",
        webhookAuthHeader: "",
      },
      adminPasswordHash: hashPassword(initialPassword),
      defaultAlbumId: "main-gallery",
      albums: [
        {
          id: "main-gallery",
          number: 1,
          title: "Client Photo Gallery",
          eventDetails: "",
          description: "Your edited & watermarked photos from Sourav Photography.",
          driveUrl: "",
          requireWhitelist: false,
          allowedNumbers: [],
          active: true,
          createdAt: new Date().toISOString(),
        },
      ],
    };
    fs.writeFileSync(this.configPath, JSON.stringify(defaultConfig, null, 2), "utf8");
    return defaultConfig;
  }

  _migrateConfig(skipCloudQueue = false) {
    let changed = false;
    if (!this.config.studio) {
      this.config.studio = {};
      changed = true;
    }
    if (typeof this.config.studio.customLogoFile !== "string") {
      this.config.studio.customLogoFile = "";
      changed = true;
    }
    if (!this.config.studio.logoUpdatedAt) {
      this.config.studio.logoUpdatedAt = Date.now();
      changed = true;
    }
    if (!this.config.whatsappWelcome) {
      this.config.whatsappWelcome = {
        provider: "none",
        templateText:
          "Hello {name}! Welcome to {studioName}. Thank you for signing in to view your '{albumTitle}' photos. Contact us: {whatsapp} ({address}).",
        metaPhoneNumberId: "",
        metaAccessToken: "",
        metaTemplateName: "",
        webhookUrl: "",
        webhookAuthHeader: "",
      };
      changed = true;
    }
    let maxNum = 0;
    for (const a of this.config.albums || []) {
      if (typeof a.number === "number" && a.number > maxNum) maxNum = a.number;
    }
    for (const a of this.config.albums || []) {
      if (typeof a.number !== "number" || a.number < 1) {
        maxNum += 1;
        a.number = maxNum;
        changed = true;
      }
      if (typeof a.eventDetails !== "string") {
        a.eventDetails = "";
        changed = true;
      }
    }
    if (changed) {
      fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), "utf8");
      if (!skipCloudQueue) {
        this._queueCloudWrite("config", JSON.stringify(this.config));
      }
    }
  }

  _loadOrCreateSignins() {
    if (fs.existsSync(this.signinsPath)) {
      try {
        return JSON.parse(fs.readFileSync(this.signinsPath, "utf8"));
      } catch {
        return [];
      }
    }
    fs.writeFileSync(this.signinsPath, "[]", "utf8");
    return [];
  }

  _saveConfig() {
    const serialized = JSON.stringify(this.config, null, 2);
    fs.writeFileSync(this.configPath, serialized, "utf8");
    this._queueCloudWrite("config", JSON.stringify(this.config));
  }

  _saveSignins() {
    const serialized = JSON.stringify(this.signins, null, 2);
    fs.writeFileSync(this.signinsPath, serialized, "utf8");
    this._queueCloudWrite("signins", JSON.stringify(this.signins));
  }

  signToken(payload) {
    const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = crypto
      .createHmac("sha256", this.secret)
      .update(body)
      .digest("base64url");
    return `${body}.${sig}`;
  }

  verifyToken(token) {
    if (!token || typeof token !== "string" || !token.includes(".")) return null;
    const [body, sig] = token.split(".");
    if (!body || !sig) return null;
    const expected = crypto
      .createHmac("sha256", this.secret)
      .update(body)
      .digest("base64url");
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
      if (parsed.exp && Date.now() > parsed.exp) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  /**
   * Look up an album by ID or client number. If an explicit key is passed and not found, returns null.
   */
  getAlbum(albumKey) {
    const key = String(albumKey || "").trim();
    if (!key) {
      return (
        this.config.albums.find((a) => a.id === this.config.defaultAlbumId) ||
        this.config.albums[0] ||
        null
      );
    }
    return (
      this.config.albums.find(
        (a) => a.id === key || String(a.number) === key
      ) || null
    );
  }

  isWhatsappAllowed(album, countryCode, rawNumber) {
    if (!album || !album.requireWhitelist) return true;
    const list = Array.isArray(album.allowedNumbers) ? album.allowedNumbers : [];
    if (list.length === 0) return false;
    const inputDigits = normalizePhoneDigits(rawNumber);
    const fullDigits = normalizePhoneDigits(`${countryCode || ""}${rawNumber || ""}`);
    return list.some((allowed) => {
      const allowedDigits = normalizePhoneDigits(allowed);
      if (!allowedDigits) return false;
      return (
        allowedDigits === inputDigits ||
        allowedDigits === fullDigits ||
        (inputDigits.length >= 6 && allowedDigits.endsWith(inputDigits)) ||
        (allowedDigits.length >= 6 && fullDigits.endsWith(allowedDigits))
      );
    });
  }

  recordSignin({ name, countryCode, rawWhatsapp, album, userAgent, ip, welcomeStatus, welcomeDetail }) {
    const formatted = formatWhatsappDisplay(countryCode, rawWhatsapp);
    const entry = {
      id: crypto.randomUUID(),
      name: String(name || "").trim(),
      whatsapp: formatted,
      digits: normalizePhoneDigits(`${countryCode || ""}${rawWhatsapp || ""}`),
      albumId: album.id,
      albumNumber: album.number,
      albumTitle: album.title,
      signedInAt: new Date().toISOString(),
      welcomeStatus: welcomeStatus || "manual",
      welcomeDetail: welcomeDetail || "",
      userAgent: String(userAgent || "").slice(0, 180),
      ip: String(ip || ""),
    };
    this.signins.unshift(entry);
    if (this.signins.length > 5000) {
      this.signins.length = 5000;
    }
    this._saveSignins();
    return entry;
  }

  updateSigninWelcome(signinId, welcomeStatus, welcomeDetail) {
    const entry = this.signins.find((s) => s.id === signinId);
    if (entry) {
      entry.welcomeStatus = welcomeStatus;
      entry.welcomeDetail = welcomeDetail || "";
      this._saveSignins();
    }
  }

  updateStudio(fields) {
    const s = this.config.studio;
    for (const key of [
      "photographerName",
      "studioName",
      "whatsapp",
      "address",
      "instagram",
      "tagline",
    ]) {
      if (typeof fields[key] === "string") {
        s[key] = fields[key].trim();
      }
    }
    this._saveConfig();
    return s;
  }

  saveCustomLogo(ext, buffer) {
    const safeExt = [".png", ".jpg", ".jpeg", ".webp"].includes(ext.toLowerCase())
      ? ext.toLowerCase()
      : ".png";
    // Remove previous custom logo if different extension
    if (this.config.studio.customLogoFile) {
      const oldPath = path.join(this.dataDir, this.config.studio.customLogoFile);
      if (fs.existsSync(oldPath)) {
        try {
          fs.unlinkSync(oldPath);
        } catch {
          // ignore
        }
      }
    }
    const filename = `custom-logo${safeExt}`;
    fs.writeFileSync(path.join(this.dataDir, filename), buffer);
    this._queueCloudWrite(
      "logo",
      JSON.stringify({ ext: safeExt, base64: buffer.toString("base64") })
    );
    this.config.studio.customLogoFile = filename;
    this.config.studio.logoUpdatedAt = Date.now();
    this._saveConfig();
    return this.config.studio;
  }

  resetCustomLogo() {
    if (this.config.studio.customLogoFile) {
      const oldPath = path.join(this.dataDir, this.config.studio.customLogoFile);
      if (fs.existsSync(oldPath)) {
        try {
          fs.unlinkSync(oldPath);
        } catch {
          // ignore
        }
      }
    }
    this._queueCloudWrite("logo", "");
    this.config.studio.customLogoFile = "";
    this.config.studio.logoUpdatedAt = Date.now();
    this._saveConfig();
    return this.config.studio;
  }

  getCustomLogoPath() {
    if (!this.config.studio.customLogoFile) return null;
    const full = path.join(this.dataDir, this.config.studio.customLogoFile);
    return fs.existsSync(full) ? full : null;
  }

  updateWhatsappWelcome(fields) {
    const w = this.config.whatsappWelcome;
    if (["none", "meta", "webhook"].includes(fields.provider)) {
      w.provider = fields.provider;
    }
    for (const key of [
      "templateText",
      "metaPhoneNumberId",
      "metaAccessToken",
      "metaTemplateName",
      "webhookUrl",
      "webhookAuthHeader",
    ]) {
      if (typeof fields[key] === "string") {
        w[key] = fields[key].trim();
      }
    }
    this._saveConfig();
    return w;
  }

  upsertAlbum(payload) {
    const idRaw = String(payload.id || payload.title || "gallery")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const id = idRaw || `album-${Date.now()}`;
    const existingIdx = this.config.albums.findIndex((a) => a.id === payload.id);

    const allowedRaw = Array.isArray(payload.allowedNumbers)
      ? payload.allowedNumbers
      : String(payload.allowedNumbers || "")
          .split(/[\r\n,;]+/)
          .map((x) => x.trim())
          .filter(Boolean);

    const maxNumber = this.config.albums.reduce(
      (max, a) => Math.max(max, Number(a.number) || 0),
      0
    );
    const requestedNum = Number(payload.number);
    const assignedNumber =
      existingIdx >= 0
        ? Number.isInteger(requestedNum) && requestedNum > 0
          ? requestedNum
          : this.config.albums[existingIdx].number
        : Number.isInteger(requestedNum) && requestedNum > 0
          ? requestedNum
          : maxNumber + 1;

    const albumObj = {
      id: existingIdx >= 0 ? this.config.albums[existingIdx].id : id,
      number: assignedNumber,
      title: String(payload.title || "Client Photo Gallery").trim(),
      eventDetails: String(payload.eventDetails || "").trim(),
      description: String(payload.description || "").trim(),
      driveUrl: String(payload.driveUrl || "").trim(),
      requireWhitelist: Boolean(payload.requireWhitelist),
      allowedNumbers: allowedRaw,
      active: payload.active !== false,
      createdAt:
        existingIdx >= 0
          ? this.config.albums[existingIdx].createdAt
          : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    if (existingIdx >= 0) {
      this.config.albums[existingIdx] = albumObj;
    } else {
      let uniqueId = albumObj.id;
      let suffix = 2;
      while (this.config.albums.some((a) => a.id === uniqueId)) {
        uniqueId = `${albumObj.id}-${suffix++}`;
      }
      albumObj.id = uniqueId;
      this.config.albums.push(albumObj);
    }

    if (payload.setAsDefault) {
      this.config.defaultAlbumId = albumObj.id;
    }

    this._saveConfig();
    return albumObj;
  }

  _safeAlbumKey(albumId) {
    return String(albumId || "").replace(/[^a-zA-Z0-9_-]/g, "");
  }

  _faceIndexPath(albumId) {
    const safe = this._safeAlbumKey(albumId);
    if (!safe) return null;
    return path.join(this.faceIndexDir, `${safe}.json`);
  }

  _emptyFaceIndex(albumId) {
    return {
      albumId: String(albumId || ""),
      modelVersion: "faceapi-ssd-r34-v1",
      updatedAt: null,
      entries: {},
    };
  }

  _summarizeFaceIndex(idx) {
    const entries = (idx && idx.entries) || {};
    const keys = Object.keys(entries);
    let faceCount = 0;
    for (const k of keys) {
      if (Array.isArray(entries[k])) faceCount += entries[k].length;
    }
    return {
      indexedCount: keys.length,
      faceCount,
      updatedAt: (idx && idx.updatedAt) || null,
    };
  }

  getFaceIndexSummarySync(albumId) {
    const filePath = this._faceIndexPath(albumId);
    if (!filePath || !fs.existsSync(filePath)) {
      return { indexedCount: 0, faceCount: 0, updatedAt: null };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      return this._summarizeFaceIndex(parsed);
    } catch {
      return { indexedCount: 0, faceCount: 0, updatedAt: null };
    }
  }

  async getFaceIndex(albumId) {
    const safe = this._safeAlbumKey(albumId);
    const filePath = this._faceIndexPath(safe);
    if (!filePath) return this._emptyFaceIndex(albumId);

    if (fs.existsSync(filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
        if (parsed && typeof parsed.entries === "object" && parsed.entries !== null) {
          return parsed;
        }
      } catch {
        // Fall through to cloud / empty
      }
    }

    if (this.redis) {
      const raw = await this.redis.get(this._cloudKey(`faceidx:${safe}`));
      if (typeof raw === "string" && raw.trim()) {
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed.entries === "object" && parsed.entries !== null) {
            fs.mkdirSync(this.faceIndexDir, { recursive: true });
            fs.writeFileSync(filePath, JSON.stringify(parsed), "utf8");
            return parsed;
          }
        } catch {
          // Ignore malformed cloud index
        }
      }
    }

    return this._emptyFaceIndex(albumId);
  }

  async saveFaceIndexPatch(albumId, patchEntries, replace = false) {
    const safe = this._safeAlbumKey(albumId);
    const filePath = this._faceIndexPath(safe);
    if (!filePath) throw new Error("Invalid album ID.");
    if (!patchEntries || typeof patchEntries !== "object" || Array.isArray(patchEntries)) {
      throw new Error("Invalid face index payload.");
    }

    const validFileIdRe = /^[a-zA-Z0-9_-]{6,100}$/;
    const validDescRe = /^[A-Za-z0-9+/]+={0,2}$/;
    const current = replace
      ? this._emptyFaceIndex(albumId)
      : await this.getFaceIndex(albumId);
    const entries = { ...(current.entries || {}) };

    let addedCount = 0;
    for (const [fileId, descriptors] of Object.entries(patchEntries)) {
      if (!validFileIdRe.test(fileId)) continue;
      if (!Array.isArray(descriptors)) continue;
      const clean = [];
      for (const d of descriptors.slice(0, 40)) {
        if (typeof d === "string" && d.length >= 340 && d.length <= 348 && validDescRe.test(d)) {
          clean.push(d);
        }
      }
      entries[fileId] = clean;
      addedCount += 1;
    }

    const nextIndex = {
      albumId: String(albumId),
      modelVersion: "faceapi-ssd-r34-v1",
      updatedAt: new Date().toISOString(),
      entries,
    };

    fs.mkdirSync(this.faceIndexDir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(nextIndex), "utf8");
    this._queueCloudWrite(`faceidx:${safe}`, JSON.stringify(nextIndex));

    return {
      addedCount,
      ...this._summarizeFaceIndex(nextIndex),
    };
  }

  clearFaceIndex(albumId) {
    const safe = this._safeAlbumKey(albumId);
    const filePath = this._faceIndexPath(safe);
    if (filePath && fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // ignore
      }
    }
    if (safe) {
      this._queueCloudWrite(`faceidx:${safe}`, "");
    }
  }

  deleteAlbum(albumId) {
    if (this.config.albums.length <= 1) {
      throw new Error("Cannot delete the last remaining gallery.");
    }
    this.config.albums = this.config.albums.filter((a) => a.id !== albumId);
    if (this.config.defaultAlbumId === albumId) {
      this.config.defaultAlbumId = this.config.albums[0].id;
    }
    this.clearFaceIndex(albumId);
    this._saveConfig();
  }

  setAdminPassword(newPassword) {
    if (!newPassword || newPassword.length < 4) {
      throw new Error("Password must be at least 4 characters.");
    }
    this.config.adminPasswordHash = hashPassword(newPassword);
    this._saveConfig();
  }

  verifyAdminPassword(password) {
    return verifyPassword(String(password || ""), this.config.adminPasswordHash);
  }
}

module.exports = {
  PortalStore,
  createRedisClientFromEnv,
  normalizePhoneDigits,
  formatWhatsappDisplay,
  hashPassword,
  verifyPassword,
};
