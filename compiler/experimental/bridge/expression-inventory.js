'use strict';
const assert=require('node:assert/strict');

// Count complete statement, condition and return expressions. A
// nullary call is a one-node tree with one active operator.
module.exports=function inventory(compiler) {
  const tokens=compiler.toString().match(/[a-z]+|Int|-?\d+|[^ \t\r\n]/g);
  const trees=[],arts=new Set(),counts=new Map();
  let i=0,owner;
  const take=t=>assert.equal(tokens[i++],t);
  function expression() {
    const start=i,name=tokens[i++];
    const args=[];
    if (!/^-?\d+$/.test(name)) {
      take('(');
      if (tokens[i]!==')') {
        args.push(expression());
        while (tokens[i]===',') { i++; args.push(expression()); }
      }
      take(')');
      const arity=arts.has(name) ? 0 : ['get','write','abort'].includes(name) ? 1 :
        ['add','sub','mul','shr','band','eq','lt','put'].includes(name) ? 2 : name==='read' ? 0 : -1;
      assert.equal(args.length,arity,name);
      counts.set(name,(counts.get(name)||0)+1);
    } else return {nodes:1,depth:0};
    return {owner,text:tokens.slice(start,i).join(''),nodes:1+args.reduce((n,a)=>n+a.nodes,0),
      depth:1+Math.max(0,...args.map(a=>a.depth))};
  }
  function block(root=false) {
    take('{');
    while (!['return','}'].includes(tokens[i])) {
      if (['if','while'].includes(tokens[i])) {
        const tag=tokens[i++];
        trees.push(expression());
        block();
        if (tag==='if') { take('else'); block(); }
      } else trees.push(expression());
    }
    if (root) { take('return'); trees.push(expression()); }
    take('}');
  }
  take('system');
  while (i<tokens.length) {
    take('art');
    owner=tokens[i++];
    assert(!arts.has(owner));
    arts.add(owner);
    for (const t of ['(',')','-','>','Int']) take(t);
    block(true);
  }
  return {trees,arts,counts};
};

// Closed fixtures only. Project storage operations onto pure functions
// of equal arity. No compiler cell reads or writes are exposed.
module.exports.fixtures=function fixtures() {
  const compiler=require('node:fs').readFileSync(require('node:path').join(__dirname,'../../../bootstrap/compiler.runelle'));
  assert.equal(require('node:crypto').createHash('sha256').update(compiler).digest('hex'),
    '17f5cf7425a112e4391dccf6927462a849cc42d6a42815cb01d408a691f3c26a');
  const {trees,arts,counts}=module.exports(compiler);
  const expr=trees.filter(t=>t.owner==='expr');
  const fit=(rows,n,d)=>rows.filter(t=>t.nodes<=n && t.depth<=d).length;
  const calls=[...arts].reduce((s,name)=>s+(counts.get(name)||0),0);
  assert.deepEqual([arts.size,calls,trees.length,expr.length],[55,617,874,161]);
  assert.deepEqual([fit(trees,7,4),fit(trees,8,4),fit(trees,9,4),fit(trees,9,5)],[844,850,857,859]);
  assert.deepEqual([fit(expr,7,4),fit(expr,9,5)],[158,160]);
  assert.deepEqual([Math.max(...trees.map(t=>t.nodes)),Math.max(...trees.map(t=>t.depth))],[31,5]);
  assert.deepEqual(['put','get','eq','add','sub','mul'].map(k=>counts.get(k)),[266,158,125,96,22,9]);
  console.log('Pinned compiler sizes: 859/874 expressions fit nine nodes and five frames, 160/161 within expr');
  function project(owner,text) {
    assert(trees.some(t=>t.owner===owner && t.text===text));
    return text.replaceAll('put(','f(').replaceAll('get(','g(')
      .replaceAll('sp()','g(x)').replaceAll('pc()','g(y)')
      .replaceAll('tok()','x').replaceAll('ch()','y').replaceAll('shr(','f(');
  }
  const body=project('body','put(14,get(sub(add(99,sp()),1)))');
  const suffix=project('suffix','put(1,add(mul(tok(),32),sub(ch(),96)))');
  const relative=project('main','put(6,sub(pc(),add(get(19),4)))');
  const signature=project('expr','put(add(99,sp()),shr(get(65),3))');
  const packed=project('formal','put(70,add(mul(get(70),64),get(63)))');
  return [
    [body,3],[suffix,97],[relative,40],[signature,4],[packed,0],
    [body,2147483647],[suffix,2147483647],[relative,-2147483648],
    ['f(f(g(x),y),f(x,y))',12], // eight nodes
    ['f(x,f(y,f(x,f(y,x))))',18], // five live arguments
    ['g(g(g(g(g(x)))))',-1], // sixteen compiler cells
    ['f(g(g(g(1))),g(g(g(-2))))',1], // 247 bytes
    ['add(add(x,1),mul(g(y),1))',4],
    ['f(x,f(y,f(x,mul(y,2))))',2147483647],
    ['f(g(add(x,1)),g(mul(y,2)))',2147483647],
    ['sub(mul(g(x),2),add(g(y),1))',2147483647],
  ];
};
