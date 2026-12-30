'use strict';

// A separate, host-only statistics source prefix. Never update an existing install.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const files = require('./files.json');
const hash = data => createHash('sha256').update(data).digest('hex');

function stage(destination) {
  if (process.arch !== 'x64' || !['linux','win32'].includes(process.platform))
    throw Error('UnsupportedTarget');
  const root = path.resolve(__dirname,'../..');
  const selected = [...Object.entries(files.common), ...Object.entries(files[process.platform])];
  // Check every byte before creating the prefix. Write only those buffered bytes.
  const payload = selected.map(([name,digest]) => {
    if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.[a-zA-Z]+$/.test(name))
      throw Error('InvalidInventory');
    const source = path.join(root,name);
    if (!fs.lstatSync(source).isFile()) throw Error('InvalidSource');
    const data = fs.readFileSync(source);
    if (hash(data) !== digest) throw Error('IntegrityMismatch: '+name);
    return { name, data, digest };
  });
  fs.mkdirSync(destination,{ mode:0o700 });
  try {
    for (const { name, data, digest } of payload) {
      const output = path.join(destination,name);
      fs.mkdirSync(path.dirname(output),{ recursive:true, mode:0o700 });
      fs.writeFileSync(output,data,{ flag:'wx', mode:0o600 });
      if (hash(fs.readFileSync(output)) !== digest) throw Error('CopyMismatch');
    }
  } catch (error) {
    fs.rmSync(destination,{ recursive:true, force:true });
    throw error;
  }
  console.log('Verified '+payload.length+' statistics files for '+process.platform+' x64');
}

try {
  if (process.argv.length !== 3 || !process.argv[2] || process.argv[2].startsWith('-'))
    throw Error('Usage: node tools/statistics/stage.js NEW_DIRECTORY');
  stage(path.resolve(process.argv[2]));
} catch (error) {
  console.error(error.code || error.message);
  process.exitCode = 1;
}
