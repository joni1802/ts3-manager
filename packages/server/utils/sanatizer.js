/**
 * Removes non valid characters for the hostname input.
 * Only allow characters for domain names, IPv4 and IPv6 addresses.
 * E.g.:
 * - Domain: example-domain.com
 * - IPv4: 192.168.0.1
 * - IPv6: 2201:0fe9:0000:0000:0000:0000:0000:0001
 * @param {String} input
 * @returns {String}
 */
const sanatizeHostname = function (input) {
  const host = String(input || "").replace(/[^A-Za-z0-9.:-]/g, "");

  // The ts3-nodejs-library tries to connect to 127.0.0.1 if the host property is empty.
  // For security reasons this is not allowed.
  if (!host) {
    throw new Error("Missing servername");
  }

  return host;
};

/**
 * Removes non valid characters for the username.
 * @param {String} input
 * @returns {String}
 */
const sanatizeUsername = function (input) {
  return String(input || "").replace(/[^A-Za-z]/g, "");
};

/**
 * Removes characters which could break the content-disposition header.
 * TeamSpeak file paths always contain the directory of the file
 * (e.g. "/channel_2/picture.png" or "/avatar.jpg"). Browsers treat the
 * slashes in the filename as a path and replace them with underscores, so
 * only the last segment of the path is used as the file name.
 * @param {String} input
 * @returns {String}
 */
const sanatizeFilename = function (input) {
  const filename = String(input || "")
    .split(/[\\/]/)
    .pop()
    .replace(/[\r\n"']/g, "")
    .trim();

  return filename || "file";
};

/**
 * Removes non valid characters for the query port.
 * @param {String|Number} input
 * @returns {String|Number}
 */
const sanatizePort = function (input) {
  const port = Number(input);

  if (port > 0 && port < 65536) {
    return port;
  } else {
    throw new Error("No valid port number");
  }
};

/**
 * Checks protocol.
 * @param {String} input
 * @returns {String}
 */
const sanatizeProtocol = function (input) {
  if (input.toLowerCase() === "ssh" || input.toLowerCase() === "raw") {
    return input;
  } else {
    throw new Error("Unsupported protocol");
  }
};

/**
 * The complete Triforce, or one or more components of the Triforce.
 * @typedef {Object} Options
 * @property {String} host
 * @property {String|Number} queryport
 * @property {String} protocol
 * @property {String} username
 * @property {String} password
 */

/**
 * Sanatize all inputs from the login page which are used to connect to the TeamSpeak server.
 * @param {Options} options
 * @returns {Options}
 */
const sanatizeOptions = function (options) {
  if (!options || typeof options !== "object") {
    throw new Error("Missing connection options");
  }

  const username = String(options.username || "");
  const password = String(options.password || "");

  /**
   * The TS3-NodeJS-Library only sends the `login` command if both a username
   * and a password are set (see handleReady). Without a login the TeamSpeak
   * server answers the `version` command as an anonymous guest and the
   * connection is reported as "connected". That allowed anyone to mint a
   * session token without any credentials (GHSA-h642-gph9-39c3).
   */
  if (!username || !password) {
    throw new Error("ServerQuery username and password are required");
  }

  const sanatizedUsername = sanatizeUsername(username);

  // A username which is completely stripped by the sanatizer (e.g. "123")
  // would silently turn into an anonymous guest login.
  if (!sanatizedUsername || sanatizedUsername !== username) {
    throw new Error("Invalid ServerQuery username");
  }

  return {
    host: sanatizeHostname(options.host),
    queryport: sanatizePort(options.queryport),
    protocol: sanatizeProtocol(options.protocol),
    username: sanatizedUsername,
    password,
  };
};

module.exports = {
  sanatizeOptions,
  sanatizePort,
  sanatizeHostname,
  sanatizeFilename,
};
