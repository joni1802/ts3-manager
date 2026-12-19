/**
 * API routes are only used for download and upload streams.
 * The main communication between the client (frontend) and the ServerQuery is
 * still handled by socket.io.
 */

const config = require("../config");
const express = require("express");
const router = express.Router();
const jwt = require("jsonwebtoken");
const { logger, whitelist, sanatizer, transfers } = require("../utils");
const { Socket } = require("net");
const Busboy = require("busboy");
const fetch = require("node-fetch");

/**
 * Get the ip address of the TeamSpeak server by decoding the cookie
 * on every request.
 *
 * The ip address is already resolved and pinned when the session token gets
 * issued. Re-resolving the hostname here would make the routes vulnerable to
 * DNS rebinding.
 */
router.use((req, res, next) => {
  let { token } = req.cookies;
  let ip = req.headers["x-forwarded-for"] || req.connection.remoteAddress;
  let log = logger.child({ client: ip });

  res.locals.log = log;

  try {
    let decoded = jwt.verify(token, config.secret);

    whitelist.check(decoded.host);

    if (!decoded.sessionId) {
      throw new Error("Invalid session token");
    }

    res.locals.sessionId = decoded.sessionId;
    res.locals.host = decoded.ip
      ? sanatizer.sanatizeHostname(decoded.ip)
      : sanatizer.sanatizeHostname(decoded.host);

    next();
  } catch (err) {
    next(err);
  }
});

/**
 * Download file from the server.
 */
router.get("/download", (req, res, next) => {
  let { log, host } = res.locals;

  try {
    let transfer = transfers.get(req.query.id);

    if (transfer.direction !== "download") {
      throw new Error("Invalid file transfer");
    }

    if (transfer.sessionId !== res.locals.sessionId) {
      transfers.remove(transfer.id);

      throw new Error("Invalid file transfer session");
    }

    // Only connect to the ip address which was pinned for this session.
    if (transfer.ip !== host) {
      transfers.remove(transfer.id);

      throw new Error("Invalid file transfer target");
    }

    let socket = new Socket();

    socket.setTimeout(30000);

    socket.on("connect", () => {
      // The transfer id can only be used once.
      transfers.remove(transfer.id);

      res.setHeader(
        "content-disposition",
        `attachment; filename="${sanatizer.sanatizeFilename(transfer.name)}"`,
      );
      res.setHeader("content-type", "application/octet-stream");
      res.setHeader("content-length", transfer.size);

      log.info(`Downloading file ${transfer.name}`);

      socket.write(transfer.ftkey);

      socket.pipe(res);
    });

    socket.on("error", (err) => {
      socket.destroy();

      transfers.remove(transfer.id);

      next(err);
    });

    socket.on("timeout", () => {
      log.warn(`Timeout while downloading file ${transfer.name}`);

      socket.destroy();

      if (!res.headersSent) {
        next(new Error("File transfer timed out"));
      }
    });

    socket.connect(transfer.port, host);
  } catch (err) {
    next(err);
  }
});

/**
 * Upload file to the server
 */
router.post("/upload", (req, res, next) => {
  let { log } = res.locals;

  try {
    let transfer = transfers.get(req.headers["x-file-transfer-id"]);

    if (transfer.direction !== "upload") {
      throw new Error("Invalid file transfer");
    }

    if (transfer.sessionId !== res.locals.sessionId) {
      transfers.remove(transfer.id);

      throw new Error("Invalid file transfer session");
    }

    // Only connect to the ip address which was pinned for this session.
    if (transfer.ip !== res.locals.host) {
      transfers.remove(transfer.id);

      throw new Error("Invalid file transfer target");
    }

    let socket = new Socket();
    let busboy = new Busboy({ headers: req.headers });

    busboy.on("file", (fieldname, file, filename) => {
      socket.setTimeout(30000);

      socket.connect(transfer.port, res.locals.host);

      socket.on("connect", () => {
        socket.write(transfer.ftkey);

        log.info(`Start uploading file "${filename}"`);

        file.pipe(socket);
      });

      socket.on("error", (err) => {
        socket.destroy();

        transfers.remove(transfer.id);

        next(err);
      });

      socket.on("timeout", () => {
        log.warn(`Stopped uploading file "${filename}"`);

        socket.destroy();

        if (!res.headersSent) {
          next(new Error("File transfer timed out"));
        }
      });

      busboy.on("finish", () => {
        log.info(`Finished uploading file "${filename}"`);

        transfers.remove(transfer.id);

        socket.end();

        res.sendStatus(200);
      });
    });

    req.pipe(busboy);
  } catch (err) {
    next(err);
  }
});

/**
 * Get newest available TeamSpeak server versions.
 * The fetch is run on the server side to bypass CORS restrictions on the client side.
 */
router.get("/teamspeak-versions", async (req, res, next) => {
  try {
    let data = await fetch(
      "https://www.teamspeak.com/versions/server.json",
    ).then((data) => data.json());

    res.json(data);
  } catch (err) {
    next(err);
  }
});

/**
 * Handle errors.
 * This middleware needs to have 4 arguments in the callback function.
 * Otherwise express.js will not handle it as an error middleware.
 *
 * The original error message is only logged, never returned to the client.
 * Raw socket errors (e.g. "connect ECONNREFUSED 127.0.0.1:6379") would leak
 * information about the network the TeamSpeak server lives in.
 */
router.use((error, req, res, next) => {
  let { log } = res.locals;

  log.error(error.message);

  res.status(400).json({ message: "Request failed" });
});

module.exports = router;
