'use strict';

// Zero parameters and an empty lexical base at each arm. With one
// live binding, the only address reachable in local() is cell 3700.
function armSource(lines) {
  return [
    ...lines.slice(244,255).map(line=>line.replace('add(3699,get(41))','3700')),
    ...lines.slice(255,263).map(line=>line.replace('param()', 'bad()')),
    ...lines.slice(263,271).map(line=>line.replace('get(add(3800,sp()))','0').replace('add(get(40),get(80))','get(40)')),
    ...lines.slice(355,360),
    'if get(40) { bad() } else {}',
    lines[362],lines[363],lines[364].replace('add(local(),slot())','local()'),lines[365],
    'number()',lines[368],lines[370],lines[371].replace('add(3700,get(40))','3700'),lines[372],
    '} else { bad() } } else { bad() }',
    'if eq(tok(),1412) {} else { bad() } put(8,tok()) push() scan()',
    'if eq(tok(),40) { scan() } else { bad() }',
    'if lt(256,tok()) {} else { bad() } put(8,tok()) push() scan() value() pop()',
    'if eq(tok(),44) { scan() } else { bad() } put(4,80) emit() number() binary()',
    lines[334],'pop() return 0 }',
  ];
}
module.exports=armSource;

// Two-slot specialization of the same declaration, live name search,
// frame-relative value load and lexical release. Select literal cells
// only, with no indirect service address supplied by the source.
module.exports.dual=function dual(lines,outer=false,init=false) {
  const compare=cell=>[lines[248].replace('add(3699,get(41))',cell),...lines.slice(249,252)];
  const publish=cell=>lines[371].replace('add(3700,get(40))',cell);
  return [
    ...lines.slice(244,248),
    'if eq(get(41),1) {',...compare('3700'),'} else {',...compare('3701'),'}',
    ...lines.slice(252,255),
    ...lines.slice(255,263).map(line=>line.replace('param()', 'bad()')),
    ...lines.slice(263,271).map(line=>line.replace('get(add(3800,sp()))','0').replace('add(get(40),get(80))','get(40)')),
    'art ref()->Int { if lt(256,tok()) {} else { bad() }',
    'put(8,tok()) push() scan() value() pop() return 0 }',
    ...lines.slice(355,360),
    'if lt(get(40),2) {} else { bad() }',
    lines[362],lines[363],lines[364].replace('add(local(),slot())','local()'),lines[365],
    // The pending name occupies slot zero. Only older names have
    // been published when stmt enters the pinned expr/scalar pair.
    ...(init ? ['put(14,3)',lines[366]] : ['if add(eq(tok(),0),eq(tok(),45)) { number() } else { ref() }']),
    lines[367].replace('add(get(40),get(80))','get(40)'),...lines.slice(368,371),
    'if get(40) {',publish('3701'),'} else {',publish('3700'),'}',lines[372],
    '} else { bad() } } else { bad() } return 0 }',
    outer ? 'art group()->Int {' : 'art group()->Int { stmt() stmt()',
    'if eq(tok(),1412) {} else { bad() } put(8,tok()) push() scan()',
    'if eq(tok(),40) { scan() } else { bad() } ref()',
    'if eq(tok(),44) { scan() } else { bad() } put(4,80) emit() ref() binary()',
    lines[334],'pop() return 0 }',
    ...(outer ? [
      // Specialize the body loop to a declaration prefix and two
      // independent lists of sums. Only main owns the local frame.
      'art begin()->Int { scan() put(14,2)',
      'while eq(tok(),75460) { stmt() }',
      'if get(40) {} else { bad() } return 0 }',
      'art list()->Int { put(43,0)',
      'while eq(tok(),1412) {',
      'if lt(get(43),2) {} else { bad() } group() put(43,add(get(43),1))',
      '} if get(43) {} else { bad() } return 0 }',
    ] : []),
  ];
};
