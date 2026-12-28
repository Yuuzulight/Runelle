'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'runelle-input-'));
const file = path.join(dir,'input.bin');
function invoke(args,expected,error = '') {
  const out = spawnSync(process.execPath,['--permission','--allow-fs-read=.',
    '--allow-fs-read=' + file,'cli.js',...args],{encoding:'utf8',windowsHide:true});
  assert.equal(out.status,error ? 1 : 0,out.stderr);
  assert.equal(out.stdout.trim(),expected);
  assert.equal(out.stderr.trim(),error);
}
try {
  invoke(['check','scan.runelle'],'OK');
  invoke(['run','scan.runelle'],'','MissingInput');
  invoke(['run','sum.runelle',file],'','UnexpectedInput');
  for (const [bytes,value,error] of [[Buffer.alloc(0),'0'],[Buffer.from([0,255]),'-1'],
    [Buffer.alloc(256,48),'256'],[Buffer.alloc(257,48),'','InputLimit']]) {
    fs.writeFileSync(file,bytes);
    invoke(['run','scan.runelle',file],value,error);
  }
  fs.writeFileSync(file,Buffer.concat([Buffer.from('program strings return "'),Buffer.from([0xc3,0x28,34])]));
  invoke(['check',file],'','InvalidUtf8');
  invoke(['run','examples/strings/label.runelle'],'item #7');
  console.log('CLI byte input checks passed');
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
