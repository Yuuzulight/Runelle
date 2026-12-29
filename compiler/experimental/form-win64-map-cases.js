'use strict';
const prefix='program\nstruct Sample(code:Int)\ncollection Samples(Sample,16)\ncollection Values(Int,16)\n';
function fixture(codes,at,delta=48){
  const fn='fn value(s:Sample,i:Int)->Int { return sub(s.code,'+delta+') }\n';
  const receiver='Samples()'+codes.map(n=>'.push(Sample('+n+'))').join('');
  const op=at===null?'size()':'at('+at+')';
  return {source:prefix+fn+'return '+receiver+'.map(Values,value).'+op+'\n',codes,at,delta};
}
const min=-2147483648,max=2147483647;
const mapped=[
  fixture([55,51,57],1),fixture([55,51,57],0),fixture([55,51,57],2),
  fixture([55,51,57],3),fixture([55,51,57],-1),fixture([55,51,57],null),
  fixture([],null),fixture([],0),fixture([],min),fixture([48],0),
  fixture([47],null),fixture([47,58],1),fixture([min+48,max],0),fixture([min+48,max],1),
  fixture([55,51,57],max),fixture([min],-1),fixture([55,min],0),fixture([55,51,min],null),
  fixture([min,55,min],2),fixture([1,2,3],2,'i'),fixture([8,5,2],1,'i'),
  fixture([min,min],0,'i'),fixture([max],0,-1),fixture([7,0],1,min),
  fixture([0,-1,-2],2,max),fixture([12,23],0,0)
];
module.exports={fixture,mapped};
