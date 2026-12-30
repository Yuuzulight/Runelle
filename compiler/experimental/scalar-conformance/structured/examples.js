'use strict';
// Templates describe the source. The oracle below calculates costs from
// the application logic only. It never imports the parser, IR or evaluator.
const assert = require('node:assert/strict');
const {seeds} = require('../generate');
const overflow = 2147483648n, division = overflow+1n, limit = overflow+2n;

function examples(extended) {
  const rows = [];
  for (const seed of seeds.slice(0,extended ? seeds.length : 1)) {
    let state = seed;
    function pick(n) {
      state = (Math.imul(state,1664525)+1013904223) >>> 0;
      return (state >>> 8) % n;
    }
    const n = 4+pick(4), pivot = 1+pick(n-2), skip = 1+pick(n-1);
    const start = 10+pick(40), fee = 1+pick(5);
    function add(name, source, model, type='Int', unsupported=null) {
      let visits = 0;
      const spend = units => { visits += units; };
      const result = model(spend);
      assert(typeof result==='bigint' && visits>0 && visits<=10001);
      rows.push({id:seed.toString(16)+'/'+name, source, type, visits, result, unsupported});
    }

    // A positive-rate contract is checked statically. Its clause consumes
    // no runtime visits. A skipped line must not run either rate formula.
    for (const rate of [2+pick(8),2147483647]) {
      add(rate===2147483647?'invoice-overflow':'invoice',`system
art charge(units:Int,rate:Int,active:Bool)->Int geis lt(0,rate) {
  return if active {
    if lt(units,${pivot+1}) { mul(units,rate) } else { add(mul(units,rate),${fee}) }
  } else { 0 }
}
art line(total:Int,i:Int)->Int {
  return add(total,invoke charge(add(i,1),${rate},not(eq(i,${skip}))))
}
return repeat(add(${n-1},1),0,line)`, spend => {
        spend(5);
        let total = 0n;
        for (let i=0;i<n;i++) {
          spend(11+2); // add, total, call and arguments, then if and active
          if (i===skip) { spend(1); continue; }
          const extra = i>=pivot;
          spend(4 + (extra ? 1 : 0) + 3);
          let price = BigInt(i+1)*BigInt(rate);
          if (price>=overflow) return overflow;
          if (extra) { spend(1); price+=BigInt(fee); }
          if (price>=overflow) return overflow;
          total+=price;
          if (total>=overflow) return overflow;
        }
        return total;
      });
    }

    // A nested fold called from a selected branch resets its own index.
    add('settlement',`program
fn adjust(balance:Int,j:Int)->Int {
  return if eq(j,0) { sub(balance,${fee}) } else { add(balance,j) }
}
fn cycle(balance:Int,i:Int)->Int {
  return if eq(i,${skip}) { balance } else { repeat(add(i,1),balance,adjust) }
}
return repeat(${n},${start},cycle)`, spend => {
      spend(3);
      let balance = start;
      for (let i=0;i<n;i++) {
        if (i===skip) { spend(5); continue; }
        spend(4+5+7*(i+1));
        balance += i*(i+1)/2-fee;
      }
      return BigInt(balance);
    });

    // Two strict arguments run even when the predicate becomes false.
    for (const missing of [pivot,n]) {
      add(missing===n?'eligible':'ineligible',`system
art valid(ok:Bool,i:Int)->Bool { return if ok { not(eq(i,${missing})) } else { ok } }
art collect(x:Int,i:Int)->Int { return add(x,i) }
art eligible(ok:Bool,x:Int)->Bool { return if ok { lt(${start},x) } else { false } }
return invoke eligible(repeat(${n},true,valid),repeat(${pivot+1},${start},collect))`, spend => {
        const active = Math.min(missing+1,n), ok = missing===n;
        spend(1+3+6*active+3*(n-active)+3+3*(pivot+1));
        spend(ok?5:3);
        return BigInt(ok);
      },'Bool');
    }

    add('late-division',`system
art ratio(x:Int,y:Int)->Int { return div(x,y) }
art sample(x:Int,i:Int)->Int {
  return if lt(i,${pivot}) { x } else { invoke ratio(x,sub(i,${pivot})) }
}
return repeat(${n},${start},sample)`, spend => {
      spend(3+5*pivot+4+5+3);
      return division;
    });

    // Range Limit retains fuel. Seed evaluation precedes the range check.
    for (const divisor of [fee,0]) {
      add(divisor?'overdrawn':'seed-fault',`program
fn left(used:Int)->Int { return sub(${start},used) }
fn seed(x:Int)->Int { return div(x,${divisor}) }
fn step(x:Int,i:Int)->Int { return add(x,i) }
return repeat(left(${start+fee}),seed(${start}),step)`, spend => {
        spend(1+5+5);
        return divisor ? limit : division;
      });
    }

    // A constant number of accepted updates followed by a long identity
    // fold. Separate a complete run from exhaustion on the last body read.
    const cost = 5+5*n+2*pivot; // two repeats, two counts and one literal seed
    for (const extra of [0,1]) {
      add(extra?'exhausted':'exact',`system
art credit(x:Int,i:Int)->Int { return if lt(i,${pivot}) { add(x,1) } else { x } }
art hold(x:Int,i:Int)->Int { return x }
return repeat(${10000-cost+extra},repeat(${n},${start},credit),hold)`, spend => {
        spend(10000+extra);
        return BigInt(start+pivot);
      });
    }

    // Both sources are ordinary interpreter programs outside this profile.
    add('third-site',`system
art hold(x:Int,i:Int)->Int { return x }
return if true { repeat(1,${start},hold) } else { repeat(1,repeat(1,0,hold),hold) }`,
      spend => { spend(6); return BigInt(start); },'Int','Unsupported slots instruction: repeat');
    add('constant',`system rune amount:Int=add(${start},${fee}); return amount`,
      spend => { spend(1); return BigInt(start+fee); },'Int','UnsupportedConstants');
  }
  assert.equal(new Set(rows.map(r=>r.source)).size,rows.length);
  return rows;
}

// For a deterministic pure path any shorter budget stops on the first
// unaffordable entry, before a value or arithmetic fault can be returned.
function observe(row,fuel) {
  return fuel<row.visits ? [limit,0] : [row.result,fuel-row.visits];
}
module.exports = {examples,observe};
