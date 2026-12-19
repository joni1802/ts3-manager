/**
 * Regression tests for the file transfer routes (GHSA-h642-gph9-39c3).
 *
 * Run with: npm test --prefix packages/server
 *
 * The tests do not need a TeamSpeak server. A plain TCP server is used as a
 * stand in for the ServerQuery file transfer port. If the /api/download and
 * /api/upload routes would still accept a host, port or transfer key from the
 * request, this stand in service could be reached without a server initiated
 * file transfer.
 */

const express = require("express");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const net = require("net");
const http = require("http");

process.env.JWT_SECRET = "test-secret";
process.env.WHITELIST = "127.0.0.1";

const config = require("../config");
const api = require("../routes/api");
const { transfers, sanatizer } = require("../utils");

const TRANSFER_PORT = 6390;
const receivedByTarget = [];
let failures = 0;

const assert = (condition, message) => {
  if (condition) {
    console.log(`OK   : ${message}`);
  } else {
    failures++;
    console.error(`FAIL : ${message}`);
  }
};

const request = (options) =>
  new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let body = "";

      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });

    req.on("error", reject);
    req.end(options.body);
  });

/**
 * Stand in for the TeamSpeak ServerQuery file transfer port which is only
 * reachable from the TeamSpeak host.
 */
const startTargetService = () => {
  const target = net.createServer((socket) => {
    socket.on("data", (data) => {
      receivedByTarget.push(data.toString());

      // The real ServerQuery starts streaming the file after the transfer key.
      if (data.toString().startsWith("GET /")) {
        socket.end("TRANSFER-DATA-FROM-TEAMSPEAK");
      }
    });
  });

  return new Promise((resolve) =>
    target.listen(TRANSFER_PORT, "127.0.0.1", () => resolve(target))
  );
};

const startApp = () => {
  const app = express();

  app.use(cookieParser());
  app.use("/api", api);

  return new Promise((resolve) => {
    const server = app.listen(25480, () => resolve(server));
  });
};

