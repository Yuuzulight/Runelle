'use strict';

const { once } = require('node:events');
const { Fault } = require('../../runelle/check');
const { inspector, dataInspector, moduleInspector } = require('./index');

async function send(message) {
  if (!process.stdout.write(JSON.stringify(message) + '\n')) await once(process.stdout, 'drain');
}

async function main() {
  const flag = process.argv.length === 3 && process.argv[2];
  if (process.argv.length !== 2 && flag !== '--live' && flag !== '--live-data' && flag !== '--live-modules') throw new Fault('Usage');
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  // One JSON string can escape every UTF-16 unit of an 8192-unit source.
  const buffer = Buffer.alloc(6 * 8192 + 3);
  let length = 0;
  let session;
  async function dispatch() {
    if (length && buffer[length - 1] === 13) length--;
    let line;
    try {
      line = decoder.decode(buffer.subarray(0, length));
    } catch {
      throw new Fault('Encoding');
    }
    length = 0;
    if (!session) {
      const linked = flag === '--live-modules';
      if (!line.startsWith(linked ? '[' : '"')) throw new Fault('SourceFrame');
      let source;
      try { source = JSON.parse(line); } catch { throw new Fault('SourceFrame'); }
      if (linked) {
        if (!Array.isArray(source) || source.length < 2 || !source.every(s => typeof s === 'string'))
          throw new Fault('SourceFrame');
        session = moduleInspector(source[0], source.slice(1));
      } else session = flag === '--live-data' ? dataInspector(source) : inspector(source, flag === '--live');
      await send(session.initial);
      return false;
    }
    const reply = session.command(line);
    await send(reply);
    if (reply.error === 'CommandLimit') process.exitCode = 1;
    return reply.status === 'closed';
  }

  try {
    for await (const chunk of process.stdin) {
      for (const byte of chunk) {
        if (byte === 10) {
          if (await dispatch()) return;
        } else {
          if (length >= (session ? 64 : buffer.length)) throw new Fault('FrameLimit');
          buffer[length++] = byte;
        }
      }
    }
    if (length) await dispatch();
    if (!session) throw new Fault('SourceFrame');
  } finally {
    session?.close();
  }
}

main().catch(async err => {
  process.exitCode = 1;
  await send({ status: 'closed', error: err instanceof Fault ? err.detail.code : 'Engine' });
});
