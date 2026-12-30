'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { formatFiles } = require('./index');

const windows = process.platform === 'win32';
const source = 'system\r\nart glow(x:Int)->Int\r\ngeis lt(x,10)\r\n{return add(x,1)}\r\nreturn invoke glow(2)';
const pretty = 'system\r\nart glow(x: Int) -> Int\r\n  geis lt(x, 10)\r\n{ return add(x, 1) }\r\nreturn invoke glow(2)';
const cli = path.resolve(__dirname,'../../cli.js');

function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'spell write ')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:3}));
  const file = path.join(dir,'a spell.runelle');
  fs.writeFileSync(file,source);
  const other = path.join(dir,'other.runelle');
  fs.writeFileSync(other,'program return 123');
  function invoke(args,status=0) {
    const p = spawnSync(process.execPath,[cli,'format',...args],{cwd:dir,encoding:'utf8',timeout:10000});
    if (p.error) throw p.error;
    assert.equal(p.status,status,p.stderr+p.stdout);
    if (status) assert.equal(p.stdout,'');
    else assert.equal(p.stderr,'');
    return status ? p.stderr : p.stdout;
  }
  return {dir,file,other,invoke};
}

test('CLI preview, check, write and recheck preserve bytes, mode and unrelated files',t=>{
  const {dir,file,other,invoke} = fixture(t);
  const name = path.basename(file);
  if (!windows) fs.chmodSync(file,0o751);
  const before = fs.statSync(file);
  assert.equal(invoke([name]),pretty);
  assert.equal(invoke(['--check',name],1),'NeedsFormatting\n');
  assert.deepEqual(fs.readFileSync(file),Buffer.from(source));
  assert.equal(invoke(['--write',name]),'');
  const after = fs.statSync(file);
  for (const key of ['mode','uid','gid']) assert.equal(after[key],before[key]);
  assert.deepEqual(fs.readFileSync(file),Buffer.from(pretty));
  assert.equal(invoke(['--check',name]),'');
  assert.equal(invoke(['--write',name]),'');
  assert.equal(fs.statSync(file).ino,after.ino);
  assert.equal(fs.readFileSync(other,'utf8'),'program return 123');
  assert.equal(fs.readdirSync(dir).length,2);
});

test('CLI rejects redirected paths, aliases and read-only targets before staging',t=>{
  const {dir,file,invoke} = fixture(t);
  const child = path.join(dir,'child');
  fs.mkdirSync(child);
  const alias = path.join(dir,'alias');
  fs.symlinkSync(child,alias,windows?'junction':'dir');
  const nested = path.join(child,'nested.runelle');
  fs.writeFileSync(nested,source);
  const paths = [path.join(alias,'nested.runelle'),'child/../a spell.runelle',child];
  if (windows) paths.push(file+':alternate',file+'.',file+' ');
  else {
    const link = path.join(dir,'link.runelle');
    fs.symlinkSync(file,link);
    paths.push(link);
  }
  for (const target of paths) assert.equal(invoke(['--write',target],1),'File\n');
  fs.chmodSync(file,0o444);
  try { assert.equal(invoke(['--write',file],1),'File\n'); }
  finally { fs.chmodSync(file,0o600); }
  assert.equal(fs.readFileSync(file,'utf8'),source);
  assert.equal(fs.readFileSync(nested,'utf8'),source);
  assert.deepEqual(fs.readdirSync(child),['nested.runelle']);
});

// Interleave a second writer after staging without timing assumptions or
// adding a test hook to either CLI.
function duringWrite(t,edit) {
  const write = fs.writeFileSync;
  const mock = t.mock.method(fs,'writeFileSync',(fd,...args)=>{
    assert.equal(typeof fd,'number');
    write(fd,...args);
    edit(write);
  },{times:1});
  return ()=>assert.equal(mock.mock.callCount(),1);
}

