'use strict';
const assert=require('node:assert/strict');

// Audit the independently generated GNU reference whose assembled bytes
// must equal the whole linked function. Static driver starts aligned and
// CALL pushes 8 bytes. Each callee saves rbp and reserves 128 bytes.
// The normal path must balance each outgoing area locally. Carry exits
// go straight to LEAVE, which discards the whole current frame.
function checkStack(reference,mod){
  const lines=reference.trim().split('\n');
  const frames=[mod.entry,...mod.functions.slice(0,mod.entry).keys()];
  const expected=[];
  const slots=new Map();
  function visit(block){
    for(const ins of block.instructions){
      if(ins.op==='if'){visit(ins.then);visit(ins.else);}
      if(ins.op==='param')expected.push('mov eax,DWORD PTR [rbp+'+(16+8*ins.index)+']');
      if(ins.op==='call'){
        const pushes=ins.args.length%2 ? ['push 0'] : [];
        for(const id of [...ins.args].reverse()){
          assert(slots.has(id));
          pushes.push('mov eax,DWORD PTR [rbp-'+slots.get(id)+']','push rax');
        }
        expected.push({...ins,pushes});
      }
      if(ins.op==='repeat')expected.push(ins);
      if(ins.op!=='charge')slots.set(ins.id,4*(slots.size+1));
    }
  }
  for(const id of frames){slots.clear();visit(mod.functions[id].body);}
  let area=0,frame=0,returns=0;
  for(const [i,line] of lines.entries()){
    if(line==='push rbp'){
      const id=frames[frame++];
      assert.equal(lines[i-1],id===mod.entry?'runelle_slots:':'F'+id+':');
      assert.deepEqual(lines.slice(i+1,i+3),['mov rbp,rsp','sub rsp,128']);
      assert.equal(area,0);
    }else if(/^mov eax,DWORD PTR \[rbp\+/.test(line)){
      assert.equal(line,expected.shift());
    }else if(line==='push 0'||line==='push rax')area+=8;
    else if(line.startsWith('call ')){
      const ins=expected.shift();
      assert.equal(line,'call F'+ins.callee);
      const argc=mod.functions[ins.callee].params.length;
      assert.equal(area%16,0);
      assert(area>=argc*8 && area<=128 && area-argc*8<16);
      assert.equal(lines[i+1],'{disp32} jc done');
      if(ins.op==='repeat'){
        assert.equal(area,16);
        assert.deepEqual(lines.slice(i+6,i+8),['pop rax','add rsp,8']);
        assert.deepEqual(lines.slice(i-6,i-4),['push 0','push rax']);
      }else{
        assert.deepEqual(lines.slice(i-ins.pushes.length,i),ins.pushes);
        if(area)assert.equal(lines[i+2],'add rsp,'+area);
      }
    }else if(line==='pop rax')area-=8;
    else if(/^add rsp,/.test(line))area-=Number(line.slice(8));
    else if(line==='leave'){
      returns++;
      assert.equal(area,0);
      assert.equal(lines[i+1],'ret');
    }else if(line==='sub rsp,128')assert.equal(lines[i-1],'mov rbp,rsp');
    else assert.doesNotMatch(line,/^(push|pop) |^[a-z]+ (?:r|e)sp[, ]/);
    assert(area>=0 && area<=128);
  }
  assert.equal(frame,frames.length);
  assert.equal(returns,frame);
  assert.equal(area,0);
  assert.equal(expected.length,0);
  assert(reference.includes('done:\nstc\nmov edx,edi\nleave\nret\n') || frames.length===1);
}
module.exports={checkStack};
