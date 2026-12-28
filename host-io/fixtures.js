'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { compileFiles } = require('./cli');

async function fixtures() {
  const cwd = process.cwd();
  const scratch = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'runelle-'));
  try {
    process.chdir(scratch);
    const names = ['program', 'input', 'out'];
    const invoke = signal => compileFiles(names, signal);
    const write = fs.writeFileSync;
    const raw = Buffer.from([0, 255, 13, 10]);
    write('program', 'program input Bytes return byte(input(),1)');
    write('input', raw);
    await invoke();
    assert.equal(fs.readFileSync('out','utf8'), '255\n');
    assert.deepEqual(fs.readFileSync('input'), raw);
    await assert.rejects(invoke(), { code: 'EEXIST' });
    assert.equal(fs.readFileSync('out','utf8'), '255\n');
    fs.unlinkSync('out');
    for (const bad of ['../x','a/b','a\\b','NUL.txt','a:b','INPUT','program','.']) {
      await assert.rejects(compileFiles(['program','input',bad]), /UnsafeName|Alias/);
    }
    fs.linkSync('input','alias');
    await assert.rejects(invoke(), /UnsafeFile/);
    fs.unlinkSync('alias');
    await assert.rejects(invoke(AbortSignal.abort()), { name: 'AbortError' });
    const open = fs.promises.open;
    for (const fault of ['ShortRead','ShortWrite','Cancelled','IOError']) {
      const controller = new AbortController();
      fs.promises.open = async (...args) => {
        const handle = await open(...args);
        if (args[0] === 'input' && fault === 'ShortRead')
          handle.read = async () => ({ bytesRead: 0 });
        if (args[1] === 'wx') {
          if (fault === 'ShortWrite') handle.write = async () => ({ bytesWritten: 0 });
          if (fault === 'Cancelled') handle.sync = async () => controller.abort();
          if (fault === 'IOError') handle.sync = async () => { throw new Error('IOError'); };
        }
        return handle;
      };
      try {
        await assert.rejects(invoke(controller.signal), fault === 'Cancelled' ?
          { name: 'AbortError' } : new RegExp(fault));
      } finally { fs.promises.open = open; }
      assert.deepEqual(fs.readdirSync('.').sort(), ['input','program']);
    }
    write('input', Buffer.alloc(257));
    await assert.rejects(invoke(), /SizeLimit/);
    write('input', Buffer.alloc(256));
    write('program', Buffer.alloc(32769));
    await assert.rejects(invoke(), /SizeLimit/);
    write('program', 'program input Bytes return length(input())');
    await invoke();
    assert.equal(fs.readFileSync('out','utf8'), '256\n');
  } finally {
    process.chdir(cwd);
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
fixtures().catch(error => { console.error(error); process.exitCode = 1; });
