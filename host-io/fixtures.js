'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const io = fs.promises;
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { compileFiles } = require('./cli');

const names = ['program', 'input', 'out'];
const raw = Buffer.from([0, 255, 13, 10]);
const result = Buffer.from('255\n');
const sentinel = Buffer.from([255, 0, 13, 22]);
const write = fs.writeFileSync;
const remove = fs.unlinkSync;
const invoke = signal => compileFiles(names, signal);

function inspect(destination, residue) {
  const files = fs.readdirSync('.');
  assert.equal(files.includes('out'), destination !== undefined);
  if (destination) assert.deepEqual(fs.readFileSync('out'), destination);
  const staged = files.filter(name => name.startsWith('.runelle-'));
  assert.equal(staged.length, residue ? 1 : 0);
  if (residue) assert.deepEqual(fs.readFileSync(staged[0]), residue);
  return staged[0];
}

async function reject(promise, expected, destination) {
  await assert.rejects(promise, expected);
  inspect(destination);
}

async function faults(primary, close, unlink, late = false) {
  const original = { open: io.open, unlink: io.unlink, link: io.link };
  const controller = new AbortController();
  const fail = message => { throw new Error(message); };
  io.open = async (...args) => {
    const handle = await original.open(...args);
    const reading = primary === 'ShortRead';
    if (reading ? args[0] !== 'input' : args[1] !== 'wx') return handle;
    if (reading) handle.read = async () => ({ bytesRead: 0 });
    if (primary === 'ShortWrite') {
      const realWrite = handle.write.bind(handle);
      handle.write = bytes => realWrite(bytes.subarray(0, 2));
    }
    if (primary === 'Cancelled') handle.sync = async () => controller.abort();
    if (primary === 'IOError') handle.sync = async () => fail('IOError');
    if (close) {
      const realClose = handle.close.bind(handle);
      handle.close = async () => { await realClose(); fail('CloseFault'); };
    }
    return handle;
  };
  if (unlink) io.unlink = async () => fail('UnlinkFault');
  if (late) io.link = async (...args) => {
    await original.link(...args);
    controller.abort();
  };
  let failure;
  try { await invoke(controller.signal); }
  catch (error) { failure = error; }
  finally { Object.assign(io, original); }

  const committed = !primary && !close;
  const staged = inspect(committed ? result : undefined,
    unlink ? (primary === 'ShortWrite' ? result.subarray(0, 2) : result) : undefined);
  if (primary || close || unlink) {
    assert.equal(failure.committed, committed);
    assert.equal(failure.message, primary || (close ? 'CloseFault' : 'CleanupFailed'));
    if (primary && primary !== 'Cancelled') assert.equal(failure.cause.message, primary);
    const expected = [];
    if (primary && close) expected.push(['close', 'CloseFault']);
    if (unlink) expected.push(['unlink', 'UnlinkFault']);
    assert.deepEqual(failure.cleanup.map(x => [x.operation, x.error.message]), expected);
    if (unlink) assert.equal(failure.cleanup.at(-1).temp, staged);
  } else assert.ifError(failure);
  if (staged) remove(staged);
  if (committed) remove('out');
}

function cli(status, diagnostic, preload = false) {
  const args = preload ? ['--require', require.resolve('./fixture-late')] : [];
  const child = spawnSync(process.execPath, [...args, require.resolve('./cli'), ...names],
    { encoding: 'utf8', timeout: 10000 });
  assert.ifError(child.error);
  assert.equal(child.status, status, child.stderr);
  assert.equal(child.stdout, '');
  assert.match(child.stderr, diagnostic);
}

async function fixtures() {
  const cwd = process.cwd();
  const scratch = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'runelle-'));
  try {
    process.chdir(scratch);
    write('program', 'program input Bytes return byte(input(),1)');
    write('input', raw);
    cli(0, /^$/);
    inspect(result);
    assert.deepEqual(fs.readFileSync('input'), raw);
    write('out', sentinel);
    await reject(invoke(), { code: 'EEXIST', committed: false }, sentinel);
    cli(1, /^NotCommitted EEXIST/);
    inspect(sentinel);
    remove('out');
    cli(2, /^Committed CleanupFailed\r?\nCleanup unlink UnlinkFault \.runelle-/, true);
    remove(inspect(result, result));
    remove('out');
    for (const bad of ['../x','a/b','a\\b','NUL.txt','a:b','INPUT','program','.']) {
      await reject(compileFiles(['program','input',bad]), /UnsafeName|Alias/);
    }
    fs.linkSync('input','alias');
    await reject(invoke(), /UnsafeFile/);
    remove('alias');
    let supported = true;
    try { fs.symlinkSync('input', 'alias', 'file'); }
    catch (error) {
      if (error.code !== 'EPERM' || process.platform !== 'win32') throw error;
      supported = false;
      console.warn('SKIP symlinks: Windows privilege unavailable');
    }
    if (supported) {
      await reject(compileFiles(['program','alias','out']), /UnsafeFile/);
      fs.renameSync('alias', 'out');
      await reject(invoke(), /EEXIST/, raw);
      assert.ok(fs.lstatSync('out').isSymbolicLink());
      remove('out');
    }
    await reject(invoke(AbortSignal.abort()), { name: 'AbortError' });
    for (const fault of ['ShortRead','ShortWrite','Cancelled','IOError']) await faults(fault);
    await faults('ShortRead', true);
    await faults(null, true);
    await faults('ShortWrite', true, true);
    await faults(null, false, true);
    await faults(null, false, false, true);
    await faults(null, false, true, true);
    assert.deepEqual(fs.readFileSync('input'), raw);
    write('input', Buffer.alloc(257));
    await reject(invoke(), /SizeLimit/);
    write('input', Buffer.alloc(256));
    write('program', Buffer.alloc(32769));
    await reject(invoke(), /SizeLimit/);
    write('program', 'program input Bytes return length(input())');
    await invoke();
    inspect(Buffer.from('256\n'));
  } finally {
    process.chdir(cwd);
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
fixtures().catch(error => { console.error(error); process.exitCode = 1; });
