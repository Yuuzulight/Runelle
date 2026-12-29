'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {run,parse,parseScalar}=require('../runelle/pure');
const lib=fs.readFileSync(path.join(__dirname,'csv.runelle'),'utf8');
const entry=fs.readFileSync(path.join(__dirname,'examples','csv.runelle'),'utf8');
const encode=s=>typeof s==='string'?Buffer.from(s,'utf8'):Uint8Array.from(s);
const validate=s=>run(entry,encode(s),[lib]);
const scalar=(name,args)=>run('program import csv.'+name+' return '+name+'('+args.join(',')+')',undefined,[lib]);
// Independent bounded grammar matcher, not a mirror of the state machine.
// This implements the explicitly documented ASCII lexical subset only.
const textdata='[\\x20-\\x21\\x23-\\x2b\\x2d-\\x7e]';
const field='(?:"(?:[\\x20-\\x21\\x23-\\x7e\\r\\n]|"")*"|'+textdata+'*)';
const row=field+'(?:,'+field+')*';
const oracle=new RegExp('^'+row+'(?:\\r\\n'+row+')*(?![\\s\\S])');
function compare(s){const bytes=encode(s);assert.equal(validate(bytes),oracle.test(Buffer.from(bytes).toString('latin1')),Buffer.from(bytes).toString('hex'));}
test('CSV ASCII lexical subset: record/field breaks, escapes, complete and incomplete sequences',()=>{
  const valid=['','a','a,b','a,',',,','\r\n','a,b\r\nc,d','a\r\n','a\r\n\r\n',
    '""','"a,b",c','"a""b",c','""""','"a\r\nb",c','"\r"','"\n"',' a , b ','a,b\r\nc'];
  const invalid=['a\nb','a\rb','a\r','"','"""','a"b','a,"b','""x','"a" ','"a"\n',
    ' "a"','a,\t','"a\tb"','a\0b','"a\0b"','你好','"你好"',String.fromCharCode(127)];
  for(const s of valid){assert.equal(validate(s),true,s);compare(s);}
  for(const s of invalid){assert.equal(validate(s),false,s);compare(s);}
  for(let b=0;b<256;b++)compare([b]);
});
test('CSV independent grammar agrees on exhaustive short punctuation alphabet',()=>{
  const alphabet=[10,13,32,34,44,65,31,127,128];
  for(const a of alphabet)for(const b of alphabet){
    compare([a,b]);
    for(const c of alphabet)compare([a,b,c]);
  }
});
test('CSV seeded rows and mutations agree with independent grammar',()=>{
  let seed=0x1538c24e;
  function rnd(){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;}
  const alphabet=['a','b',' ', '"',',','\r','\n','/','!','~'];
  function generatedField(){
    const s=Array.from({length:rnd()%7},()=>alphabet[rnd()%alphabet.length]).join('');
    return /[",\r\n]/.test(s)||rnd()%2===0?'"'+s.replace(/"/g,'""')+'"':s;
  }
  for(let i=0;i<256;i++){
    let s=Array.from({length:1+rnd()%3},()=>Array.from({length:1+rnd()%4},generatedField).join(',')).join('\r\n');
    if(rnd()%2===0)s+='\r\n';
    assert.equal(oracle.test(s),true);
    compare(s);
    const mutated=Buffer.from(s);
    if(mutated.length)mutated[rnd()%mutated.length]=rnd()%256;
    compare(mutated);
    compare(Array.from({length:rnd()%24},()=>rnd()%256));
  }
});
test('CSV state and break predicates fail closed for invalid inputs',()=>{
  assert.equal(scalar('csv_init',[]),0);
  for(const s of [-2147483648,-1,2,4,5,2147483647])assert.equal(scalar('csv_finish',[s]),false);
  for(const s of [0,1,3])assert.equal(scalar('csv_finish',[s]),true);
  for(const s of [-2147483648,-1,5,2147483647]){
    for(const b of [10,13,34,44,65])assert.equal(scalar('csv_step',[s,b]),-1);
    assert.equal(scalar('csv_field_break',[s,44]),false);
    assert.equal(scalar('csv_record_break',[s,10]),false);
  }
  for(let s=0;s<=4;s++){
    for(const b of [-2147483648,-1,128,255,256,2147483647])
      assert.equal(scalar('csv_step',[s,b]),-1);
    assert.equal(scalar('csv_field_break',[s,44]),[0,1,3].includes(s));
    assert.equal(scalar('csv_record_break',[s,10]),s===4);
    assert.equal(scalar('csv_field_break',[s,34]),false);
    assert.equal(scalar('csv_record_break',[s,13]),false);
  }
});
test('bounded maximum snapshots and unsupported compilation/module resolution',()=>{
  for(const s of ['a'.repeat(256),','.repeat(256),'\r\n'.repeat(128),
    '"'+','.repeat(254)+'"','"'+ '"'.repeat(254)+'"','"'+ '\r\n'.repeat(127)+'"',
    'a'.repeat(255)+'"', 'a'.repeat(255)+'\r'])
    compare(s);
  assert.throws(()=>validate('a'.repeat(257)),e=>e.detail?.code==='InputLimit');
  assert.throws(()=>parse(entry,[]),e=>e.detail?.code==='MissingModule');
  assert.throws(()=>parseScalar(entry),e=>e.detail?.code==='UnsupportedModules');
});
