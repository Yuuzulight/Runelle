'use strict';

const fs = require('node:fs');
const io = fs.promises;
const { randomUUID } = require('node:crypto');
const { run, MAX_BYTES } = require('../runelle/pure');

function requireTrue(ok, code) {
  if (!ok) throw new Error(code);
}

// One trusted private local working directory. No path traversal or streams.
function validate(names) {
  requireTrue(names.length === 3, 'Usage: node host-io/cli.js PROGRAM INPUT NEW_OUTPUT');
  for (const name of names) {
    requireTrue(/^[a-z0-9][a-z0-9_.-]{0,119}$/i.test(name) &&
      !name.endsWith('.') && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(name),
      'UnsafeName');
  }
  requireTrue(new Set(names.map(n => n.toLowerCase())).size === 3, 'Alias');
}

function regular(s) {
  requireTrue(s.isFile() && s.nlink === 1n && s.ino !== 0n, 'UnsafeFile');
  return s;
}

async function read(name, limit, signal) {
  signal.throwIfAborted();
  const before = regular(await io.lstat(name, { bigint: true }));
  requireTrue(before.size <= BigInt(limit), 'SizeLimit');
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const file = await io.open(name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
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
  } finally {
    await file.close();
  }
}

async function publish(name, bytes, signal) {
  signal.throwIfAborted();
  const temp = '.runelle-' + randomUUID();
  const file = await io.open(temp, 'wx', 0o600);
  try {
    try {
      regular(await file.stat({ bigint: true }));
      signal.throwIfAborted();
      const { bytesWritten } = await file.write(bytes);
      requireTrue(bytesWritten === bytes.length, 'ShortWrite');
      await file.sync();
    } finally {
      await file.close();
    }
    signal.throwIfAborted();
    // Submission is the commit point. link fails if any destination exists.
    await io.link(temp, name);
  } finally {
    await io.unlink(temp);
  }
}

async function compileFiles(names, signal = new AbortController().signal) {
  validate(names);
  const [program, input, output] = names;
  const source = await read(program, 32768, signal);
  const raw = await read(input, MAX_BYTES, signal);
  requireTrue(source.id !== raw.id, 'Alias');
  signal.throwIfAborted();
  const result = run(new TextDecoder('utf-8', { fatal: true }).decode(source.data), raw.data);
  requireTrue(typeof result === 'boolean' || Number.isInteger(result), 'Scalar');
  const bytes = Buffer.from(String(result) + '\n');
  requireTrue(bytes.length <= 12, 'OutputLimit');
  await publish(output, bytes, signal);
}

module.exports = { compileFiles };
if (require.main === module) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  compileFiles(process.argv.slice(2), controller.signal).catch(error => {
    console.error(controller.signal.aborted ? 'Cancelled' :
      error.detail?.code || error.code || error.message);
    process.exitCode = 1;
  }).finally(() => {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  });
}
