'use strict';
// Runs only a locally built fixture binary. No network keys, persistent store
// or package execution. All publisher keys are generated before requests.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const {startIndex}=require('../tools/stage6/registry/local-index.cjs');

async function check() {
  const exe=path.resolve(process.argv[2]);
  const ca=path.resolve('ca.pem');
  await exec('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout','server.key','-out',ca]);
  let fault;
  const tls={cert:fs.readFileSync(ca),key:fs.readFileSync('server.key')};
  const server=await startIndex([{name:'math',version:'1.0.0',files:{
    'lib.runelle':'module math\nexport fn answer() -> i64 { return 42 }\n'}}],
    {tls,serial:3,testFault:url=>fault && url.endsWith(fault.endpoint) && fault.kind});
  try {
    fs.copyFileSync(server.keys.get('math'),'math.pem',fs.constants.COPYFILE_EXCL);
    const call=(cert=ca)=>exec(exe,['update','math','1.0.0','unused','math.pem',
      new URL(server.origin).port,'--test-loopback'],{timeout:10000,
      env:{...process.env,SSL_CERT_FILE:cert,SSL_CERT_DIR:path.resolve('empty')}});
    fs.mkdirSync('empty');
    await assert.rejects(call(path.resolve('missing')),e=>e.code===1 && /download rejected/.test(e.stderr));
    assert.equal(server.requests.length,0);
    assert.equal((await call()).stdout.trim(),'verified');
    for (const [endpoint,kind,reason] of [['signed-index','expired',/expired/],
      ['signed-index','rollback',/rollback/],['signed-index','tamper',/publisher signature/],
      ['archive','tamper',/archive integrity/]]) {
      fault={endpoint,kind};
      await assert.rejects(call(),e=>e.code===1 && !e.stdout && reason.test(e.stderr));
    }
    console.log('PASS native runtime HTTPS, Ed25519, signed expiry/serial, SHA256 archive in memory only');
  } finally { await server.close(); }
}
check().catch(e=>{ console.error(e); process.exitCode=1; });
