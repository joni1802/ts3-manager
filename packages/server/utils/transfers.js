const crypto = require("crypto");

/**
 * File transfers are always initiated by the server through the ServerQuery.
 * The transfer key, the port and the resolved ip address are kept server side
 * and are only referenced by a random, opaque transfer id.
 *
 * Without this the `/api/download` and `/api/upload` routes become a generic
 * TCP proxy: whoever manages to get a session token could connect to any port
 * of the TeamSpeak host and send arbitrary bytes (see GHSA-h642-gph9-39c3).
 */

const TRANSFER_LIFETIME = 15 * 60 * 1000;

/**
 * @typedef {Object} Transfer
 * @property {String} id
 * @property {String} sessionId
 * @property {String} host
 * @property {String} ip
 * @property {Number} port
 * @property {String} ftkey
 * @property {Number} size
 * @property {String} name
 * @property {String} direction "download" or "upload"
 * @property {Number} expires
 */

const transfers = new Map();

/**
 * Remove all transfers which are older than TRANSFER_LIFETIME.
 */
const prune = () => {
  const now = Date.now();

  for (const [id, transfer] of transfers.entries()) {
    if (transfer.expires < now) {
      transfers.delete(id);
    }
  }
};

/**
 * Store a file transfer which was initiated by the ServerQuery.
 * @param  {Object} options
 * @return {Transfer}
 */
const register = (options) => {
  prune();

  const port = Number(options.port);
  const ftkey = String(options.ftkey || "");

  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error("No valid port number");
  }

  if (!ftkey) {
    throw new Error("Missing file transfer key");
  }

  if (options.direction !== "download" && options.direction !== "upload") {
    throw new Error("Unknown file transfer direction");
  }

  const id = crypto.randomBytes(16).toString("hex");

  const transfer = {
    id,
    sessionId: String(options.sessionId || ""),
    host: String(options.host || ""),
    ip: String(options.ip || ""),
    port,
    ftkey,
    size: Number(options.size) || 0,
    name: String(options.name || ""),
    direction: options.direction,
    expires: Date.now() + TRANSFER_LIFETIME,
  };

  transfers.set(id, transfer);

  return transfer;
};

/**
 * Get a transfer by its id.
 * Throws if the transfer does not exist or is expired.
 * @param  {String} id
 * @return {Transfer}
 */
const get = (id) => {
  const transfer = transfers.get(String(id || ""));

  if (!transfer) {
    throw new Error("Unknown file transfer");
  }

  if (transfer.expires < Date.now()) {
    transfers.delete(transfer.id);

    throw new Error("File transfer expired");
  }

  return transfer;
};

/**
 * Remove a single transfer.
 * @param  {String} id
 * @return {Boolean}
 */
const remove = (id) => transfers.delete(String(id || ""));

/**
 * Remove all transfers belonging to a session.
 * @param  {String} sessionId
 */
const clearSession = (sessionId) => {
  for (const [id, transfer] of transfers.entries()) {
    if (transfer.sessionId === sessionId) {
      transfers.delete(id);
    }
  }
};

module.exports = {
  register,
  get,
  remove,
  clearSession,
};
