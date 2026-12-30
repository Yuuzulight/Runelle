'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');

async function session(source, probe, expected) {
  const child = spawn(process.execPath, [
    '--permission', '--allow-fs-read=.', 'tools/debugger/stdin.js', '--live-data'
  ], { timeout: 15000 });
  const exit = once(child,'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function ask(line) {
    child.stdin.write(line + '\n');
    const reply = await lines.next();
    assert.equal(reply.done, false);
    const result = JSON.parse(reply.value);
    console.log(line.startsWith('"') ? 'start' : line, result.status, result.step, result.fuel, result.error ?? result.code ?? result.value ?? '');
    return result;
  }
  try {
    assert.equal((await ask(JSON.stringify(source))).status,'paused');
    await probe(ask);
    assert.equal((await lines.next()).done, true);
    assert.deepEqual(await exit, [expected,null]);
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

async function main() {
  const source = 'system form Box(n:Int) art divide(b:Box)->Int {\n return invoke div(8,b.n)} art use(x:Box)->Int {\n return invoke divide(x)} return invoke use(Box(0))';
  await session(source, async ask => {
    await ask('break 2:16');
    const pause = await ask('continue');
    assert.equal(pause.status,'paused');
    const caller = {status:'value',step:5,fuel:9995,line:3,column:16,operation:'call',function:'use',depth:1,path:'x.n',type:'Int',value:0};
    assert.deepEqual(await ask('frame 1 x.n'),caller);
    assert.equal((await ask('frame 1 x.n()')).error,'Command');
    assert.equal((await ask('frame 1 x[0]')).error,'NoValue');
    assert.deepEqual(await ask('inspect'),pause);
    const fault = await ask('continue');
    const owner = {line:2,column:16,operation:'div',function:'divide',depth:2};
    assert.deepEqual(fault,{...pause,...owner,status:'fault',step:9,fuel:9991,code:'Division'});
    assert.deepEqual(await ask('frame 2 b.n'),{...caller,...owner,path:'b.n',step:9,fuel:9991});
    assert.deepEqual(await ask('frame 1 x.n'),{...caller,step:9,fuel:9991});
    assert.deepEqual(await ask('step out'),fault);
    assert.equal((await ask('quit')).status,'closed');
  },0);

  let head = 'program ', type = 'Int', value = '7';
  for (let i = 0; i < 27; i++) {
    head += 'struct R'+i+'(n:'+type+') ';
    type = 'R'+i;
    value = type+'('+value+')';
  }
  await session(head+'fn read(xx:'+type+')->Int{\nreturn 1} return read('+value+')', async ask => {
    await ask('break 2');
    const pause = await ask('continue');
    const cmd = 'frame 1 xx'+'.n'.repeat(27);
    assert.equal(Buffer.byteLength(cmd),64);
    assert.deepEqual(await ask(cmd),{status:'value',step:29,fuel:9971,line:2,column:8,operation:'const',function:'read',depth:1,path:cmd.slice(8),type:'Int',value:7});
    assert.deepEqual(await ask('inspect'),pause);
    assert.deepEqual(await ask(cmd+'\r'),{status:'closed',error:'FrameLimit'});
  },1);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
