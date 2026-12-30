'use strict';
// Read-only review. No build, checkout, network, or execution of historical code.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const hash=b=>createHash('sha256').update(b).digest('hex');
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8').replaceAll('\r\n','\n');
const wire=read('review-v1.json');
assert.equal(hash(wire),'36a6a28582b596a65f40e3007f6dd9946d53bb674dede8e991134ee952b2d5e3');
const {scope,base,baseTree,order}=JSON.parse(wire);
const git=(...args)=>execFileSync('git',['--no-replace-objects',...args],
  {cwd:path.resolve(__dirname,'../../..'),encoding:'utf8',timeout:5000});
const resolve=id=>git('rev-parse','--verify',id).trim();
assert.equal(resolve(base+'^{tree}'),baseTree);
let previous=base,count=0;
const digests=new Map();
for(const row of order) {
  assert.equal(row.after,previous);
  assert.equal(resolve(row.head+'^{tree}'),row.tree);
  assert.equal(resolve(row.head+':'+scope.slice(0,-1)),row.subtree);
  const commits=git('rev-list','--reverse','--parents',previous+'..'+row.head).trim().split('\n');
  assert.equal(commits.length,row.commits);
  for(const line of commits) {
    const [id,...parents]=line.split(' ');
    assert.deepEqual(parents,[previous]);
    for(const file of git('diff-tree','-r','--no-commit-id','--name-only','--no-renames',previous,id).trim().split('\n')) {
      assert(file.startsWith(scope) || /^\.github\/workflows\/static-[a-z-]+\.yml$/.test(file),file);
    }
    previous=id;
    count++;
  }
  assert.equal(previous,row.head);
  if(row.manifest) {
    const data=read(row.manifest);
    assert.equal(hash(data),row.sha256);
    assert.equal(git('show',row.head+':'+scope+row.manifest),data);
    const m=JSON.parse(data);
    assert.equal(m.origin,row.after);
    if([310,318].includes(row.pr)) assert.equal(m.baseline,digests.get(304));
    if(row.pr===325) assert.equal(m.runtime,digests.get(318));
    digests.set(row.pr,row.sha256);
  }
}
// Also usable on top of an unrelated staged tree containing these exact files.
for(const file of git('ls-tree','-r','--name-only',previous,'--',scope).trim().split('\n')) {
  const local=file.slice(scope.length);
  assert.equal(read(local),git('show',previous+':'+file),local);
}
console.log(count,'linear commits,',digests.size,'frozen manifests, #325 fixture tree matched');
