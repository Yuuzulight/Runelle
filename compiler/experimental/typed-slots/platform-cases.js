'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {portable,linux,cross}=require('./platform-cases.json');
const host=process.platform+'-'+process.arch;
const owned=Object.values(linux).flat();
const crossName=name=>'cross-target checked source and fuel: '+name;
function inventory(platform){
  assert(['linux-x64','win32-x64','darwin-x64','darwin-arm64'].includes(platform));
  assert.deepEqual([portable.length,owned.length,cross.length],[37,14,14]);
  const names=[...portable,...cross.map(crossName),...(platform==='linux-x64'?owned:[])];
  assert.equal(new Set(names).size,names.length);
  return names;
}
function linuxOnly(file,name,body){
  assert(Object.hasOwn(linux,file)&&linux[file].includes(name),'Unassigned Linux test: '+name);
  if(host==='linux-x64')test(name,body);
  else console.log('Linux x64 required by matrix, outside this host: '+name);
}
module.exports={inventory,linuxOnly,crossName};
