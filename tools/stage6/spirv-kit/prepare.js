'use strict';
// Embed only this reviewed source's exact, validated SPIR-V. No runtime shader path.
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {writeFileSync}=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const loop=process.argv[3]==='--loop';
assert.equal(process.argv.length,loop?4:3,'Usage: node prepare.js /path/to/direct-compiler [--loop]');
const args=[join(__dirname,loop?'loop.runelle':'../ptx-kit/score.runelle'),'--target','spirv'];
const bytes=execFileSync(process.argv[2],args);
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  loop?'4c52d1dfdb304677ee6ba42388ba38a4b88eeb6fb17b4a763450e380522dce7b':
  '204795b3f5b6c5d394c7e8f185836c0009fc9e9c3fbf4fec33ddb15d1ff669fa');
execFileSync('spirv-val',['--target-env','vulkan1.0','-'],{input:bytes});
const words=Array.from({length:bytes.length/4},(_,i)=>'0x'+bytes.readUInt32LE(4*i).toString(16));
writeFileSync('score.h',(loop?'#define LOOP_CASE 1\n':'')+'static const uint32_t code[] = {\n'+words.join(',\n')+'\n};\n');
