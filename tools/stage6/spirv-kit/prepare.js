'use strict';
// Embed only this reviewed source's exact, validated SPIR-V. No runtime shader path.
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {writeFileSync}=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
assert.equal(process.argv.length,3,'Usage: node prepare.js /path/to/direct-compiler');
const args=[join(__dirname,'../ptx-kit/score.runelle'),'--target','spirv'];
const bytes=execFileSync(process.argv[2],args);
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  '204795b3f5b6c5d394c7e8f185836c0009fc9e9c3fbf4fec33ddb15d1ff669fa');
execFileSync('spirv-val',['--target-env','vulkan1.0','-'],{input:bytes});
const words=Array.from({length:bytes.length/4},(_,i)=>'0x'+bytes.readUInt32LE(4*i).toString(16));
writeFileSync('score.h','static const uint32_t code[] = {\n'+words.join(',\n')+'\n};\n');
