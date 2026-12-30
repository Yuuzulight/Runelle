'use strict';
const {layout,selectorLayout,grantLayout,monoLayout}=require('./form-layout');

// Direct SSE2 encoding. Static types bind each value to one, three, five or six 16-byte blocks.
// Only the private fixture harness links these objects.
function encode(source,wire,target,profile,borrow=false,generation=false,forward=false,lastUse=false) {
  if (target!=='linux-x64') throw Error('Unsupported target');
  const {plan}=profile(source,wire);
  const [version,rows,calls,peaks,sites,frame,output]=JSON.parse(plan),fields=new Map(rows);
  let site=0;
  const bindings=borrow?JSON.parse(require('./form-borrow').plan(source,wire))[3]:null;
  const commits=generation?JSON.parse(require('./form-generation').plan(source,wire))[2]:null;
  const transfers=forward?JSON.parse(require('./form-forward').plan(source,wire))[2]:null;
  const reuse=lastUse?JSON.parse(require('./form-last-use').plan(source,wire))[2]:null;
  const heads=new Set((reuse||[]).filter(Boolean).map(r=>r[0]));
  const direct=version==='DirectTextSlots1';
  const formatted=direct || version==='TextSlots1';
  if (formatted && JSON.stringify(output)!=='[0,8,16,64]') throw Error('Invalid text slots');
  const variable=version==='PairInputSlots3';
  const pairInput=variable||version==='PairInputSlots1'||version==='PairInputSlots2';
  const input=pairInput || formatted || version==='InputSlots1';
  if (input && (frame[0]!==36 || frame[1]!==40 || frame[2]!==256))
    throw Error('Invalid input offsets');
  const batch=(input && !pairInput)||version==='BatchSlots1'||version==='RepeatSlots1';
  const pairFilter=version==='PairFilterSlots1';
  const nestedMap=version==='NestedMapSlots1';
  const pairMap=pairInput||nestedMap||version==='PairMapSlots1';
  const pairs=pairMap||pairFilter||version==='PairAnySlots1';
  const extended=pairs || batch || version==='SixteenSlots1';
  const span=extended?80:48;
  const wide=extended||version==='CollectionSlots2'||version==='AnySlots1'||version==='AllSlots1'||version==='FoldSlots1'||version==='FilterSlots1'||version==='MapSlots1'||version==='RecordSlots1';
  const collections=wide || version==='CollectionSlots1';
  // A carrier has a 16-byte scalar header and an aligned collection.
  const carrier=t=>batch && fields.get(t)?.[1]?.[3]===80;
  const argumentKind=t=>carrier(t)?'carrier':wide && fields.get(t)?.length===4;
  if (extended || version==='RecordSlots1') {
    for (const [,row] of rows) {
      if (row.length===4) {
        const [element,capacity,,offsets]=row;
        if (pairs) {
          const stride=nestedMap?16:8;
          const padded=pairMap && (element==='Int'||element==='Bool');
          if ((!padded && fields.get(element)?.length!==2) || capacity<1 || capacity>(nestedMap?4:8) ||
              capacity!==offsets.length || offsets.some((at,i)=>at!==stride*(i+1) || at+stride>span))
            throw Error('Invalid pair span');
          continue;
        }
        if (element!=='Int' && element!=='Bool' && fields.get(element)?.length!==1)
          throw Error('Invalid element width');
        if (capacity>(extended?16:8) || capacity!==offsets.length ||
            offsets.some((at,i)=>at!==4*(i+1) || at+4>span))
          throw Error('Invalid collection span');
      } else {
        if (nestedMap) {
          let end=0;
          if (row.length!==2) throw Error('Invalid nested field count');
          for (const [,type,at,width] of row) {
            const child=fields.get(type);
            if (child && (child.length!==2 || child.some(([,t])=>t!=='Int' && t!=='Bool')))
              throw Error('Invalid nested child');
            if (at!==end || width!==(child?8:4) || at+width>16) throw Error('Invalid nested field span');
            end+=width;
          }
          continue;
        }
        if (pairs) {
          if (row.length!==2 || row.some(([,t,at,n],i)=>
            (t!=='Int' && t!=='Bool') || at!==4*i || n!==4)) throw Error('Invalid pair fields');
          continue;
        }
        if (row[0][2]!==0 || row[0][3]!==4 || row.length>(batch?2:1))
          throw Error('Invalid record span');
        if (row.length===2) {
          const [,type,offset,bytes]=row[1];
          if (fields.get(type)?.length===4 ? offset!==16 || bytes!==80 : offset!==4 || bytes!==4)
            throw Error('Invalid second field span');
        }
      }
    }
  }
  const functions=JSON.parse(wire)[2];
  const bytes=[],refs=[],labels=new Map();
  const emit=hex=>bytes.push(...Buffer.from(hex,'hex'));
  const word=n=>bytes.push(n&255,n>>>8&255,n>>>16&255,n>>>24);
  const mark=key=>labels.set(key,bytes.length);
  function jump(hex,key) { emit(hex); refs.push([key,bytes.length]); word(0); }
  const scalar=()=>emit('660f6ec0'); // movd xmm0,eax clears upper lanes
  const low=()=>emit('660f7ec0');
  let depth=0,peak=0;
  const slotBytes=kind=>kind==='carrier'?96:kind?span:16;
  function spill(collection=false) {
    depth+=slotBytes(collection)/16;
    peak=Math.max(peak,depth*16);
    emit('4883ec'); bytes.push(slotBytes(collection));
    emit('660f7f0424');
    if (collection) {
      emit('660f7f4c2410660f7f542420');
      if (extended) emit('660f7f5c2430660f7f642440');
      if (collection==='carrier') emit('660f7f6c2450');
    }
  }
  function drop(collection=false) {
    depth-=slotBytes(collection)/16;
    if (depth<0) throw Error('Slot underflow');
    emit('4883c4'); bytes.push(slotBytes(collection));
  }
  // Keep the exact #185 conservative peak certificate, charging even the
  // two omitted argument blocks. Neither is addressed by the callback.
  function packedCall(target,i) {
    if (!bindings[target] || i<0 || i>=16) throw Error('Invalid packed call');
    peak=Math.max(peak,depth*16+32+16+peaks[target]);
    emit('41b9'); word(i);
    jump('e8',target);
  }
  function clearCollection() {
    emit('660fefc0');
    if (wide) emit('660fefc9660fefd2');
    if (extended) emit('660fefdb660fefe4');
  }
  function reloadCollection() {
    emit('660f6f0424');
    if (wide) emit('660f6f4c2410660f6f542420');
    if (extended) emit('660f6f5c2430660f6f642440');
  }
  // RSP addresses use a signed disp8 only through byte 127. Never
  // truncate the last five builder reads into negative displacements.
  function readReceiver(offset,ecx=false) {
    if (offset<4 || offset+4>span || offset%4) throw Error('Invalid builder load');
    const at=span+offset;
    if (nestedMap) {
      if (ecx || offset%16 || offset+16>span) throw Error('Invalid nested load');
      if (at<128) { emit('660f6f4424'); bytes.push(at); }
      else { emit('660f6f8424'); word(at); }
      return;
    }
    if (pairFilter || pairMap) {
      if (ecx || offset%8 || offset+8>span) throw Error('Invalid pair builder load');
      if (at<128) { emit('f30f7e4424'); bytes.push(at); }
      else { emit('f30f7e8424'); word(at); }
      return;
    }
    if (at<128) { emit(ecx?'8b4c24':'8b4424'); bytes.push(at); }
    else { emit(ecx?'8b8c24':'8b8424'); word(at); }
  }
  emit('5541544883ec084989e44531d2');
  if (collections) emit('41bb00100000'); // r11d = remaining copy slots
  jump('e8',functions.length-1);
  low(); emit('4898'); jump('e9','done');
  const faults=['overflow','division','limit'];
  if (collections) faults.push('bounds','capacity','storage');
  for (const [i,label] of faults.entries()) {
    mark(label); emit('b8'); word(0x80000000+i); jump('e9','done');
  }
  mark('done');
  if (formatted) {
    emit('85c0'); jump('0f89','return'); // fault words have bit 31 set
    emit('660fefc9660fefd2660fefdb660fefe4');
    mark('return');
  }
  emit('4489d24c89e44883c408415c5dc3');

  for (const [id,[,,body]] of functions.entries()) {
    mark(id); emit('554889e5');
    peak=0;
    const slots=transfers?.[id]?transfers[id][2].map(slot=>slot[2]):calls[id][0].map(row=>row[1]);
    function charge() { emit('4139fa'); jump('0f83','limit'); emit('41ffc2'); }
    function visit([op,t,k,args]) {
      const alt=Symbol(),end=Symbol();
      charge();
      switch (op) {
        case 'const': emit('b8'); word(k); return scalar();
        case 'param':
          if (bindings?.[id]) {
            const [origin,at,width]=bindings[id][2][k];
            if (origin==='r9d') return emit('66410f6ec1');
            if (origin==='lane') {
              emit('66420f6e448d'); bytes.push(at); return;
            }
            if (origin==='word') { emit('660f6e45'); bytes.push(at); return; }
            if (origin!=='block' || width!==slotBytes(argumentKind(t))) throw Error('Invalid borrow');
            for (let j=0;j<width/16;j++) {
              emit('660f6f'); bytes.push(0x45+8*j,at+16*j);
            }
            return;
          }
          if (!Number.isInteger(slots[k])) throw Error('Unbound slot');
          emit('660f6f85'); word(slots[k]);
          if (argumentKind(t)) {
            emit('660f6f8d'); word(slots[k]+16);
            emit('660f6f95'); word(slots[k]+32);
            if (extended) {
              emit('660f6f9d'); word(slots[k]+48);
              emit('660f6fa5'); word(slots[k]+64);
              if (carrier(t)) { emit('660f6fad'); word(slots[k]+80); }
            }
          }
          return;
        case 'string': {
          if (!formatted || args.length>3 || args.some(a=>a[0]!=='param') ||
              k.reduce((size,h)=>size+h.length/2,11*args.length)>64)
            throw Error('Invalid text bound');
          // Only parameter visits intervene. XMM5..7 retain their values.
          for (const [i,arg] of args.entries()) {
            visit(arg); emit(['660f6fe8','660f6ff0','660f6ff8'][i]);
          }
          emit('660fefc0');
          for (let i=0;i<5;i++) spill();
          emit('31c9'); // ecx is the UTF-8 cursor in the upper 64 bytes
          function append(c) { emit('c6440c10'); bytes.push(c); emit('ffc1'); }
          for (const [i,h] of k.entries()) {
            for (const c of Buffer.from(h,'hex')) append(c);
            if (i===args.length) break;
            const positive=Symbol(),divide=Symbol(),copy=Symbol();
            emit(['660f7ee8','660f7ef0','660f7ef8'][i]);
            emit('85c0'); jump('0f89',positive);
            // Negation modulo 2^32 gives the unsigned magnitude even for MIN.
            emit('f7d8'); append(45);
            mark(positive); emit('4531c0be'); word(10);
            mark(divide); emit('31d2f7f680c2304288140441ffc085c0'); jump('0f85',divide);
            mark(copy); emit('41ffc8428a140488540c10ffc14585c0'); jump('0f85',copy);
          }
          // Atomic byte charge. Publish only after the entire charge fits.
          emit('418d040a39f8'); jump('0f87','limit');
          emit('4189c2660f6ec1');
          emit('660f6f4c2410660f6f542420660f6f5c2430660f6f642440');
          for (let i=0;i<5;i++) drop();
          return;
        }
        case 'input':
          if (!input) throw Error('Undeclared input');
          // The only Bytes value is the fixed snapshot. Carry its length.
          emit('418b442424'); return scalar();
        case 'length': return visit(args[0]);
        case 'byte':
          visit(args[0]); spill(); visit(args[1]); low();
          // movd zero extends eax. Unsigned comparison rejects negatives
          // and EOF before any payload read, even inside nested calls.
          emit('3b0424'); jump('0f83','bounds'); drop();
          emit('410fb6440428'); return scalar();
        case 'empty': return clearCollection();
        case 'map': case 'filter': {
          const mapping=op==='map';
          visit(args[0]); spill(true);
          // Fresh owned builder below the immutable receiver.
          clearCollection(); spill(true);
          const [routine,owner,target,steps,dest]=sites[site++];
          if (routine!==id || owner!==k[0] || target!==k[1] || (mapping?dest:owner)!==t ||
              steps.length>fields.get(t)[1]) throw Error('Builder site mismatch');
          for (const [i,offset] of steps) {
            const next=Symbol();
            emit('837c24'); bytes.push(span,i); jump('0f86',end);
            if (pairs && (mapping!==pairMap || fields.get(owner)[3][i]!==offset ||
                fields.get(fields.get(owner)[0])?.length!==2))
              throw Error('Invalid pair builder site');
            if (borrow) packedCall(target,i);
            else {
              readReceiver(offset);
              if (!pairs) scalar();
              spill();
              emit('b8'); word(i); scalar(); spill();
              peak=Math.max(peak,depth*16+16+peaks[target]);
              jump('e8',target);
              drop(); drop();
            }
            low();
            if (!mapping) { emit('85c0'); jump('0f84',next); }
            emit('4183eb01'); jump('0f82','storage');
            if (mapping) {
              // Every live input produces exactly one value, including false.
              // Both layouts use the same fixed displacement at this index.
              if (offset!==fields.get(t)[3][i]) throw Error('Map destination mismatch');
              // Scalar destinations leave the zeroed upper word untouched.
              const record=pairMap && fields.has(fields.get(t)[0]);
              emit(record?(nestedMap?'660f7f4424':'660fd64424'):'894424'); bytes.push(offset); emit('ff0424');
              continue;
            }
            // At most i earlier successes. Bound the internal write cursor
            // before indexing the result and reload the original value.
            emit('8b042483f8'); bytes.push(i); jump('0f87','capacity');
            if (pairs) {
              readReceiver(offset); // MOVQ preserves the checked count in eax.
              emit('660fd644c408'); // movq [rsp+rax*8+8],xmm0
            } else {
              readReceiver(offset,true);
              emit('894c8404');
            }
            emit('ff0424');
            mark(next);
          }
          mark(end); reloadCollection();
          drop(true); return drop(true);
        }
        case 'repeat': {
          visit(args[0]); spill(); visit(args[1]);
          const [routine,type,target,control]=sites[site++],kind=argumentKind(t);
          if ((pairInput && !variable) || (!input && version!=='RepeatSlots1') || routine!==id || type!==t || target!==k ||
              control[0]!=='repeat' || control[1]!==slotBytes(kind) ||
              control[2]!==0 || control[3]!==4 || control[4]!==(variable?8:10000))
            throw Error('Invalid repeat site');
          // Unsigned comparison rejects negative counts too. Keep the
          // seed/result in XMM registers across the loop test.
          if (variable) emit('833c2408');
          else { emit('813c24'); word(10000); }
          jump('0f87','limit');
          emit('c7442404'); word(0);
          if (commits?.[target] || reuse?.[target]) {
            const replace=reuse?.[target];
            const count=control[1],index=count+control[3];
            if (kind!=='carrier'||count!==96||(replace&&replace[1]!==t))
              throw Error('Generation region');
            // Pin one private seed. No borrowed address survives the call.
            spill(kind);
            mark(alt);
            emit('8b4424'); bytes.push(index);
            emit('3b4424'); bytes.push(count); jump('0f83',end);
            peak=Math.max(peak,depth*16+32+peaks[target]);
            jump('e8',target);
            if (replace) {
              // The helper and callback have returned. All read-only aliases
              // are dead. Change only the head of the private seed copy.
              emit('660f7f0424');
            } else {
              const [state,,,cap,,[head,len,first,stride,limit,cursor]]=commits[target];
              if (state!==t||head!==0||stride!==4||first+cap*stride>count||limit!==count||cursor!==index)
                throw Error('Generation append span');
              emit('8b4424'); bytes.push(len); emit('83f8'); bytes.push(cap);
              jump('0f83','capacity');
              emit('660f7f0424660f7e4c84'); bytes.push(first);
              emit('ff4424'); bytes.push(len);
            }
            emit('ff4424'); bytes.push(index);
            jump('e9',alt);
            mark(end);
            reloadCollection(); emit('660f6f6c2450');
            drop(kind); return drop();
          }
          mark(alt); emit('8b4424043b0424'); jump('0f83',end);
          // One pinned state generation. The index already lives in
          // the control block above it. Retire only after XMM copy-out.
          spill(kind);
          if (!borrow) { scalar(); spill(); }
          peak=Math.max(peak,depth*16+(borrow?16:0)+16+peaks[k]);
          jump('e8',k);
          if (!borrow) drop();
          drop(kind);
          emit('ff442404'); jump('e9',alt);
          mark(end); return drop();
        }
        case 'fold': case 'any': case 'all': {
          const folding=op==='fold';
          visit(args[0]); spill(true);
          if (folding) visit(args[1]); // seed even when empty, carried in xmm0
          const [routine,owner,target,steps]=sites[site++];
          if (routine!==id || owner!==k[0] || target!==k[1]) throw Error('Callback site mismatch');
          if (variable) {
            if ((!folding && op!=='all') || steps.length!==8 || span!==80 ||
                steps.some(([i,offset],j)=>i!==j || offset!==8+8*i || fields.get(owner)[3][i]!==offset))
              throw Error('Invalid runtime lanes');
            // Private cursor in the detached receiver's padding. No callback
            // receives the receiver. At most byte 71 is loaded, by value.
            if (!folding) { emit('b8'); word(1); scalar(); }
            emit('c7442404'); word(0);
            mark(alt);
            emit('8b4424043b0424'); jump('0f83',end);
            emit('83f808'); jump('0f83','bounds');
            if (folding) spill();
            emit('f30f7e44c4'); bytes.push(folding?24:8);
            spill(); scalar(); spill();
            peak=Math.max(peak,depth*16+16+peaks[target]);
            jump('e8',target);
            drop(); drop();
            if (folding) drop();
            else { low(); emit('85c0'); jump('0f84',end); }
            emit('ff442404'); jump('e9',alt);
            mark(end); return drop(true);
          }
          for (const [i,offset] of steps) {
            // Stop before loading an absent lane. Keep the receiver live
            // below the by-value arguments across the direct call.
            emit('833c24'); bytes.push(i); jump('0f86',alt);
            if (folding) spill(); // accumulator shifts receiver up by 16
            if (borrow) packedCall(target,i);
            else {
              if (pairs) {
                // Nested slots carry a whole aligned block. Flat pairs use MOVQ.
                if (op!==(pairMap?'all':pairFilter?'fold':'any') || fields.get(owner)[3][i]!==offset) throw Error('Invalid pair lane');
                emit(nestedMap?'660f6f4424':'f30f7e4424'); bytes.push(offset+(folding?16:0));
              } else { emit('8b4424'); bytes.push(offset+(folding?16:0)); scalar(); }
              spill();
              emit('b8'); word(i); scalar(); spill();
              peak=Math.max(peak,depth*16+16+peaks[target]);
              jump('e8',target);
              drop(); drop();
            }
            if (folding) drop();
            else { low(); emit('85c0'); jump(op==='any'?'0f85':'0f84',end); }
          }
          mark(alt);
          if (!folding) { emit('b8'); word(op==='any'?0:1); scalar(); }
          mark(end); return drop(true);
        }
        case 'size': visit(args[0]); low(); return scalar();
        case 'push': case 'at': {
          const [,capacity,,offsets]=fields.get(k);
          const push=op==='push';
          visit(args[0]); spill(wide); visit(args[1]);
          const packed=pairs && fields.has(fields.get(k)[0]);
          if (!packed || !push) emit('660f7ec1'); // pair push keeps both fields in xmm0
          if (push) {
            emit('8b042483f8'); bytes.push(capacity); jump('0f83','capacity');
            emit('8d50014129d3'); jump('0f82','storage'); // charge length+1
            emit('891424'); // update only the owned spill
          } else {
            emit('3b0c24'); jump('0f83','bounds'); // unsigned rejects negative
          }
          // The source integer is never an address or displacement.
          for (const [i,offset] of offsets.entries()) {
            const next=Symbol();
            emit(push?'83f8':'83f9'); bytes.push(i); jump('0f85',next);
            if (nestedMap && packed) emit(push?'660f7f4424':'660f6f4424');
            else if (packed) emit(push?'660fd64424':'f30f7e4424');
            else emit(push?'894c24':'8b4424');
            bytes.push(offset);
            jump('e9',end); mark(next);
          }
          emit('0f0b'); mark(end);
          if (push) reloadCollection();
          else if (!packed) scalar();
          return drop(wide);
        }
        case 'variant': {
          const [,tag,payload,start,width]=fields.get(t)[k];
          if (width!==undefined) {
            // PayloadSlots1 reserves lane zero for the tag. A left shift
            // discards only the proven zero high lane of a flat form.
            const size=payload===null?0:fields.has(payload)?4*fields.get(payload).length:4;
            if (tag!==k || width!==size || size>12 || start!==(size?4:null) ||
                args.length!==Number(size>0) || (size && args[0][1]!==payload))
              throw Error('Invalid payload span');
          }
          if (!args.length) { emit('b8'); word(k); return scalar(); }
          visit(args[0]);
          emit('660f73f804'); // shift canonical payload up one lane
          emit('b8'); word(k); emit('660f6ec8660febc1'); // merge low tag
          return;
        }
        case 'match':
          visit(args[0]); low();
          for (const [,tag,payload] of fields.get(k)) {
            const next=Symbol();
            emit('83f8'); bytes.push(tag); jump('0f85',next);
            if (payload) {
              emit('660f73d804'); spill();
              slots.push(-16*depth);
            }
            visit(args[tag+1]);
            if (payload) { slots.pop(); drop(); }
            jump('e9',end); mark(next);
          }
          // Only checked constructors can supply subjects. Fail closed
          // on an impossible tag, without any payload load or jump table.
          emit('0f0b'); return mark(end);
        case 'construct':
          if (direct && (args.length===1 || carrier(t))) {
            // One whole scalar block, optionally followed by an entire
            // collection. Preserve the first child across arbitrary calls.
            visit(args[0]); low(); scalar();
            if (args.length===1) return;
            spill();
            visit(args[1]);
            // XMM0..4 -> XMM1..5 from high to low, then restore the head.
            emit('660f6fec660f6fe3660f6fda660f6fd1660f6fc8');
            emit('660f6f0424'); return drop();
          }
          if (carrier(t)) {
            clearCollection(); emit('660fefed'); spill('carrier');
            visit(args[0]); low(); emit('890424');
            visit(args[1]);
            // Copy all five aligned blocks into the reserved tail.
            emit('660f7f442410660f7f4c2420660f7f542430660f7f5c2440660f7f642450');
            reloadCollection(); emit('660f6f6c2450'); return drop('carrier');
          }
          emit('660fefc0'); spill();
          args.forEach((child,i)=>{
            visit(child);
            const [,,start,width=4]=fields.get(t)[i];
            for (let j=0;j<width;j+=4) {
              if (j) emit('660f73d804'); // consume the next child lane
              low(); emit('898424'); word(start+j);
            }
          });
          emit('660f6f0424'); return drop();
        case 'field': {
          visit(args[0]);
          const [,,start,width=4]=fields.get(k[0])[k[1]];
          if (carrier(k[0]) && k[1]===1) {
            if (start!==16 || width!==80) throw Error('Invalid projection');
            // Shift low to high so each source survives until read.
            return emit('660f6fc1660f6fca660f6fd3660f6fdc660f6fe5');
          }
          if (width===4) {
            emit('660f70c0'); bytes.push(start/4); low(); return scalar();
          }
          // Move the child to lane zero and clear all trailing siblings.
          if (start) { emit('660f73d8'); bytes.push(start); }
          if (width<16) {
            emit('660f73f8'); bytes.push(16-width);
            emit('660f73d8'); bytes.push(16-width);
          }
          return;
        }
        case 'if':
          visit(args[0]); low(); emit('85c0'); jump('0f84',alt);
          visit(args[1]); jump('e9',end); mark(alt); visit(args[2]); return mark(end);
        case 'call': {
          const edge=transfers?.[k];
          if (edge && (id!==edge[0] || depth!==0)) throw Error('Forwarding scope');
          for (const [i,child] of args.entries()) {
            if (edge && edge[2][i][1]!==null) {
              // A direct parameter still costs one visit. Reserve its
              // original width only in the conservative stack certificate.
              charge();
              depth+=edge[2][i][3]/16;
              peak=Math.max(peak,16*depth);
            } else { visit(child); spill(argumentKind(child[1])); }
          }
          if (wide) peak=Math.max(peak,depth*16+16+peaks[k]);
          jump('e8',k);
          for (let i=args.length-1;i>=0;i--) {
            if (edge && edge[2][i][1]!==null) depth-=edge[2][i][3]/16;
            else drop(argumentKind(args[i][1]));
          }
          return;
        }
        case 'not': visit(args[0]); low(); emit('83f001'); return scalar();
      }
      visit(args[0]); spill(); visit(args[1]);
      emit('660f7ec18b0424'); drop();
      switch (op) {
        case 'div':
          emit('85c9'); jump('0f84','division'); emit('83f9ff'); jump('0f85',alt);
          emit('3d00000080'); jump('0f84','overflow'); mark(alt); emit('99f7f9'); break;
        case 'lt': case 'eq':
          emit(op==='lt'?'39c80f9cc00fb6c0':'39c80f94c00fb6c0'); break;
        case 'add': case 'sub': case 'mul':
          emit({add:'01c8',sub:'29c8',mul:'0fafc1'}[op]); jump('0f80','overflow'); break;
        default: throw Error('Unsupported form operation');
      }
      scalar();
    }
    if (heads.has(id)) {
      // This private continuation returns only the staged first field.
      // Keep the old head spill in the conservative stack certificate.
      charge();
      visit(body[3][0]); low(); scalar();
      peak=Math.max(peak,16);
      charge(); charge(); // tail field, old-record parameter
    } else if (commits?.[id]) {
      const [,,,[head,tail]]=body;
      const [,collection,,cap]=commits[id];
      if (bindings[id][0]!=='repeat'||fields.get(collection)[1]!==cap)
        throw Error('Generation callback');
      charge(); // construct
      visit(head); low(); scalar(); spill();
      // Resolve the tail to the pinned immutable slot. These three visits
      // cannot fault except for fuel. The item can still read the old state.
      charge(); charge(); charge(); // push, field, parameter
      // Charge the omitted five-block copy in the conservative certificate.
      depth+=5; peak=Math.max(peak,16*depth);
      visit(tail[3][1]);
      depth-=5;
      emit('8b452083f8'); bytes.push(cap); jump('0f83','capacity');
      emit('8d50014129d3'); jump('0f82','storage');
      emit('660f6fc8660f6f0424'); drop();
    } else visit(body);
    if (wide && peak!==peaks[id]) throw Error('Stack peak mismatch');
    if (depth || slots.length!==calls[id][0].length) throw Error('Unbalanced slots');
    emit('5dc3');
  }
  if (sites && site!==sites.length) throw Error('Unused callback site');
  if (bytes.length>65536) throw Error('Form text limit');
  const text=Buffer.from(bytes);
  for (const [key,at] of refs) {
    if (!labels.has(key)) throw Error('Unknown branch');
    text.writeInt32LE(labels.get(key)-at-4,at);
  }
  return elf(text);
}

