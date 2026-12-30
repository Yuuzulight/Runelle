'use strict';
const example=require('node:fs').readFileSync(require('node:path').join(__dirname,'nested-span.runelle'),'utf8');
const digest=require('node:crypto').createHash('sha256').update(example.replaceAll('\r\n','\n')).digest('hex');
if (digest!=='73e3d7d935924bc518625f2d805322d71479590d9c96517604cb8f88f22840bb')
  throw Error('Unexpected nested-span fixture');
const base='program struct Point(x:Int,y:Int) struct Edge(a:Point,b:Point) collection Edges(Edge,4) ';
const list=n=>'Edges()'+Array.from({length:n},(_,i)=>'.push(Edge(Point('+i+',-1),Point('+(10+i)+','+(20+i)+')))').join('');
const project=(n,i,body='e.b')=>base+'collection Points(Point,4) fn pick(e:Edge,i:Int)->Point{return '+body+
  '} return '+list(n)+'.map(Points,pick).at('+i+').y';
const alias=base+`
fn swap(e:Edge,i:Int)->Edge{return Edge(e.b,e.a)}
fn flip(xs:Edges)->Edges{return xs.map(swap)}
fn inspect(xs:Edges,old:Edges)->Int{
  return add(mul(100,flip(xs).at(1).a.y),old.at(1).b.x)
}
fn twice(xs:Edges)->Int{return inspect(xs,xs)}
return twice(`+list(2)+')';
const distinct=base+`
struct Tag(x:Int,y:Int)
struct Tagged(point:Point,tag:Tag)
collection Labels(Tagged,4)
fn mark(e:Edge,i:Int)->Tagged{return Tagged(e.a,Tag(e.b.y,i))}
fn valid(t:Tagged,i:Int)->Bool{return if eq(t.tag.y,i){eq(t.tag.x,add(t.point.x,20))}else{false}}
return `+list(4)+'.map(Labels,mark).all(valid)';
const reverse='program struct Mark(ok:Bool,n:Int) struct Row(mark:Mark,flag:Bool) collection Rows(Row,4) '+
  'collection Flags(Bool,4) fn read(r:Row,i:Int)->Bool{return if r.mark.ok{r.flag}else{false}} '+
  'return Rows().push(Row(Mark(true,-2147483648),true)).map(Flags,read).at(0)';
const callbacks=base+'collection Values(Int,4) fn get(e:Edge,i:Int)->Int{return e.a.x} '+
  'fn test(x:Int,i:Int)->Bool{return eq(div(1,x),1)} return '+list(2)+'.map(Values,get).all(test)';
const fault=(a,b)=>base+'fn keep(e:Edge,i:Int)->Edge{return e} return Edges().push(Edge(Point(1,'+a+'),Point('+b+',0))).map(keep).at(0).a.x';
const div='div(1,0)',ov='add(2147483647,1)';
// The 3-item seed costs 6. Reusing it for 1021 four-slot pushes plus
// two singleton pushes consumes 4092 slots before the two-item receiver.
let helpers=base+'fn f0(xs:Edges,e:Edge)->Int{return xs.push(e).size()} ';
const four=Array(4).fill('xs.push(e).size()').reduce((a,b)=>'add('+a+','+b+')');
helpers+='fn f2(xs:Edges,e:Edge)->Int{return '+four+'} ';
for (let j=3;j<=9;j++) helpers+='fn f'+j+'(xs:Edges,e:Edge)->Int{return add(f'+(j-1)+'(xs,e),f'+(j-1)+'(xs,e))} ';
const sum=[9,8,7,6,5,4,3,2,0].map(i=>'f'+i+'(xs,e)').concat(['Edges().push(e).size()','Edges().push(e).size()'])
  .reduce((a,b)=>'add('+a+','+b+')');
const storage=helpers+'fn keep(e:Edge,i:Int)->Edge{return e} fn cost(xs:Edges,e:Edge)->Int{return if eq('+sum+
  ',4086){Edges().push(e).push(e).map(keep).size()}else{0}} return cost('+list(3)+',Edge(Point(0,0),Point(0,0)))';
const limit=helpers+'fn keep(e:Edge,i:Int)->Edge{return e} fn cost(xs:Edges,e:Edge)->Int{return add(f9(xs,e),add(f9(xs,e),add(f9(xs,e),f9(xs,e))))} '+
  'return cost('+list(1)+'.map(keep),Edge(Point(0,0),Point(0,0)))';
const cases=[
  [example,true],[example.replace('true,Span(3','false,Span(3'),false],
  [example.replace('Span(3,3)','Span(2147483647,1)'),'Overflow'],
  [example.replace('true,Span(3,3)','false,Span(2147483647,1)'),false],
  [alias,2111],[distinct,true],[reverse,true],[reverse.replace('true,-2147483648','false,-2147483648'),false],
  ...[0,1,2,3].map(i=>[project(4,i),20+i]),
  [project(2,1,'if eq(i,1){e.a}else{e.b}'),-1],
  [project(0,0),'Bounds'],[project(4,4),'Bounds'],[project(2,-1),'Bounds'],[project(5,0),'Capacity'],
  [project(2,0,'if eq(i,1){Point(div(1,0),0)}else{e.a}'),'Division'],
  [callbacks,'Division'],[callbacks.replace('return e.a.x','return add(e.a.x,2)'),false],
  [fault(div,ov),'Division'],[fault(ov,div),'Overflow'],[fault(2,div),'Division'],
  [storage,'Storage'],[limit,'Limit']
];
module.exports={cases,example,alias,distinct,reverse,storage,limit};
