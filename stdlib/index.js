'use strict';

const { StdlibFault } = require('./errors');
const json = require('./json');
const math = require('./math');
const codec = require('./codec');

module.exports = {
  StdlibFault,
  json,
  math,
  codec,
};
