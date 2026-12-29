'use strict';

// Private ELF test support. Neither the stage outputs nor the Runelle
// specializer can be selected by command-line or snapshot input.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {createHash} = require('node:crypto');
const {decode} = require('./hosted');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function disassemble(run,name,base) {
  const output = run('objdump',['-D','-b','binary','-m','i386:x86-64','-Mintel',
    '--no-show-raw-insn',name]).toString();
  const ops = new Map();
  for (const line of output.split('\n')) {
    const m = /^\s*([\da-f]+):\s+(.+)$/.exec(line);
    if (m) ops.set(parseInt(m[1],16),m[2].trim().replace(/\s+/g,' '));
  }
  assert.equal(ops.get(0),'mov r14d,0x200');
  const loads = [];
  for (const [pc,op] of ops) {
    assert(!/\(bad\)|syscall|r15|\(null\)/.test(op));
    if (/^(call|j)/.test(op)) {
      const target = /^(?:call|jmp|je|jne|ja|jae|jns|jno) 0x([\da-f]+)$/.exec(op);
      assert(target && ops.has(parseInt(target[1],16)));
    }
    if (op.includes('[')) loads.push([pc,op]);
  }
  assert.deepEqual(loads,[[base+12,'movzx eax,BYTE PTR [rdi+r13*1+0xc]'],[base+22,'cmp BYTE PTR [rdi+0x6],0x0']]);
  assert.equal(ops.get(base+7),'cmp r13d,esi');
  assert.equal(ops.get(base+10),'jae 0x'+(base+22).toString(16));
  assert.equal(ops.get(base+18),'inc r13d');
  return ops;
}

