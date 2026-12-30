'use strict';
// Closed source templates and source-level costs only. No compiler imports.
const assert = require('node:assert/strict');
const {seeds} = require('../generate');
const overflow = 2147483648n, division = overflow+1n;
const unsupported = 'Unsupported local match profile';

function matches(extended) {
  const rows = [];
  for (const seed of seeds.slice(0,extended ? seeds.length : 1)) {
    const price = 10+seed%997, fee = 2+seed%7, count = 3+(seed>>>8)%5;
    function add(name,source,visits,result,type='Int',reason=null) {
      assert(visits>0 && visits<=10000);
      rows.push({id:seed.toString(16)+'/'+name,source,visits,result:BigInt(result),type,unsupported:reason});
    }

    // Declaration, leaf and arm orders differ. Nested guards stop at
    // the chosen leaf. Both payload reads in Fee cost one, with no
    // second evaluation of add. Empty has no payload.
    for (const [name,key,guards,payload,arm,value] of [
      ['credit',-price,1,3,3,-price],
      ['empty',0,2,0,1,-1],
      ['fee',fee,3,3,3,4*fee],
      ['waived',price,3,3,3,fee],
      ['regular',price+1,3,3,3,0]
    ]) {
      add(name,`system
element Bill(Empty,Flag:Bool,Fee:Int,Credit:Int)
return match(if lt(${key},0) { Bill.Credit(sub(0,${key})) } else {
  if eq(${key},0) { Bill.Empty() } else {
    if lt(${key},${price}) { Bill.Fee(add(${key},${fee})) } else { Bill.Flag(eq(${key},${price})) }
  }
}) { Fee(x)->add(x,x), Credit(x)->sub(0,x), Flag(b)->if b { ${fee} } else { 0 }, Empty()->-1 }`,
        1+4*guards+1+payload+arm,value);
    }

    // Three distinct stopping points. Even an unused payload runs before
    // its arm. Neither the other leaf nor its competing fault may run.
    const meter = `program
enum Meter(Idle,Read:Int)
fn scale(x:Int)->Int { return mul(2147483647,x) }
return match(`;
    add('guard',meter+`if lt(div(${price},0),0) { Meter.Read(scale(${fee})) }
  else { Meter.Idle() }) { Read(x)->x, Idle()->0 }`,1+1+1+3,division);
    add('payload',meter+`if lt(0,${price}) { Meter.Read(scale(${fee})) }
  else { Meter.Idle() }) { Idle()->0, Read(x)->div(1,0) }`,1+1+3+1+5,overflow);
    add('arm',meter+`if lt(0,${price}) { Meter.Read(sub(${fee},${fee})) }
  else { Meter.Idle() }) { Idle()->scale(${fee}), Read(x)->div(${price},x) }`,
      1+1+3+1+3+3,division);

    // Nested matches retain the outer payload alongside the two helper
    // parameters. A taken Bool arm still reads the outer Int binding.
    add('accept',`system
element Offer(Absent,Price:Int)
element Verdict(Check:Bool,Reject)
art eligible(low:Int,amount:Int)->Bool {
  return match(if lt(0,amount) {Offer.Price(add(amount,0))} else {Offer.Absent()}) {
    Price(p)->match(if lt(low,p) {Verdict.Check(eq(p,amount))} else {Verdict.Reject()}) {
      Reject()->false, Check(ok)->if ok {lt(0,p)} else {false}
    }, Absent()->false
  }
}
return invoke eligible(${fee},${price})`,3+9+9+5,true,'Bool');

    // Index changes the tag partway through the fold. Each step spends
    // nine units before its arm, then either three or one.
    const pivot = 1+seed%(count-1);
    add('balance',`system
element Change(Spend:Int,Deposit:Int)
art apply(acc:Int,i:Int)->Int {
  return match(if lt(i,${pivot}) {Change.Deposit(add(acc,i))}
    else {Change.Spend(sub(acc,${fee}))}) { Spend(next)->next, Deposit(next)->add(next,1) }
}
return repeat(${count},${price},apply)`,3+12*pivot+10*(count-pivot),
      price+pivot*(pivot+1)/2-fee*(count-pivot));

    // At 9,999 the zero divisor has not been visited. At 10,000 the
    // arm reaches Division. The unused branch would overflow instead.
    const overhead = 1+1+3+1+3+3;
    add('final-divisor',`program
enum Claim(Closed,Open:Int)
fn keep(value:Int,i:Int)->Int { return value }
return match(if lt(0,${price}) {Claim.Open(repeat(${10000-overhead},${price},keep))}
  else {Claim.Closed()}) {Closed()->add(2147483647,1),Open(v)->div(v,0)}`,10000,division);

    // Exhaustive, well-typed interpreter programs outside this profile.
    const ticket = 'program enum Ticket(Free,Paid:Int) ';
    const arms = '{ Free()->0, Paid(p)->p }';
    add('direct',ticket+`return match(Ticket.Paid(${price}))`+arms,
      4,price,'Int',unsupported);
    add('same-tag',ticket+`return match(if lt(0,${price}) {Ticket.Paid(${price})}
      else {Ticket.Paid(${fee})})`+arms,8,price,'Int',unsupported);
    add('argument',ticket+`fn paid(t:Ticket)->Int {return match(t)${arms}}
return paid(Ticket.Paid(${price}))`,6,price,'Int',unsupported);
  }
  assert.equal(new Set(rows.map(row=>row.source)).size,rows.length);
  return rows;
}
module.exports = {matches};
