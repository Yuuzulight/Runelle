'use strict';
// Generate source units, never IR. The two case-sensitive rate exports
// are imported into different scopes. All leaf paths share Seed.
function graph(shared,left,right,mode) {
  if (![shared,left,right].every(n => Number.isInteger(n) && n>=0) ||
      shared+left+right>3 || !['int','bool','division','overflow'].includes(mode))
    throw Error('Outside graph corpus');
  const libs = ['domain Seed rune enabled:Bool=not(false); rune n:Int=add(2,4); '+
    'export art seed()->Int{return if enabled {n} else {div(1,0)}}'];
  function extend(parent,count,prefix,delta) {
    for (let i=0;i<count;i++) {
      const name = prefix+i, fn = 'lift'+i+prefix;
      libs.push('module '+name+' import '+parent+' const n:Int='+delta+'; '+
        'export fn '+fn+'()->Int{return add('+parent.split('.')[1]+'(),n)}');
      parent = name+'.'+fn;
    }
    return parent;
  }
  const common = extend('Seed.seed',shared,'Base',2);
  const failing = mode==='division' || mode==='overflow';
  const a = extend(common,left,'West',3);
  const b = extend(common,right,'East',5);
  libs.push('module Tax import '+a+' const n:Int='+(failing?0:2)+'; '+
    'export fn rate()->Int{return div('+a.split('.')[1]+'(),n)}');
  libs.push('domain tax access '+b+' rune n:Int='+(failing?2147483647:1)+'; '+
    'export art rate()->Int{return add(invoke '+b.split('.')[1]+'(),n)}');
  libs.push('domain Left access Tax.rate rune enabled:Bool=true; '+
    'export art west()->Int{return if enabled {invoke rate()} else {0}}');
  libs.push('module Right import tax.rate const enabled:Bool=true; '+
    'export fn east()->Int{return if enabled {rate()} else {0}}');
  const reverse = mode==='overflow' || (mode==='bool' && left>0);
  const bool = mode==='bool';
  const entry = 'program import Left.west import Right.east return '+
    (bool?'lt':'sub')+(reverse?'(east(),west())':'(west(),east())');

  // Independent arithmetic and expression counts. A seed call costs
  // four visits, each lift adds three. Rate and wrapper add three each.
  const base = 6+2*shared;
  const west = Math.trunc((base+3*left)/2), east = base+5*right+1;
  const want = failing ? (reverse?'Overflow':'Division') : bool ? (reverse?east<west:west<east) : west-east;
  const cost = 1+ (failing ? 10+3*(shared+(reverse?right:left)) : 20+3*(2*shared+left+right));
  // In import order the first path is contiguous. The second starts
  // back at the common ancestor even when the right call executes first.
  const fork = shared+left+3;
  const edges = [[]];
  for (let i=1;i<libs.length;i++) edges.push([i===fork ? shared : i-1]);
  const roots = [fork-1,libs.length-1];
  edges.push(reverse ? roots.reverse() : roots);
  return {edges,name:[shared,left,right,mode].join('-'),entry,libs,want,cost};
}

function* graphs() {
  for (let s=0;s<=2;s++) for (let l=0;l<=2-s;l++) for (let r=0;r<=2-s-l;r++)
    for (const mode of ['int','bool','division','overflow']) yield graph(s,l,r,mode);
}
module.exports = {graph,graphs};
