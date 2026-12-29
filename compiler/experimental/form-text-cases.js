'use strict';
const {statistics,ascii,bounds,pack}=require('./form-module-cases');
const {scans}=require('./form-input-cases');
const full=pack(statistics,ascii,bounds);
const prefix=statistics.slice(0,statistics.indexOf('fn format'));
function format(template,values='0,0,0') {
  return pack(prefix+'fn print(a:Int,b:Int,c:Int)->String{return "'+template+'"}\nreturn print('+values+')',ascii,bounds);
}
const signed=format('${a}/${b}/${c}','-2147483648,0,2147483647');
const boundary=format('x'.repeat(53)+'${c}','1,2,-2147483648');
const controls=[
  [signed,'-2147483648/0/2147483647'],
  [boundary,'x'.repeat(53)+'-2147483648'],
  [format(''),''],[format('z'.repeat(64)),'z'.repeat(64)],
  [format('🌙${b}é${a}${b}\\n','-12,45,0'),'🌙45é-1245\n'],
  [format('\\u{feff}\\u{0}${a}','-1,2,3'),'\ufeff\0-1'],
  [format('${c}','add(2147483647,1),div(1,0),7'),'Overflow'],
  [format('','div(1,0),byte(input(),0),0'),'Division'],
  [format('${a}','byte(input(),0),div(1,0),0'),'Bounds'],
  [format('${a}','repeat(0,Batch(0,Samples()),readNext).pos,1,2'),'0']
];
module.exports={full,scans,format,signed,boundary,controls};
