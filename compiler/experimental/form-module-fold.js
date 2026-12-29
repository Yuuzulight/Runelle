'use strict';
const {parse,parseScalarModules}=require('../../runelle/pure');
const {tokenize,Fault}=require('../../runelle/check');

function check(ok) { if (!ok) throw new Fault('ModuleFoldProfile'); }

// One immutable input. No path interpretation or late lookups.
function unpack(text) {
  check(typeof text==='string' && text.length<=65536);
  let pair;
  try { pair=JSON.parse(text); } catch { check(false); }
  check(Array.isArray(pair) && pair.length===2);
  const [source,units]=pair;
  check(typeof source==='string' && Array.isArray(units) && units.every(x=>typeof x==='string'));
  return pair;
}

function link(text,input=false,strings=false) {
  const [source,units]=unpack(text);
  const p=parse(source,units);
  const words=(strings?require('../../runelle/strings').tokenizePure:tokenize)(source).tokens.map(t=>t.word);
  if (input) {
    check(p.hasInput && words[1]==='input' && words[2]==='Bytes');
    // Only the scalar import audit sees this header. Entry AST and
    // identity still come from the entire original checked text.
    if (strings) check(p.hasStrings && words[3]==='strings');
    words.splice(1,strings?3:2);
  }
  check(words[0]==='program' && words[1]==='import');
  let end=1;
  while (words[end]==='import') end+=4;
  // Check even unreachable library declarations against the closed
  // scalar module profile. The synthetic root never enters the program.
  const scalar=parseScalarModules(words.slice(0,end).join(' ')+' return 0',units);
  const imports=(end-1)/4;
  check(scalar.functions.size+p.functions.size-imports<=32);
  const ordered=new Map();
  function include(fn) {
    if (ordered.has(fn)) return;
    check(!fn.generic && !fn.requires.length && !fn.ensures.length);
    function walk(n) {
      if (n.fn) include(n.fn);
      for (const child of n.args||[]) walk(child);
    }
    walk(fn.body);
    ordered.set(fn,fn);
  }
  // Imported bodies pull in their private dependencies by parser object
  // identity. Entry declarations already follow their dependencies.
  // Keep even unused entry declarations.
  for (const fn of p.functions.values()) include(fn);
  const identity=require('node:crypto').createHash('sha256')
    .update(JSON.stringify([source,units.sort()]),'utf16le').digest('hex');
  return {...p,functions:ordered,identity};
}
module.exports={link};