for (const change of ['same-size edit','identical replacement','mode','invalid bytes','deletion','link']) {
  test('reject a concurrent '+change+' and leave the editor result intact',t=>{
    const {dir,file,other} = fixture(t);
    let result;
    const called = duringWrite(t,write=>{
      if (change === 'same-size edit') write(file,source.replace('glow(2)','glow(4)'));
      if (change === 'invalid bytes') write(file,Buffer.from([255,0,128]));
      if (change === 'mode') fs.chmodSync(file,0o444);
      if (change === 'identical replacement') {
        const replacement = path.join(dir,'replacement');
        write(replacement,source);
        fs.renameSync(replacement,file);
      }
      if (change === 'link') fs.linkSync(file,path.join(dir,'hard link'));
      if (change === 'deletion') fs.unlinkSync(file);
      if (fs.existsSync(file)) result = [fs.statSync(file),fs.readFileSync(file)];
    });
    assert.throws(()=>formatFiles(['--write',file]),/SourceChanged/);
    called();
    if (!result) assert(!fs.existsSync(file));
    else {
      assert.deepEqual(fs.readFileSync(file),result[1]);
      const current = fs.statSync(file);
      assert.equal(current.ino,result[0].ino);
      assert.equal(current.mode,result[0].mode);
      if (change === 'mode') fs.chmodSync(file,0o600);
    }
    assert.equal(fs.readFileSync(other,'utf8'),'program return 123');
    assert(!fs.readdirSync(dir).some(name=>name.endsWith('.tmp')));
  });
}

test('a concurrent dependency edit cancels entry replacement',t=>{
  const {dir,file,other} = fixture(t);
  const entry = 'system access words.cast return   invoke cast(3)';
  fs.writeFileSync(file,entry);
  fs.writeFileSync(other,'domain words export art cast(x:Int)->Int{return x}');
  const called = duringWrite(t,write=>write(other,'invalid dependency'));
  assert.throws(()=>formatFiles(['--write',file,other]),/SourceChanged/);
  called();
  assert.equal(fs.readFileSync(file,'utf8'),entry);
  assert.equal(fs.readFileSync(other,'utf8'),'invalid dependency');
  assert.equal(fs.readdirSync(dir).length,2);
});

test('a failed rename removes only the formatter staging file',t=>{
  const {dir,file} = fixture(t);
  t.mock.method(fs,'renameSync',()=>{ throw Error('RenameFailed'); });
  assert.throws(()=>formatFiles(['--write',file]),/RenameFailed/);
  assert.deepEqual(fs.readFileSync(file),Buffer.from(source));
  assert.equal(fs.readdirSync(dir).length,2);
});

test('cleanup leaves a substituted staging path untouched',t=>{
  const {dir,file,other} = fixture(t);
  const rename = fs.renameSync;
  let substituted;
  t.mock.method(fs,'renameSync',temp=>{
    substituted = temp;
    rename(other,temp);
    throw Error('RenameFailed');
  });
  assert.throws(()=>formatFiles(['--write',file]),/RenameFailed/);
  assert.deepEqual(fs.readFileSync(file),Buffer.from(source));
  assert.equal(fs.readFileSync(substituted,'utf8'),'program return 123');
  assert.equal(fs.readdirSync(dir).length,2);
});

if (!windows) {
  test('refuse special bits and fail closed when mode restoration is unavailable',t=>{
    const {dir,file} = fixture(t);
    fs.chmodSync(file,0o4755);
    assert.throws(()=>formatFiles(['--write',file]),/File/);
    fs.chmodSync(file,0o755);
    const open = fs.openSync;
    t.mock.method(fs,'openSync',(name,flags,mode)=>open(name,flags,flags==='wx'?0o600:mode));
    t.mock.method(fs,'fchmodSync',()=>{ throw Error('Unavailable'); });
    assert.throws(()=>formatFiles(['--write',file]),/UnsupportedMetadata/);
    assert.equal(fs.statSync(file).mode & 0o777,0o755);
    assert.deepEqual(fs.readFileSync(file),Buffer.from(source));
    assert.equal(fs.readdirSync(dir).length,2);
  });
}
