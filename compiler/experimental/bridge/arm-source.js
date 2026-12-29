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
