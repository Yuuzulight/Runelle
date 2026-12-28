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
  assert.equal(out.stdout,error ? '' : expected + '\n');
  assert.equal(out.stderr,error ? error + '\n' : '');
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
  invoke(['check-modules','examples/modules/main.runelle',file],'','InvalidUtf8');
  invoke(['replay','contract.runelle',file],'','InvalidUtf8');
  fs.writeFileSync(file,'module scoring strings\nexport fn score(x:Int,b:Bool)->Int{return x}\nfn bad()->String{return "\\q"}');
  invoke(['check-modules','examples/modules/main.runelle',file],'','StringEscape scoring line 3');
  const exact = ' \u00a0\u2003\u{1f642}\u3000 ';
  fs.writeFileSync(file,'program strings return "'+exact+'\\n"');
  invoke(['run',file],exact+'\n');
  invoke(['run','examples/strings/report.runelle'],'count=42/64 ok=true \u2713');
  invoke(['run','examples/strings/label.runelle'],'item #7');
  console.log('CLI byte input checks passed');
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
