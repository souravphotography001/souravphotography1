(function (global) {
  "use strict";

  const MODEL_URL = "/models";
  const SCRIPT_URL = "/vendor/face-api.min.js";
  const IDB_NAME = "sourav_face_search_cache_v1";
  const IDB_STORE = "entries";
  const SCALE = 10000;

  let scriptPromise = null;
  let modelsPromise = null;

  function loadScript() {
    if (global.faceapi) return Promise.resolve(global.faceapi);
    if (scriptPromise) return scriptPromise;
    scriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = SCRIPT_URL;
      s.async = true;
      s.onload = () => {
        if (global.faceapi) resolve(global.faceapi);
        else reject(new Error("Face recognition library failed to initialize."));
      };
      s.onerror = () => {
        scriptPromise = null;
        reject(new Error("Could not load face recognition library."));
      };
      document.head.appendChild(s);
    });
    return scriptPromise;
  }

  async function loadModels(onStatus) {
    if (modelsPromise) return modelsPromise;
    modelsPromise = (async () => {
      if (onStatus) onStatus("Loading AI face search engine...");
      const faceapi = await loadScript();
      if (onStatus) onStatus("Loading face recognition models (first time only)...");
      await Promise.all([
        faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
        faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
        faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL),
      ]);
      if (faceapi.tf && typeof faceapi.tf.ready === "function") {
        await faceapi.tf.ready();
      }
      return faceapi;
    })().catch((err) => {
      modelsPromise = null;
      throw err;
    });
    return modelsPromise;
  }

  function encodeDescriptor(float32Arr) {
    const int16 = new Int16Array(128);
    for (let i = 0; i < 128; i++) {
      let v = Math.round(float32Arr[i] * SCALE);
      if (v > 32767) v = 32767;
      if (v < -32768) v = -32768;
      int16[i] = v;
    }
    const bytes = new Uint8Array(int16.buffer);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
  }

  function decodeDescriptor(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    const int16 = new Int16Array(bytes.buffer);
    const out = new Float32Array(128);
    for (let i = 0; i < 128; i++) {
      out[i] = int16[i] / SCALE;
    }
    return out;
  }

  function euclideanDistance(a, b) {
    let sum = 0;
    for (let i = 0; i < 128; i++) {
      const d = a[i] - b[i];
      sum += d * d;
    }
    return Math.sqrt(sum);
  }

  function cropFaceDataUrl(source, box) {
    const pad = Math.round(Math.max(box.width, box.height) * 0.22);
    const sx = Math.max(0, Math.round(box.x - pad));
    const sy = Math.max(0, Math.round(box.y - pad));
    const srcW = source.naturalWidth || source.videoWidth || source.width;
    const srcH = source.naturalHeight || source.videoHeight || source.height;
    const sw = Math.min(srcW - sx, Math.round(box.width + pad * 2));
    const sh = Math.min(srcH - sy, Math.round(box.height + pad * 2));
    const canvas = document.createElement("canvas");
    canvas.width = 96;
    canvas.height = 96;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(source, sx, sy, Math.max(1, sw), Math.max(1, sh), 0, 0, 96, 96);
    return canvas.toDataURL("image/jpeg", 0.82);
  }

  function normalizeImageCanvas(source, maxDim = 960) {
    const origW = source.naturalWidth || source.videoWidth || source.width;
    const origH = source.naturalHeight || source.videoHeight || source.height;
    let outW = origW;
    let outH = origH;
    if (outW > maxDim || outH > maxDim) {
      const scale = Math.min(maxDim / outW, maxDim / outH);
      outW = Math.round(outW * scale);
      outH = Math.round(outH * scale);
    }
    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(source, 0, 0, outW, outH);
    return canvas;
  }

  async function extractQueryFaces(source) {
    const faceapi = await loadModels();
    const canvas = normalizeImageCanvas(source, 960);

    let detections = await faceapi
      .detectAllFaces(canvas, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.35 }))
      .withFaceLandmarks()
      .withFaceDescriptors();

    if (!detections || detections.length === 0) {
      detections = await faceapi
        .detectAllFaces(canvas, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.18 }))
        .withFaceLandmarks()
        .withFaceDescriptors();
    }

    return (detections || [])
      .map((det) => ({
        descriptor: det.descriptor,
        box: det.detection.box,
        area: det.detection.box.width * det.detection.box.height,
        cropDataUrl: cropFaceDataUrl(canvas, det.detection.box),
      }))
      .sort((a, b) => b.area - a.area);
  }

  async function detectAllFacesEncoded(imgEl) {
    const faceapi = await loadModels();
    const detections = await faceapi
      .detectAllFaces(imgEl, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.38 }))
      .withFaceLandmarks()
      .withFaceDescriptors();
    return (detections || []).map((det) => encodeDescriptor(det.descriptor));
  }

  function loadImageElement(url, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = "async";
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          img.src = "";
          reject(new Error("Image load timed out"));
        }
      }, timeoutMs);
      img.onload = () => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(img);
        }
      };
      img.onerror = () => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          reject(new Error("Image failed to load"));
        }
      };
      img.src = url;
    });
  }

  // Lightweight browser IndexedDB cache so repeat searches are instant
  function openCacheDb() {
    return new Promise((resolve) => {
      if (!global.indexedDB) return resolve(null);
      try {
        const req = global.indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function idbGetAlbum(albumId) {
    const db = await openCacheDb();
    if (!db) return {};
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).get(albumId);
        req.onsuccess = () => resolve(req.result && typeof req.result === "object" ? req.result : {});
        req.onerror = () => resolve({});
      } catch {
        resolve({});
      }
    });
  }

  async function idbSaveAlbum(albumId, entries) {
    const db = await openCacheDb();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(entries, albumId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  global.SouravFaceSearch = {
    loadModels,
    encodeDescriptor,
    decodeDescriptor,
    euclideanDistance,
    extractQueryFaces,
    detectAllFacesEncoded,
    loadImageElement,
    idbGetAlbum,
    idbSaveAlbum,
  };
})(window);