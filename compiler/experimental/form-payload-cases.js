'use strict';
const token=require('node:fs').readFileSync(require('node:path').join(__dirname,'../../token.runelle'),'utf8');
// This file feeds the native fixture runner. Bind the exact checked-in source
// before deriving any controls or sending it through qualification.
const digest=require('node:crypto').createHash('sha256').update(token.replaceAll('\r\n','\n')).digest('hex');
if (digest!=='20f309970b429c3ffcd0c21839b4922be954091eb0c5949a38af3e9291ea9743')
  throw Error('Unexpected token fixture');
const spell=`system form Core(mana:Int,ready:Bool,tier:Int)
element Rune(Empty,Flag:Bool,Power:Core)
art cast(x:Rune)->Int{return match(x){
Power(c)->if c.ready {mul(c.tier,10)}else{c.mana},Empty()->div(1,0),Flag(b)->if b {1}else{0}}}
return cast(generate Rune.Power(generate Core(7,true,25)))`;
const twin=`program struct A(n:Int) struct B(n:Int) enum E(L:A,R:B)
fn pick(e:E)->Int{return match(e){L(x)->x.n,R(y)->sub(0,y.n)}}
return add(pick(E.L(A(9))),pick(E.R(B(4))))`;
const live=`program struct P(x:Int,y:Int) enum E(N,V:P)
fn flip(p:P)->P{return P(p.y,p.x)}
fn pack(p:P)->E{return E.V(flip(p))}
fn sum(x:Int,y:Int)->Int{return add(x,y)}
fn read(e:E)->Int{return match(e){N()->0,V(a)->
  add(a.x,match(pack(a)){N()->div(1,0),V(b)->sum(b.x,add(a.y,b.y))})}}
return read(E.V(P(7,9)))`;
const joined=`program struct P(x:Int,y:Bool) enum E(N,V:P)
fn unpack(e:E)->P{return match(e){N()->P(div(1,0),false),V(p)->p}}
return unpack(E.V(P(11,true))).y`;
const word='Token.Word(Span(8,5))';
let deep='program struct P(x:Int) enum E(N,V:P) fn f0(e:E)->Int{return match(e){N()->0,V(x)->x.x}} ';
for (let i=1;i<=12;i++) deep+='fn f'+i+'(e:E)->Int{return add(f'+(i-1)+'(e),f'+(i-1)+'(e))} ';
deep+='return f12(E.V(P(1)))';
const cases=[
  [token,5],[token.replace(word,'Token.End()'),0],[token.replace(word,'Token.Number(12)'),2],
  [token.replace(word,'Token.Number(9)'),1],[token.replace('span.width','span.start'),8],
  [token.replace('8,5','0,-2147483648'),-2147483648],[token.replace('8,5','0,2147483647'),2147483647],
  [token.replace('8,5','div(1,0),add(2147483647,1)'),'Division'],
  [token.replace('8,5','add(2147483647,1),div(1,0)'),'Overflow'],
  [token.replace('span.width','0').replace('8,5','8,div(1,0)'),'Division'],
  [spell,250],[spell.replace('7,true','7,false'),7],
  [spell.replace('Power(generate Core(7,true,25))','Empty()'),'Division'],
  [spell.replace('Power(generate Core(7,true,25))','Flag(true)'),1],
  [spell.replace('7,true,25','7,true,2147483647'),'Overflow'],
  [twin,5],[live,32],[joined,true],[joined.replace('E.V(P(11,true))','E.N()'),'Division'],
  [deep,'Limit']
];
module.exports={cases,token,spell,twin,deep};
