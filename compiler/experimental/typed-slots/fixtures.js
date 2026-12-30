'use strict';
const { IR_VERSION,fromScalarIR } = require('../../../ir/schema');
const { optimizeModule } = require('../../../ir/optimizer');
const { lower } = require('../../scalar');
const { cases } = require('../../scalar-cases');
const { run } = require('../../../runelle/pure');
const literal = (id,value,cost=1,type='Int') => ({ op:'const',id,type,value,cost });
const copy = (id,src,cost=0,type='Int') => ({ op:'copy',id,type,src,cost });
const binary = (op,id,lhs,rhs,cost=1) =>
  ({ op,id,lhs,rhs,cost,type:['eq','lt'].includes(op)?'Bool':'Int' });
const charge = cost => ({ op:'charge',cost });
const arm = (instructions,value) => ({ instructions,terminator:{kind:'yield',value} });
const choose = (id,cond,yes,no,cost=1) => ({ op:'if',id,type:'Int',cond,then:yes,else:no,cost });
function entry(instructions,value,returnType='Int') {
  return {version:IR_VERSION,entry:0,functions:[{name:'main',params:[],returnType,
    body:{instructions,terminator:{kind:'return',value}}}]};
}
function shared(flag,inner) {
  return entry([
    literal('base',7,2),binary('mul','square','base','base',3),
    copy('alias','square',4),literal('zero',0,0),
    literal('take',flag,1,'Bool'),copy('cond','take',0,'Bool'),
    literal('inner',inner,1,'Bool'),
    choose('chosen','cond',arm([
      binary('add','twice','alias','square',2),
      choose('nested','inner',arm([],'twice'),
        arm([binary('div','bad','square','zero',2)],'bad'),1)
    ],'nested'),arm([charge(3)],'base'),2),
    binary('sub','out','chosen','alias',1)
  ],'out');
}
function boundary() {
  const steps = [literal('n0',-7)];
  for (let i=1;i<32;i++) steps.push(copy('n'+i,'n'+(i-1),1));
  return entry([...Array.from({length:32},()=>charge(1)),...steps],'n31');
}
function nested(n) {
  let part=arm([],'v');
  for(let i=0;i<n;i++) part=arm([choose('r'+i,'t',part,arm([],'v'))],'r'+i);
  return entry([literal('v',9),literal('t',1,0,'Bool'),...part.instructions],part.terminator.value);
}
function fixed() {
  const faults=[literal('max',2147483647),literal('one',1),literal('zero',0)];
  const overflow=binary('add','over','max','one',3);
  const division=binary('div','bad','one','zero',7);
  const rows=[
    ['shared',shared(1,1),49],['capture',shared(0,0),-42],
    ['nested fault',shared(1,0),'Division'],
    ['unused overflow',entry([...faults,overflow,division],'one'),'Overflow'],
    ['unused division',entry([...faults,division,overflow],'one'),'Division'],
    ['last tick',entry([literal('x',1,10000),copy('y','x')],'y'),1],
    ['trailing charge',entry([literal('x',1,10000),charge(1)],'x'),'Limit'],
    ['large cost',entry([charge(127),literal('x',-13,128),literal('y',4,0),
      binary('div','q','x','y',0)],'q'),-3],
    ['alias names',entry([literal('constructor',-1),copy('__proto__','constructor',1),
      binary('lt','lt1','__proto__','constructor'),
      {op:'not',id:'out',type:'Bool',operand:'lt1',cost:0}],'out','Bool'),true],
    ['eq',entry([literal('x',0),binary('eq','same','x','x')],'same','Bool'),true],
    ['32 slots',boundary(),-7],['four levels',nested(4),9],
  ];
  for (const [index,[raw,want]] of cases.entries()) {
    const source=/^(program|system)\b/.test(raw)?raw:'program '+raw;
    const mod=fromScalarIR(lower(source));
    if (mod.functions.length!==1) continue;
    let actual;
    try { actual=run(source); } catch(e) { if (!e.detail) throw e; actual=e.detail.code; }
    require('node:assert/strict').equal(actual,want);
    rows.push(['scalar '+index,mod,want],['optimized '+index,optimizeModule(mod).module,want]);
  }
  return rows;
}
module.exports={ fixed,entry,literal,copy,charge,boundary,nested,shared };
