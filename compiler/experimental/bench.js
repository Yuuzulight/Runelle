'use strict';

// Trusted checkout only. No input files, source arguments or compiler flags.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { validate, validateLinked } = require('./validate');
const root = join(__dirname,'../..');
assert.equal(process.cwd(),root);
assert.equal(process.platform,'linux');
assert.equal(process.arch,'x64');
const base = join(root,'../Runelle-register');
const sha = '2746925d025e6870288160794afd4663f08f96ee';
const source = 'program fn step(x:Int,i:Int)->Int{return add(x,i)} return repeat(3000,17,step)';
const want = 4498517;
const hosts = { base, candidate:root };
const host = `
#define _POSIX_C_SOURCE 200809L
#include <stdint.h>
#include <stdio.h>
#include <time.h>
extern int64_t execute(void);
static int64_t now(void) {
  struct timespec ts;
  if (clock_gettime(CLOCK_MONOTONIC,&ts)) return -1;
  return ts.tv_sec*1000000000LL+ts.tv_nsec;
}
int main(int argc, char **argv) {
  if (argc==1) { puts("ready"); return 0; }
  int n = argc==2 ? 1 : 10000;
  int64_t start=now(), sum=0;
  for (int i=0;i<n;i++) {
    int64_t result=execute();
    if (result!=4498517) return 2;
    sum+=result;
  }
  int64_t end=now();
  if (start<0 || end<=start) return 3;
  printf("%lld %lld\\n",(long long)sum,(long long)(end-start));
  return 0;
}`;
// Optional separate control. Give both source languages the same
// algebraic shortcut by hand, keeping inputs, checked fallback and ABI.
const control = process.argv[2] === '--control';
const c = `
#include <stdint.h>
int64_t execute(void) {
  int fuel=10000, count=3000;
  int32_t x=17;
  fuel-=3; // repeat, count, seed
  if ((unsigned)count>10000) return 2147483650LL;
  ${control ? `if (fuel >= 3*count) {
    int32_t sum;
    if (!__builtin_add_overflow(x,count*(count-1)/2,&sum)) {
      fuel-=3*count;
      return sum;
    }
  }` : ''}
  for (int32_t i=0;i<count;i++) {
    if ((fuel-=3)<0) return 2147483650LL; // add and two params
    if (__builtin_add_overflow(x,i,&x)) return 2147483648LL;
  }
  return x;
}`;
const rust = `
#![no_std]
#[no_mangle]
pub extern "C" fn execute() -> i64 {
    let mut fuel=10000i32;
    let count=3000i32;
    let mut x=17i32;
    fuel-=3;
    if count as u32 > 10000 { return 2147483650; }
    ${control ? `if fuel >= 3*count {
        if let Some(sum) = x.checked_add(count*(count-1)/2) {
            fuel-=3*count;
            debug_assert!(fuel >= 0);
            return sum as i64;
        }
    }` : ''}
    for i in 0..count {
        fuel-=3;
        if fuel<0 { return 2147483650; }
        x=match x.checked_add(i) { Some(v)=>v, None=>return 2147483648 };
    }
    x as i64
}`;

const cwd = fs.mkdtempSync('/tmp/runelle-bench-');
function tool(file,args,input) {
  return execFileSync(file,args,{ cwd,input,timeout:5000,maxBuffer:262144,
    env:{ PATH:process.env.PATH,LC_ALL:'C' } });
}
function timed(fn) {
  const start=process.hrtime.bigint();
  const result=fn();
  return [Number(process.hrtime.bigint()-start)/1e6,result];
}
function reference(dir) {
  const { lower,verify } = require(join(dir,'compiler/scalar'));
  const { assembly } = require(join(dir,'compiler/experimental/reference'));
  assert.equal(require(join(dir,'runelle/pure')).run(source),want);
  const ir=lower(source);
  verify(ir);
  tool('as',['--64','-o','ref.o'],assembly(ir));
  assert.match(tool('readelf',['-r','ref.o']).toString(),/There are no relocations/);
  tool('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
  return fs.readFileSync(join(cwd,'ref.bin'));
}
function compile(name) {
  if (name==='C') return tool('cc',['-O3','-std=c11','-c','step.c','-o','main.o']);
  if (name==='Rust') return tool('rustc',['--crate-type=lib','--emit=obj','-O',
    '-C','overflow-checks=yes','-C','panic=abort','step.rs','-o','main.o']);
  const path=join(hosts[name],'compiler/experimental/linux-x64');
  return tool(process.execPath,['-e',`
    const {object,type}=require(process.argv[1]).compile(${JSON.stringify(source)},'linux-x64');
    if(type!=='Int') throw Error('type');
    require('node:fs').writeFileSync('main.o',object,{flag:'wx'});
  `,path]);
}
try {
  assert.equal(tool('git',['-C',base,'rev-parse','HEAD']).toString().trim(),sha);
  assert.equal(tool('git',['-C',base,'status','--porcelain']).length,0);
  fs.writeFileSync(join(cwd,'step.c'),c);
  fs.writeFileSync(join(cwd,'step.rs'),rust);
  tool('cc',['-O2','-std=c11','-c','-x','c','-','-o','host.o'],host);
  const refs={base:reference(base),candidate:reference(root)};
  const rows=[];
  const rounds = control || process.argv[2] === '--triage' ? 6 : 12;
  for (let round=0;round<rounds;round++) {
    const order=['base','candidate','C','Rust'];
    order.push(...order.splice(0,Math.floor(round/2)));
    if (round%2) order.reverse();
    for (const name of order) {
      const [build]=timed(()=>compile(name));
      if (refs[name]) validate(fs.readFileSync(join(cwd,'main.o')),refs[name]);
      const [link]=timed(()=>tool('cc',['host.o','main.o','-Wl,-z,noexecstack,--fatal-warnings','-o','main']));
      if (refs[name]) validateLinked(cwd,tool,refs[name]);
      if (!round) console.error(name,tool('objdump',['-d','--disassemble=execute','main']).toString());
      const [startup,out]=timed(()=>tool('./main',[]));
      assert.equal(out.toString(),'ready\n');
      function run(args,n) {
        const [sum,ns]=tool('./main',args).toString().trim().split(' ').map(Number);
        assert.equal(sum,want*n);
        assert(ns>0);
        return ns/n;
      }
      run(['check'],1);
      const perCall=run(['batch','fixed'],10000);
      rows.push({round,name,build,link,startup,perCall});
      fs.unlinkSync(join(cwd,'main.o'));
      fs.unlinkSync(join(cwd,'main'));
    }
  }
  const median=values=>{
    const sorted=values.slice().sort((a,b)=>a-b);
    return (sorted[rounds/2-1]+sorted[rounds/2])/2;
  };
  const stats={};
  for (const name of ['base','candidate','C','Rust']) {
    stats[name]={};
    for (const field of ['build','link','startup','perCall']) {
      const values=rows.filter(r=>r.name===name).map(r=>r[field]);
      const m=median(values);
      stats[name][field]={median:m,mad:median(values.map(x=>Math.abs(x-m)))};
    }
  }
  console.log(JSON.stringify({control,rows,stats},null,2));
} finally {
  fs.rmSync(cwd,{recursive:true,force:true});
}
