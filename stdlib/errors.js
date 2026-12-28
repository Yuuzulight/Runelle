'use strict';

class StdlibFault extends Error {
  constructor(code, message, meta = {}) {
    super(message ? `${code}: ${message}` : code);
    this.name = 'StdlibFault';
    this.code = code;
    this.detail = { code, ...meta };
  }
}

module.exports = { StdlibFault };
