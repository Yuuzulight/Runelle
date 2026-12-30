'use strict';
const source=require('node:fs').readFileSync(require('node:path').join(__dirname,
  'variable-input.runelle'),'utf8').replaceAll('\r\n','\n');
if (require('node:crypto').createHash('sha256').update(source).digest('hex')!==
    '56d7c0de69100843bc60d2d205a1717629c2314e92e87ab2beb8ebed0a7b1e44')
  throw Error('Unexpected variable fixture');
const base=source.slice(0,source.indexOf('fn collect'));
const build='repeat(byte(input(),3),Parcels(),step)';
const all=base+`fn ok(r:Parcel,i:Int)->Bool{return if r.active{lt(0,div(42,r.weight))}else{false}}
return ${build}.all(ok)`;
const alias=source.slice(0,source.lastIndexOf('return'))+`
fn both(x:Parcels,y:Parcels)->Int{return add(x.fold(0,collect),y.size())}
fn copies(xs:Parcels)->Int{return both(xs,xs)}
return copies(${build})`;
// Even a false first predicate cannot suppress a fault while building later rows.
const eof=all.replace('parcel(add(4,mul(i,8)))',
  'if eq(i,1){parcel(length(input()))}else{parcel(add(4,mul(i,8)))}');
const overflow=source.replace('.fold(0,collect)', '.push(Parcel(true,1)).fold(0,collect)');
const rename=source.replaceAll('Parcel','Entry').replaceAll('weight','amount');
const flipped=rename.replace('active:Bool,amount:Int','amount:Int,active:Bool')
  .replace('eq(byte(input(),k),1),signed(add(k,4))','signed(k),eq(byte(input(),add(k,4)),1)');
const flags=all.replaceAll('Parcel','Signal').replaceAll('weight:Int','ready:Bool')
  .replace('signed(add(k,4))','eq(byte(input(),add(k,4)),1)').replace('lt(0,div(42,r.weight))','r.ready');
const spans=source.replaceAll('Parcel','Range').replaceAll('active:Bool','start:Int')
  .replace('eq(byte(input(),k),1)','signed(k)').replace('r.active','eq(r.start,i)');
const prefixes=xs=>Array.from({length:9},(_,i)=>xs.slice(0,2*i));
const fields=prefixes([true,1,true,2,false,3,true,-4,true,5,false,6,true,7,true,8]);
fields.push([false,1,true,0],[true,0,false,1],[true,2147483647,true,0],
  [true,-2147483648,true,-2],[true,1,true,1,true,1,true,1,true,1,true,1,true,1,true,0],[]);
module.exports=[
  {programs:[source,all,alias,eof,overflow],fields},
  {programs:[rename],fields},
  {programs:[flipped],fields:fields.map(xs=>xs.map((_,i)=>xs[i^1]))},
  {programs:[flags],fields:prefixes(Array(16).fill(true).fill(false,15))},
  {programs:[spans],fields:prefixes([0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8])}
];
