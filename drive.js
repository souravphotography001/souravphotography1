"use strict";

const https = require("https");
const http = require("http");

const VALID_DRIVE_ID = /^[a-zA-Z0-9_-]{10,100}$/;
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp|heic|tiff?)$/i;

/**
 * Extract Google Drive resource ID and kind ("folder" | "file") from a share URL or raw ID.
 */
function parseDriveUrl(input) {
  if (!input || typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (VALID_DRIVE_ID.test(trimmed)) {
    return { id: trimmed, kind: "folder" };
  }

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (!/^(drive|docs)\.google\.com$/i.test(url.hostname)) {
    return null;
  }

  const folderMatch = url.pathname.match(/\/folders\/([a-zA-Z0-9_-]{10,100})/);
  if (folderMatch) {
    return { id: folderMatch[1], kind: "folder" };
  }

  const fileMatch = url.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]{10,100})/);
  if (fileMatch) {
    return { id: fileMatch[1], kind: "file" };
  }

  const idParam = url.searchParams.get("id");
  if (idParam && VALID_DRIVE_ID.test(idParam)) {
    return { id: idParam, kind: "file" };
  }

  return null;
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

/**
 * Perform an HTTP/HTTPS GET following redirects up to maxRedirects.
 */
function fetchUrl(targetUrl, options = {}) {
  const maxRedirects = options.maxRedirects ?? 6;
  const timeoutMs = options.timeoutMs ?? 20000;
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    ...(options.headers || {}),
  };

  return new Promise((resolve, reject) => {
    const step = (currentUrl, remaining, cookieJar) => {
      let parsed;
      try {
        parsed = new URL(currentUrl);
      } catch (err) {
        return reject(err);
      }

      const client = parsed.protocol === "http:" ? http : https;
      const reqHeaders = { ...headers };
      if (cookieJar.length > 0) {
        reqHeaders.Cookie = cookieJar.join("; ");
      }

      const req = client.request(
        parsed,
        { method: "GET", headers: reqHeaders },
        (res) => {
          const setCookies = res.headers["set-cookie"];
          const nextJar = [...cookieJar];
          if (Array.isArray(setCookies)) {
            for (const c of setCookies) {
              const pair = c.split(";")[0];
              if (pair && !nextJar.includes(pair)) nextJar.push(pair);
            }
          }

          if (
            res.statusCode >= 300 &&
            res.statusCode < 400 &&
            res.headers.location &&
            remaining > 0
          ) {
            res.resume();
            const nextUrl = new URL(res.headers.location, currentUrl).toString();
            return step(nextUrl, remaining - 1, nextJar);
          }

          if (options.stream) {
            return resolve({
              statusCode: res.statusCode,
              headers: res.headers,
              stream: res,
              finalUrl: currentUrl,
            });
          }

          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () => {
            resolve({
              statusCode: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(chunks),
              finalUrl: currentUrl,
            });
          });
        }
      );

      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error("Upstream request timed out"));
      });
      req.on("error", reject);
      req.end();
    };

    step(targetUrl, maxRedirects, []);
  });
}

/**
 * Parse Google Drive embeddedfolderview HTML into file/folder entries.
 */
