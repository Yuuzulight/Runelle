'use strict';
// Refine a Borrow1 whole-state return into an append transaction. All
// incoming bindings retain their borrowed origins. Only the immediate
// repeat caller can own the seed copy and publish a new generation.
const borrow=require('./form-borrow');
const resolve=require('./form-module-reference');
const json=JSON.stringify;

function plan(source,wire) {
  const [,defs,fs,digest]=JSON.parse(wire);
  const [, , ,roles]=JSON.parse(borrow.plan(source,wire));
  const sequences=new Map(defs.filter(d=>d.length===3).map(([name,t,c])=>[name,[t,c]]));
  const rows=fs.map(([,type,[op,, ,args]],id)=>{
    if (roles[id]?.[0]!=='repeat'||roles[id][4]!==6||op!=='construct') return null;
    const tail=args[1],receiver=tail[3][0];
    if (tail[0]!=='push'||receiver[0]!=='field'||json(receiver[2])!==json([type,1])||
        json(receiver[3])!==json([['param',type,0,[]]])) return null;
    const [element,cap]=sequences.get(tail[1]);
    return [type,tail[1],element,cap,['xmm0','xmm1'],[0,16,20,4,96,100],'after-return'];
  });
  const text=json(['Generation1',digest,rows]);
  verify(source,wire,text);
  return text;
}

// Recover roles, immediate old-state origin and physical write set from
// the checked source, independently of the wire pattern matcher.
function verify(source,wire,text) {
  const [,digest,,roles]=JSON.parse(borrow.plan(source,wire));
  const p=resolve(source),fs=[...p.functions.values(),{body:p.root}];
  const expected=fs.map(({body:n,types},id)=>{
    const role=roles[id];
    if (role?.[0]!=='repeat'||n.kind!=='construct') return null;
    const [,push]=n.args;
    if (push.kind!=='push') return null;
    const [field,item]=push.args;
    if (field.kind!=='field'||field.index!==1||field.args[0].kind!=='param'||
        field.args[0].index!==0) return null;
    const carrier=p.data.get(types[0]),collection=p.data.get(field.type);
    const [head,tail]=carrier.members.values();
    const [state,index]=role[2],bytes=state[2],length=bytes-80,first=length+4;
    if (types[0]!==field.args[0].type||types[0]!==n.type||head.type!==n.args[0].type||
        tail.type!==field.type||collection.element!==item.type||bytes!==96||
        state[1]!==16||index[1]!==16+bytes+4||role[4]!==6||
        first+4*collection.capacity>bytes) throw Error('Invalid generation span');
    return [n.type,field.type,item.type,collection.capacity,['xmm0','xmm1'],
      [0,length,first,4,bytes,index[1]-16],'after-return'];
  });
  if (text!==json(['Generation1',digest,expected])) throw Error('Invalid generation plan');
}
module.exports={plan,verify};
