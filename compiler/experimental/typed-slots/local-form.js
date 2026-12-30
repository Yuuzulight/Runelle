'use strict';
const {parse}=require('../../../runelle/pure');
const {IR_VERSION,BINARY_ARITH_OPS,BINARY_CMP_OPS}=require('../../../ir/schema');
const {validateModule}=require('../../../ir/validator');

const scalar=t=>t==='Int'||t==='Bool';

// Only checked source, never a caller-supplied layout, AST or module map.
function lowerData(source,matches) {
  function check(ok){
    if(!ok)throw Error(matches?'Unsupported local match profile':'Unsupported local form profile');
  }
  check(typeof source==='string' && source.length<=8192 && Buffer.byteLength(source)<=8192 &&
    source.isWellFormed() && !source.includes('\0'));
  const p=parse(source);
  check(!p.hasInput&&!p.hasStrings&&!p.hasTraits&&!p.hasWards&&!p.hasGenerics&&!p.hasConstants);
  check(p.data.size>=1 && p.data.size<=4);
  const layouts=new Map();
  for(const [name,d] of p.data) {
    if(matches){
      check(d.kind==='enum' && d.members.size>=2 && d.members.size<=4);
      const variants=[...d.members.values()];
      check(variants.every((v,i)=>v.index===i && (v.type===undefined||scalar(v.type))));
      layouts.set(name,variants);
      continue;
    }
    check(d.kind==='struct' && d.members.size>=1 && d.members.size<=8);
    const fields=[...d.members.values()];
    check(fields.every((f,i)=>f.index===i && scalar(f.type)));
    layouts.set(name,fields);
  }
  const defs=[...p.functions.values()];
  const entry=defs.length;
  check(entry<8);
  defs.push({types:[],body:p.root,index:entry,requires:[],ensures:[]});
  const functions=defs.map((fn,i)=>{
    check(fn.index===i && !fn.requires.length && !fn.ensures.length &&
      fn.types.every(scalar) && scalar(fn.body.type));
    // Lexical param indices after the function arguments are arm-local aliases.
    const bindings=[];
    let next=0;
    function block(node,kind,projection) {
      const instructions=[];
      const result=value(node,instructions,projection);
      return {instructions,terminator:{kind,value:result}};
    }
    // Same pre-order costs as pure.visit and ir/schema.fromScalarIR.
    function value(node,out,projection) {
      const {kind:op,type,args}=node;
      check(projection ? type===projection.name && (op==='if'||op==='construct') : scalar(type));
      function emit(fields,cost=0) {
        const id='v'+next++;
        out.push({op,id,type:projection?.type??type,...fields,cost});
        return id;
      }
      if(op==='const') return emit({value:node.value},1);
      if(op==='param'){
        if(node.index<fn.types.length)return emit({index:node.index},1);
        const binding=bindings[node.index-fn.types.length];
        check(matches && binding?.type===type);
        out.push({op:'charge',cost:1}); // reference visit, never re-evaluate payload
        return binding.id;
      }
      out.push({op:'charge',cost:1});
      if(op==='match'){
        const name=args[0].type,variants=layouts.get(name);
        check(matches && variants && args.length===variants.length+1 &&
          variants.every((v,j)=>node.arities[j]===Number(v.type!==undefined)));
        // Bijection between constructor leaves and tags. No dropped dead arms
        // and no code duplication, including repeat sites inside an arm.
        const seen=new Set();
        const result=value(args[0],out,{name,type,variants,seen,arms:args.slice(1)});
        check(seen.size===variants.length);
        return result;
      }
      if(op==='field') {
        check(!matches);
        const name=args[0].type,index=node.index;
        check(layouts.get(name)?.[index]?.type===type);
        return value(args[0],out,{name,index,type});
      }
      if(op==='if') {
        // Pass the selection into both arms without repeating the field charge.
        return emit({cond:value(args[0],out),then:block(args[1],'yield',projection),
          else:block(args[2],'yield',projection)});
      }
      if(op==='construct') {
        if(matches){
          const tag=node.tag,variant=projection.variants[tag];
          check(variant && !projection.seen.has(tag));
          projection.seen.add(tag);
          const payload=variant.type!==undefined;
          check(args.length===Number(payload));
          if(payload){
            check(args[0].type===variant.type);
            const id=value(args[0],out);
            bindings.push({id,type:variant.type});
          }
          const result=value(projection.arms[tag],out);
          if(payload)bindings.pop();
          return result;
        }
        const fields=layouts.get(type);
        check(projection && fields.length===args.length && fields.every((f,j)=>f.type===args[j].type));
        // Unselected fields still charge, call and trap in positional order.
        const ids=args.map(child=>value(child,out));
        return ids[projection.index];
      }
      const ids=args.map(child=>value(child,out));
      if(op==='not') return emit({operand:ids[0]});
      if(BINARY_ARITH_OPS.has(op)||BINARY_CMP_OPS.has(op)) return emit({lhs:ids[0],rhs:ids[1]});
      check(op==='call'||op==='repeat');
      const callee=node.fn.index;
      check(callee<i && defs[callee]===node.fn);
      return emit(op==='call'?{callee,args:ids}:{callee,count:ids[0],seed:ids[1]});
    }
    return {name:i===entry?'main':'f'+i,params:fn.types.map((type,j)=>({name:'p'+j,type})),
      returnType:fn.body.type,body:block(fn.body,'return')};
  });
  const mod={version:IR_VERSION,entry,functions};
  validateModule(mod);
  return mod;
}
const lowerLocal=source=>lowerData(source,false);
const lowerMatch=source=>lowerData(source,true);
module.exports={lowerLocal,lowerMatch};