(async () => {
  const target = await startTargetService();
  const server = await startApp();

  // A token which was signed by an older version of ts3-manager has no
  // session id and is not bound to a file transfer.
  const legacyToken = jwt.sign(
    {
      host: "127.0.0.1",
      queryport: 10011,
      protocol: "raw",
      username: "",
      password: "",
    },
    config.secret
  );

  const sessionToken = jwt.sign(
    {
      host: "127.0.0.1",
      queryport: 10011,
      protocol: "raw",
      username: "serveradmin",
      password: "s3cret",
      ip: "127.0.0.1",
      sessionId: "session-1",
    },
    config.secret
  );

  // 1. Credentials are mandatory
  try {
    sanatizer.sanatizeOptions({
      host: "127.0.0.1",
      queryport: 10011,
      protocol: "raw",
      username: "serveradmin",
      password: "",
    });
    assert(false, "empty ServerQuery password is rejected");
  } catch (err) {
    assert(true, `empty ServerQuery password is rejected (${err.message})`);
  }

  try {
    sanatizer.sanatizeOptions({
      host: "127.0.0.1",
      queryport: 10011,
      protocol: "raw",
      username: "123",
      password: "s3cret",
    });
    assert(false, "username which is stripped by the sanatizer is rejected");
  } catch (err) {
    assert(
      true,
      `username which is stripped by the sanatizer is rejected (${err.message})`
    );
  }

  // 2. The old "raw proxy" request is refused
  const legacyResponse = await request({
    method: "GET",
    hostname: "127.0.0.1",
    port: 25480,
    path:
      "/api/download?port=" +
      TRANSFER_PORT +
      "&ftkey=GET%20%2F%20HTTP%2F1.0%0D%0A%0D%0A&size=100&name=x",
    headers: { cookie: `token=${legacyToken}` },
  });

  assert(
    legacyResponse.status === 400,
    "GET /api/download with a host/port/ftkey from the query string is refused"
  );

  // 3. A transfer which was initiated by the server works
  const download = transfers.register({
    sessionId: "session-1",
    host: "127.0.0.1",
    ip: "127.0.0.1",
    port: TRANSFER_PORT,
    ftkey: "GET / HTTP/1.0\r\n\r\n",
    size: 28,
    name: "server.log",
    direction: "download",
  });

  const downloadResponse = await request({
    method: "GET",
    hostname: "127.0.0.1",
    port: 25480,
    path: `/api/download?id=${download.id}`,
    headers: { cookie: `token=${sessionToken}` },
  });

  assert(
    downloadResponse.status === 200 &&
      downloadResponse.body === "TRANSFER-DATA-FROM-TEAMSPEAK",
    "GET /api/download streams the file of a server initiated transfer"
  );

  // 4. A transfer id can only be used once
  const reusedResponse = await request({
    method: "GET",
    hostname: "127.0.0.1",
    port: 25480,
    path: `/api/download?id=${download.id}`,
    headers: { cookie: `token=${sessionToken}` },
  });

  assert(
    reusedResponse.status === 400,
    "a used transfer id is not accepted again"
  );

  // 5. Transfers of other sessions are not accepted
  const otherSession = transfers.register({
    sessionId: "session-2",
    host: "127.0.0.1",
    ip: "127.0.0.1",
    port: TRANSFER_PORT,
    ftkey: "GET / HTTP/1.0\r\n\r\n",
    size: 10,
    name: "other.log",
    direction: "download",
  });

  const foreignResponse = await request({
    method: "GET",
    hostname: "127.0.0.1",
    port: 25480,
    path: `/api/download?id=${otherSession.id}`,
    headers: { cookie: `token=${sessionToken}` },
  });

  assert(
    foreignResponse.status === 400,
    "a transfer id of another session is refused"
  );

  // 6. An upload only writes to the port of the registered transfer
  const upload = transfers.register({
    sessionId: "session-1",
    host: "127.0.0.1",
    ip: "127.0.0.1",
    port: TRANSFER_PORT,
    ftkey: "upload-key",
    size: 12,
    name: "avatar.png",
    direction: "upload",
  });

  const boundary = "----ts3managertest";
  const body =
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="avatar.png"\r\n` +
    `Content-Type: image/png\r\n\r\nhello world\r\n--${boundary}--\r\n`;

  const uploadResponse = await request({
    method: "POST",
    hostname: "127.0.0.1",
    port: 25480,
    path: "/api/upload",
    headers: {
      cookie: `token=${sessionToken}`,
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "content-length": Buffer.byteLength(body),
      "x-file-transfer-id": upload.id,
    },
    body,
  });

  assert(
    uploadResponse.status === 200,
    "POST /api/upload uses the registered transfer"
  );
  assert(
    receivedByTarget.some((data) => data.includes("upload-key")),
    "the upload sends the transfer key to the TeamSpeak ServerQuery"
  );
  assert(
    receivedByTarget.some((data) => data.includes("hello world")),
    "the uploaded file is piped to the TeamSpeak ServerQuery"
  );

  const uploadResponseWithoutKey = await request({
    method: "POST",
    hostname: "127.0.0.1",
    port: 25480,
    path: "/api/upload",
    headers: {
      cookie: `token=${sessionToken}`,
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "content-length": Buffer.byteLength(body),
      "x-file-transfer-port": TRANSFER_PORT,
      "x-file-transfer-key": "GET / HTTP/1.0",
    },
    body,
  });

  assert(
    uploadResponseWithoutKey.status === 400,
    "POST /api/upload with a port/key header instead of a transfer id is refused"
  );

  // 7. Errors do not leak the raw socket error message
  const unknownTransfer = await request({
    method: "GET",
    hostname: "127.0.0.1",
    port: 25480,
    path: "/api/download?id=deadbeef",
    headers: { cookie: `token=${sessionToken}` },
  });

  assert(
    !unknownTransfer.body.includes("ECONNREFUSED") &&
      unknownTransfer.status === 400,
    "error responses do not contain raw socket error messages"
  );

  server.close();
  target.close();

  if (failures) {
    console.error(`\n${failures} test(s) failed`);
    process.exitCode = 1;
  } else {
    console.log("\nAll tests passed");
  }
})();