// Same fixed ELF container as linux-x64.js, kept separate from scalar dispatch.
function elf(text) {
  const names = '\0.text\0.symtab\0.strtab\0.note.GNU-stack\0execute\0';
  const symbols = 64 + 5 * 64;
  const strings = symbols + 2 * 24;
  const start = Math.ceil((strings + names.length) / 16) * 16;
  const object = Buffer.alloc(start + text.length);
  const half = (at,n) => object.writeUInt16LE(n,at);
  const word = (at,n) => object.writeUInt32LE(n,at);
  const wide = (at,n) => object.writeBigUInt64LE(BigInt(n),at);
  object.write('\x7fELF\x02\x01\x01',0);
  half(16,1); half(18,62); word(20,1); wide(40,64);
  half(52,64); half(58,64); half(60,5); half(62,3);

  function section(i,name,type,flags,offset,size,align) {
    const p = 64 + i * 64;
    word(p,names.indexOf(name)); word(p+4,type); wide(p+8,flags);
    wide(p+24,offset); wide(p+32,size); wide(p+48,align);
  }
  section(1,'.text',1,6,start,text.length,16);
  section(2,'.symtab',2,0,symbols,48,8);
  word(232,3); word(236,1); wide(248,24); // string table, first global, stride
  section(3,'.strtab',3,0,strings,names.length,1);
  section(4,'.note.GNU-stack',1,0,start,0,1);
  word(symbols+24,names.indexOf('execute'));
  object[symbols+28] = 0x12; // global function
  half(symbols+30,1); wide(symbols+40,text.length);
  object.write(names,strings);
  text.copy(object,start);
  return object;
}
// Body1 supplies only a symbolic tree and closed substitution requests.
// The Mono1 layout gate binds the expanded program to the checked source
// before the direct encoder sees it.
function compileBody(source,wire,target) {
  if (target!=='linux-x64') throw Error('Unsupported target');
  return encode(source,require('./form-body').expand(wire),target,monoLayout);
}

