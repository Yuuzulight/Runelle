'use strict';
// Explicitly preloaded only by the child-process fixture in private scratch.
const io = require('node:fs').promises;
const link = io.link;
io.link = async (...args) => {
  await link(...args);
  process.emit('SIGINT');
};
io.unlink = async () => { throw new Error('UnlinkFault'); };
