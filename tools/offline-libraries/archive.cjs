'use strict';

// Trusted, dependency-free reader for one fixed package. Never use names,
// lengths or code supplied by the archive to determine what to install.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const digest = data => createHash('sha256').update(data).digest('hex');
const pin = '3a899e39cb233064f0e19daf681d854d21dbba1d32f498cfa81afcba9dfc94e3';
const manifest = Buffer.from(`
0916acc9c7a434cb46fd11a85e44593d8326c966e7149dc4154488abccc037b5  runtime/tensor/index.js
c768a71a37de78909ddd65c92b77c38ca124eddde572bb0b39d0e4a20763b727  runtime/tensor/tensor.js
982368c24473492deeed5cbb241667e29c80c2befdda918b6d598f513643580a  runtime/tensor/README.md
b5aec030b0d822666851be4ef1dadc8399d353c0c191986978e63c582996fbc4  runtime/wav/index.js
31f941698f05ba8134d20d16f0ca4ef78314a4b4f894210c257306f4abeeceb3  runtime/wav/cli.js
9223b7c93a44fc497665416be97791c50323e74a2918d35ad8d7798a7b24a969  runtime/wav/sum-block.runelle
48196043042ae422cca060d81918833a8764178d3a05013c94b30504569ba0f8  runtime/wav/README.md
`.slice(1));
const sizes = [53, 29744, 15520, 4683, 1996, 321, 6686];
const files = manifest.toString().trimEnd().split('\n').map((line,i) =>
  ({name:line.slice(66), hash:line.slice(0,64), size:sizes[i]}));
const header = Buffer.concat([Buffer.from('Runelle offline libraries v1\n'), manifest, Buffer.from('\n')]);
const length = header.length + sizes.reduce((a,b) => a+b);
const marker = 'RUNELLE-LIBRARIES.sha256';
const dirs = ['runtime', 'runtime/tensor', 'runtime/wav'];
const usage = 'Usage: node archive.cjs build FILE | verify FILE | install FILE NEW_DIR | check DIR | remove DIR';

function requireValid(ok, message = 'IntegrityMismatch') {
  if (!ok) throw Error(message);
}

function regular(file, size) {
  const stat = fs.lstatSync(file);
  requireValid(stat.isFile() && stat.nlink === 1 && stat.size === size);
  const data = fs.readFileSync(file);
  requireValid(data.length === size);
  return data;
}

function write(file, data) {
  const fd = fs.openSync(file,'wx',0o600);
  try {
    try { fs.writeFileSync(fd,data); } finally { fs.closeSync(fd); }
    requireValid(regular(file, data.length).equals(data));
  } catch (e) {
    fs.unlinkSync(file);
    throw e;
  }
}

function unpack(data) {
  requireValid(data.length === length && digest(data) === pin && data.subarray(0,header.length).equals(header));
  let offset = header.length;
  return files.map(({size,hash}) => {
    const bytes = data.subarray(offset,offset+size);
    offset += size;
    requireValid(digest(bytes) === hash);
    return bytes;
  });
}

function build(file) {
  const root = path.resolve(__dirname,'../..');
  requireValid(regular(path.join(__dirname,'SHA256SUMS.txt'),manifest.length).equals(manifest));
  for (const dir of dirs) requireValid(fs.lstatSync(path.join(root,dir)).isDirectory());
  const data = Buffer.concat([header,...files.map(f => regular(path.join(root,f.name),f.size))]);
  unpack(data);
  write(file,data);
}

function prefix(arg) {
  // Resolve the existing private parent once. Never follow a prefix link.
  requireValid(!['', '.', '..'].includes(path.basename(arg)), 'InvalidDirectory');
  const full = path.resolve(arg);
  requireValid(full !== path.dirname(full), 'InvalidDirectory');
  return path.join(fs.realpathSync(path.dirname(full)),path.basename(full));
}

function check(root) {
  const names = [...dirs, ...files.map(f=>f.name), marker];
  for (const dir of ['', ...dirs]) {
    const here = path.join(root, dir);
    requireValid(fs.lstatSync(here).isDirectory(), 'InvalidDirectory');
    const expected = names.filter(n => path.posix.dirname(n) === (dir || '.')).map(n => path.posix.basename(n));
    const actual = fs.readdirSync(here);
    requireValid(actual.length === expected.length && actual.every(n=>expected.includes(n)), 'UnexpectedInventory');
  }
  requireValid(regular(path.join(root,marker),manifest.length).equals(manifest));
  for (const f of files) requireValid(digest(regular(path.join(root,f.name),f.size)) === f.hash);
}

// Only remove fixed entries in a private, quiescent directory. Never recurse
// through user content or accept a changed tree as an uninstall target.
function remove(root) {
  check(root);
  for (const f of files) fs.unlinkSync(path.join(root,f.name));
  fs.unlinkSync(path.join(root,marker));
  for (const dir of [...dirs].reverse()) fs.rmdirSync(path.join(root,dir));
  fs.rmdirSync(root);
}

function install(root, payload) {
  const created = [];
  try {
    for (const dir of ['',...dirs]) {
      const dest = path.join(root,dir);
      fs.mkdirSync(dest,{mode:0o700});
      created.push(() => fs.rmdirSync(dest));
    }
    for (const [i,name] of [...files.map(f=>f.name),marker].entries()) {
      const dest = path.join(root,name);
      write(dest, i === files.length ? manifest : payload[i]);
      created.push(() => fs.unlinkSync(dest));
    }
    check(root);
  } catch (e) {
    for (const undo of created.reverse()) undo();
    throw e;
  }
}

function main(args) {
  const [mode, first, second] = args;
  if (args.length === 1 && mode === '--help') return console.log(usage);
  requireValid(args.length === (mode === 'install' ? 3 : 2) &&
    args.slice(1).every(s => s && !s.startsWith('-')),usage);
  switch (mode) {
    case 'build': build(first); break;
    case 'verify': unpack(regular(first,length)); break;
    case 'install': install(prefix(second), unpack(regular(first,length))); break;
    case 'check': check(prefix(first)); break;
    case 'remove': remove(prefix(first)); break;
    default: throw Error(usage);
  }
  console.log('OK', mode, pin);
}
try { main(process.argv.slice(2)); }
catch (e) { console.error(e.code || e.message); process.exitCode = 1; }
