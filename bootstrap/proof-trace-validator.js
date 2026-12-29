'use strict';
const assert=require('node:assert/strict');
const {K}=require('./proof-trace');
const eq=(a,b,label)=>assert.equal(a,b,label);
function parseTrace(bytes,source,raw,{expectedMode=1,eventCap=1024}={}){
  eq(bytes.subarray(0,4).toString('hex'),'50543100','trace magic/version');
  eq(bytes.readInt32LE(4),expectedMode,'trace mode');
  eq(bytes.readInt32LE(8),raw.length,'raw length');
  if(expectedMode!==1){eq(bytes.length,12,'disabled trace has no sidecar payload');return null;}
  const len=bytes.readInt32LE(12),count=bytes.readInt32LE(16);
  eq(len,source.length,'exact source length');assert.ok(count>0&&count<=eventCap,'event cap');
  eq(bytes.length,20+len+32*count,'complete fixed-record output');
  eq(bytes.subarray(20,20+len).toString('latin1'),source,'exact source identity');
  const events=[];
  for(let i=0;i<count;i++){
    const e=Array.from({length:8},(_,j)=>bytes.readInt32LE(20+len+32*i+4*j));
    assert.ok(e[0]>=1&&e[0]<=24&&e[1]>=0&&e[2]>=e[1]&&e[2]<=len&&e[3]>=0&&e[3]<=raw.length,'event bounds');
    events.push(e);
  }
  return events;
}
const tokenId=t=>{
  if(t==='Int')return 255;
  if(/^\d+$/.test(t))return 0;
  if(/^[a-z]+$/.test(t))return [...t].reduce((n,c)=>32*n+c.charCodeAt(0)-96,0)+256;
  return t.charCodeAt(0);
};
const arithmetic={add:1412,sub:20386,mul:14252};
const immediate=new Set(['add','sub','mul','band']);
const builtins=new Map([['read',0],['get',1],['write',1],['abort',1],['add',2],['sub',2],['mul',2],['band',2],['shr',2],['put',2],['eq',2],['lt',2]]);
function decode(raw){
  assert.equal(raw[12],0xe9,'entry jump');eq(raw.subarray(17,26).toString('hex'),'b90300000041ff5720','shared trap');
  const starts=new Set([17]),arith=new Map(),guards=new Set(),calls=new Map(),jumps=new Map(),cond=new Map(),targets=[];
  const hex=raw.toString('hex');
  const rx=/(?:5356574156415541ff57(?:00|08|10|18|20)415d415e5f5e5b|b90300000041ff5720|5389c3|5689c6|5789c7|39d00f(?:85|8d)[0-9a-f]{8}|(?:e8|e9|0f84|0f80|b8|b9)[0-9a-f]{8}|(?:05|2d|25|69c0)[0-9a-f]{8}|79[0-9a-f]{2}|4889e5|8b45(?:10|18|20|28|80|88|90|98|a0|a8|b0|b8|c0|c8|d0|d8|e0|e8|f0|f8)|8945(?:80|88|90|98|a0|a8|b0|b8|c0|c8|d0|d8|e0|e8|f0|f8)|(?:03|2b|23|0faf)45(?:80|88|90|98|a0|a8|b0|b8|c0|c8|d0|d8|e0|e8|f0|f8)|89(?:c1|c2|d1|c3|c6|c7|d8|f0|f8)|(?:01|29|21)(?:d0|d8|f0|f8)|0faf(?:c2|c3|c6|c7)|41ff(?:cd|ce|c6)|41ff5720|39d0|0f94c0|0f9cc0|0fb6c0|d3e8|85c0|c2[0-9a-f]{4}|50|55|58|59|5b|5d|5e|5f|c3)/gy;
  let pc=26;
  while(pc<raw.length){
    const at=pc;starts.add(at);rx.lastIndex=pc*2;
    const m=rx.exec(hex);assert.ok(m,'unsupported trace proof instruction at '+pc);
    const ins=m[0];pc+=ins.length/2;
    let op;
    if(ins.startsWith('05')||/^(?:01(?:d0|d8|f0|f8)|0345)/.test(ins))op=1412;
    if(ins.startsWith('2d')||/^(?:29(?:d0|d8|f0|f8)|2b45)/.test(ins))op=20386;
    if(ins.startsWith('69c0')||ins.startsWith('0faf'))op=14252;
    if(op)arith.set(pc,op);
    if(ins.startsWith('0f80')){eq(pc+raw.readInt32LE(pc-4),17,'overflow target');assert.ok(arith.has(at),'detached guard');guards.add(at);}
    else if(ins.startsWith('e8')){const t=pc+raw.readInt32LE(pc-4);calls.set(at,t);targets.push(t);}
    else if(ins.startsWith('e9')){const t=pc+raw.readInt32LE(pc-4);jumps.set(at,t);targets.push(t);}
    else if(/^(?:0f84|39d00f(?:85|8d))/.test(ins)){const t=pc+raw.readInt32LE(pc-4);cond.set(pc-4,t);targets.push(t);}
    else if(ins.startsWith('79')){targets.push(pc+raw.readInt8(pc-1));}
  }
  const entry=17+raw.readInt32LE(13);targets.push(entry);
  for(const t of targets)assert.ok(starts.has(t),'non-boundary control target '+t);
  return {entry,arith,guards,calls,jumps,cond,starts};
}
function validate(source,raw,events){
  const ts=[...source.matchAll(/[a-z]+|Int|\d+|[^\s]/g)].map(m=>({v:m[0],p:m.index,end:m.index+m[0].length}));
  const D=decode(raw);let pos=0,i=0,art=0,artEnd=26,params=[],root=0;
  const env=new Map(),scope=[],controls=[],artByName=new Map(),arts=[];
  const seenGuards=new Set(),seenCalls=new Set(),seenConds=new Set(),seenEdges=new Set();
  const now=()=>ts[pos]?.p??source.length, peek=()=>ts[pos]?.v;
  function take(t){const x=ts[pos++];eq(x?.v,t,'source token');return x;}
  function evt(kind,start,end,fields={},ctx=art){
    const id=++i,e=events[id-1];assert.ok(e,'missing event '+id);
    eq(e[0],kind,'kind event '+id);eq(e[1],start,'source start event '+id);eq(e[2],end,'source end event '+id);
    eq(e[7],ctx,'art semantic ID event '+id);
    for(const [k,v] of Object.entries(fields))eq(e[k],v,'event '+id+' field '+k);
    return {id,e,pc:e[3]};
  }
  function literal(){
    const t=ts[pos++],neg=t.v==='-',n=neg?ts[pos++]:t;
    assert.ok(/^\d+$/.test(n.v),'literal');
    return {v:Number(n.v)*(neg?-1:1),start:t.p,end:n.end,guardPos:n.p};
  }
  function atomIsLiteral(){return peek()==='-'||/^\d+$/.test(peek()??'');}
  function expression(parent=0){
    const first=ts[pos],start=first.p,begin=evt(K.EXPR_BEGIN,start,start,{4:parent,5:tokenId(first.v),6:0});
    const id=begin.id;let type=0,node;
    if(atomIsLiteral()){
      const l=literal();evt(K.LITERAL,l.start,l.end,{4:id,5:l.v,6:0});
      node={id,kind:'literal',value:l.v};
    }else{
      const name=ts[pos++].v;
      if(peek()!=='('){
        if(env.has(name)){const a=env.get(name);evt(K.LOCAL,start,now(),{4:id,5:a.id,6:a.slot});node={id,kind:'local',decl:a.id,slot:a.slot};}
        else {const at=params.indexOf(name);assert.ok(at>=0,'unknown source local');evt(K.PARAM,start,now(),{4:id,5:params.length-at,6:0});node={id,kind:'param',ordinal:at};}
      }else{
        take('(');
        let guardPos=null,args=[];
        if(peek()!==')'){
          args.push(expression(id));
          while(peek()===','){
            take(',');
            if(args.length===1&&immediate.has(name)&&atomIsLiteral()){
              const l=literal(),e=evt(K.DIRECT_LITERAL,l.start,l.end,{4:id,5:l.v,6:0});
              guardPos=l.guardPos;args.push({id:e.id,kind:'literal',value:l.v,start:l.start,end:l.end,type:0});
            }else if(args.length===1&&immediate.has(name)&&env.has(peek())&&ts[pos+1]?.v===')'){
              const t=ts[pos++],a=env.get(t.v),e=evt(K.DIRECT_LOCAL,t.p,now(),{4:id,5:a.id,6:a.slot});guardPos=t.p;
              args.push({id:e.id,kind:'local',decl:a.id,slot:a.slot,start:t.p,end:now(),type:0});
            }else args.push(expression(id));
          }
        }
        if(builtins.has(name)){
          eq(args.length,builtins.get(name),'builtin arity');let guard=null;
          if(arithmetic[name]!==undefined){
            const g=evt(K.GUARD,guardPos??now(),guardPos??now(),{4:id,5:arithmetic[name]});
            assert.ok(!seenGuards.has(g.pc),'duplicate arithmetic site');seenGuards.add(g.pc);
            eq(D.arith.get(g.pc),arithmetic[name],'arithmetic site/op');
            eq(g.e[6],D.guards.has(g.pc)?1:0,'actual JO presence');
            guard={id:g.id,pc:g.pc,op:name,present:g.e[6]===1,art};
          }
          if(name==='eq'||name==='lt')type=63;
          node={id,kind:'builtin',op:name,args,guard};
        }else{
          const a=artByName.get(name);assert.ok(a,'unknown direct art');
          eq(args.length,a.arity,'call arity');
          const c=evt(K.CALL,now(),now(),{4:id,5:a.pc,6:a.id});
          assert.ok(!seenCalls.has(c.pc),'duplicate call site');seenCalls.add(c.pc);
          eq(D.calls.get(c.pc),a.pc,'exact native direct-call destination');
          node={id,kind:'call',target:a.id,args,callId:c.id,pc:c.pc};
        }
        take(')');
      }
    }
    const end=evt(K.EXPR_END,start,now(),{4:id,5:type,6:0});
    assert.ok(end.pc>=begin.pc,'expression native extent');
    return {...node,start,end:now(),type,art};
  }
  function enter(){const p=scope.at(-1)?.id??0,e=evt(K.SCOPE_BEGIN,now(),now(),{4:p,5:0,6:0});scope.push({id:e.id,declared:[]});return e;}
  function leave(){
    const s=scope.pop(),kills=[];assert.ok(s,'scope underflow');
    for(const name of [...s.declared].reverse()){
      const a=env.get(name),e=evt(K.KILL,now(),now(),{4:a.slot,5:a.id,6:0});kills.push({decl:a.id,event:e.id,slot:a.slot});env.delete(name);
    }
    const e=evt(K.SCOPE_END,now(),now(),{4:s.id,5:0,6:0});return {scope:s.id,exit:e.id,kills};
  }
  function statements(){
    const body=[];
    while(peek()!=='}'&&peek()!=='return'){
      const t=peek(),start=now();
      if(t==='bind'||t==='var'||t==='set'){
        take(t);const name=ts[pos++].v;take('=');const value=expression();eq(value.type,0,'scalar initializer');
        if(t==='set'){
          const a=env.get(name);assert.ok(a?.mutable,'invalid lexical set');const e=evt(K.SET,start,now(),{4:a.slot,5:a.id,6:0});
          body.push({kind:'set',id:e.id,decl:a.id,slot:a.slot,value});
        }else{
          assert.ok(!env.has(name),'live name shadowing');
          const slot=env.size+1,d=evt(K.DECL,start,now(),{4:slot,5:t==='var'?1:0,6:tokenId(name)});
          env.set(name,{id:d.id,slot,mutable:t==='var'});scope.at(-1).declared.push(name);
          body.push({kind:'decl',id:d.id,slot,mutable:t==='var',value});
        }
      }else if(t==='if'||t==='while'){
        const parent=controls.at(-1)?.id??0,b=evt(K.CONTROL_BEGIN,start,start,{4:parent,5:tokenId(t),6:0});
        controls.push(b);take(t);const condition=expression();
        const q=evt(K.CONTROL_BODY,now(),now(),{4:b.id,6:0});
        const hole=q.e[5];assert.ok(D.cond.has(hole),'condition relocation site');seenConds.add(hole);
        if(t==='while'){
          eq(raw.subarray(hole+4,hole+18).toString('hex'),'41ffcd7909b90600000041ff5720','exact loop tick immediately after condition');
          eq(q.pc,hole+18,'loop body PC');
        }else eq(q.pc,hole+4,'if body PC');
        take('{');enter();const first=statements(),firstExit=leave();take('}');
        const edge=evt(K.CONTROL_EDGE,now(),now(),{4:b.id,5:0,6:0});seenEdges.add(edge.pc);
        assert.ok(D.jumps.has(edge.pc),'edge relocation site');
        let other=null,second=null;
        if(t==='if'){
          other=evt(K.CONTROL_ELSE,now(),now(),{4:b.id,5:0,6:0});take('else');take('{');enter();const stmts=statements(),exit=leave();take('}');second={...exit,stmts};
        }
        const end=evt(K.CONTROL_END,now(),now(),{4:b.id,5:0,6:0});
        eq(D.cond.get(hole),other?other.pc:end.pc,'condition false edge');
        eq(D.jumps.get(edge.pc),other?end.pc:b.pc,'join/backedge target');
        controls.pop();body.push({kind:t,id:b.id,condition,first:{...firstExit,stmts:first},second,end:end.id});
      }else {const value=expression();body.push({kind:'expr',id:value.id,value});}
    }
    return body;
  }
  take('system');take('limit');assert.ok(/^\d+$/.test(ts[pos++].v));take('mut');
  while(peek()==='art'){
    const start=take('art').p,name=ts[pos++].v;
    take('(');params=[];
    if(peek()!==')'){do{params.push(ts[pos++].v);take(':');take('Int');if(peek()!==',')break;take(',');}while(true);}
    take(')');take('-');take('>');take('Int');
    const a=evt(K.ART_BEGIN,start,now(),{4:tokenId(name),5:params.length,6:artEnd},0);
    eq(a.e[6],artEnd,'monotonic definition PC');assert.ok(D.starts.has(artEnd),'art entry boundary');
    art=a.id;artByName.set(name,{id:art,pc:artEnd,arity:params.length});
    take('{');enter();const stmts=statements();take('return');
    const value=expression(),ret=evt(K.ART_RETURN,now(),now(),{4:art,5:value.type,6:0});
    const exit=leave();arts.push({id:art,name,arity:params.length,body:{...exit,stmts},return:{id:ret.id,value}});
    const finish=evt(K.ART_END,now(),now(),{4:art,5:0,6:0});artEnd=finish.pc;
    take('}');art=0;params=[];eq(env.size,0,'lexical cleanup');
  }
  if(peek()==='return'){
    const start=now(),r=evt(K.ROOT_BEGIN,start,start,{4:0,5:0,6:0},0);art=r.id;root=r.pc;
    take('return');const value=expression();const end=evt(K.ROOT_END,now(),now(),{4:art,5:0,6:0});arts.push({id:art,name:'!root',arity:0,body:{scope:0,exit:0,kills:[],stmts:[]},return:{id:end.id,value}});eq(end.pc,raw.length,'root extent');art=0;
  }
  eq(pos,ts.length,'complete source parse');eq(i,events.length,'unexpected extra or missing trace events');
  eq(scope.length,0,'scope stack');eq(controls.length,0,'control stack');eq(env.size,0,'lexical stack');
  eq(D.entry,root||artByName.get('main')?.pc,'exact entry target');
  eq(seenGuards.size,D.arith.size,'all arithmetic sites recorded');
  eq(seenCalls.size,D.calls.size,'all call sites recorded');
  eq(seenConds.size,D.cond.size,'all conditional control edges recorded');
  eq(seenEdges.size,D.jumps.size,'all unconditional CFG edges recorded');
  return {events:i,arithmetic:seenGuards.size,guards:D.guards.size,calls:seenCalls.size,controls:seenConds.size,ir:{version:1,arts}};
}
module.exports={parseTrace,validate};
