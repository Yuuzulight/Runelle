'use strict';
// Specialize only static, immediate callback edges. Ordinary calls retain
// their own by-value arguments. Nothing here is an input address.
const life=require('./form-lifetime');
const {directTextLayout}=require('./form-wide-layout');
const resolve=require('./form-module-reference');
const json=JSON.stringify;
function check(ok) { if (!ok) throw Error('Invalid callback frame'); }

function plan(source,wire) {
  const ownership=life.plan(source,wire);
  const [,defs,fs,digest]=JSON.parse(wire);
  const packed=new Set(defs.filter(d=>d.length===3).map(d=>d[0]));
  const owners=new Set(defs.filter(d=>!d[2] && d[1].length===2 && packed.has(d[1][1][1])).map(d=>d[0]));
  const [, , ,peaks,sites]=JSON.parse(directTextLayout(source,wire).plan);
  const calls=fs.map(()=>null);
  for (const [,type,id,steps,dest] of sites) {
    const [args]=fs[id],w=owners.has(type)?96:16;
    const kind=steps[0]==='repeat'?'repeat':dest?'map':args.length===3?'fold':'filter';
    // Each row records, in parameter order, the read-only origin of
    // every binding, the end of the caller region and return vector count.
    const fold=kind==='fold';
    const reads=kind==='repeat'?[['block',16,w],['word',20+w]]:
      [...(fold?[['block',16,16]]:[]),['lane',fold?36:100,4],['r9d']];
    calls[id]=[kind,args,reads,kind==='repeat'?32+w:fold?112:176,kind==='repeat'?w/16:1];
  }
  const text=json(['Borrow1',digest,peaks,calls,'read-only','xmm-copy-out']);
  verify(source,wire,ownership,text);
  return text;
}

// Reconstruct every edge independently from the checked source, including
// calls inside discarded arms. Propagate R9 clobbers through ordinary calls.
function verify(source,wire,ownership,text) {
  life.verify(source,wire,ownership);
  check(typeof text==='string' && text.length<=65536);
  const [,digest,peaks,rows]=JSON.parse(text);
  const [, , ,bounds]=JSON.parse(directTextLayout(source,wire).plan);
  const p=resolve(source),fs=[...p.functions.values(),{body:p.root,types:[]}];
  check(Array.isArray(rows) && rows.length===fs.length && digest===JSON.parse(wire)[3] &&
    json(bounds)===json(peaks) && peaks.every(n=>n%16===0 && n>=0 && n+40<=65536) &&
    text===json(['Borrow1',digest,peaks,rows,'read-only','xmm-copy-out']));
  const clobbers=[],used=new Set();
  for (const [id,f] of fs.entries()) {
    let writes=false;
    function audit(n) {
      for (const child of n.args||[]) audit(child);
      if (!n.fn) return;
      const target=fs.indexOf(n.fn);
      check(target>=0 && target<id);
      writes||=clobbers[target];
      if (n.kind==='call') return check(rows[target]===null);
      used.add(target);
      const args=n.fn.types,ret=n.fn.body.type;
      let bindings=[],end=16,vectors=1;
      if (n.kind==='repeat') {
        const fields=Array.from(p.data.get(ret).members.values());
        vectors=p.data.get(fields[1].type)?.kind==='collection'?6:1;
        check(args[0]===ret && args[1]==='Int');
        bindings.push(['block',end,vectors*16]);
        end+=16*vectors;
        bindings.push(['word',end+4]);
        end+=16;
      } else {
        check(['filter','map','fold'].includes(n.kind) && !clobbers[target]);
        writes=true;
        const receiver=p.data.get(n.args[0].type);
        const fold=n.kind==='fold';
        if (fold) {
          check(args[0]===ret);
          bindings.push(['block',end,16]);
          end+=16;
        } else end+=80; // builder is outside the read set
        check(args[Number(fold)]===receiver.element && args.at(-1)==='Int');
        const first=end+4;
        end+=80;
        check(receiver.capacity<=16 && first+4*receiver.capacity<=end);
        bindings.push(['lane',first,4],['r9d']);
      }
      check(end%16===0 && end+peaks[target]<=peaks[id] &&
        json(rows[target])===json([n.kind,args,bindings,end,vectors]));
    }
    audit(f.body);
    clobbers.push(writes);
  }
  rows.forEach((row,i)=>check(row===null||used.has(i)));
}

module.exports={plan,verify};
