'use strict';
const {pack}=require('./form-module-cases');
// Synthetic two-rate meter. The byte stream supplies the two rates
// and the number of intervals. The second rate may be zero.
const source=`program input Bytes strings
import tariff.period
collection Rates(Int,16)
struct Meter(total:Int,rates:Rates)
fn update(m:Meter,band:Int)->Meter {
  return Meter(add(m.total,m.rates.at(band)),m.rates)
}
fn tick(m:Meter,i:Int)->Meter { return update(m,period(i)) }
fn display(total:Int)->String { return "charge=\${total}" }
fn price(i:Int)->Int {
  return if lt(i,length(input())){byte(input(),i)}else{0}
}
return display(repeat(length(input()),Meter(0,Rates().push(price(0)).push(price(1))),tick).total)`;
const meter=pack(source,'module tariff export fn period(i:Int)->Int{return sub(i,mul(div(i,2),2))}');
module.exports={meter,source};

const alias=meter.replace('m:Meter,band:Int','m:Meter,band:Int,old:Meter')
  .replace('update(m,period(i))','update(m,period(i),m)').replace(')),m.rates)', ')),old.rates)');
const broken=meter.replace('period(i)) }','div(1,0)) }').replace('m.rates.at(band)','m.rates.at(-1)');
const replace=meter.replace(')),m.rates)', ')),Rates().push(m.total).push(7))');
const overflow=meter.replace('add(m.total,m.rates.at(band))','add(2147483647,m.rates.at(band))');
const bounds=meter.replace('period(i)) }','if lt(i,1){period(i)}else{2}) }');
const shared=meter.replace('fn display','fn unused(m:Meter)->Meter{return update(m,0)} fn display');
const computed=meter.replace('update(m,period(i))','update(Meter(m.total,m.rates),period(i))');
const ordinary=meter.replace('fn tick','fn relay(a:Int,m:Meter,b:Int)->Meter{return update(m,add(a,b))} fn tick')
  .replace('update(m,period(i))','relay(0,m,period(i))');
const collection=meter.replace('fn tick','fn wrap(r:Rates,x:Int)->Meter{return Meter(x,r)} '+
  'fn init(r:Rates)->Meter{return wrap(r,0)} fn tick').replace('Meter(0,Rates()', 'init(Rates()');
module.exports.cases={meter,alias,replace,broken,overflow,bounds,ordinary,collection,shared,computed};
