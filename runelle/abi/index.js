'use strict';

const targets = require('./targets');
const layout = require('./layout');
const marshal = require('./marshal');
const contract = require('./contract');

module.exports = {
  ...targets,
  ...layout,
  ...marshal,
  ...contract,
};
