'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {profiles} = require('../manifest');

// Export only the exact reviewed Git tree into a fresh private directory.
// No network fetch, alternate checkout, supplied path or working-tree overlay.
function snapshot(cwd,key) {
  assert(['repeats','forms','match'].includes(key));
  const {revision,tree} = profiles[key];
  const git = (...args) => execFileSync('/usr/bin/git',['--no-replace-objects',...args],
    {cwd:join(__dirname,'../../../..'),maxBuffer:16*1024*1024,timeout:10000,env:{PATH:'/usr/bin:/bin',GIT_NO_LAZY_FETCH:'1'}});
  assert.equal(git('rev-parse','--verify',revision+'^{tree}').toString().trim(),tree);
  const root = join(cwd,'draft');
  fs.mkdirSync(root);
  const files = git('ls-tree','-rz',tree).toString().split('\0').filter(Boolean);
  assert(files.length>100);
  for (const entry of files) assert.match(entry,/^100(644|755) blob [a-f0-9]{40}\t/);
  execFileSync('/usr/bin/tar',['-xf','-'],{cwd:root,input:git('archive','--format=tar',revision),
    timeout:10000,env:{PATH:'/usr/bin:/bin'}});
  for (const entry of files) {
    const [,id,file] = entry.match(/^\d+ blob (\w+)\t(.+)$/);
    const data = fs.readFileSync(join(root,file));
    const actual = createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex');
    assert.equal(actual,id,file);
  }
  return root;
}
module.exports = {snapshot};
