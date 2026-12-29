'use strict';
const {pack}=require('./form-module-cases');
const {cases}=require('./form-forward-cases');
// Synthetic threshold count. The threshold set stays live across a scan.
const scan=pack(`program input Bytes strings
import limits.above
collection Thresholds(Int,16)
struct Scan(hits:Int,limits:Thresholds)
fn observe(s:Scan,i:Int)->Scan {
  return Scan(if above(byte(input(),i),s.limits.at(0)){add(s.hits,1)}else{s.hits},s.limits)
}
fn render(n:Int)->String { return "hits=\${n}" }
return render(repeat(length(input()),Scan(0,Thresholds().push(127)),observe).hits)`,
'module limits export fn above(x:Int,y:Int)->Bool{return lt(y,x)}');
const aliases=cases.alias.replace('add(m.total,m.rates.at(band))',
  'add(m.total,if lt(old.total,7){old.rates.at(band)}else{m.rates.at(band)})')
  .replace('period(i),m','if lt(m.total,0){div(1,0)}else{period(i)},m');
const escape=aliases.replace('fn update','fn extract(x:Meter)->Int{return x.total} fn update')
  .replace('lt(old.total,7)','lt(extract(old),7)');
const wrong=cases.meter.replace('m:Meter,band:Int','m:Meter,band:Int,other:Meter')
  .replace('update(m,period(i))','update(m,period(i),Meter(0,Rates().push(2).push(3)))')
  .replace(')),m.rates)',')),other.rates)');
const seed=scan.replace('fn render','fn both(a:Scan,b:Scan)->Int{return add(mul(a.hits,100),b.hits)} '+
  'fn fork(a:Scan)->Int{return both(a,repeat(length(input()),a,observe))} fn render')
  .replace('repeat(length(input()),Scan(0,Thresholds().push(127)),observe).hits','fork(Scan(7,Thresholds().push(127)))');
module.exports={scan,aliases,escape,wrong,seed};
