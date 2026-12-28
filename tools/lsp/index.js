'use strict';

const protocol = require('./protocol');
const server = require('./server');

module.exports = {
  ...protocol,
  ...server,
};
