'use strict';
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync,spawnSync} = require('node:child_process');
const {bootstrapHostRc6} = require('../tools/ci/package-stage6-release');

test('Stage-6 signed registry client on loopback', {
  skip: process.platform !== 'linux' || process.arch !== 'x64', timeout: 240000,
}, t => {
  const env = {PATH:'/usr/bin:/bin',LC_ALL:'C'};
  const cwd = path.resolve(__dirname,'../tools/stage6/registry');
  const runtime = process.env.RUNELLE_RUNTIME_SRC;
  if (runtime && !path.isAbsolute(runtime)) throw new Error('RUNELLE_RUNTIME_SRC must be absolute');
  if (!runtime && spawnSync('pkg-config',['--exists','libcurl >= 7.85.0','libcrypto >= 3'],{env}).status !== 0)
    return t.skip('optional libcurl >= 7.85 and OpenSSL >= 3 development files required');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'registry-native-'));
  try {
    const rc6 = process.env.RUNELLE_RC6 || bootstrapHostRc6(tmp,env,{...env,PATH:'/nonexistent'});
    for (const name of ['semver','bundle','solver']) {
      const bin = path.join(tmp,name);
      execFileSync('c++',['-std=c++17','-Wall','-Wextra','-Werror',name+'-test.cpp','-lcrypto','-o',bin],{cwd,env});
      execFileSync(bin,[],{env});
    }
    execFileSync('sh',['build.sh'],{cwd,env:{...env,RUNELLE_RC6:rc6,OUT:tmp,RUNELLE_RUNTIME_SRC:runtime}});
    const args = ['fixture.cjs',path.join(tmp,'runelle2-registry')];
    if (runtime) {
      const dyn = execFileSync('readelf',['-d',args[1]],{env,encoding:'utf8'});
      if (!dyn.includes('libssl.so.3') || dyn.includes('libcurl')) throw new Error('unexpected transport dependencies');
      args.push('--runtime-tls');
    }
    const result = execFileSync(process.execPath,args,
      {cwd,env,timeout:60000,encoding:'utf8'});
    t.diagnostic(result.trim());
  } finally {
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});