module.exports = function specialize({raw,pass,specialized},cwd,run,pinned,variant=0) {
  assert([0,1,2,3,4,5,6,7,8].includes(variant));
  const file = ['reader.bin','skip.bin','scan.bin','token.bin','field.bin','decimal.bin','number.bin','prefix.bin','fix.bin'][variant];
  assert.equal(digest(raw),[
    '743d28ab030d33f8f913fb483330d04b5d0c26dcc2407f069e59a9fa3b5b47b4',
    '016d26610622e8b44f686331a34c62b127fb6a4bb9fa132b79790c710ad8816c',
    '4b7de87915683b41d5c775621f63fec51ae10a9aab5f94069b26bcd230877bf6',
    '056a8d36c1d5fedaeac7e946eb12a3f8c559735facd3f31d51cb9a4a34204aff',
    'e87c07d615c6dd5802b3e8a3aaec298383c5287b2ebad7b7fc775b203f7cfeb9',
    '9bc77aff8ac94835ea050299d3e4e03a8cb2891deb6f36a712cd822062eaba20',
    '83374ae92d247e0c135d8a30bca5f370430bf128baf3a765540469716bbe2ef6',
    '383b3ac569f4409b18cf63937bbcf9c42caca2ade61b7ae238f8831c54d77306',
    '6e2a344a1e3e18a16fd1d4c9caeb1279508a3c726e149e3ecfe4b79cce411d7c'][variant]);
  assert.equal(digest(pass),variant === 8 ? '5c27936735857fc5ddf21ea8e74520d33f77b65fcb384637905783f4eba1eee7' :
    variant === 7 ? 'aebe5854d885fb3ace14fb77af19944ba071127c3fd8ab5f312f75546dfe2474' :
    variant === 6 ? 'b0e0cb89e13119e6a1e18a4185ab2203567afea8da6e897e6ab8cdfc01a0376e' :
    variant === 5 ? 'a2c2bfc69cc002f27bf222c51574d7f701d7e70395e7a26a729c3252139c86dc' :
    variant === 4 ? '2ff5622ae457ae70e362d0b545a1dfc4defdabb343d61d84ebd84691f7e0c9d1' :
    variant === 3 ? '4eac3ff990376f6768aa26576e1d19aecaffeba4ca46ff0bc0d7b10a16cb6ade' :
    variant ? '35d6a4e414e732ad1a6cd77cb41ed8ddf2f3ac53504533fa6134ae8c6042ed9c' : '30e1792ca085cff87f43179bdb5cfdf28eb76ab33665cc13a9d99d1c99a5b504');
  let reference = pinned('reader-reference.S','22a2ea84345e3dc4ea2204609e8e22d93f53679f3772fc7b544779b7c418f803');
  if (variant >= 3) {
    reference = reference.slice(0,reference.indexOf('    mov r14d,512')) +
      pinned('token-reference.S','10e4aedb2d76d6c99d7f9bb138de78c43db9e33cfb06d8c199fa3950966d85f3') +
      reference.slice(reference.indexOf('.if !RAW'));
  }
  if (variant >= 4) {
    const [field,trace] = pinned('field-reference.S','cee2b622d29e8dc4e08880a6232bcbfffbeb62051ecc2a1b30397cfef6bf3b76')
      .split('# The common abort and read tail precedes the trace.');
    let body = variant === 4 ? field : field.slice(0,field.indexOf('.Lfield:')) +
      pinned('decimal-reference.S','1743419cf89dd7707154748a13a25bc12dd915355ed4c178b072d7bfcbce5052');
    if (variant >= 6) {
      const [outputs,entry] = pinned('number-reference.S','39f46e2daa4117278120a94f0b1fa148bc0731c0a3d635370191b689f9405744')
        .split('# Insert the pinned digits body here.');
      const digits = body.indexOf('.Ldigits:');
      if (variant === 8) {
        body = body.slice(0,digits)+outputs+
          pinned('fix-reference.S','9c0b991b5434e33248974564699eefea9653f9f5d14c3a6e8c305fa80d9d8a40');
      } else body = body.slice(0,digits)+outputs+body.slice(digits,body.indexOf('.Lmain:'))+
        (variant === 7 ? pinned('prefix-reference.S','c3ae1ecb867a673131d6d42f4382d4f8a3fb62acb884ee6f7198f027de98083f') : entry);
    }
    reference = reference.slice(0,reference.indexOf('.Ldone:')) + '.Ldone:\n' +
      body + reference.slice(reference.indexOf('.if !RAW')) + trace;
  }
  if (variant === 8) reference += pinned('fix-buffer.S','f26a77ae565eed3706a6ca2d7e45f163c1be7b8e4680dd68531a100fca34b9fc');
  else if (variant >= 6) reference += pinned('number-append.S','cde5ebbb07fff49ac2459a1468534e8bf821ddfc67670c4aee85380d95a78f41');
  if (variant === 7) reference = reference.replace('cmp eax,5\n','cmp eax,6\n');
  function assemble(flag) {
    run('as',['--64','--defsym','RAW='+flag,'--defsym','TOKEN='+Number(variant >= 3),
      ...(variant === 1 || variant === 2 ? ['--defsym','SKIP='+variant] : []),'-o','ref.o'],reference);
    assert.match(run('readelf',['-r','ref.o']).toString(),/no relocations/);
    run('objcopy',['-O','binary','-j','.text','ref.o','ref.bin']);
    return fs.readFileSync(join(cwd,'ref.bin'));
  }
  assert.deepEqual(raw,assemble(1));
  decode(raw,true);
  decode(pass,true);
  const expected = assemble(0);
  assert.equal(digest(expected),[
    '72d14528c9ffbdde661ea5d6398e63d75ff85db6e3a17258839886ffd60bc3f9',
    '566c0992ebcc660c19cea4be926b2c5593c856a01fc1f5acc5542f8172ad633b',
    'af54dff990c5aa06919b1223b5651fc9c23b556ef5c1efe3330f0df46ddc0608',
    '6dbf40ef9a21f8dc79447c005585731130fbca050c9011e1ed55d7a62e6cfe50',
    '2319e606fb125d09d44439dd487cf2832be6771399613671efa59f197b8868de',
    '133b79b885c7d968b9d815d1d9d3a40aded015df4ed05110ea186695a6b04165',
    '87a3d2fcbbf846823dd0726a233c0287075b98d2f5e27286b9d730a4fb44d440',
    'c44b7c6c13eab32135e2e4dbbb0e0b57e21eaf07cafac46b383238f76fefdcbc',
    '7f94d055edfe4b7d1973c3905632a19a656a263b988ce56cdae3734a86a109ed'][variant]);
  assert.deepEqual(specialized,expected);
  fs.writeFileSync(join(cwd,file),specialized,{flag:'wx',mode:0o400});
  const instructions = disassemble(run,file,raw.length);
  console.log('Verified native-generated reader instructions',instructions.size);
  return {file,expected,verifyLinked(linked) {
    // 206 bytes through register initialization, then 31 adapter bytes.
    // Profile 3 has no marker extension check.
    const start = 4096+(variant === 8 ? 306 : variant >= 6 ? 301 : variant === 5 ? 266 : variant === 4 ? 258 : variant === 3 ? 183 : 206)+31;
    const text = linked.subarray(start,start+expected.length);
    assert.deepEqual(text,expected);
    fs.writeFileSync(join(cwd,'reader.linked'),text);
    assert.deepEqual(disassemble(run,'reader.linked',raw.length),instructions);
  }};
};
