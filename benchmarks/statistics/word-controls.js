'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');

// Emit only a second scan. Both versions use the very same formatter.
// Require a unique source match for each substitution.
function replace(source,old,next){
  assert.equal(source.split(old).length,2);
  return source.replace(old,next);
}
function scan(file,separator){
  const parts=fs.readFileSync(path.join(__dirname,file),'utf8').replaceAll('\r\n','\n').split(separator);
  assert.equal(parts.length,2);
  return parts[0];
}
module.exports=function generateWords(){
  const c=replace(scan('control.c','FORMAT(cformat)'), 'SCAN(cscan)','SCAN(cword)');
  fs.writeFileSync('cword.c',replace(c,
    'for(W i=n;i<256;i++) if(f->data[i]) return UINT32_MAX;',
    `W i=n;
    while(i%8){
        if(f->data[i]) return UINT32_MAX;
        i++;
    }
    // i is a multiple of 8 <= 256. No load starts past 248.
    for(;i<256;i+=8){
        U word;
        memcpy(&word,f->data+i,sizeof word);
        if(word) return UINT32_MAX;
    }`));
  const rust=replace(scan('control.rs','#[no_mangle]\npub extern "win64" fn rformat'),'fn rscan(','fn rword(');
  fs.writeFileSync('rword.rs',replace(rust,
    'for i in n..256 {if f.data[i]!=0 {return u32::MAX as u64}}',
    `let mut i=n;
    while i%8!=0 {
        // The next multiple of eight is at most 256.
        if unsafe{*f.data.get_unchecked(i)}!=0 {return u32::MAX as u64}
        i+=1;
    }
    while i<256 {
        // i is a multiple of eight at most 248. Frame alignment may be four.
        let word=unsafe{f.data.as_ptr().add(i).cast::<u64>().read_unaligned()};
        if word!=0 {return u32::MAX as u64}
        i+=8;
    }`));
};
