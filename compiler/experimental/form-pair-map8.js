'use strict';
// Closed operation over the existing PairInput3 frame. Do not widen the
// statistics compiler or accept a transport-provided graph or descriptor.
const {parse}=require('../../runelle/pure');
function check(ok){if(!ok)throw Error('Unsupported PairMap8 shape');}
function lowerBody(source,operation){
  const any=operation==='any',filter=operation==='filter';
  check(typeof source==='string'&&source.length<=8192);
  const p=parse(source);
  check(p.hasInput && !p.hasStrings && !p.hasTraits && !p.hasGenerics && !p.hasConstants &&
    !p.hasWards && p.data.size===3 && p.functions.size===(any?5:6));
  const [[record,d],[items,r],[totals,o]]=p.data;
  check(d.kind==='struct' && d.members.size===2 && r.kind==='collection' && o.kind==='collection' &&
    r.element===record && r.capacity===8 && o.element==='Int' && o.capacity===8);
  const fields=[...d.members].map(([key,m],i)=>{
    check(m.index===i && m.type===(i?'Int':'Bool'));
    return [key,m.type];
  });
  const defs=[[record,fields],[items,record,8],[totals,'Int',8]];
  check([record,items,totals,...fields.map(f=>f[0])].every(x=>/^[a-zA-Z_]\w{0,23}$/.test(x)));
  check(Buffer.byteLength(JSON.stringify(defs))<=188);
  const routines=[...p.functions.values()];
  // Use parser object identity. Require exact original argument and
  // result types, function order and closed references to earlier bodies.
  function walk(n,id){
    const args=(n.args||[]).map(x=>walk(x,id));
    if(n.fn){
      const k=routines.indexOf(n.fn);
      check(k>=0 && k<id);
      return [n.kind,k,...args];
    }
    if(n.kind==='param'||n.kind==='field')return [n.kind,n.index,...args];
    if(n.kind==='const')return [n.kind,n.value];
    return [n.kind,...args];
  }
  const functions=routines.map((f,id)=>{
    check(!f.requires.length&&!f.ensures.length);
    return [f.types,f.body.type,walk(f.body,id)];
  });
  functions.push([[],p.root.type,walk(p.root,routines.length)]);
  const a=['param',0],b=['param',1],c=x=>['const',x],byte=x=>['byte',['input'],x];
  const lane=i=>byte(['add',a,c(i)]);
  const expected=[
    [['Int'],'Int',['if',['lt',a,c(128)],a,['sub',a,c(256)]]],
    [['Int'],'Int',['add',['mul',['call',0,lane(3)],c(16777216)],
      ['add',['mul',lane(2),c(65536)],['add',['mul',lane(1),c(256)],byte(a)]]]],
    [['Int'],record,['construct',['eq',byte(a),c(1)],['call',1,['add',a,c(4)]]]],
    [[items,'Int'],items,['push',a,['call',2,['add',c(4),['mul',b,c(8)]]]]],
    [[record,'Int'],'Int',['if',['field',0,a],['add',['field',1,a],b],c(0)]],
    [['Int','Int','Int'],'Int',['add',a,b]],
    [[], 'Int',['fold',5,['map',4,['repeat',3,byte(c(3)),['empty']]],c(0)]]
  ];
  if(filter||any){
    const score=['add',['field',1,a],b];
    expected.splice(4,3,
      [[record,'Int'],'Bool',['if',['field',0,a],['lt',c(0),score],c(0)]],
      [['Int',record,'Int'],'Int',['add',a,['field',1,b]]],
      [[], 'Int',['fold',5,['filter',4,['repeat',3,byte(c(3)),['empty']]],c(0)]]);
  }
  if(any)expected.splice(5,2,[[],'Bool',['any',4,['repeat',3,byte(c(3)),['empty']]]]);
  check(JSON.stringify(functions)===JSON.stringify(expected));
  return JSON.stringify([any?'PairAny8':filter?'PairFilter8':'PairMap8',defs,functions]);
}


// Independent visit-by-visit interpreter of the admitted syntax tree.
// Results include only scalar state. The probe separately checks scratch.
function interpreter(wire,bytes){
  const fs=JSON.parse(wire)[2];
  return function evaluate(fuel=10000){
    check(Number.isInteger(fuel)&&fuel>=0&&fuel<=10000);
    let spent=0;
    function visit([op,...xs],env){
      if(spent===fuel)throw 'Limit';
      spent++;
      const go=n=>visit(n,env),call=args=>visit(fs[xs[0]][2],args);
      switch(op){
        case 'const':return xs[0];
        case 'param':return env[xs[0]];
        case 'field':return go(xs[1])[xs[0]];
        case 'input':return bytes;
        case 'byte':{
          const data=go(xs[0]),i=go(xs[1]);
          check(i>=0&&i<data.length);
          return data[i];
        }
        case 'if':return go(xs[0])?go(xs[1]):go(xs[2]);
        case 'construct':return xs.map(go);
        case 'empty':return [];
        case 'push':return [...go(xs[0]),go(xs[1])];
        case 'call':return call(xs.slice(1).map(go));
        case 'repeat':{
          const n=go(xs[1]);let state=go(xs[2]);check(n<=8);
          for(let i=0;i<n;i++)state=call([state,i]);
          return state;
        }
        case 'any':return go(xs[1]).some((row,i)=>call([row,i]));
        case 'filter':return go(xs[1]).filter((row,i)=>call([row,i]));
        case 'map':return go(xs[1]).map((row,i)=>call([row,i]));
        case 'fold':return go(xs[1]).reduce((v,x,i)=>call([v,x,i]),go(xs[2]));
        case 'eq':return go(xs[0])===go(xs[1]);
        case 'lt':return go(xs[0])<go(xs[1]);
        default:{
          check(['add','mul','sub'].includes(op));
          const x=go(xs[0]),y=go(xs[1]),v=op==='add'?x+y:op==='mul'?x*y:x-y;
          if((v|0)!==v)throw 'Overflow';
          return v;
        }
      }
    }
    try{return {value:visit(fs.at(-1)[2],[]),spent};}
    catch(fault){if(fault!=='Limit'&&fault!=='Overflow')throw fault;return {fault,spent};}
  };
}
function profile(operation){
  const lower=source=>lowerBody(source,operation);
  const validate=(source,wire)=>check(wire===lower(source));
  function prepare(source,wire,frame){
    validate(source,wire);
    const codec=require('./form-pair-input')[operation+'8'](source);
    return interpreter(wire,codec.unpack(frame).bytes);
  }
  return Object.freeze({lower,validate,prepare});
}
module.exports=Object.freeze({...profile('map'),filter8:profile('filter'),any8:profile('any')});
