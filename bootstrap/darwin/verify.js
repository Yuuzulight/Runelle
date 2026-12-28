'use strict';
// Native, serial qualification only. Keep every artifact in a fresh directory.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const sha = bytes => require('node:crypto').createHash('sha256').update(bytes).digest('hex');
assert.equal(process.platform, 'darwin');
const arch = process.argv[2];
assert.ok(arch === 'x86_64' || arch === 'arm64');
assert.equal(process.arch, arch === 'arm64' ? 'arm64' : 'x64');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'runelle-darwin-'));
console.log('Retaining', work);
const file = name => path.join(work, name);
const src = path.resolve(__dirname, 'compiler-f8228236.runelle');
const source = fs.readFileSync(src);
assert.equal(sha(source), '17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a', 'Wrong f8228236 compiler input');
const intel = arch === 'x86_64';
function run(cmd, args = [], input = Buffer.alloc(0), status = 0) {
  const r = spawnSync(cmd, args, {input, timeout: 60000, maxBuffer: 8 << 20});
  if (r.error) throw r.error;
  assert.equal(r.status, status, [cmd,...args,r.signal,r.status,r.stderr.toString()].join(' '));
  return r.stdout;
}
if (intel) assert.notEqual(run('sysctl',['-in','sysctl.proc_translated']).toString().trim(),'1');
function pack(name, bytes) {
  const exe = file(name);
  const input = exe + (intel ? '.bin' : '.s');
  fs.writeFileSync(input, bytes, {flag:'wx'});
  run('sh',[path.join(__dirname,'package.sh'),arch,input,exe]);
  assert.equal(run('lipo',['-archs',exe]).toString().trim(), arch);
  if (intel) assert.ok(fs.readFileSync(exe).includes(bytes), 'raw bytes missing from ' + exe);
  return exe;
}
function emit(input) {
  return run(process.execPath,[path.join(__dirname,'arm64/emit.js'),input]);
}
function seed(name) {
  if (!intel) return emit(src);
  const dest = file(name);
  run(process.execPath,[path.resolve(__dirname,'../seed.js'),src,dest]);
  return fs.readFileSync(dest);
}
const first = seed('seed-a.bin');
assert.deepEqual(first, seed('seed-b.bin'));
const stage1 = pack('stage1', first);
const second = run(stage1, [], source);
fs.writeFileSync(file('stage2.raw'), second);
const compiler = intel ? pack('stage2', second) : stage1;
const third = run(compiler, [], source);
fs.writeFileSync(file('repeat.raw'), third);
console.log('x64 compiler output SHA256', sha(second), sha(third));
assert.deepEqual(second, third);
// Windows raw reference from bootstrap/nominal-replay.txt at f8228236.
assert.equal(sha(second),'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
assert.equal(run(compiler,[],Buffer.from('system return 42')).toString('hex'),
  '41be00020000e900000000b82a000000c3');
const cases = [
  ['return 42',42],
  ['return -42',214],
  ['write(read()) write(read()) write(read()) return eq(read(),-1)',1,'0080ff','0080ff'],
  ['write(get(0)) put(1048575,-42) return add(84,get(1048575))',42,'','00'],
  ['write(65) return put(1048576,1)',2,'','41'],
  ['return get(1048576)',2],
  ['return put(-1,0)',2],
  ['return get(-1)',2],
  ['return write(256)',2],
  ['return write(-1)',2],
  ['return abort(0)',1],
  ['write(255) return abort(37)',37,'','ff'],
  ['return read()',3,'','','0>/dev/null'],
  ['return write(65)',3,'','','1</dev/null']
];
for (const [i,[body,status,input='',output='',redirect]] of cases.entries()) {
  const name = 'case' + i;
  const program = Buffer.from('system art main()->Int{' + body + '}');
  const inputFile = file(name + '.runelle');
  fs.writeFileSync(inputFile, program);
  const translate = () => intel ? run(compiler,[],program) : emit(inputFile);
  const bytes = translate();
  assert.deepEqual(bytes, translate());
  const exe = pack(name, bytes);
  const result = redirect
    ? run('/bin/sh',['-c','exec "$1" ' + redirect,'sh',exe],undefined,status)
    : run(exe,[],Buffer.from(input,'hex'),status);
  assert.equal(result.toString('hex'), output, body);
  console.log(name, body, 'status', status, 'hex', output || '(empty)');
}
console.log('Passed', arch, cases.length, 'runtime cases');
