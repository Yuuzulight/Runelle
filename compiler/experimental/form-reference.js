'use strict';
const {parse}=require('../../runelle/pure');

// Independent traversal of parser nodes. No Forms1 layout or encoder imports.
module.exports=function reference(source,linked=false,direct=false,borrow=false,generation=false,forward=false,lastUse=false) {
  const p=linked?require('./form-module-reference')(source):parse(source),out=['.intel_syntax noprefix','.text'];
  const emit=(...lines)=>out.push(...lines);
  // Resolve checked parser objects directly, including concrete bodies
  // created by specialize(). Never use the encoder's instance table.
  // Rank unconstrained instances by their owning declaration. A bound
  // instance follows its comparator, even for late grants. Stable sorting
  // preserves declaration and first-use order for equal ranks.
  const ranked=[];
  for (const [i,f] of Array.from(p.functions.values()).entries()) {
    if (!f.generic) ranked.push([2*i,f]);
    else for (const instance of f.instances.values()) {
      const rank=f.trait?2*instance.body.args[0].fn.index+1:2*i;
      ranked.push([rank,instance]);
    }
  }
  const routines=ranked.sort((a,b)=>a[0]-b[0]).map(row=>row[1]);
  routines.push({body:p.root,types:[]});
  const largest=Math.max(0,...Array.from(p.data.values(),d=>d.kind==='collection'?d.capacity:0));
  const wide=largest>3,limit=largest>8?16:wide?8:3;
  // Infer element width from checked declarations independently of slot plans.
  const pairs=Array.from(p.data.values()).some(d=>d.kind==='collection' &&
    p.data.get(d.element)?.members?.size===2);
  if (pairs && limit!==8) throw Error('Invalid pair capacity');
  const nestedRows=pairs && Array.from(p.data.values()).some(d=>d.kind==='collection' &&
    p.data.get(d.element)?.kind==='struct' && lanes(d.element)>2);
  if (nestedRows && largest!==4) throw Error('Invalid nested capacity');
  const repeats=n=>n.kind==='repeat'||(n.args||[]).some(repeats);
  const variable=p.hasInput && pairs && routines.some(f=>repeats(f.body));
  const stride=nestedRows?16:pairs?8:4;
  const bytesPerCollection=Math.ceil(((nestedRows?largest:limit)+1)*stride/16)*16;
  const carriers=new Set();
  const size=t=>carriers.has(t)?96:p.data.get(t)?.kind==='collection'?bytesPerCollection:16;
  function packed(t) {
    if (t==='Int'||t==='Bool') return true;
    if (pairs) {
      const d=p.data.get(t);
      if (nestedRows && d?.kind==='struct') return d.members.size===2 && lanes(t)<=4;
      return d?.kind==='struct' && d.members.size===2 &&
        Array.from(d.members.values()).every((m,i)=>m.index===i && ['Bool','Int'].includes(m.type));
    }
    const form=p.data.get(t);
    if (!wide || form?.kind!=='struct' || form.members.size!==1) return false;
    const field=Array.from(form.members.values())[0];
    return field.index===0 && (field.type==='Int'||field.type==='Bool');
  }
  if (wide) for (const [name,d] of p.data) {
    if (d.kind==='collection') {
      if (!packed(d.element) || d.capacity<1 || d.capacity>limit ||
          stride*(1+d.capacity)>size(name)) throw Error('Invalid packed collection');
    } else if (!packed(name)) {
      if (limit!==16 || d.kind!=='struct' || d.members.size!==2) throw Error('Invalid record layout');
      const [a,b]=d.members.values();
      if (!['Int','Bool'].includes(a.type)) throw Error('Invalid first field');
      if (p.data.get(b.type)?.kind==='collection') carriers.add(name);
      else if (!['Int','Bool'].includes(b.type)) throw Error('Invalid second field');
    }
  }
  const collections=Array.from(p.data.values()).some(d=>d.kind==='collection');
  emit('push rbp','push r12','sub rsp,8','mov r12,rsp','xor r10d,r10d');
  if (collections) emit('mov r11d,4096');
  emit('call F'+(routines.length-1),'movd eax,xmm0','cdqe','{disp32} jmp done',
    'overflow: mov eax,2147483648','{disp32} jmp done',
    'division: mov eax,2147483649','{disp32} jmp done',
    'limit: mov eax,2147483650','{disp32} jmp done',
    ...(collections?[
      'bounds: mov eax,2147483651','{disp32} jmp done',
      'capacity: mov eax,2147483652','{disp32} jmp done',
      'storage: mov eax,2147483653','{disp32} jmp done']:[]),
    'done:',...(p.hasStrings?['test eax,eax','{disp32} jns success',
      'pxor xmm1,xmm1','pxor xmm2,xmm2','pxor xmm3,xmm3','pxor xmm4,xmm4','success:']:[]),
    'mov edx,r10d','mov rsp,r12','add rsp,8','pop r12','pop rbp','ret');
  function lanes(type,depth=0) {
    if (type==='Int'||type==='Bool') return 1;
    if (depth>=2) throw Error('Field depth');
    const fields=Array.from(p.data.get(type).members.values());
    const count=fields.reduce((sum,m)=>sum+lanes(m.type,depth+1),0);
    if (count<1 || count>4) throw Error('Field bound');
    return count;
  }
  // Derive frame views from source calls alone. Check every path which
  // could overwrite the unrolled lane selector while it is live.
  const views=new Map();
  if (borrow) {
    const clobbers=new Set(),ordinary=new Set();
    for (const f of routines) {
      function scan(n) {
        for (const a of n.args||[]) scan(a);
        if (!n.fn) return;
        if (clobbers.has(n.fn)) clobbers.add(f);
        if (n.kind==='call') { ordinary.add(n.fn); return; }
        if (n.kind!=='repeat') {
          if (clobbers.has(n.fn)) throw Error('Nested selector');
          clobbers.add(f);
        }
        if (views.has(n.fn) && views.get(n.fn)!==n.kind) throw Error('Conflicting view');
        views.set(n.fn,n.kind);
      }
      scan(f.body);
    }
    for (const f of ordinary) if (views.has(f)) throw Error('Mixed ABI');
  }
  const deltas=new Map();
  if (generation) for (const [fn,mode] of views) {
    const ctor=fn.body;
    if (mode!=='repeat'||ctor.kind!=='construct'||size(ctor.type)!==96) continue;
    const append=ctor.args[1];
    if (append.kind!=='push') continue;
    const origin=append.args[0];
    if (origin.kind!=='field'||origin.index!==1||origin.args[0].kind!=='param'||
        origin.args[0].index!==0) continue;
    const seq=p.data.get(origin.type);
    if (origin.args[0].type!==ctor.type||seq.kind!=='collection'||
        !packed(seq.element)||seq.element!==append.args[1].type||seq.capacity>16)
      throw Error('Invalid append origin');
    deltas.set(fn,seq.capacity);
  }
  // Compute physical RBP distances from the source only. At the sole
  // root call the caller has no outstanding spill except retained args.
  const forwarded=new Map();
  if (forward) {
    const counts=new Map();
    function count(n) {
      if (n.fn) counts.set(n.fn,1+(counts.get(n.fn)||0));
      for (const a of n.args||[]) count(a);
    }
    for (const f of routines) count(f.body);
    for (const f of routines) {
      const n=f.body;
      if (n.kind!=='call'||counts.get(n.fn)!==1||n.fn.body.kind!=='construct'||
          (views.has(f)&&views.get(f)!=='repeat')) continue;
      const refs=n.args.map(a=>a.kind==='param'&&p.data.has(a.type));
      if (!refs.includes(true)) continue;
      let distance=16;
      const offsets=[];
      for (let i=n.args.length-1;i>=0;i--) if (!refs[i]) {
        offsets[i]=distance;
        distance+=size(n.args[i].type);
      }
      for (const [i,arg] of n.args.entries()) if (refs[i]) {
        if (views.has(f)&&arg.index!==0) throw Error('Invalid origin');
        let offset=distance+16;
        if (!views.has(f)) for (let j=f.types.length-1;j>arg.index;j--) offset+=size(f.types[j]);
        offsets[i]=offset;
      }
      forwarded.set(n.fn,{refs,offsets});
    }
  }
  // Derive the two ends of a private continuation independently.
  // Whole-state uses must be projections or direct forwarded arguments.
  const owners=new Set(),heads=new Set();
  if (lastUse) for (const [callback,kind] of views) {
    if (kind!=='repeat'||size(callback.types[0])!==96) continue;
    const root=callback.body,via=root.kind==='call';
    const leaf=via?root.fn:callback,ctor=leaf.body;
    if (ctor.kind!=='construct'||(via&&!forwarded.has(leaf))) continue;
    const alias=i=>via?forwarded.get(leaf).refs[i]&&root.args[i].index===0:i===0;
    const tail=ctor.args[1];
    if (tail.kind!=='field'||tail.index!==1||tail.args[0].kind!=='param'||
        !alias(tail.args[0].index)) continue;
    function closed(n,tracks) {
      if (n.kind==='field'&&n.args[0].kind==='param') return true;
      if (n.kind==='param') return !tracks(n.index);
      return (n.args||[]).every(child=>closed(child,tracks));
    }
    if (via && !root.args.every((a,i)=>alias(i)||closed(a,j=>j===0))) continue;
    if (!closed(ctor,alias)) continue;
    owners.add(callback);
    heads.add(leaf);
  }
  let serial=0;
  for (const [id,fn] of routines.entries()) {
    emit('F'+id+':','push rbp','mov rbp,rsp');
    let depth=0;
    const bindings=[];
    function save(type) {
      const bytes=size(type);
      depth+=bytes/16;
      emit('sub rsp,'+bytes,'movdqa [rsp],xmm0');
      for (let i=1;i<bytes/16;i++) emit('movdqa [rsp+'+16*i+'],xmm'+i);
    }
    function release(type) {
      depth-=size(type)/16;
      if (depth<0) throw Error('Stack underflow');
      emit('add rsp,'+size(type));
    }
    function tree(n) {
      const before=depth;
      expr(n);
      if (depth!==before) throw Error('Unbalanced child');
    }
    function scan(n,start,end,target) {
      const [base,seed]=n.args,d=p.data.get(base.type);
      if (!packed(d.element) || d.capacity!==8 || stride!==8 || size(base.type)!==80 ||
          n.kind==='any' || p.data.get(d.element)?.members.size!==2) throw Error('Invalid scan');
      tree(base); save(base.type);
      if (seed) tree(seed);
      else emit('mov eax,1','movd xmm0,eax');
      emit('mov DWORD PTR [rsp+4],0',start+':','mov eax,[rsp+4]','cmp eax,[rsp]',
        '{disp32} jae '+end,'cmp eax,'+d.capacity,'{disp32} jae bounds');
      if (seed) save(seed.type);
      const first=stride+(seed?size(seed.type):0);
      emit('movq xmm0,QWORD PTR [rsp+rax*8+'+first+']');
      save(d.element);
      emit('movd xmm0,eax');
      save('Int');
      emit('call F'+target);
      release('Int'); release(d.element);
      if (seed) release(seed.type);
      else emit('movd eax,xmm0','test eax,eax','{disp32} jz '+end);
      emit('inc DWORD PTR [rsp+4]','{disp32} jmp '+start,end+':');
      release(base.type);
    }
    function expr(n) {
      const a='A'+serial,b='B'+serial++;
      emit('cmp r10d,edi','{disp32} jae limit','inc r10d');
      switch (n.kind) {
        case 'param':
          if (views.has(fn)) {
            const role=views.get(fn),state=size(fn.types[0]);
            if (role==='repeat' && n.index===1)
              return emit('movd xmm0,[rbp+'+(16+state+4)+']');
            if (role!=='repeat') {
              if (n.index===fn.types.length-1) return emit('movd xmm0,r9d');
              if (n.index===fn.types.length-2) {
                const receiver=16+(role==='fold'?state:bytesPerCollection);
                return emit('movd xmm0,[rbp+r9*4+'+(receiver+4)+']');
              }
            }
            if (n.index!==0) throw Error('Borrowed state');
            for (let off=0;off<state;off+=16) emit('movdqa xmm'+off/16+',[rbp+'+(16+off)+']');
            return;
          }
          if (n.index>=fn.types.length) {
            const saved=bindings[n.index-fn.types.length];
            if (!saved || saved>depth) throw Error('Invalid arm binding');
            return emit('{disp32} movdqa xmm0,[rbp-'+16*saved+']');
          }
          for (let i=0;i<size(n.type)/16;i++) {
            const offset=forwarded.has(fn)?forwarded.get(fn).offsets[n.index]+16*i:
              fn.types.slice(n.index+1).reduce((a,t)=>a+size(t),16)+16*i;
            emit('{disp32} movdqa xmm'+i+',[rbp+'+offset+']');
          }
          return;
        case 'const': return emit('mov eax,'+n.value,'movd xmm0,eax');
        case 'empty':
          for (let i=0;i<size(n.type)/16;i++) emit('pxor xmm'+i+',xmm'+i);
          return;
        case 'map': case 'filter': {
          const mapping=n.kind==='map',dest=p.data.get(n.type);
          const base=n.args[0],d=p.data.get(base.type),target=routines.indexOf(n.fn);
          if (!wide || d.kind!=='collection' || d.capacity<1 || d.capacity>limit ||
              !dest || dest.kind!=='collection' || dest.capacity<d.capacity || dest.capacity>limit ||
              (!mapping && n.type!==base.type) || target<0 || target>=id || n.fn.generic ||
              n.fn.types.length!==2 || n.fn.types[0]!==d.element ||
              n.fn.types[1]!=='Int' || n.fn.body.type!==(mapping?dest.element:'Bool'))
            throw Error('Invalid builder');
          tree(base); save(base.type);
          if (nestedRows && (!mapping || lanes(d.element)<3)) throw Error('Invalid nested map');
          const width=size(n.type);
          for (let r=0;r<width/16;r++) emit('pxor xmm'+r+',xmm'+r);
          save(n.type);
          for (let slot=1;slot<=d.capacity;slot++) {
            const skip='Skip'+serial++,at=width+stride*slot;
            if ((pairs && mapping && p.data.get(d.element)?.kind!=='struct') || at+stride>width*2 || stride*(slot+1)>width) throw Error('Builder bounds');
            emit('cmp DWORD PTR [rsp+'+width+'],'+(slot-1),'{disp32} jbe '+a);
            if (borrow) emit('mov r9d,'+(slot-1),'call F'+target);
            else {
              if (nestedRows) emit('movdqa xmm0,[rsp+'+at+']');
              else if (pairs) emit('movq xmm0,QWORD PTR [rsp+'+at+']');
              else emit('mov eax,[rsp+'+at+']','movd xmm0,eax');
              save(d.element);
              emit('mov eax,'+(slot-1),'movd xmm0,eax');
              save('Int'); emit('call F'+target); release('Int'); release(d.element);
            }
            if (mapping) {
              emit('movd eax,xmm0','sub r11d,1','{disp32} jb storage');
              const address='[rsp+'+stride*slot+']';
              if (nestedRows && p.data.has(dest.element)) emit('movdqa '+address+',xmm0');
              else if (pairs && p.data.has(dest.element)) emit('movq QWORD PTR '+address+',xmm0');
              else emit('mov '+address+',eax');
              emit('inc DWORD PTR [rsp]');
              continue;
            }
            emit('movd eax,xmm0','test eax,eax','{disp32} jz '+skip,
              'sub r11d,1','{disp32} jb storage','mov eax,[rsp]','cmp eax,'+(slot-1),
              '{disp32} ja capacity');
            if (pairs) emit('movq xmm0,QWORD PTR [rsp+'+at+']','movq QWORD PTR [rsp+rax*8+8],xmm0');
            else emit('mov ecx,[rsp+'+at+']','mov [rsp+rax*4+4],ecx');
            emit('inc DWORD PTR [rsp]',skip+':');
          }
          emit(a+':');
          for (let r=0;r<width/16;r++) emit('movdqa xmm'+r+',[rsp+'+16*r+']');
          release(n.type); return release(base.type);
        }
        case 'string': {
          if (n!==fn.body || n.args.length>3 || n.bytes+11*n.args.length>64 ||
              n.args.some(x=>x.type!=='Int'||x.kind!=='param')) throw Error('Invalid text return');
          for (const [i,x] of n.args.entries()) {
            tree(x); emit('movdqa xmm'+(5+i)+',xmm0');
          }
          emit('pxor xmm0,xmm0');
          for (let i=0;i<5;i++) save('Int');
          emit('xor ecx,ecx');
          for (const [i,part] of n.parts.entries()) {
            for (const c of new TextEncoder().encode(part))
              emit('mov BYTE PTR [rsp+rcx+16],'+c,'inc ecx');
            if (i===n.args.length) break;
            const tag='decimal'+serial+++'_';
            emit('movd eax,xmm'+(5+i),'test eax,eax','{disp32} jns '+tag+'unsigned',
              'neg eax','mov BYTE PTR [rsp+rcx+16],45','inc ecx',
              tag+'unsigned:','xor r8d,r8d','mov esi,10',
              tag+'divide:','xor edx,edx','div esi','add dl,48','mov [rsp+r8],dl',
              'inc r8d','test eax,eax','{disp32} jne '+tag+'divide',
              tag+'reverse:','dec r8d','mov dl,[rsp+r8]','mov [rsp+rcx+16],dl',
              'inc ecx','test r8d,r8d','{disp32} jne '+tag+'reverse');
          }
          emit('lea eax,[r10+rcx]','cmp eax,edi','{disp32} ja limit','mov r10d,eax','movd xmm0,ecx');
          for (let j=1;j<=4;j++) emit('movdqa xmm'+j+',[rsp+'+16*j+']');
          for (let j=0;j<5;j++) release('Int');
          return;
        }
        case 'input':
          if (!p.hasInput || n.type!=='Bytes') throw Error('Invalid snapshot');
          return emit('mov eax,[r12+24+8+4]','movd xmm0,eax');
        case 'length': return tree(n.args[0]);
        case 'byte': {
          const [base,index]=n.args;
          if (base.kind!=='input' || index.type!=='Int') throw Error('Invalid byte read');
          tree(base); save('Int'); tree(index);
          emit('movd eax,xmm0','cmp eax,[rsp]','{disp32} jae bounds');
          release('Int');
          return emit('movzx eax,BYTE PTR [r12+rax+24+8+8]','movd xmm0,eax');
        }
        case 'repeat': {
          const [count,seed]=n.args,target=routines.indexOf(n.fn);
          if (target<0 || target>=id || count.type!=='Int' || seed.type!==n.type ||
              (variable?seed.kind!=='empty' || size(seed.type)!==80 || p.data.get(seed.type).capacity!==8 ||
                count.kind!=='byte' || count.args[0].kind!=='input' || count.args[1].kind!=='const' ||
                count.args[1].value!==3 || n.fn.body.kind!=='push':
                p.data.get(seed.type)?.members?.size!==2 || ![16,96].includes(size(seed.type))) ||
              n.fn.types.length!==2 || n.fn.types[0]!==seed.type ||
              n.fn.types[1]!=='Int' || n.fn.body.type!==seed.type)
            throw Error('Invalid state callback');
          tree(count); save(count.type); tree(seed);
          if (owners.has(n.fn)) {
            const w=size(seed.type);
            emit('cmp DWORD PTR [rsp],10000','{disp32} ja limit','mov DWORD PTR [rsp+4],0');
            save(seed.type);
            emit(a+':','mov eax,[rsp+'+(w+4)+']','cmp eax,[rsp+'+w+']','{disp32} jae '+b,
              'call F'+target,'movdqa [rsp],xmm0','inc DWORD PTR [rsp+'+(w+4)+']',
              '{disp32} jmp '+a,b+':');
            for (let off=0;off<w;off+=16) emit('movdqa xmm'+off/16+',[rsp+'+off+']');
            release(seed.type);
            return release(count.type);
          }
          if (deltas.has(n.fn)) {
            const w=size(seed.type),cap=deltas.get(n.fn);
            emit('cmp DWORD PTR [rsp],10000','{disp32} ja limit','mov DWORD PTR [rsp+4],0');
            save(seed.type);
            emit(a+':','mov eax,[rsp+'+(w+4)+']','cmp eax,[rsp+'+w+']','{disp32} jae '+b,
              'call F'+target,'mov eax,[rsp+16]','cmp eax,'+cap,'{disp32} jae capacity',
              'movdqa [rsp],xmm0','movd [rsp+rax*4+20],xmm1','inc DWORD PTR [rsp+16]',
              'inc DWORD PTR [rsp+'+(w+4)+']','{disp32} jmp '+a,b+':');
            for (let off=0;off<w;off+=16) emit('movdqa xmm'+off/16+',[rsp+'+off+']');
            release(seed.type); return release(count.type);
          }
          emit('cmp DWORD PTR [rsp],'+(variable?8:10000),'{disp32} ja limit','mov DWORD PTR [rsp+4],0',
            a+':','mov eax,[rsp+4]','cmp eax,[rsp]','{disp32} jae '+b);
          save(seed.type);
          if (borrow) emit('call F'+target);
          else {
            emit('movd xmm0,eax');
            save('Int'); emit('call F'+target); release('Int');
          }
          release(seed.type);
          emit('inc DWORD PTR [rsp+4]','{disp32} jmp '+a,b+':');
          return release(count.type);
        }
        case 'fold': {
          const [base,seed]=n.args,d=p.data.get(base.type),target=routines.indexOf(n.fn);
          if (!wide || d.kind!=='collection' || d.capacity<1 || d.capacity>limit ||
              target<0 || target>=id || n.fn.generic || n.fn.types.length!==3 ||
              !['Int','Bool'].includes(seed.type) || n.fn.types[0]!==seed.type ||
              n.fn.types[1]!==d.element || n.fn.types[2]!=='Int' ||
              n.fn.body.type!==seed.type || n.type!==seed.type) throw Error('Invalid fold callback');
          if (variable) return scan(n,a,b,target);
          tree(base); save(base.type); tree(seed);
          for (let slot=1;slot<=d.capacity;slot++) {
            emit('cmp DWORD PTR [rsp],'+(slot-1),'{disp32} jbe '+a);
            save(seed.type);
            if (borrow) emit('mov r9d,'+(slot-1),'call F'+target);
            else {
              const at=size(seed.type)+stride*slot;
              if (pairs) emit('movq xmm0,QWORD PTR [rsp+'+at+']');
              else emit('mov eax,[rsp+'+at+']','movd xmm0,eax');
              save(d.element);
              emit('mov eax,'+(slot-1),'movd xmm0,eax');
              save('Int');
              emit('call F'+target);
              release('Int'); release(d.element);
            }
            release(seed.type);
          }
          emit(a+':');
          return release(base.type);
        }
        case 'any': case 'all': {
          const some=n.kind==='any';
          const [base]=n.args,d=p.data.get(base.type),target=routines.indexOf(n.fn);
          if (!wide || d.kind!=='collection' || d.capacity<1 || d.capacity>limit ||
              target<0 || target>=id || n.fn.generic || n.fn.types.length!==2 ||
              n.fn.types[0]!==d.element || n.fn.types[1]!=='Int' || n.fn.body.type!=='Bool')
            throw Error('Invalid predicate');
          if (variable) return scan(n,a,b,target);
          tree(base); save(base.type);
          for (let slot=1;slot<=d.capacity;slot++) {
            emit('cmp DWORD PTR [rsp],'+(slot-1),'{disp32} jbe '+a);
            if (nestedRows) emit('movdqa xmm0,[rsp+'+16*slot+']');
            else if (pairs) emit('movq xmm0,QWORD PTR [rsp+'+8*slot+']');
            else emit('mov eax,[rsp+'+4*slot+']','movd xmm0,eax');
            save(d.element);
            emit('mov eax,'+(slot-1),'movd xmm0,eax');
            save('Int');
            emit('call F'+target);
            release('Int'); release(d.element);
            emit('movd eax,xmm0','test eax,eax',some?'{disp32} jnz '+b:'{disp32} jz '+b);
          }
          emit(a+':',some?'mov eax,0':'mov eax,1','movd xmm0,eax',b+':');
          return release(base.type);
        }
        case 'size': tree(n.args[0]); return emit('movd eax,xmm0','movd xmm0,eax');
        case 'at': case 'push': {
          const [base,arg]=n.args,d=p.data.get(base.type);
          if (d.kind!=='collection' || d.capacity<1 || d.capacity>limit ||
              !packed(d.element)) throw Error('Unsupported collection');
          tree(base); save(base.type); tree(arg);
          const append=n.kind==='push';
          const record=pairs && p.data.has(d.element);
          if (!record || !append) emit('movd ecx,xmm0');
          if (append) {
            if (n.capacity!==d.capacity || arg.type!==d.element) throw Error('Invalid push');
            emit('mov eax,[rsp]','cmp eax,'+n.capacity,'{disp32} jae capacity',
              'lea edx,[rax+1]','sub r11d,edx','{disp32} jb storage','mov [rsp],edx');
          } else {
            if (arg.type!=='Int' || n.type!==d.element) throw Error('Invalid at');
            emit('cmp ecx,[rsp]','{disp32} jae bounds');
          }
          for (let lane=1;lane<=d.capacity;lane++) {
            const label=a+'skip'+lane;
            const slot='[rsp+'+stride*lane+']';
            emit('cmp '+(append?'eax':'ecx')+','+(lane-1),'{disp32} jne '+label);
            if (record && nestedRows) emit(append?'movdqa '+slot+',xmm0':'movdqa xmm0,'+slot);
            else if (record) emit(append?'movq QWORD PTR '+slot+',xmm0':'movq xmm0,QWORD PTR '+slot);
            else emit(append?'mov '+slot+',ecx':'mov eax,'+slot);
            emit('{disp32} jmp '+b,label+':');
          }
          emit('ud2',b+':');
          if (append) emit('movdqa xmm0,[rsp]');
          else if (!record) emit('movd xmm0,eax');
          if (append) {
            for (let i=1;i<size(base.type)/16;i++) emit('movdqa xmm'+i+',[rsp+'+16*i+']');
          }
          return release(base.type);
        }
        case 'match': {
          const [subject,...arms]=n.args;
          tree(subject);
          emit('movd eax,xmm0');
          for (const [i,arm] of arms.entries()) {
            const label=a+'skip'+i;
            emit('cmp eax,'+i,'{disp32} jne '+label);
            if (n.arities[i]) {
              emit('psrldq xmm0,4');
              save();
              bindings.push(depth);
            }
            tree(arm);
            if (n.arities[i]) { bindings.pop(); release(); }
            emit('{disp32} jmp '+b,label+':');
          }
          return emit('ud2',b+':');
        }
        case 'construct': {
          if (direct && p.hasStrings && (packed(n.type) || size(n.type)===96)) {
            const [head,tail]=n.args;
            if (!['Int','Bool'].includes(head.type) || size(n.type)!==16+(tail?size(tail.type):0))
              throw Error('Invalid forwarded field');
            tree(head);
            emit('movd eax,xmm0','movd xmm0,eax');
            if (!tail) return;
            if (p.data.get(tail.type)?.kind!=='collection' || size(tail.type)!==80)
              throw Error('Invalid forwarded tail');
            save(head.type); tree(tail);
            for (let j=size(tail.type)/16;j>0;j--) emit('movdqa xmm'+j+',xmm'+(j-1));
            emit('movdqa xmm0,[rsp]');
            return release(head.type);
          }
          if (carriers.has(n.type)) {
            const [head,tail]=n.args;
            if (size(head.type)+size(tail.type)!==size(n.type)) throw Error('State width');
            for (let i=0;i<size(n.type)/16;i++) emit('pxor xmm'+i+',xmm'+i);
            save(n.type);
            tree(head); emit('movd eax,xmm0','mov [rsp],eax');
            tree(tail);
            for (let i=0;i<size(tail.type)/16;i++)
              emit('movdqa [rsp+'+(size(head.type)+16*i)+'],xmm'+i);
            for (let i=0;i<size(n.type)/16;i++) emit('movdqa xmm'+i+',[rsp+'+16*i+']');
            return release(n.type);
          }
          if (p.data.get(n.type).kind==='enum') {
            const variant=Array.from(p.data.get(n.type).members.values())[n.tag];
            if (!variant || n.args.length!==Number(!!variant.type)) throw Error('Invalid variant');
            if (!variant.type) return emit('mov eax,'+n.tag,'movd xmm0,eax');
            const child=p.data.get(variant.type);
            if (child && (child.kind!=='struct' || Array.from(child.members.values()).some(
              m=>m.type!=='Int' && m.type!=='Bool'))) throw Error('Invalid payload depth');
            if (n.args[0].type!==variant.type || lanes(variant.type)+1>4)
              throw Error('Invalid payload span');
            tree(n.args[0]);
            return emit('pslldq xmm0,4','mov eax,'+n.tag,'movd xmm1,eax','por xmm0,xmm1');
          }
          emit('pxor xmm0,xmm0'); save();
          let cursor=0;
          for (const arg of n.args) {
            tree(arg);
            const count=lanes(arg.type);
            for (let j=0;j<count;j++) {
              if (cursor>=4) throw Error('Field bound');
              if (j) emit('psrldq xmm0,4');
              emit('movd eax,xmm0','{disp32} mov [rsp+'+4*cursor+'],eax');
              cursor++;
            }
          }
          emit('movdqa xmm0,[rsp]'); return release();
        }
        case 'field': {
          tree(n.args[0]);
          const fields=Array.from(p.data.get(n.args[0].type).members.values());
          if (carriers.has(n.args[0].type) && n.index===1) {
            const start=size(fields[0].type);
            if (start+size(n.type)>size(n.args[0].type)) throw Error('State projection');
            for (let i=0;i<size(n.type)/16;i++) emit('movdqa xmm'+i+',xmm'+(i+start/16));
            return;
          }
          const first=fields.slice(0,n.index).reduce((sum,m)=>sum+lanes(m.type),0);
          const count=lanes(n.type);
          if (first+count>4) throw Error('Projection bound');
          if (count===1) return emit('pshufd xmm0,xmm0,'+first,'movd eax,xmm0','movd xmm0,eax');
          if (first) emit('psrldq xmm0,'+4*first);
          const clear=4*(4-count);
          if (clear) emit('pslldq xmm0,'+clear,'psrldq xmm0,'+clear);
          return;
        }
        case 'call': {
          const skip=forwarded.get(n.fn)?.refs||[];
          for (const [i,arg] of n.args.entries()) {
            if (skip[i]) emit('cmp r10d,edi','{disp32} jae limit','inc r10d');
            else { tree(arg); save(arg.type); }
          }
          if (routines.indexOf(n.fn)<0 || routines.indexOf(n.fn)>=id)
            throw Error('Unbound or recursive reference');
          emit('call F'+routines.indexOf(n.fn));
          for (let i=n.args.length-1;i>=0;i--) if (!skip[i]) release(n.args[i].type);
          return;
        }
        case 'if':
          tree(n.args[0]);
          emit('movd eax,xmm0','test eax,eax','{disp32} jz '+a);
          tree(n.args[1]); emit('{disp32} jmp '+b,a+':');
          tree(n.args[2]); return emit(b+':');
        case 'not':
          tree(n.args[0]); return emit('movd eax,xmm0','xor eax,1','movd xmm0,eax');
      }
      tree(n.args[0]); save(); tree(n.args[1]);
      emit('movd ecx,xmm0','mov eax,[rsp]'); release();
      switch (n.kind) {
        case 'div':
          emit('test ecx,ecx','{disp32} jz division','cmp ecx,-1','{disp32} jne '+a,
            'cmp eax,-2147483648','{disp32} je overflow',a+':','cdq','idiv ecx');
          break;
        case 'lt': case 'eq':
          emit('cmp eax,ecx',n.kind==='lt'?'setl al':'sete al','movzx eax,al');
          break;
        case 'mul': case 'sub': case 'add':
          emit((n.kind==='mul'?'imul':n.kind)+' eax,ecx','{disp32} jo overflow');
          break;
        default: throw Error('Unsupported reference node');
      }
      emit('movd xmm0,eax');
    }
    if (heads.has(fn)) {
      emit('cmp r10d,edi','{disp32} jae limit','inc r10d');
      tree(fn.body.args[0]);
      emit('movd eax,xmm0','movd xmm0,eax');
      for (const node of [fn.body.args[1],fn.body.args[1].args[0]]) {
        if (!['field','param'].includes(node.kind)) throw Error('Unverified tail');
        emit('cmp r10d,edi','{disp32} jae limit','inc r10d');
      }
    } else if (deltas.has(fn)) {
      const [head,append]=fn.body.args;
      emit('cmp r10d,edi','{disp32} jae limit','inc r10d');
      tree(head); emit('movd eax,xmm0','movd xmm0,eax'); save(head.type);
      for (const node of [append,append.args[0],append.args[0].args[0]]) {
        if (!['push','field','param'].includes(node.kind)) throw Error('Invalid tail');
        emit('cmp r10d,edi','{disp32} jae limit','inc r10d');
      }
      tree(append.args[1]);
      emit('mov eax,[rbp+32]','cmp eax,'+deltas.get(fn),'{disp32} jae capacity',
        'lea edx,[rax+1]','sub r11d,edx','{disp32} jb storage',
        'movdqa xmm1,xmm0','movdqa xmm0,[rsp]');
      release(head.type);
    } else tree(fn.body);
    emit('pop rbp','ret');
  }
  return out.join('\n')+'\n';
};
