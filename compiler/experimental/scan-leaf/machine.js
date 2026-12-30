'use strict';
exports.encode=function encode(ops,regs,numeric=false) {
  let table;
  const bytes=[],labels=new Map(),refs=[];
  const hex=s=>bytes.push(...Buffer.from(s,'hex'));
  const word=v=>bytes.push(v&255,v>>>8&255,v>>>16&255,v>>>24);
  function jump(code,key) {hex(code);refs.push([bytes.length,key]);word(0);}
  function mark(key) {if(labels.has(key)) throw Error('Duplicate label');labels.set(key,bytes.length);}
  function mem(code,v) {
    if(!Number.isInteger(v)||v<0||v>=3072||v%4) throw Error('Bad local');
    const r=regs?.get(v);
    if(r===undefined) {hex(code);word(v);return;}
    if(![1,6,7,8,9,10,11].includes(r)) throw Error('Invalid register');
    if(code==='8b8c24') {
      if(!numeric||![6,7,8,9,10].includes(r)) throw Error('Invalid divisor register');
      if(r>=8) bytes.push(0x44);
      hex('89');bytes.push(0xc1+((r&7)<<3));return;
    }
    // Match GNU as register forms. Operand is the r/m field for
    // store, imul and inc, otherwise the reg field with eax as r/m.
    const form={'8b8424':'89','898424':'89','3b8424':'39','ff8424':'ff',
      '038424':'01','2b8424':'29','0faf8424':'0faf'}[code];
    if(!form) throw Error('Invalid register form');
    const rm=['898424','ff8424','0faf8424'].includes(code);
    if(r>=8) bytes.push(rm?0x41:0x44);
    hex(form);bytes.push(0xc0+((r&7)<<(rm?0:3)));
  }
  hex('4881ec');word(3072);hex('31d2'); // edx = visits
  if(!numeric) {hex('81bc24');word(3080);word(256);jump('0f87','size');}
  for(const [op,a,b,target,kind] of ops) {
    switch(op) {
      case 'argument':hex(a?'89f0':'89f8');break;
      case 'div': {
        const safe=Symbol();
        mem('8b8c24',a);hex('85c9');jump('0f84','division');
        hex('83f9ff');jump('0f85',safe);
        hex('3d00000080');jump('0f84','overflow');
        mark(safe);hex('4189d399f7f94489da'); // preserve visits across cdq/idiv
        break;
      }
      case 'immBranch': {
        const r=regs.get(a);
        if(r>=8) bytes.push(0x41);
        const small=b>=-128&&b<=127;
        bytes.push(small?0x83:0x81,0xf8+(r&7));
        if(small) bytes.push(b&255);else word(b);
        jump({le:'0f8e',ge:'0f8d',ne:'0f85'}[kind],target);
        break;
      }
      case 'branch': {
        const x=regs.get(a),y=regs.get(b);
        const rex=64+(x>=8?1:0)+(y>=8?4:0);
        if(rex!==64) bytes.push(rex);
        bytes.push(0x39,192+(y&7)*8+(x&7));
        jump(kind==='lt'?'0f8d':'0f85',target);
        break;
      }
      case 'mapByte':
        if(table||a.length!==256||a.some(x=>!Number.isInteger(x)||x<256||x>65535))
          throw Error('Invalid signed map');
        table=a.flatMap(v=>[v&255,v>>>8]);
        jump('4c8d1d','data');
        hex('410fb704434189c341c1eb084401da0fbec0');
        break;
      case 'lookup':
        if(table||a.length!==256||a.some(x=>!Number.isInteger(x)||x<2||x>255))
          throw Error('Invalid byte table');
        table=a;
        jump('4c8d1d','data'); // lea r11,[rip+data]
        hex('410fb604034189c341d1eb4401da83e001');
        break;
      case 'reserve':hex('81fa');word(10000-a);jump('0f87',b??'slow');break;
      case 'visits':hex(a<=127?'83c2':'81c2');if(a<=127) bytes.push(a);else word(a);break;
      case 'charge':hex('81fa');word(10000);jump('0f83','limit');hex('ffc2');break;
      case 'imm':hex('b8');word(a);break;
      case 'load':mem('8b8424',a);break;
      case 'store':mem('898424',a);break;
      case 'length':hex('8b8424');word(3080);break;
      case 'boundedRead':hex('0fb68404');word(3084);break;
      case 'read':
        hex('3b8424');word(3080);jump('0f83','bounds');
        hex('0fb68404');word(3084);break;
      case 'count':hex('3d');word(10000);jump('0f87','limit');break;
      case 'finished':mem('3b8424',a);jump('0f83',b);break;
      case 'inc':mem('ff8424',a);break;
      case 'false':hex('85c0');jump('0f84',a);break;
      case 'other':hex('83f8');bytes.push(a);jump('0f85',b);break;
      case 'label':mark(a);break;
      case 'jmp':jump('e9',a);break;
      case 'lt':case 'eq':
        mem('3b8424',a);hex(op==='lt'?'0f9cc0':'0f94c0');hex('0fb6c0');break;
      case 'add':case 'sub':case 'mul':
        mem({add:'038424',sub:'2b8424',mul:'0faf8424'}[op],a);jump('0f80','overflow');break;
      default:throw Error('Unexpected op');
    }
  }
  hex('4863c0');jump('e9','exit');
  for(const [i,k] of (numeric?['overflow','division','limit']:['overflow','limit','bounds','size','tag']).entries()) {
    mark(k);hex('b8');word(2147483648+i);jump('e9','exit');
  }
  mark('exit');hex('4881c4');word(3072);hex('c3');
  if(table) {mark('data');bytes.push(...table);}
  if(bytes.length>65536) throw Error('Oversized text');
  const buf=Buffer.from(bytes);
  for(const [at,k] of refs) {
    if(!labels.has(k)) throw Error('Unknown label');
    buf.writeInt32LE(labels.get(k)-at-4,at);
  }
  return buf;
};
