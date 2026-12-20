// Read deployment credentials in the main process. The renderer only discovers
// whether the local host is configured; it never receives this file or secret.
const fs = require('node:fs/promises');
const { isIP } = require('node:net');

const { connectionFile, officeServerPaths } = require('./office-paths.cjs');
const MAX_BYTES = 64 * 1024;
const FIELDS = new Set(['version', 'url', 'internalUrl', 'jwtSecret', 'callbackBaseUrl', 'callbackHost', 'callbackPort']);

function configurationError(file, detail) {
  // Do not include JSON parser errors or supplied values: either can contain
  // credentials. Only controlled diagnostics and the configuration path escape.
  return new Error(`Document service configuration (${file}): ${detail}`);
}

function endpoint(value, file, field) {
  let url;
  try { url = new URL(value); } catch { /* Report a controlled field name below. */ }
  if (typeof value !== 'string' || value !== value.trim() || !url
    || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw configurationError(file, `${field} must be an HTTP(S) address without credentials, query or fragment.`);
  }
  return value;
}

async function loadDesktopOfficeEnvironment(userDataDirectory) {
  let file;
  try { file = await connectionFile(userDataDirectory); }
  catch {
    const { connection, legacyConnection } = officeServerPaths(userDataDirectory);
    throw configurationError(connection, 'Check the service directory and permissions. Keep only one configuration, including the legacy path ' + legacyConnection + '.');
  }
  let source;
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > MAX_BYTES) throw configurationError(file, 'Expected a regular JSON file no larger than 64 KiB.');
    source = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    if (error.message.startsWith('Document service configuration (')) throw error;
    throw configurationError(file, 'The configuration file could not be read.');
  }
  if (Buffer.byteLength(source) > MAX_BYTES) throw configurationError(file, 'The configuration file is too large.');
  let config;
  try { config = JSON.parse(source.replace(/^\uFEFF/, '')); }
  catch { throw configurationError(file, 'Expected valid JSON.'); }
  if (!config || typeof config !== 'object' || Array.isArray(config)
    || config.version !== 1 || Object.keys(config).some(key => !FIELDS.has(key))) {
    throw configurationError(file, 'Expected version 1 and only supported document service settings.');
  }
  const url = endpoint(config.url, file, 'url');
  const internalUrl = config.internalUrl === undefined ? url : endpoint(config.internalUrl, file, 'internalUrl');
  const callbackBaseUrl = endpoint(config.callbackBaseUrl, file, 'callbackBaseUrl');
  if (typeof config.jwtSecret !== 'string' || config.jwtSecret.length < 32 || config.jwtSecret.length > 4096
    || /[\u0000-\u001f\u007f]/.test(config.jwtSecret)) {
    throw configurationError(file, 'jwtSecret must contain 32–4096 characters without control characters.');
  }
  const callbackHost = config.callbackHost ?? '127.0.0.1';
  if (typeof callbackHost !== 'string' || (callbackHost !== 'localhost' && !isIP(callbackHost))) {
    throw configurationError(file, 'callbackHost must be an IP address or localhost.');
  }
  const callbackPort = config.callbackPort ?? 3002;
  if (!Number.isSafeInteger(callbackPort) || callbackPort < 1 || callbackPort > 65535) {
    throw configurationError(file, 'callbackPort must be an integer between 1 and 65535.');
  }
  return {
    ONLYOFFICE_URL: url,
    ONLYOFFICE_INTERNAL_URL: internalUrl,
    ONLYOFFICE_JWT_SECRET: config.jwtSecret,
    ONLYOFFICE_CALLBACK_BASE_URL: callbackBaseUrl,
    ONLYOFFICE_CALLBACK_HOST: callbackHost,
    ONLYOFFICE_CALLBACK_PORT: String(callbackPort),
  };
}

module.exports = { loadDesktopOfficeEnvironment };
