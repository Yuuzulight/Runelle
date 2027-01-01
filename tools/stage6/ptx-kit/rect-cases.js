'use strict';
// Internal runner for the byte-pinned rect.js test payload.
function check({bytes,cases}) {
  const mod = new WebAssembly.Module(Uint8Array.from(bytes));
  if (WebAssembly.Module.imports(mod).length) throw new Error('Unexpected import');
  const {memory,rect_sum} = new WebAssembly.Instance(mod).exports;
  const view = new DataView(memory.buffer);
  const counts = [0,0,0];
  for (const [words,[value,status]] of cases) {
    const row = words.map(BigInt);
    row.forEach((x,i)=>view.setBigInt64(8*i,x,true));
    try {
      const result = rect_sum(...row);
      if (status!=='0' || result!==BigInt(value)) throw new Error('Unexpected result for '+row);
      counts[0]++;
    } catch (err) {
      if (!(err instanceof WebAssembly.RuntimeError) || !['2','3'].includes(status)) throw err;
      counts[status==='2'?1:2]++;
    }
    row.forEach((x,i)=>{
      if (view.getBigInt64(8*i,true)!==x) throw new Error('Input changed');
    });
  }
  return counts;
}
if (typeof module==='object') module.exports = check;
else print(JSON.stringify(check(JSON.parse(readline()))));
