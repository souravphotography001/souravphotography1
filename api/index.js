"use strict";

const { createAppServer } = require("../server");

let cachedHandler = null;

function getHandler() {
  if (!cachedHandler) {
    const app = createAppServer({
      skipHttpServer: true,
      disableTunnel: true,
      vercelMode: true,
    });
    cachedHandler = app.handler;
  }
  return cachedHandler;
}

module.exports = async (req, res) => {
  const handler = getHandler();
  return handler(req, res);
};