function parseEmbeddedFolderHtml(html) {
  const files = [];
  const seen = new Set();

  // Match entry blocks: id="entry-<FILE_ID>" ... <div class="flip-entry-title">NAME</div>
  const entryRe =
    /<div[^>]+class="[^"]*flip-entry[^"]*"[^>]+id="entry-([a-zA-Z0-9_-]{10,100})"[^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/gi;
  let m;
  while ((m = entryRe.exec(html)) !== null) {
    const id = m[1];
    if (seen.has(id)) continue;
    const block = m[2];
    const titleMatch = block.match(/class="[^"]*flip-entry-title[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const rawTitle = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, "").trim() : id;
    const name = decodeHtmlEntities(rawTitle) || id;
    const isFolder = /\/drive\/folders\//i.test(block);
    if (!isFolder) {
      seen.add(id);
      files.push({
        id,
        name,
        isImage: IMAGE_EXT_RE.test(name),
      });
    }
  }

  // Fallback parser if Google changes minor wrapper divs
  if (files.length === 0) {
    const linkRe =
      /href="https:\/\/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,100})\/[^"]*"[^>]*>[\s\S]*?class="[^"]*flip-entry-title[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
    while ((m = linkRe.exec(html)) !== null) {
      const id = m[1];
      if (seen.has(id)) continue;
      seen.add(id);
      const name = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, "").trim()) || id;
      files.push({
        id,
        name,
        isImage: IMAGE_EXT_RE.test(name),
      });
    }
  }

  return files;
}

/**
 * List downloadable files for a Google Drive folder or single file URL.
 */
async function listDriveFiles(driveUrl, fallbackTitle = "Photo Package") {
  const parsed = parseDriveUrl(driveUrl);
  if (!parsed) {
    throw new Error("Invalid Google Drive link");
  }

  if (parsed.kind === "file") {
    return [
      {
        id: parsed.id,
        name: `${fallbackTitle}.jpg`,
        isImage: true,
        singleFile: true,
      },
    ];
  }

  const embedUrl = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(parsed.id)}#grid`;
  const resp = await fetchUrl(embedUrl, { timeoutMs: 15000 });
  if (resp.statusCode >= 400) {
    throw new Error(`Google Drive returned status ${resp.statusCode}. Make sure sharing is set to "Anyone with the link".`);
  }

  const html = resp.body.toString("utf8");
  const files = parseEmbeddedFolderHtml(html);
  return files;
}

/**
 * Fetch a Google Drive thumbnail image stream/buffer.
 */
async function fetchDriveThumbnail(fileId) {
  if (!VALID_DRIVE_ID.test(fileId)) {
    throw new Error("Invalid file ID");
  }
  const url = `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w800`;
  const resp = await fetchUrl(url, { timeoutMs: 15000 });
  if (resp.statusCode >= 400) {
    throw new Error(`Thumbnail unavailable (${resp.statusCode})`);
  }
  return resp;
}

/**
 * Stream a file download from Google Drive, handling Drive's virus-scan confirm page for larger files.
 */
async function fetchDriveDownload(fileId) {
  if (!VALID_DRIVE_ID.test(fileId)) {
    throw new Error("Invalid file ID");
  }

  const initialUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
  const first = await fetchUrl(initialUrl, { stream: true, timeoutMs: 30000 });
  const ctype = String(first.headers["content-type"] || "").toLowerCase();

  if (!ctype.includes("text/html")) {
    return first;
  }

  // Read small confirmation HTML and check for confirm token
  const chunks = [];
  for await (const chunk of first.stream) {
    chunks.push(chunk);
  }
  const html = Buffer.concat(chunks).toString("utf8");

  const confirmMatch =
    html.match(/name="confirm"\s+value="([^"]+)"/i) ||
    html.match(/confirm=([0-9A-Za-z_-]+)/i);
  const uuidMatch = html.match(/name="uuid"\s+value="([^"]+)"/i);

  if (confirmMatch) {
    const confirm = confirmMatch[1];
    let confirmUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=${encodeURIComponent(confirm)}`;
    if (uuidMatch) {
      confirmUrl += `&uuid=${encodeURIComponent(uuidMatch[1])}`;
    }
    return fetchUrl(confirmUrl, { stream: true, timeoutMs: 45000 });
  }

  throw new Error("Google Drive file could not be downloaded. Ensure sharing is set to Anyone with the link.");
}

module.exports = {
  VALID_DRIVE_ID,
  parseDriveUrl,
  parseEmbeddedFolderHtml,
  listDriveFiles,
  fetchDriveThumbnail,
  fetchDriveDownload,
};
