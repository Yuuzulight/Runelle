'use strict';
const reading=require('./form-pair-input-cases');
const span=require('./form-span-input-cases');
const parcel=require('node:fs').readFileSync(require('node:path').join(__dirname,
  'parcel-input.runelle'),'utf8').replaceAll('\r\n','\n');
if (require('node:crypto').createHash('sha256').update(parcel).digest('hex')!==
    'a24eeaa4071f10b1bc85cac6f9bae54c1390a36558d55bec6e6eb14d3e0882d4')
  throw Error('Unexpected parcel fixture');
const ticket=parcel.replaceAll('Parcel','Ticket');
const reverse=parcel.replace('active:Bool,weight:Int','weight:Int,active:Bool')
  .replace('eq(byte(input(),k),1),signed(add(k,4))','signed(k),eq(byte(input(),add(k,4)),1)');
const flags=parcel.replaceAll('Parcel','Signal').replace('weight:Int','ready:Bool')
  .replace('signed(add(k,4))','eq(byte(input(),add(k,4)),1)')
  .replace('add(r.weight,i)','if r.ready{add(i,1)}else{0}');
const swapped=reading.fields.map(xs=>xs.map((_,i)=>xs[i^1]));
module.exports=[
  {programs:[parcel,parcel.replace('add(r.weight,i)','div(42,r.weight)')],fields:swapped},
  {programs:[ticket],fields:swapped},
  {programs:[reverse],fields:reading.fields},
  {programs:[flags],fields:[[],[true,true],[false,true],[true,false],[false,false],
    [true,true,true,true],[true,false,true,true],[false,true,true,false],[]]},
  reading,span
];
