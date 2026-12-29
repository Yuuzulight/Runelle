'use strict';
const assert=require('node:assert/strict');

// Fixed /RANGE for one already verified linked leaf. Keep the entire
// instruction block, including malformed or unaddressed lines, for parsing.
function body(listing){
  assert.ok(listing.length<16000);
  const lines=listing.split(/\r?\n/);
  const start=lines.indexOf('File Type: EXECUTABLE IMAGE'),end=lines.indexOf('  Summary');
  assert.ok(start>=0&&end>start&&lines.lastIndexOf(lines[start])===start&&lines.lastIndexOf(lines[end])===end);
  assert.ok(lines.slice(0,start).every(s=>!/^\s*[\da-f]+:|^\s+[\da-f]{2}\b/i.test(s)));
  assert.ok(lines.slice(end+1).every(s=>/^ *(?:[\dA-F]+ \.text)? *$/.test(s)));
  const rows=lines.slice(start+1,end);
  while(rows[0]==='')rows.shift();
  while(rows.at(-1)==='')rows.pop();
  return rows;
}

// A second /DISASM:NOBYTES pass witnesses addresses and labels without
// parsing a byte column. No inference of missing bytes from the object.
function parseListing(listing,plain,va,leaf){
  const rows=body(listing),labels=body(plain),instructions=[];
  const label=s=>s.trim().replace(/ +/g,' ');
  let offset=0,index=0;
  assert.ok(leaf.length>0&&labels.length>0);
  for(const line of labels){
    const witness=/^  ([0-9A-F]{16}): +([a-z][a-z0-9]*(?: +[!-~][ -~]*)?)$/.exec(line);
    assert.ok(witness,'invalid byte-free instruction: '+line);
    const row=rows[index++];
    const m=/^  ([0-9A-F]{16}): ((?:[0-9A-F]{2} ){0,5}[0-9A-F]{2})( +)([a-z][a-z0-9]*(?: +[!-~][ -~]*)?)$/.exec(row);
    assert.ok(m&&m[2].length+m[3].length===19,'invalid byte column: '+row);
    assert.equal(m[1],witness[1]);
    assert.equal(BigInt('0x'+m[1]),va+BigInt(offset),'noncontiguous instruction');
    assert.equal(label(m[4]),label(witness[2]),'different instruction labels');
    let tokens=m[2].split(' ');
    // DUMPBIN 14.52 uses six slots, starting in column 21. At most
    // 15 bytes per x86 instruction, with no intervening blank lines.
    while(/^ {20}[0-9A-F]/.test(rows[index])){
      assert.equal(tokens.length%6,0,'continuation after partial row');
      const tail=/^ {20}([0-9A-F]{2}(?: [0-9A-F]{2}){0,5}) *$/.exec(rows[index++]);
      assert.ok(tail,'invalid continuation');
      tokens=tokens.concat(tail[1].split(' '));
      assert.ok(tokens.length<=15,'overlong instruction');
    }
    const bytes=Buffer.from(tokens.join(''),'hex');
    assert.deepEqual(bytes,leaf.subarray(offset,offset+bytes.length),'linked instruction bytes');
    instructions.push({offset,bytes:bytes.toString('hex'),instruction:m[4].trim()});
    offset+=bytes.length;
  }
  assert.equal(index,rows.length,'extra listing rows');
  assert.equal(offset,leaf.length,'incomplete linked symbol');
  return {instructions,rawRows:rows};
}
module.exports={parseListing};