function compileSourceBody(source,wire,target) {
  if (target!=='linux-x64') throw Error('Unsupported target');
  return encode(source,require('./form-source').bind(source,wire),target,monoLayout);
}

module.exports={
  compileSourceBody,compileBody,
  compileTagged(source,wire,target) {
    if (target!=='linux-x64') throw Error('Unsupported target');
    const concrete=require('./form-source').tagged.bind(source,wire);
    return encode(source,concrete,target,require('./form-payload-layout').taggedLayout);
  },
  compileLastUseText:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').directTextLayout,true,true,true,true),
  compileForwardText:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').directTextLayout,true,true,true),
  compileGenerationText:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').directTextLayout,true,true),
  compileBorrowText:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').directTextLayout,true),
  compileDirectText:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').directTextLayout),
  compileText:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').textLayout),
  compileInput:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').inputLayout),
  compileRepeat:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').repeatLayout),
  compileModuleRepeat:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').moduleRepeatLayout),
  compileBatch:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').batchLayout),
  compileModuleBatch:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').moduleBatchLayout),
  compileSixteen:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').sixteenLayout),
  compileModuleSixteen:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').moduleSixteenLayout),
  compileRecords:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').recordLayout),
  compileModuleRecords:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').moduleRecordLayout),
  compileMap:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').mapLayout),
  compileModuleMap:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').moduleMapLayout),
  compileFilter:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').filterLayout),
  compileModuleFilter:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').moduleFilterLayout),
  compileModuleFold:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').moduleFoldLayout),
  compileFold:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').foldLayout),
  compileNestedMap:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').nestedMapLayout),
  compilePairInput3:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').pairInput3Layout),
  compilePairInput2:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').pairInput2Layout),
  compilePairInput:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').pairInputLayout),
  compilePairMap:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').pairMapLayout),
  compilePairFilter:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').pairFilterLayout),
  compilePairAny:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').pairAnyLayout),
  compileAny:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').anyLayout),
  compileAll:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').allLayout),
  compileWide:(source,wire,target)=>encode(source,wire,target,require('./form-wide-layout').layout),
  compileCollection:(source,wire,target)=>encode(source,wire,target,require('./form-collection-layout').layout),
  compilePayload:(source,wire,target)=>encode(source,wire,target,require('./form-payload-layout').layout),
  compileElement:(source,wire,target)=>encode(source,wire,target,require('./form-element-layout').layout),
  compileComposed(source,wire,target) {
    if (target!=='linux-x64') throw Error('Unsupported target');
    const concrete=require('./form-source').composed.bind(source,wire);
    return encode(source,concrete,target,require('./form-nested-layout').composedLayout);
  },
  compileNested:(source,wire,target)=>encode(source,wire,target,require('./form-nested-layout').layout),
  compile:(source,wire,target)=>encode(source,wire,target,layout),
  compileMono:(source,wire,target)=>encode(source,wire,target,monoLayout),
  compileGrant:(source,wire,target)=>encode(source,wire,target,grantLayout),
  compileSelector:(source,wire,target)=>encode(source,wire,target,selectorLayout)
};
