'use strict';

const ir = require('./ir');
const passes = require('./passes');

module.exports = {
  ...ir,
  ...passes,
};
