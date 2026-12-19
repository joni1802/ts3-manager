/**
 * Regression tests for the socket.io ServerQuery handling (GHSA-h642-gph9-39c3).
 *
 * Run with: npm test --prefix packages/server
 *
 * A fake ServerQuery is used, so no TeamSpeak server is required.
 */

const http = require("http");
const jwt = require("jsonwebtoken");
const { io } = require("socket.io-client");

process.env.JWT_SECRET = "test-secret";
process.env.WHITELIST = "127.0.0.1";

const config = require("../config");
const { transfers, sanatizer } = require("../utils");
const socket = require("../socket");
const { TeamSpeak } = require("ts3-nodejs-library");

const TRANSFER_PORT = 6391;
let failures = 0;

const assert = (condition, message) => {
  if (condition) {
    console.log(`OK   : ${message}`);
  } else {
    failures++;
    console.error(`FAIL : ${message}`);
  }
};

/*
 * A fake TeamSpeak ServerQuery. Only the commands used by the tests are
 * implemented.
 */
TeamSpeak.connect = async (options) => {
  if (!options.username || !options.password) {
    throw new Error("Invalid login parameters for server query");
  }

  return {
    execute: async (command, params) => {
      if (command === "ftinitdownload") {
        return [
          { ftkey: "download-transfer-key", port: TRANSFER_PORT, size: 1024 },
        ];
      }

      if (command === "ftinitupload") {
        return [{ ftkey: "upload-transfer-key", port: TRANSFER_PORT }];
      }

      return [];
    },
  };
};

const emit = (socket, event, payload) =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("timeout")), 5000);

    socket.emit(event, payload, (response) => {
      clearTimeout(timeout);
      resolve(response);
    });
  });

const hasTransfer = (id) => {
  try {
    transfers.get(id);

    return true;
  } catch (err) {
    return false;
  }
};

(async () => {
  const httpServer = http.createServer();

  socket.init(httpServer, { origin: true });

  await new Promise((resolve) => httpServer.listen(25481, resolve));

  const client = io("http://127.0.0.1:25481");

  // 1. A connection without a ServerQuery password is refused. Without a
  //    password the TeamSpeak serverQuery would answer with an anonymous guest
  //    login and the client would get a usable session token.
  const anonymous = await emit(client, "teamspeak-connect", {
    host: "127.0.0.1",
    queryport: 10011,
    protocol: "raw",
    username: "serveradmin",
    password: "",
  });

  assert(
    anonymous.message,
    "teamspeak-connect with an empty password is refused"
  );

  const anonymousViaHostOnly = await emit(client, "teamspeak-connect", {
    host: "127.0.0.1",
    queryport: 10011,
    protocol: "raw",
  });

  assert(
    anonymousViaHostOnly.message,
    "teamspeak-connect without credentials is refused"
  );

  // 2. A valid connection gets a token which is bound to a session and to the
  //    resolved ip address of the TeamSpeak host.
  const connected = await emit(client, "teamspeak-connect", {
    host: "127.0.0.1",
    queryport: 10011,
    protocol: "raw",
    username: "serveradmin",
    password: "s3cret",
  });

  assert(connected.token, "teamspeak-connect returns a session token");

  const decoded = jwt.verify(connected.token, config.secret);

  assert(
    decoded.sessionId && decoded.ip === "127.0.0.1",
    "the session token contains a session id and the pinned ip address"
  );

  // 3. The file transfer key and the port are not handed to the client anymore.
  const download = await emit(client, "teamspeak-execute", {
    command: "ftinitdownload",
    params: { clientftfid: 1, name: "/file.log", cid: 1, cpw: "", seekpos: 0 },
  });

  assert(download.message, "ftinitdownload over teamspeak-execute is blocked");

  const initDownload = await emit(client, "teamspeak-initdownload", {
    path: "/file.log",
    cid: 1,
    cpw: "",
    seekpos: 0,
    clientftfid: 1,
  });

  assert(
    initDownload.transferId &&
      initDownload.ftkey === undefined &&
      initDownload.port === undefined,
    "teamspeak-initdownload only returns an opaque transfer id"
  );

  const transfer = hasTransfer(initDownload.transferId)
    ? transfers.get(initDownload.transferId)
    : null;

  assert(
    transfer &&
      transfer.sessionId === decoded.sessionId &&
      transfer.ip === "127.0.0.1",
    "the transfer is bound to the session and to the pinned ip address"
  );

  const initUpload = await emit(client, "teamspeak-initupload", {
    clientftfid: 2,
    name: "/avatar.png",
    cid: 1,
    size: 12,
    cpw: "",
    overwrite: 1,
    resume: 0,
  });

  assert(
    initUpload.transferId && initUpload.ftkey === undefined,
    "teamspeak-initupload only returns an opaque transfer id"
  );

  // 4. Closing the socket clears all transfers of the session.
  client.close();

  await new Promise((resolve) => setTimeout(resolve, 500));

  assert(
    !hasTransfer(initDownload.transferId),
    "transfers are removed when the client disconnects"
  );

  httpServer.close();

  if (failures) {
    console.error(`\n${failures} test(s) failed`);
    process.exitCode = 1;
  } else {
    console.log("\nAll tests passed");
  }
})();
