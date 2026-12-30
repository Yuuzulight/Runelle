'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {trusted,hash}=require('./corpus');
assert.equal(process.platform+'-'+process.arch,'darwin-x64');
const bin='/Applications/Xcode_16.4.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/';
const sdk='/Applications/Xcode_16.4.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk';
const source=trusted('pair.c','3303d889bc39514ac8c84f42daaf6018634b01bbbb0c29d5a579d38c0652899b');
const caller=trusted('review-intel.s','5c13f8abbc9361d395b60dcf1c57429fac65170bbad74e46002f3b6db0102a92');
const cwd=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'parts-mac-'));
const read=f=>fs.readFileSync(path.join(cwd,f));
function tool(file,args,input) {
  return execFileSync(file,args,{cwd,input,timeout:15000,env:{
    PATH:'/usr/bin:/bin',LC_ALL:'C',TMPDIR:cwd,DEVELOPER_DIR:'/Applications/Xcode_16.4.app/Contents/Developer'
  }}).toString();
}
function compile(f,text,c=false) {
  tool(bin+'clang',['-target','x86_64-apple-macos15','-isysroot',sdk,'-c','-o',f,
    ...(c?['-std=c11','-ffreestanding','-Wall','-Werror','-O2','-x','c']:['-x','assembler']),'-'],text);
}
function link(leaf) {
  tool(bin+'ld',['-arch','x86_64','-platform_version','macos','15.0','15.5','-syslibroot',sdk,
    '-no_uuid','-fixup_chains','-adhoc_codesign','-o','leaf','caller.o',leaf,'-lSystem']);
  tool('/usr/bin/codesign',['--verify','--strict','leaf']);
  return read('leaf');
}
try {
  for(const f of ['clang','ld']) console.log(f,hash(fs.readFileSync(bin+f)));
  compile('caller.o',caller);
  compile('leaf.o',source,true);
  link('leaf.o');
  for(const f of ['leaf.o','caller.o','leaf']) {
    console.log(f,hash(read(f)));
    console.log(tool('/usr/bin/otool',['-tvVr',f]));
    console.log(tool('/usr/bin/nm',['-m',f]));
    console.log(tool('/usr/bin/otool',['-t',f]));
  }
  console.log(tool('/usr/bin/otool',['-l','leaf']));
  console.log(tool('/usr/bin/xcrun',['dyld_info','-fixups','-imports','leaf']));
} finally {fs.rmSync(cwd,{recursive:true,force:true});}
