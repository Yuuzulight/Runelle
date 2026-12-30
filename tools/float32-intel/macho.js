'use strict';
// Adapt the single-section MH_OBJECT layout in the Darwin leaf experiment.
// x86_64 text is 16-byte aligned, with one external definition and no fixups.
function object(text){
  if(!text.length||text.length>65536)throw Error('Invalid text length');
  const sym=Math.ceil((320+text.length)/8)*8;
  const b=Buffer.alloc(sym+32);
  function words(p,...ns){for(const n of ns){b.writeUInt32LE(n,p);p+=4;}}
  words(0,0xfeedfacf,0x01000007,3,1,4,280);
  words(32,0x19,152);
  words(64,text.length,0,320,0,text.length,0,7,7,1);
  b.write('__text',104);
  b.write('__TEXT',120);
  words(144,text.length,0,320,4,0,0,0x80000400);
  words(184,0x32,24,1,11<<16);
  words(208,2,24,sym,1,sym+16,16);
  words(232,0xb,80,0,0,0,1,1);
  text.copy(b,320);
  words(sym,1,0x10f);
  b.write('_runelle_slots',sym+17);
  return b;
}
module.exports={object};
