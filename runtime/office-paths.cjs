'use strict';
const path = require('node:path');
const { lstat } = require('node:fs/promises');

// Credentials follow the active desktop profile. Sessions and the mode switch
// follow the document store, including when the two roots are different.
function officeServerPaths(profile) {
  if (!path.isAbsolute(profile)) throw new Error('An absolute document service profile is required');
  const root = path.join(profile, 'office-server');
  return {
    root,
    connection: path.join(root, 'office-config.json'),
    legacyConnection: path.join(profile, 'office-config.json'),
    managed: path.join(root, 'managed'),
  };
}

async function inspect(file) {
  try { return await lstat(file); }
  catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

async function checkDirectory(dir) {
  const info = await inspect(dir);
  if (info && !info.isDirectory()) throw new Error('Invalid document service directory');
}

async function connectionFile(profile) {
  const { root, connection, legacyConnection } = officeServerPaths(profile);
  await checkDirectory(root);
  const legacy = await inspect(legacyConnection);
  if (legacy && await inspect(connection)) throw new Error('Conflicting document service configurations');
  return legacy ? legacyConnection : connection;
}

// Do not move an older deployment during discovery. Its lock, owner and
// pending upgrade must stay together until its own uninstall completes.
async function managedDirectory(dataRoot, profile = dataRoot) {
  const { root, managed } = officeServerPaths(profile);
  const legacy = path.join(dataRoot, 'office-deployment');
  await checkDirectory(root);
  await checkDirectory(managed);
  await checkDirectory(legacy);
  if (!await inspect(path.join(legacy, 'state.json'))) return managed;
  if (await inspect(path.join(managed, 'state.json'))) throw new Error('Conflicting document service deployments');
  return legacy;
}

module.exports = { officeServerPaths, connectionFile, managedDirectory };
