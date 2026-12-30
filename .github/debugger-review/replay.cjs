'use strict';

// Run from the checkout being reviewed. No access to a running process,
// source file arguments, expression evaluator or shell command interpolation.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const docs = readFileSync('tools/debugger/README.md', 'utf8').replaceAll('\r\n','\n');
function example(section) {
  const start = docs.indexOf('## ' + section);
  assert.ok(start >= 0);
  const lines = docs.slice(start).split('```text\n')[1].split('\n```')[0].split('\n');
  assert.equal(lines.at(-1), 'quit');
  return lines;
}

function replay(lines, mode) {
  const input = lines.join('\n') + '\n';
  assert.ok(lines.length <= 16 && Buffer.byteLength(input) <= 2048);
  const child = spawnSync(process.execPath, [
    '--permission', '--allow-fs-read=.', 'tools/debugger/stdin.js', mode,
  ], {input, encoding:'utf8', timeout:10000, maxBuffer:65536});
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stderr, '');
  const transcript = child.stdout.replaceAll('\r\n','\n');
  assert.equal(transcript.split('\n').length, lines.length + 1);
  return transcript;
}

// Full eight-line transcript from #266, hosted job 162997765028.
// Compare serialized records, including property order and final LF.
const baseline = `{"status":"paused","step":0,"fuel":10000,"line":8,"column":15,"operation":"call","function":null,"depth":0,"locals":[]}
{"status":"breakpoint","enabled":true,"line":3,"column":17}
{"status":"paused","step":5,"fuel":9995,"line":3,"column":17,"operation":"div","function":"inner","depth":2,"locals":[{"name":"x","type":"Int","value":2}]}
{"status":"stack","step":5,"fuel":9995,"frames":[{"line":3,"column":17,"operation":"div","function":"inner","depth":2},{"line":6,"column":28,"operation":"call","function":"outer","depth":1},{"line":8,"column":15,"operation":"call","function":null,"depth":0}]}
{"status":"frame","step":5,"fuel":9995,"line":6,"column":28,"operation":"call","function":"outer","depth":1,"locals":[{"name":"y","type":"Int","value":2}]}
{"status":"paused","step":6,"fuel":9994,"line":3,"column":21,"operation":"const","function":"inner","depth":2,"locals":[{"name":"x","type":"Int","value":2}]}
{"status":"done","step":9,"fuel":9991,"value":5}
{"status":"closed"}
`;
const old = example('Inspect a live caller');
const steps = example('Step across an expression or leave a call');
const expected = [
  {status:'paused',step:0,fuel:10000,line:8,column:15,operation:'mul',function:null,depth:0,locals:[]},
  {status:'paused',step:1,fuel:9999,line:8,column:26,operation:'call',function:null,depth:0,locals:[]},
  {status:'breakpoint',enabled:true,line:3,column:17},
  {status:'paused',step:6,fuel:9994,line:3,column:17,operation:'div',function:'inner',depth:2,locals:[{name:'x',type:'Int',value:2}]},
  {status:'stack',step:6,fuel:9994,frames:[
    {line:3,column:17,operation:'div',function:'inner',depth:2},
    {line:6,column:28,operation:'call',function:'outer',depth:1},
    {line:8,column:26,operation:'call',function:null,depth:0},
  ]},
  {status:'frame',step:6,fuel:9994,line:6,column:28,operation:'call',function:'outer',depth:1,locals:[{name:'y',type:'Int',value:2}]},
  {status:'paused',step:9,fuel:9991,line:6,column:37,operation:'const',function:'outer',depth:1,locals:[{name:'y',type:'Int',value:2}]},
  {status:'paused',step:10,fuel:9990,line:8,column:35,operation:'const',function:null,depth:0,locals:[]},
  {status:'done',step:11,fuel:9989,value:15},
  {status:'closed'},
].map(r => JSON.stringify(r)).join('\n') + '\n';
for (const mode of ['--live','--live-data']) {
  const stack = replay(old, mode);
  assert.equal(stack, baseline);
  const actual = replay(steps, mode);
  assert.equal(actual, expected);
  console.log(mode, 'matched all 8 frozen frame and 10 step replies');
  process.stdout.write(actual);
}
