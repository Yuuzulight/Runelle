'use strict';
// Closed offline replay. Manifest data cannot supply a command or path.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {join} = require('node:path');
const {profiles,host} = require('./manifest');
const extended = process.argv[2]==='--extended';
assert.deepEqual(process.argv.slice(2),extended?['--extended']:[]);
assert.equal(process.platform+'-'+process.arch,host);
const mode = extended?'extended':'quick';
const root = join(__dirname,'../../..');
const opts = {cwd:root,encoding:'utf8',timeout:300000,
  env:{PATH:'/usr/bin:/bin',LC_ALL:'C',GIT_NO_LAZY_FETCH:'1'}};
for (const key of ['repeats','forms','match']) {
  const {revision,tree} = profiles[key];
  const id = execFileSync('/usr/bin/git',['--no-replace-objects','rev-parse','--verify',
    revision+'^{tree}'],opts).trim();
  assert.equal(id,tree,key);
}
function check(key,entry,args) {
  const out = execFileSync(process.execPath,[join(__dirname,entry),...args],opts);
  const stats = JSON.parse(out);
  assert.deepEqual(stats,profiles[key][mode],key);
  console.log(JSON.stringify({profile:key,...stats}));
}
const tail = extended?['--extended']:[];
check('scalar','run.js',[mode]);
check('repeats','structured/run.js',tail);
check('forms','structured/run.js',['--local-forms',...tail]);
check('match','structured/run.js',['--local-match',...tail]);
