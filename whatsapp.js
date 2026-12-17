"use strict";

const https = require("https");
const http = require("http");

function buildWelcomeMessage(templateText, { name, studio, album }) {
  const tpl =
    templateText ||
    "Hello {name}! Welcome to {studioName}. Thank you for signing in to view your '{albumTitle}' photos. Contact us: {whatsapp} ({address}).";

  return tpl
    .replace(/\{name\}/gi, name || "Guest")
    .replace(/\{studioName\}/gi, studio.studioName || "Sourav Photography")
    .replace(/\{photographerName\}/gi, studio.photographerName || "Sourav")
    .replace(/\{albumTitle\}/gi, album.title || "Photo Gallery")
    .replace(/\{whatsapp\}/gi, studio.whatsapp || "")
    .replace(/\{address\}/gi, studio.address || "");
}

function postJson(targetUrl, bodyObj, headers = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (err) {
      return reject(err);
    }
    const payload = Buffer.from(JSON.stringify(bodyObj), "utf8");
    const client = parsed.protocol === "http:" ? http : https;
    const req = client.request(
      parsed,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": payload.length,
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      }
    );
    req.setTimeout(10000, () => req.destroy(new Error("WhatsApp API request timed out")));
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

async function sendWelcomeMessage(welcomeConfig, { toDigits, name, studio, album }) {
  const messageText = buildWelcomeMessage(welcomeConfig?.templateText, {
    name,
    studio,
    album,
  });

  if (!welcomeConfig || welcomeConfig.provider === "none") {
    return { status: "manual", detail: "Manual 1-click WhatsApp welcome ready", messageText };
  }

  if (welcomeConfig.provider === "meta") {
    const phoneId = welcomeConfig.metaPhoneNumberId;
    const token = welcomeConfig.metaAccessToken;
    if (!phoneId || !token) {
      return {
        status: "failed",
        detail: "Meta Phone Number ID or Access Token missing",
        messageText,
      };
    }

    const endpoint = `https://graph.facebook.com/v20.0/${encodeURIComponent(phoneId)}/messages`;
    const body = welcomeConfig.metaTemplateName
      ? {
          messaging_product: "whatsapp",
          to: toDigits,
          type: "template",
          template: {
            name: welcomeConfig.metaTemplateName,
            language: { code: "en" },
            ...(welcomeConfig.metaTemplateName === "hello_world"
              ? {}
              : {
                  components: [
                    {
                      type: "body",
                      parameters: [
                        { type: "text", text: name || "Guest" },
                        { type: "text", text: studio.studioName || "Sourav Photography" },
                      ],
                    },
                  ],
                }),
          },
        }
      : {
          messaging_product: "whatsapp",
          to: toDigits,
          type: "text",
          text: { body: messageText },
        };

    try {
      const resp = await postJson(endpoint, body, {
        Authorization: `Bearer ${token}`,
      });
      if (resp.statusCode >= 200 && resp.statusCode < 300) {
        return { status: "sent", detail: "Sent via Meta WhatsApp Cloud API", messageText };
      }
      return {
        status: "failed",
        detail: `Meta API ${resp.statusCode}: ${resp.body.slice(0, 140)}`,
        messageText,
      };
    } catch (err) {
      return { status: "failed", detail: err.message, messageText };
    }
  }

  if (welcomeConfig.provider === "webhook") {
    if (!welcomeConfig.webhookUrl) {
      return { status: "failed", detail: "Webhook URL missing", messageText };
    }
    const headers = {};
    if (welcomeConfig.webhookAuthHeader) {
      headers.Authorization = welcomeConfig.webhookAuthHeader;
    }
    try {
      const resp = await postJson(
        welcomeConfig.webhookUrl,
        {
          to: toDigits,
          customerName: name,
          studioName: studio.studioName,
          photographerName: studio.photographerName,
          studioWhatsapp: studio.whatsapp,
          studioAddress: studio.address,
          albumTitle: album.title,
          message: messageText,
        },
        headers
      );
      if (resp.statusCode >= 200 && resp.statusCode < 300) {
        return { status: "sent", detail: "Sent via WhatsApp Webhook", messageText };
      }
      return {
        status: "failed",
        detail: `Webhook ${resp.statusCode}: ${resp.body.slice(0, 140)}`,
        messageText,
      };
    } catch (err) {
      return { status: "failed", detail: err.message, messageText };
    }
  }

  return { status: "manual", detail: "", messageText };
}

module.exports = {
  buildWelcomeMessage,
  sendWelcomeMessage,
};
