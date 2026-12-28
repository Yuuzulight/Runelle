'use strict';

class PkgFault extends Error {
  constructor(code, message, meta = {}) {
    super(message ? `${code}: ${message}` : code);
    this.name = 'PkgFault';
    this.code = code;
    this.detail = { code, ...meta };
  }
}

const NETWORK_PATTERN = /(?:^|[\s,+])(?:https?:\/\/|git:\/\/|git\+|ssh:\/\/|ftp:\/\/|wss?:\/\/|registry:|npm:|github:|file:\/\/)/i;
const FORBIDDEN_NETWORK_KEYS = new Set([
  'registry',
  'registries',
  'url',
  'uri',
  'git',
  'remote',
  'remotes',
  'tarball',
  'download',
  'mirror',
  'mirrors',
  'repositoryUrl',
]);

function assertNoNetworkSpec(value, context = 'value') {
  if (typeof value === 'string' && NETWORK_PATTERN.test(value.trim())) {
    throw new PkgFault('NetworkDisallowed', `network locator forbidden in ${context}: ${value}`, {
      context,
      value,
    });
  }
}

function assertNoNetworkKeys(obj, context = 'object') {
  if (!obj || typeof obj !== 'object') return;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_NETWORK_KEYS.has(key)) {
      throw new PkgFault('NetworkDisallowed', `network field "${key}" forbidden in ${context}`, {
        context,
        field: key,
      });
    }
  }
}

module.exports = {
  PkgFault,
  assertNoNetworkSpec,
  assertNoNetworkKeys,
};
