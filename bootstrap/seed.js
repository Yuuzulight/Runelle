'use strict';
// Stage zero only. Read the trusted compiler source and emit a raw x64 blob.
const fs = require('node:fs');
const src = fs.readFileSync(process.argv[2], 'latin1');
const tokens = src.match(/[a-z]+|Int|[0-9]+|[^ \t\r\n]/g);
let i = 0;
const code = [233,0,0,0,0], arts = new Map();
function take(t) {
  if (tokens[i++] !== t) throw Error('expected '+t+' at '+tokens.slice(i-4,i+4));
}
function patch(p,n) {
  for (let j=0;j<4;j++) code[p+j] = n >>> (8*j) & 255;
}
function word(n) { const p=code.length; patch(p,n); return p; }
function jump(op,target) { code.push(op); word(target-code.length-4); }
const binary = {
  add:[1,208], sub:[41,208], mul:[15,175,194], band:[33,208],
  shr:[137,209,211,232], put:[137,193,65,255,87,24],
  eq:[57,208,15,148,192,15,182,192], lt:[57,208,15,156,192,15,182,192]
};
function expr() {
  const t=tokens[i++];
  if (/^\d+$/.test(t) || t==='-') {
    code.push(184); word(t==='-' ? -Number(tokens[i++]) : Number(t)); return;
  }
  take('(');
  if (arts.has(t)) jump(232,arts.get(t));
  else if (t==='read') code.push(65,255,87,0);
  else if (['get','write','abort'].includes(t)) {
    expr(); code.push(137,193,65,255,87,{get:16,write:8,abort:32}[t]);
  } else {
    expr(); take(','); code.push(80); expr();
    code.push(137,194,88,...binary[t]);
    if (['add','sub','mul'].includes(t)) code.push(113,9,185,3,0,0,0,65,255,87,32);
  }
  take(')');
}
function block(outer) {
  take('{');
  while (tokens[i]!=='}' && tokens[i]!=='return') {
    const t=tokens[i];
    if (t==='if'||t==='while') {
      i++; const start=code.length; expr(); code.push(133,192,15,132);
      const p=word(0); block(false);
      if (t==='while') jump(233,start);
      else { take('else'); jump(233,0); }
      const q=code.length-4;
      patch(p,code.length-p-4);
      if (t==='if') { block(false); patch(q,code.length-q-4); }
    } else expr();
  }
  if (outer) { take('return'); expr(); code.push(195); }
  take('}');
}
take('system');
while (i<tokens.length) {
  take('art'); const name=tokens[i++];
  for (const t of ['(',')','-','>','Int']) take(t);
  arts.set(name,code.length); block(true);
}
if (!arts.has('main')) throw Error('missing main');
patch(1,arts.get('main')-5);
fs.writeFileSync(process.argv[3],Buffer.from(code),{flag:'wx'});
