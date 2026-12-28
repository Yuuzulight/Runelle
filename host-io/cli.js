'use strict';

const fs = require('node:fs');
const io = fs.promises;
const { randomUUID } = require('node:crypto');
const { run, MAX_BYTES } = require('../runelle/pure');

function requireTrue(ok, code) {
  if (!ok) throw new Error(code);
}

// One trusted private local working directory. No path traversal or streams.
function validate(names, lowering = false) {
  if (lowering) requireTrue(names.length === 2, 'Usage: node host-io/lower.js SOURCE NEW_OUTPUT');
  else requireTrue(names.length === 3, 'Usage: node host-io/cli.js PROGRAM INPUT NEW_OUTPUT');
  for (const name of names) {
    requireTrue(/^[a-z0-9][a-z0-9_.-]{0,119}$/i.test(name) &&
      !name.endsWith('.') && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(name),
      'UnsafeName');
  }
  requireTrue(new Set(names.map(n => n.toLowerCase())).size === names.length, 'Alias');
}

function regular(s) {
  requireTrue(s.isFile() && s.nlink === 1n && s.ino !== 0n, 'UnsafeFile');
  return s;
}

async function withClose(file, state, work) {
  let failed = false;
  try {
    return await work();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try { await file.close(); }
    catch (error) {
      if (!failed) throw error;
      state.cleanup.push({ operation: 'close', error });
    }
  }
}

async function read(name, limit, signal, state) {
  signal.throwIfAborted();
  const before = regular(await io.lstat(name, { bigint: true }));
  requireTrue(before.size <= BigInt(limit), 'SizeLimit');
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const file = await io.open(name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  return withClose(file, state, async () => {
    const check = async () => {
      const now = regular(await file.stat({ bigint: true }));
      requireTrue(['dev','ino','size','mtimeNs','ctimeNs'].every(k => now[k] === before[k]),
        'FileChanged');
    };
    await check();
    const data = Buffer.alloc(Number(before.size));
    for (let pos = 0; pos < data.length;) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(data, pos, data.length - pos, pos);
      requireTrue(bytesRead > 0, 'ShortRead');
      pos += bytesRead;
    }
    requireTrue(!(await file.read(Buffer.alloc(1), 0, 1, data.length)).bytesRead, 'FileChanged');
    await check();
    return { data, id: before.dev + '/' + before.ino };
  });
}

async function publish(name, bytes, signal, state) {
  signal.throwIfAborted();
  const temp = '.runelle-' + randomUUID();
  const file = await io.open(temp, 'wx', 0o600);
  try {
    await withClose(file, state, async () => {
      regular(await file.stat({ bigint: true }));
      signal.throwIfAborted();
      const { bytesWritten } = await file.write(bytes);
      requireTrue(bytesWritten === bytes.length, 'ShortWrite');
      await file.sync();
    });
    signal.throwIfAborted();
    // Cancellation stops here. Only successful link completion means committed.
    await io.link(temp, name);
    state.committed = true;
  } finally {
    try { await io.unlink(temp); }
    catch (error) {
      state.cleanup.push({ operation: 'unlink', error, temp });
    }
  }
}

function compileFiles(names, signal) {
  return transaction(execute, names, signal);
}

function lowerFiles(names, signal) {
  return transaction(lower, names, signal);
}

async function transaction(action, names, signal = new AbortController().signal) {
  const state = { committed: false, cleanup: [] };
  try {
    await action(names, signal, state);
  } catch (cause) {
    const message = cause?.name === 'AbortError' || (signal.aborted && cause === signal.reason)
      ? 'Cancelled' : cause?.detail?.code || cause?.code || cause?.message || 'Failure';
    throw Object.assign(new Error(message, { cause }), state, {
      code: cause?.code, name: cause?.name || 'Error'
    });
  }
  if (state.cleanup.length) throw Object.assign(new Error('CleanupFailed'), state);
  return state;
}

async function execute(names, signal, state) {
  validate(names);
  const [program, input, output] = names;
  const source = await read(program, 32768, signal, state);
  const raw = await read(input, MAX_BYTES, signal, state);
  requireTrue(source.id !== raw.id, 'Alias');
  signal.throwIfAborted();
  const result = run(new TextDecoder('utf-8', { fatal: true }).decode(source.data), raw.data);
  requireTrue(typeof result === 'boolean' || Number.isInteger(result), 'Scalar');
  const bytes = Buffer.from(String(result) + '\n');
  requireTrue(bytes.length <= 12, 'OutputLimit');
  await publish(output, bytes, signal, state);
}

async function lower(names, signal, state) {
  validate(names, true);
  const [source, output] = names;
  const raw = await read(source, MAX_BYTES, signal, state);
  signal.throwIfAborted();
  const result = require('../lowering/single').compile(raw.data);
  if (result.fault < 0) {
    const packed = -result.fault;
    const stop = packed % 257;
    const pair = Math.floor(packed / 257);
    const start = pair % 257;
    const code = Math.floor(pair / 257);
    throw new Error(JSON.stringify({ fault: result.fault, code, start, stop }));
  }
  const bytes = Buffer.from(JSON.stringify({ records: result.records }) + '\n');
  requireTrue(bytes.length <= 256, 'OutputLimit');
  await publish(output, bytes, signal, state);
}

function main(action) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  action(process.argv.slice(2), controller.signal).catch(error => {
    console.error(error.committed ? 'Committed' : 'NotCommitted', error.message);
    for (const item of error.cleanup) {
      console.error('Cleanup', item.operation, item.error.code || item.error.message,
        item.temp || '');
    }
    process.exitCode = error.committed ? 2 : 1;
  }).finally(() => {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  });
}

module.exports = { compileFiles, lowerFiles, main };
if (require.main === module) main(compileFiles);
