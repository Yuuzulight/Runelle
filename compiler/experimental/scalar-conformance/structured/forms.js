'use strict';
// Independent source costs. Every projection and constructor costs one
// entry each, including when only a single scalar component escapes.
const assert = require('node:assert/strict');
const {seeds} = require('../generate');
const overflow = 2147483648n, division = overflow+1n;
const unsupported = 'Unsupported local form profile';

function forms(extended) {
  const rows = [];
  for (const seed of seeds.slice(0,extended ? seeds.length : 1)) {
    const amount = 10+seed%997, fee = 2+seed%5, n = 3+(seed>>>8)%5;
    function add(name,source,visits,result,type='Int',reason=null) {
      assert(visits>0 && visits<=10000);
      rows.push({id:seed.toString(16)+'/'+name,source,visits,result:BigInt(result),type,unsupported:reason});
    }

    // Project every position of the same receiver. The last field's
    // helper and both arguments run even for the first two projections.
    const quote = `system
form Quote(net:Int,approved:Bool,gross:Int)
art total(x:Int,y:Int)->Int { return add(x,y) }
return Quote(sub(${amount},${fee}),lt(${fee},${amount}),invoke total(${amount},${fee}))`;
    const cost = 2+3+3+6;
    add('net',quote+'.net',cost,amount-fee);
    add('approved',quote+'.approved',cost,true,'Bool');
    add('gross',quote+'.gross',cost,amount+fee);

    // Charge projection, conditional and predicate call before exactly
    // one constructor. The unchosen route would fail if evaluated.
    for (const outbound of [true,false]) {
      const trap = 'Route(div(1,0),false)';
      const debit = `Route(div(-${amount},${fee}),lt(0,${fee}))`;
      const refund = `Route(sub(${amount},${fee}),true)`;
      add(outbound?'debit':'refund',`system
form Route(cost:Int,open:Bool)
art active(x:Int)->Bool { return lt(0,x) }
return if invoke active(${outbound?amount:-amount}) {
  ${outbound?debit:trap}
} else {
  ${outbound?trap:refund}
}.cost`, 1+1+5+(outbound?7:5),outbound?-BigInt(amount)/BigInt(fee):amount-fee);
    }

    // The middle Bool is selected. Competing Int fields fail before or
    // after it. A helper takes five visits, multiplication takes three.
    const divide = `rounded(${amount})`, multiply = `mul(2147483647,${fee})`;
    const audit = `program
struct Audit(opening:Int,settled:Bool,closing:Int,checksum:Int)
fn rounded(x:Int)->Int { return div(x,0) }
return Audit`;
    const ready = `lt(0,${amount})`;
    add('early-discard',audit+`(${divide},${ready},${multiply},0).settled`,
      2+5,division,'Bool');
    add('late-division',audit+`(${amount},${ready},${divide},${multiply}).settled`,
      2+1+3+5,division,'Bool');
    add('late-overflow',audit+`(${amount},${ready},${multiply},${divide}).settled`,
      2+1+3+3,overflow,'Bool');

    // Each step projects a Reading into a scalar constructor argument.
    // Summary costs 2 + (add,acc,2,3,3) + 3 + 3, or 18 visits.
    add('readings',`system
form Reading(sample:Int,ok:Bool)
form Summary(total:Int,empty:Bool,check:Int)
art accumulate(acc:Int,i:Int)->Int {
  return Summary(add(acc,Reading(add(i,1),lt(i,${n})).sample),eq(i,0),sub(acc,i)).total
}
return repeat(${n},${amount},accumulate)`,3+18*n,amount+n*(n+1)/2);

    // The discarded fold must run and cannot replace the first accumulator.
    add('ledger',`program
struct Ledger(total:Int,checksum:Int,open:Bool)
fn deposit(x:Int,i:Int)->Int { return add(x,i) }
fn withdraw(x:Int,i:Int)->Int { return sub(x,i) }
return Ledger(repeat(${n},${amount},deposit),repeat(${fee},${fee},withdraw),true).total`,
      2+(3+3*n)+(3+3*fee)+1,amount+n*(n-1)/2);

    // Last discarded argument faults at visit 10,000. At 9,999 the
    // denominator is incomplete and the charge must fail first.
    const overhead = 2+1+(1+3+1)+5;
    add('last-visit',`system
form Ticket(price:Int,flag:Bool,audit:Int)
art keep(x:Int,i:Int)->Int { return x }
return Ticket(${amount},eq(repeat(${10000-overhead},0,keep),0),div(${amount},sub(${fee},${fee}))).price`,
      10000,division);

    // Legal interpreter programs. Their helper signatures or contracts
    // are outside the documented profile, regardless of optimization.
    add('aggregate-parameter',`program
struct Invoice(net:Int,paid:Bool)
fn balance(q:Invoice)->Int { return q.net }
return balance(Invoice(${amount},false))`,6,amount,'Int',unsupported);
    add('aggregate-return',`system
form Invoice(net:Int,paid:Bool)
art issue(x:Int)->Invoice { return Invoice(x,true) }
return issue(${amount}).paid`,6,true,'Bool',unsupported);
    add('contract',`system
form Rate(amount:Int)
art due(x:Int)->Int geis lt(0,x) { return Rate(x).amount }
return invoke due(${amount})`,5,amount,'Int',unsupported);
  }
  assert.equal(new Set(rows.map(row=>row.source)).size,rows.length);
  return rows;
}
module.exports = {forms};
