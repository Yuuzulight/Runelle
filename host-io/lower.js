'use strict';
const { main, lowerFiles } = require('./cli');
if (require.main === module) main(lowerFiles);
