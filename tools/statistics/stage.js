'use strict';

// A separate, host-only statistics source prefix. Never update an existing install.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const files = require('./files.json');
const hash = data => createHash('sha256').update(data).digest('hex');

function stage(destination,offline) {
  if (files.profile !== 'statistics-formatter-source-v1') throw Error('UnsupportedInventoryProfile');
  if (offline && process.platform !== offline) throw Error('UnsupportedTarget');
  if (process.arch !== 'x64' || !['linux','win32'].includes(process.platform))
    throw Error('UnsupportedTarget');
  const root = path.resolve(__dirname,'../..');
  const selected = [...Object.entries(files.common), ...Object.entries(files[process.platform])];
  if (offline) selected.push(...Object.entries(offline === 'linux' ? files.image : files.windowsImage));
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
  if (offline) {
    if (process.env.RUNELLE_LINK || process.env.RUNELLE_KERNEL32) throw Error('UnsupportedToolchainOverride');
    const dir = 'compiler/experimental/';
    const linux = offline === 'linux';
    const target = linux ? 'linux' : 'windows';
    const backend = dir+(linux ? 'statistics-linux-cli.js' : 'statistics-cli.js');
    const { statistics, ascii, bounds } = require('../../compiler/experimental/form-module-cases');
    const { verify } = linux ? require('./image-linux') : require('./image-windows');
    const sources = [statistics,ascii,bounds];
    function build(input) {
      if (linux) return require('../../compiler/experimental/statistics-linux-cli').build(sources,input).image;
      return require('../../compiler/experimental/statistics-cli').buildImage(sources,input);
    }
    // Both traversals independently check reference assembly, objects and
    // linked code. Require identical complete files and the prior pin.
    const image = build(Buffer.alloc(0));
    verify(image);
    if (!build(Buffer.alloc(256,57)).equals(image)) throw Error('NativeVerification');
    payload.find(f=>f.name===backend).name = dir+'statistics-'+target+'-source.js';
    payload.find(f=>f.name==='tools/statistics/image-'+target+'.js').name = backend;
    payload.push({name:dir+'statistics-'+target+'.bin',data:image,digest:hash(image)});
  }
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
  const args = process.argv.slice(2);
  const offline = args[0] === '--linux-image' ? 'linux' : args[0] === '--windows-image' ? 'win32' : null;
  if (offline) args.shift();
  if (args.length !== 1 || !args[0] || args[0].startsWith('-'))
    throw Error('Usage: node tools/statistics/stage.js [--linux-image|--windows-image] NEW_DIRECTORY');
  stage(path.resolve(args[0]),offline);
} catch (error) {
  console.error(error.code || error.message);
  process.exitCode = 1;
}
