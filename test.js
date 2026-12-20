"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Readable } = require("stream");
const { createAppServer } = require("./server");
const { parseDriveUrl, parseEmbeddedFolderHtml, VALID_DRIVE_ID } = require("./drive");
const { buildWelcomeMessage, sendWelcomeMessage } = require("./whatsapp");

async function runTests() {
  // 1. Unit tests for Drive URL parsing & HTML parsing
  assert.deepStrictEqual(
    parseDriveUrl("https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz?usp=sharing"),
    { id: "1AbCdEfGhIjKlMnOpQrStUvWxYz", kind: "folder" }
  );
  assert.deepStrictEqual(
    parseDriveUrl("https://drive.google.com/file/d/9ZxCvBnMaSdFgHjKlQwErTyUiOp/view"),
    { id: "9ZxCvBnMaSdFgHjKlQwErTyUiOp", kind: "file" }
  );
  assert.strictEqual(parseDriveUrl("https://evil.com/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz"), null);

  const sampleHtml = `
    <div class="flip-entry" id="entry-1AbCdEfGhIjKlMnOpQrStUvWxYz">
      <div class="flip-entry-info">
        <a href="https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view">
          <div class="flip-entry-visual"></div>
          <div class="flip-entry-title">IMG_001 &amp; Bride.jpg</div>
        </a>
      </div>
    </div>
  `;
  const parsedFiles = parseEmbeddedFolderHtml(sampleHtml);
  assert.strictEqual(parsedFiles.length, 1);
  assert.strictEqual(parsedFiles[0].id, "1AbCdEfGhIjKlMnOpQrStUvWxYz");
  assert.strictEqual(parsedFiles[0].name, "IMG_001 & Bride.jpg");
  assert.strictEqual(parsedFiles[0].isImage, true);

  // 2. Full HTTP integration tests with isolated temp data dir + mock Drive & WhatsApp clients
  const tempData = fs.mkdtempSync(path.join(os.tmpdir(), "sourav-portal-test-"));
  const driveUrl1 = "https://drive.google.com/drive/folders/1MockFolderId1111111111";
  const driveUrl2 = "https://drive.google.com/drive/folders/1MockFolderId2222222222";
  const driveUrl3 = "https://drive.google.com/drive/folders/1MockFolderId3333333333";
  const fileId1 = "1MockFileId1111111111";
  const fileId2 = "1MockFileId2222222222";
  const fileId3 = "1MockFileId3333333333";

  const mockDrive = {
    VALID_DRIVE_ID,
    parseDriveUrl,
    async listDriveFiles(url) {
      if (url === driveUrl1) return [{ id: fileId1, name: "Puja_01.jpg", isImage: true }];
      if (url === driveUrl2) return [{ id: fileId2, name: "Rohit_01.jpg", isImage: true }];
      if (url === driveUrl3) return [{ id: fileId3, name: "Koyel_01.jpg", isImage: true }];
      return [];
    },
    async fetchDriveThumbnail(id) {
      return { headers: { "content-type": "image/jpeg" }, body: Buffer.from(`THUMB_${id}`) };
    },
    async fetchDriveDownload(id) {
      return {
        headers: { "content-type": "image/jpeg", "content-length": "14" },
        stream: Readable.from([Buffer.from("FAKE_FULL_JPEG")]),
      };
    },
  };

  const sentWelcomes = [];
  const mockWhatsapp = {
    buildWelcomeMessage,
    async sendWelcomeMessage(cfg, ctx) {
      const msg = buildWelcomeMessage(cfg?.templateText, ctx);
      if (cfg && cfg.provider === "webhook") {
        sentWelcomes.push({ to: ctx.toDigits, name: ctx.name, album: ctx.album.title, msg });
        return { status: "sent", detail: "Mock webhook sent", messageText: msg };
      }
      return sendWelcomeMessage(cfg, ctx);
    },
  };

  const { server } = createAppServer({
    dataDir: tempData,
    driveClient: mockDrive,
    whatsappClient: mockWhatsapp,
  });
  await new Promise((resolve) => server.listen(39481, "127.0.0.1", resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Public endpoint must NOT leak Drive URL or private studio details
    const pubRes = await fetch(`${baseUrl}/api/public-info`);
    assert.strictEqual(pubRes.status, 200);
    const pubText = await pubRes.text();
    assert(!pubText.includes("drive.google.com"), "Public info leaked drive URL");
    assert(!pubText.includes("736589"), "Public info leaked phone before sign-in");

    // Non-existent client gallery number must return 404 (not fall back to #1)
    assert.strictEqual((await fetch(`${baseUrl}/api/public-info?album=99`)).status, 404);

    // Clean /g/1 route serves customer HTML
    const g1Page = await fetch(`${baseUrl}/g/1`);
    assert.strictEqual(g1Page.status, 200);
    assert((await g1Page.text()).includes("Sourav Photography"));

    // Unauthenticated access to session/files/download must be rejected
    assert.strictEqual((await fetch(`${baseUrl}/api/session`)).status, 401);
    assert.strictEqual((await fetch(`${baseUrl}/api/albums/main-gallery/files`)).status, 401);
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/albums/main-gallery/download/${fileId1}`)).status,
      401
    );

    // Admin login
    const adminLogin = await fetch(`${baseUrl}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "sourav123" }),
    });
    assert.strictEqual(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get("set-cookie").split(";")[0];

    // Custom logo upload & reset
    const fakePngBase64 = Buffer.from("PNG_CUSTOM_LOGO_BYTES").toString("base64");
    const uploadLogo = await fetch(`${baseUrl}/api/admin/logo`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({
        filename: "new-logo.png",
        dataUrl: `data:image/png;base64,${fakePngBase64}`,
      }),
    });
    assert.strictEqual(uploadLogo.status, 200);
    const logoFetch = await fetch(`${baseUrl}/api/logo`);
    assert.strictEqual(logoFetch.status, 200);
    assert.strictEqual(logoFetch.headers.get("content-type"), "image/png");
    assert.strictEqual(await logoFetch.text(), "PNG_CUSTOM_LOGO_BYTES");

    const resetLogo = await fetch(`${baseUrl}/api/admin/logo`, {
      method: "DELETE",
      headers: { Cookie: adminCookie },
    });
    assert.strictEqual(resetLogo.status, 200);
    const defaultLogoFetch = await fetch(`${baseUrl}/api/logo`);
    assert.strictEqual(defaultLogoFetch.headers.get("content-type"), "image/jpeg");

    // Configure WhatsApp welcome message (webhook mode)
    const saveWelcome = await fetch(`${baseUrl}/api/admin/whatsapp-welcome`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({
        provider: "webhook",
        webhookUrl: "https://example.invalid/whatsapp",
        templateText: "Namaste {name}! Welcome from {studioName} for {albumTitle}.",
      }),
    });
    assert.strictEqual(saveWelcome.status, 200);

    // Configure Client #1 (Puja), #2 (Rohit), #3 (Koyel)
    await fetch(`${baseUrl}/api/admin/albums`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({
        id: "main-gallery",
        number: 1,
        title: "Puja Wedding",
        eventDetails: "Wedding • Mejia",
        driveUrl: driveUrl1,
        setAsDefault: true,
      }),
    });
    const save2 = await fetch(`${baseUrl}/api/admin/albums`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({
        number: 2,
        title: "Rohit Wedding",
        eventDetails: "Reception • Bankura",
        driveUrl: driveUrl2,
      }),
    });
    const a2 = (await save2.json()).album;
    assert.strictEqual(a2.number, 2);

    const save3 = await fetch(`${baseUrl}/api/admin/albums`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({
        number: 3,
        title: "Koyel Wedding",
        eventDetails: "Haldi & Wedding",
        driveUrl: driveUrl3,
      }),
    });
    const a3 = (await save3.json()).album;
    assert.strictEqual(a3.number, 3);

    // Public info for /g/2 returns Rohit (#2) and NOT Puja (#1)
    const pub2 = await (await fetch(`${baseUrl}/api/public-info?album=2`)).json();
    assert.strictEqual(pub2.albumNumber, 2);
    assert.strictEqual(pub2.albumTitle, "Rohit Wedding");
    assert.strictEqual(pub2.eventDetails, "Reception • Bankura");

    // Customer signs into Client #2 (Rohit Wedding) via WhatsApp number
    const custSignin = await fetch(`${baseUrl}/api/signin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Ananya Roy",
        countryCode: "+91",
        whatsapp: "9876543210",
        albumId: "2",
      }),
    });
    assert.strictEqual(custSignin.status, 200);
    const signinJson = await custSignin.json();
    assert.strictEqual(signinJson.welcomeStatus, "sent");
    assert.strictEqual(sentWelcomes.length, 1);
    assert.strictEqual(sentWelcomes[0].to, "919876543210");
    assert(sentWelcomes[0].msg.includes("Sourav Photography"));
    assert(sentWelcomes[0].msg.includes("Rohit Wedding"));

    const custCookie = custSignin.headers.get("set-cookie").split(";")[0];

    // Customer signed into #2 gets #2 details & files, and CANNOT access #1 or #3
    const sessRes = await fetch(`${baseUrl}/api/session?album=${a2.id}`, {
      headers: { Cookie: custCookie },
    });
    assert.strictEqual(sessRes.status, 200);
    const sessJson = await sessRes.json();
    assert.strictEqual(sessJson.album.number, 2);
    assert.strictEqual(sessJson.studio.studioName, "Sourav Photography");
    assert.strictEqual(sessJson.welcomeStatus, "sent");

    assert.strictEqual(
      (await fetch(`${baseUrl}/api/session?album=${a3.id}`, { headers: { Cookie: custCookie } })).status,
      401
    );
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/albums/${a3.id}/files`, { headers: { Cookie: custCookie } })).status,
      401
    );

    const files2 = await (
      await fetch(`${baseUrl}/api/albums/${a2.id}/files`, { headers: { Cookie: custCookie } })
    ).json();
    assert.strictEqual(files2.files[0].name, "Rohit_01.jpg");

    const dlRes = await fetch(`${baseUrl}/api/albums/${a2.id}/download/${fileId2}`, {
      headers: { Cookie: custCookie },
    });
    assert.strictEqual(dlRes.status, 200);
    assert.strictEqual(
      dlRes.headers.get("content-disposition"),
      'attachment; filename="Rohit_01.jpg"'
    );

    // Face search static assets & MIME types
    const faceApiRes = await fetch(`${baseUrl}/vendor/face-api.min.js`);
    assert.strictEqual(faceApiRes.status, 200);
    assert(faceApiRes.headers.get("content-type").includes("javascript"));
    const manifestRes = await fetch(`${baseUrl}/models/ssd_mobilenetv1_model-weights_manifest.json`);
    assert.strictEqual(manifestRes.status, 200);
    assert(manifestRes.headers.get("content-type").includes("application/json"));
    const binRes = await fetch(`${baseUrl}/models/face_landmark_68_model.bin`);
    assert.strictEqual(binRes.status, 200);
    assert.strictEqual(binRes.headers.get("content-type"), "application/octet-stream");

    // Admin face index write & customer read-only access
    const sampleDescB64 = Buffer.alloc(256, 7).toString("base64"); // 344 chars (Int16[128])
    assert.strictEqual(sampleDescB64.length, 344);
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/admin/albums/${a2.id}/face-index`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entries: { [fileId2]: [sampleDescB64] } }),
        })
      ).status,
      401
    );
    assert.strictEqual(
      (
        await fetch(`${baseUrl}/api/admin/albums/${a2.id}/face-index`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: custCookie },
          body: JSON.stringify({ entries: { [fileId2]: [sampleDescB64] } }),
        })
      ).status,
      401
    );
    const saveIdxRes = await fetch(`${baseUrl}/api/admin/albums/${a2.id}/face-index`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({
        entries: {
          [fileId2]: [sampleDescB64, "not-valid-base64"],
          "bad": [sampleDescB64],
        },
      }),
    });
    assert.strictEqual(saveIdxRes.status, 200);
    const saveIdxJson = await saveIdxRes.json();
    assert.strictEqual(saveIdxJson.indexedCount, 1);
    assert.strictEqual(saveIdxJson.faceCount, 1);

    // Signed-in customer for #2 can read #2's face index, NOT #3's
    const readIdxRes = await fetch(`${baseUrl}/api/albums/${a2.id}/face-index`, {
      headers: { Cookie: custCookie },
    });
    assert.strictEqual(readIdxRes.status, 200);
    const readIdxJson = await readIdxRes.json();
    assert.strictEqual(readIdxJson.indexedCount, 1);
    assert.deepStrictEqual(readIdxJson.entries[fileId2], [sampleDescB64]);
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/albums/${a3.id}/face-index`, { headers: { Cookie: custCookie } }))
        .status,
      401
    );
    assert.strictEqual(
      (await fetch(`${baseUrl}/api/albums/${a2.id}/face-index`)).status,
      401
    );

    // Admin CSV export includes client # and welcome status
    const csvText = await (
      await fetch(`${baseUrl}/api/admin/signins.csv`, { headers: { Cookie: adminCookie } })
    ).text();
    assert(csvText.includes("Ananya Roy"));
    assert(csvText.includes("Rohit Wedding"));
    assert(csvText.includes("sent"));

    // 3. Vercel serverless mode + Redis cloud persistence across cold-start instances
    const cloudMap = new Map();
    const mockRedis = {
      async get(k) {
        return cloudMap.has(k) ? cloudMap.get(k) : null;
      },
      async set(k, v) {
        cloudMap.set(k, v);
        return "OK";
      },
      async mget(keys) {
        return keys.map((k) => (cloudMap.has(k) ? cloudMap.get(k) : null));
      },
      async mset(entries) {
        for (const [k, v] of entries) cloudMap.set(k, v);
        return "OK";
      },
    };

    const tempCloudDir1 = fs.mkdtempSync(path.join(os.tmpdir(), "sourav-cloud-1-"));
    const tempCloudDir2 = fs.mkdtempSync(path.join(os.tmpdir(), "sourav-cloud-2-"));
    const bigDriveClient = {
      ...mockDrive,
      async listDriveFiles() {
        return [{ id: fileId1, name: "Large_DSLR.jpg", isImage: true }];
      },
      async fetchDriveDownload() {
        return {
          headers: {
            "content-type": "image/jpeg",
            "content-length": String(5 * 1024 * 1024),
          },
          finalUrl: "https://drive.usercontent.google.com/download?id=bigfile&confirm=t",
          stream: Readable.from([Buffer.from("SHOULD_NOT_STREAM")]),
        };
      },
    };

    const app1 = createAppServer({
      dataDir: tempCloudDir1,
      redisClient: mockRedis,
      driveClient: bigDriveClient,
      vercelMode: true,
      disableTunnel: true,
    });
    const app2 = createAppServer({
      dataDir: tempCloudDir2,
      redisClient: mockRedis,
      driveClient: bigDriveClient,
      vercelMode: true,
      disableTunnel: true,
    });

    await new Promise((resolve) => app1.server.listen(0, "127.0.0.1", resolve));
    await new Promise((resolve) => app2.server.listen(0, "127.0.0.1", resolve));
    const url1 = `http://127.0.0.1:${app1.server.address().port}`;
    const url2 = `http://127.0.0.1:${app2.server.address().port}`;

    try {
      const login1 = await fetch(`${url1}/api/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "sourav123" }),
      });
      assert.strictEqual(login1.status, 200);
      const cookie1 = login1.headers.get("set-cookie").split(";")[0];

      const saveAlbumCloud = await fetch(`${url1}/api/admin/albums`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie1 },
        body: JSON.stringify({
          number: 5,
          title: "Cloud Synced Wedding",
          driveUrl: driveUrl1,
        }),
      });
      assert.strictEqual(saveAlbumCloud.status, 200);

      // Second serverless instance sees album #5 via Redis without sharing local disk
      const pubFromApp2 = await (await fetch(`${url2}/api/public-info?album=5`)).json();
      assert.strictEqual(pubFromApp2.albumNumber, 5);
      assert.strictEqual(pubFromApp2.albumTitle, "Cloud Synced Wedding");

      // Customer signs in on app2 and downloads >4MB photo -> 302 redirect on Vercel
      const cust2 = await fetch(`${url2}/api/signin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Priya Das",
          countryCode: "+91",
          whatsapp: "9988776655",
          albumId: "5",
        }),
      });
      assert.strictEqual(cust2.status, 200);
      const cust2Cookie = cust2.headers.get("set-cookie").split(";")[0];

      const bigDlRes = await fetch(
        `${url2}/api/albums/cloud-synced-wedding/download/${fileId1}`,
        {
          headers: { Cookie: cust2Cookie },
          redirect: "manual",
        }
      );
      assert.strictEqual(bigDlRes.status, 302);
      assert.strictEqual(
        bigDlRes.headers.get("location"),
        "https://drive.usercontent.google.com/download?id=bigfile&confirm=t"
      );

      // Verify server.js and api/index.js both export valid Vercel handler functions
      const serverEntry = require("./server");
      const vercelEntry = require("./api/index");
      assert.strictEqual(typeof serverEntry, "function");
      assert.strictEqual(typeof serverEntry.createAppServer, "function");
      assert.strictEqual(typeof vercelEntry, "function");
    } finally {
      if (typeof app1.server.closeAllConnections === "function") app1.server.closeAllConnections();
      if (typeof app2.server.closeAllConnections === "function") app2.server.closeAllConnections();
      app1.server.close();
      app2.server.close();
      fs.rmSync(tempCloudDir1, { recursive: true, force: true });
      fs.rmSync(tempCloudDir2, { recursive: true, force: true });
    }

    console.log("ALL_PORTAL_TESTS_PASSED");
  } finally {
    if (typeof server.closeAllConnections === "function") server.closeAllConnections();
    server.close();
    fs.rmSync(tempData, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
