'use strict';
const {min,max,trusted}=require('./corpus');
const example=trusted('pair.runelle','be2c58161172c141a644fa29c7f5bdcc4d5894a89c668ec006081b05f187f611');
const rows=Object.freeze([[83,2],[-83,2],[83,-2],[-83,-2],[max,1],[min,1],
  [32767,-32768],[-32767,-32768],[0,32767],[min,-1],[1,0],[0,0]].map(Object.freeze));
const source=(x,y)=>example.replace('split(83,2)','split('+x+','+y+')');
const payload=JSON.stringify({sources:rows.map(([x,y])=>source(x,y)),fuel:10000});
module.exports={rows,source,payload};
