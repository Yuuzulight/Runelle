'use strict';

const { parseScalar } = require('./pure');
const { annotated, obligations, domain, split, leaf, witness, replay } = require('./replay');

// Search hints only. Replay derives both children from the parent domain.
function cuts(fn) {
  const list = [];
  function walk(n) {
    if (n.kind === 'param' && n.type === 'Bool') list.push([n.index,0]);
    if (n.kind === 'lt' || n.kind === 'eq') {
      for (const [x,y] of [n.args,[...n.args].reverse()]) {
        if (x.kind === 'param' && y.kind === 'const')
          list.push([x.index,y.value-1],[x.index,y.value]);
      }
    }
    n.args?.forEach(walk);
  }
  [...fn.requires,fn.body,...fn.ensures].forEach(walk);
  return list;
}

function verify(source) {
  const report = [];
  let nodes = 511, attempts = 128;
  for (const [name,fn] of parseScalar(source).functions) {
    if (!annotated(fn)) continue;
    const item = { name, obligations: obligations(fn) };
    const hints = cuts(fn);
    let failure, reason, inhabited = false;
    function search(box,depth) {
      if (failure) return;
      if (nodes-- <= 0 || depth > 32) { reason = 'ProofLimit'; return; }
      const state = leaf(fn,box);
      if (state === 'safe') inhabited = true;
      if (state === 'safe' || state === 'excluded') return state;
      for (const side of [0,1]) {
        if (attempts-- <= 0) break;
        failure = witness(fn,box.map(pair => pair[side]));
        if (failure) return;
      }
      const cut = hints.find(([i,k]) => box[i] && box[i][0] <= k && k < box[i][1]);
      if (!cut) { reason ??= state; return; }
      return [...cut,...split(box,...cut).map(child => search(child,depth+1))];
    }
    const tree = search(domain(fn),0);
    if (failure) report.push({ ...item, status:'refuted', witness:failure });
    else if (reason || !inhabited)
      report.push({ ...item, status:'unknown', reason:reason ?? 'Inconsistent' });
    else report.push({ ...item, status:'proved', tree });
  }
  if (!report.length) throw new Error('NoContracts');
  replay(source,report);
  return report;
}

module.exports = { verify };
