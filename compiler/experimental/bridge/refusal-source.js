'use strict';

// Private system-only projection of the frozen scalar components. Keep all
// original helpers and their declaration order. No selector in parseScalar.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const hash=b=>createHash('sha256').update(b).digest('hex');
function slice(source,pin) {
  assert.equal(hash(source),pin);
  const lines=source.toString().split('\n');
  return (a,b=a)=>lines.slice(a-1,b).join('\n');
}
function profiles({parse,root}) {
  const p=slice(parse,'a2ab97fbe19250391955f0b2c5c939930291342881c34c970181e9d7f1bebf70');
  const r=slice(root,'c466748b9522dccd9ae0d22071c0e9ee8262534634e43c7f67beb0a9e2d2dde9');
  const source=(...parts)=>Buffer.from(parts.join('\n')+'\n');
  // Reserve abort. Only the single literal token 2 is admissible.
  // Count its node even though tag 13 encodes both visits.
  const refusalParse=source(p(1,160).replace('{put(28,1)}','{bad()}'),
    '    if eq(key(),1130068){',
    '     node() put(2,50) next() put(7,sub(d(),1)) put(4,13) emit()',
    '    }else{',p(161,174),'    }',p(175,289),p(291),
    p(293,299).replaceAll('{put(28,1)}','{bad()}'),p(306,308),
    ' scan() result() expr()',p(312,317),p(319),
    ' if get(10){}else{bad()} put(4,5) emit() put(4,0) emit()',
    ' while eq(ch(),97){decl()} if n(){}else{bad()} put(33,n())',
    p(328,329),p(344,349));
  // MOV eax zero extends the private result. The normal result path
  // sign extends Int32. Target the common RSP restore at text+58.
  const refusalRoot=source(r(1,141).replace('get(0),264','get(0),248'),
    '  if eq(v(),13){',
    '   if add(eq(d(),16),eq(get(7),63)){bad()}else{}',
    '   put(7,add(get(7),1)) fuel()',
    '   put(3,184) emit() put(5,-2147483645) word()',
    '   put(3,233) emit() put(5,sub(58,add(get(2),73))) word()',
    '  }else{',r(142,180),'  }',r(181,283),
    ' if eq(byte(),5){}else{bad()}',r(288,290),r(303,317));
  return {refusalParse,refusalRoot};
}
module.exports={profiles};
