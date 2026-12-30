'use strict';
const { prepare, authorize } = require('./binding');

try {
  const args = process.argv.slice(2);
  if (args.length !== 7 && args.length !== 8) throw Error('Invalid arguments');
  const job = prepare(args[0], args[1], args[7]);
  const dispatch = authorize(job, args.slice(2, 7));
  console.log(dispatch(job));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
