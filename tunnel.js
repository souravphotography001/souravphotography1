"use strict";

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const TRY_CLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

class TunnelManager {
  constructor(options = {}) {
    this.binaryPath =
      options.binaryPath || path.join(__dirname, "cloudflared.exe");
    this.proc = null;
    this.port = null;
    this.publicUrl = process.env.PUBLIC_URL || "";
    this.status = this.publicUrl ? "online" : "stopped";
    this.lastError = "";
  }

  hasBinary() {
    return fs.existsSync(this.binaryPath);
  }

  getStatus() {
    return {
      status: this.status,
      publicUrl: this.publicUrl,
      lastError: this.lastError,
      hasBinary: this.hasBinary(),
    };
  }

  start(port) {
    this.port = port;
    if (process.env.PUBLIC_URL) {
      this.publicUrl = process.env.PUBLIC_URL;
      this.status = "online";
      return;
    }
    if (!this.hasBinary()) {
      this.status = "unavailable";
      this.lastError = "cloudflared.exe not found in portal folder.";
      return;
    }
    if (this.proc) {
      return;
    }

    this.publicUrl = "";
    this.lastError = "";
    this.status = "starting";

    const args = ["tunnel", "--url", `http://127.0.0.1:${port}`, "--no-autoupdate"];
    const child = spawn(this.binaryPath, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.proc = child;

    const handleOutput = (chunk) => {
      const text = chunk.toString("utf8");
      const match = text.match(TRY_CLOUDFLARE_RE);
      if (match && !this.publicUrl) {
        this.publicUrl = match[0];
        this.status = "online";
        console.log(`Public Customer Link Ready: ${this.publicUrl}`);
      }
      if (/failed|error/i.test(text) && !this.publicUrl) {
        const line = text.trim().split(/\r?\n/).pop();
        if (line) this.lastError = line.slice(0, 200);
      }
    };

    child.stdout.on("data", handleOutput);
    child.stderr.on("data", handleOutput);

    child.on("error", (err) => {
      this.status = "error";
      this.lastError = err.message;
      this.proc = null;
    });

    child.on("exit", (code) => {
      if (this.proc === child) {
        this.proc = null;
        if (this.status !== "stopped") {
          this.status = code === 0 ? "stopped" : "error";
          if (code !== 0 && !this.lastError) {
            this.lastError = `Tunnel exited with code ${code}`;
          }
        }
      }
    });
  }

  restart(port) {
    this.stop();
    setTimeout(() => this.start(port || this.port || 3000), 250);
  }

  stop() {
    this.status = "stopped";
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // Ignore
      }
      this.proc = null;
    }
  }
}

module.exports = { TunnelManager };
