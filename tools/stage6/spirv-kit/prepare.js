'use strict';
// Embed only this reviewed source's exact, validated SPIR-V. No runtime shader path.
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {writeFileSync}=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const mode=process.argv[3];
assert(process.argv.length===3 || (process.argv.length===4 && ['--loop','--f32','--f64','--early','--mixed','--filter','--gather','--tensor','--matrix','--window','--rect'].includes(mode)),
  'Usage: node prepare.js /path/to/direct-compiler [--loop|--f32|--f64|--early|--mixed|--filter|--gather|--tensor|--matrix|--window|--rect]');
const name=mode?mode.slice(2):'score';
const source=join(__dirname,(['score','mixed','filter','gather','tensor','matrix','window','rect'].includes(name)?'../ptx-kit/':'')+name+'.runelle');
const bytes=execFileSync(process.argv[2],[source,'--target','spirv']);
assert.equal(createHash('sha256').update(bytes).digest('hex'),{
  rect:'2b7ada505b205be2cd675a3f80f73858263877ff3fbd8c7cfd18965fc634d10e',
  window:'f1d7077dd3dd2f4cf285910e2bc7458050b5ea6844689b9fcc6711e412dd20b6',
  matrix:'b5554a5a570405f33707398728be23af49c1b812539baa566e1df0f1b20db88d',
  tensor:'2d37b0412c9ffcb117ca5a7400ecb4e962d11192af9b2277a6cdbd9ac6bfbb4e',
  gather:'505ba71fe045bf50b02f9a0e7a4b20d0b533b0a568133e91c34df4972fefdd51',
  filter:'3728448579c73bdc5af69696a3d20228037ffc48ff34b3d2a7b7c5ba39fc41b9',
  mixed:'d6767980cb2dd1c63490299e16bf0cfa085fb411b543db7ea1de6ff9fd500c88',
  early:'cf6732272cdc0a5aa77fb0acda3db59eb653c6776c056404858fd6a2048db39f',
  f32:'e4a4a203590680a669d051ebd1fa783149ec0b741dc5f11739b29803ba0fa1ba',
  f64:'ca60bb5f53eb25fecb15eae73db01b85682058428659c8c6af378afde32607c8',
  loop:'4c52d1dfdb304677ee6ba42388ba38a4b88eeb6fb17b4a763450e380522dce7b',
  score:'204795b3f5b6c5d394c7e8f185836c0009fc9e9c3fbf4fec33ddb15d1ff669fa'
}[name]);
execFileSync('spirv-val',['--target-env','vulkan1.0','-'],{input:bytes});
let header=name==='loop'?'#define LOOP_CASE 1\n':'';
if (name==='early') header='#define EARLY_CASE 1\n';
const wide=name==='matrix'||name==='window'||name==='rect';
if (wide||['mixed','filter','gather','tensor'].includes(name)) {
  const {input,expected}=require('../ptx-kit/'+name)(process.argv[2]);
  assert(input.length>0 && input.length===expected.length);
  assert(input.every(row=>row.length===(wide?14:4)));
  assert(expected.every(row=>row.length===2));
  const table=(id,m)=>'static const uint64_t '+id+'[]['+m[0].length+']={\n'+
    m.map(row=>'{'+row.join(',')+'}').join(',\n')+'\n};\n';
  header=(name==='mixed'?'#define FLOAT_BITS 64\n':'#define TABLE_CASE 1\n')+table('input',input)+table('expected',expected);
  if (wide) header='#define '+name.toUpperCase()+'_CASE 1\n'+header;
}
if (name==='f32'||name==='f64') {
  const wasm=execFileSync(process.argv[2],[source,'--target','wasm32']);
  const {affine}=new WebAssembly.Instance(new WebAssembly.Module(wasm)).exports;
  const single=name==='f32', round=single?Math.fround:Number, eps=2**(single?-23:-52);
  const rows=[[1+eps,1.5,-1.5-eps,0],[-2,0.25,1,2],[0,1,-3,7],[2**-60,2**-20,0,0]];
  for (let i=-32;i<=32;i++) rows.push([i/8,1.25,-7/16,3/32]);
  const word=v=>{
    const b=Buffer.alloc(8);
    if (single) b.writeFloatLE(v); else b.writeDoubleLE(v);
    return 'UINT64_C(0x'+b.readBigUInt64LE().toString(16)+')';
  };
  const answers=rows.map(([x,k,b,c])=>{
    const y=round(round(round(x*k)+b)-c);
    assert.equal(word(affine(x,k,b,c)),word(y));
    return [y,0];
  });
  const matrix=(id,data)=>'static const uint64_t '+id+'[]['+data[0].length+']={\n'+
    data.map(row=>'{'+row.map(word).join(',')+'}').join(',\n')+'\n};\n';
  header='#define FLOAT_BITS '+name.slice(1)+'\n'+matrix('input',rows)+matrix('expected',answers);
}
const words=Array.from({length:bytes.length/4},(_,i)=>'0x'+bytes.readUInt32LE(4*i).toString(16));
writeFileSync('score.h',header+'static const uint32_t code[] = {\n'+words.join(',\n')+'\n};\n');
