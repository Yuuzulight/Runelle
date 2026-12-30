'use strict';
// Compiler-only traversal. The snapshots are fixed data in a separate
// read-only ELF segment. No caller-supplied code, pointers or file input.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {join}=require('node:path');
const {createHash}=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const env={PATH:'/usr/bin:/bin',LC_ALL:'C'};
const hash=b=>createHash('sha256').update(b).digest('hex');
function tools(cwd) {
  return (cmd,...args)=>execFileSync(cmd,args,{cwd,env,timeout:3000,maxBuffer:262144}).toString();
}
module.exports=function execute(record,expected,wire,result,validateSnapshot,profile=false) {
  const mask=profile==='mask', classifier=profile==='alpha' || profile==='digit';
  const returns=profile==='result' || profile==='result-short';
  const init=returns || profile==='init' || profile==='init-short';
  const localPredicate=init || profile==='lookup' || profile==='lookup-short';
  const outer=localPredicate || profile==='outer' || profile==='outer-short';
  const dual=outer || profile==='dual' || profile==='dual-short';
  const arms=dual || profile==='arms' || profile==='arms-short';
  const choice=arms || profile==='choice' || profile==='choice-short';
  const typed=choice || profile==='typed' || profile==='typed-short';
  const nested=typed || profile==='nested' || profile==='nested-short';
  const arith=nested || profile==='arith' || profile==='arith-short';
  const short=profile==='result-short' || profile==='init-short' || profile==='lookup-short' || profile==='outer-short' || profile==='dual-short' || profile==='arms-short' || profile==='choice-short' || profile==='typed-short' || profile==='nested-short' || profile==='arith-short' || profile==='pair-short';
  const pair=arith || short || profile==='pair';
  const literal=pair || profile==='litnum';
  const sequence=literal || profile==='sequence';
  const scan=sequence || profile==='scan';
  const dispatch=profile==='dispatch';
  const byte=profile==='tokch', token=dispatch || byte || profile==='tokzero' || profile==='tokeof';
  const store=token ? byte ? 45 : 28 : 0;
  const walk=token || profile==='walk' || classifier || mask;
  const extra=token ? 20 : classifier ? 85 : mask ? 17 : 0;
  const guard=profile===true, predicate=profile==='predicate';
  const start=scan || dispatch ? 0 : walk ? 864 : predicate ? 832 : 816;
  const size=returns ? 14353 : init ? 14331 : outer ? 14411 : dual ? 13940 : arms ? 13335 : choice ? 10483 : typed ? 8587 : nested ? 7363 : arith ? 7289 : pair ? 4607 : literal ? 3967 : sequence ? 3262 : scan ? 2318 : dispatch ? 1310 : walk ? 557+extra+store : predicate ? 303 : guard ? 236 : 299;
  const extent=returns ? '0x004f75' : init ? '0x004e44' : localPredicate ? '0x004e40' : outer ? '0x004de3' : dual ? '0x004ad9' : arms ? '0x0046d8' : choice ? '0x0037c9' : typed ? '0x002d47' : nested ? '0x00278a' : arith ? '0x0026ea' : pair ? '0x001a6b' : literal ? '0x0017b8' : sequence ? '0x0012f8' : scan ? '0x000dfe' : dispatch ? '0x00110f' : token ? byte ? '0x0009e5' : '0x000989' : classifier ? '0x000a01' : mask ? '0x000878' : walk ? '0x0008d5' : predicate ? '0x000598' : guard ? '0x0005b4' : '0x0005f9';
  const dataSize=guard ? '0x00010c' : '0x000108';
  assert.deepEqual(record,expected);
  // Independently bind the shared linker to the closed images.
  // Only the explicit budget immediate varies within each family.
  assert.equal(record.length,start+size);
  const normalized=Buffer.from(record.subarray(start));
  const budget=normalized.readUInt32LE(2);
  assert((returns ? [0,49,50,51,52,53,54,55,56,67,68,69,70,71,72,73,81,82,83,84,256] : init ? [0,10,11,16,17,23,24,25,49,50,51,52,63,64,66,67,68,70,71,256] : outer ? [0,16,17,23,24,43,44,45,46,57,58,59,60,61,255,256] : dual ? [0,21,22,29,30,32,33,34,72,73,74,255,256] : arms ? [0,19,20,21,22,47,48,49,50,255,256] : choice ? [0,1,2,3,4,19,20,21,22,255,256] : sequence ? [0,1,2,3,4,9,10,11,12,255,256] : scan ? [0,1,2,3,5,6,7,8,255,256] : mask ? [0] : classifier || token ? [0,1,255,256] : walk ? [0,1,4,255,256] : predicate || guard ? [0,256] : [0,1,2,3,254,255,256]).includes(budget));
  normalized.writeUInt32LE(0,2);
  if (returns) {
    assert.equal(hash(normalized),'acfca43dc4d4be247dfc8cbbda5aa3d9ecfa4dfe8494e39b689fecafb6a2b63c');
  } else if (init) {
    assert.equal(hash(normalized),'2fea3ac47908d055a11562149849c1ca3b5bed5ac5914d259364187958c3d82a');
  } else if (localPredicate) {
    assert.equal(hash(normalized),'5d8165cf754d9c079ffbb2ab317429786963ed09b2efe6dcf598fef2dac4114e');
  } else if (outer) {
    assert.equal(hash(normalized),'4c56b8144a19a7c7afbda3bb7722b3d768bfc3b65589351179bc47105791237d');
  } else if (dual) {
    assert.equal(hash(normalized),'0b78318f830b3b7ca1a1eca465ec08e6ba835db6f85f0f520a462e0f5ce7cca0');
  } else if (arms) {
    assert.equal(hash(normalized),'111dddfba98c889954be475ec40d4c465c6ce083b50922ea35ed5bd2bcb09640');
  } else if (choice) {
    assert.equal(hash(normalized),'79c34fc18103bffbd08402a261a0de18a8ac51c875af5966e4f18c1d0ecd3794');
  } else if (typed) {
    assert.equal(hash(normalized),'16e2436a8a2669adef124156f56bbf013ae60b75f7fe11936270119d78fcf5dc');
  } else if (nested) {
    assert.equal(hash(normalized),'53bba176a1328a47973a2da9626dcfafe361b1126f7e35b69a4f5e73ca255bda');
  } else if (arith) {
    assert.equal(hash(normalized),'f488e578034d71e2486bb7cc7e11688e4ecced0e30168b2f4e3c28cd6af6b3b3');
  } else if (pair) {
    assert.equal(hash(normalized),'0d9c634fd3848826da33061ef4f6f66ba44bd048836b4593903594c4e5a4b790');
  } else if (literal) {
    assert.equal(hash(normalized),'d566751544c2c04101d7dde6b06200a7b5a2944d2d04dbd17a94e33111f9e891');
  } else if (sequence) {
    assert.equal(hash(normalized),'9632b685862fdd7edc75b488c6afa2bfcc90a807bff096d4db024ce85cbd5e1e');
  } else if (scan) {
    assert.equal(hash(normalized),'a5234f022ab7daabf1e664e242f94b4cd3aa6212e6977160c76c7c9a486cb036');
  } else if (dispatch) {
    assert.equal(hash(normalized),'015efb2f3f6ccd5b517f48ba1dd1209081ef746adc7c20c54923670216664d82');
  } else if (token) {
    assert.equal(hash(normalized),{
      tokch:'9d651d00887d87c3c2c53ebb15d6ca3dba3e72d268044879437125bc5c6a0292',
      tokzero:'5544b38a95b8bc99fbf2ba0c46f4b19c0d058ef176260812b4c1e1ed9f1fe147',
      tokeof:'418326cded107ea27e09703297d48777e684d87a629b248d147b3d315d044a4e',
    }[profile]);
  } else if (mask) {
    assert([
      'b8e495f95159c9fadf4849ee0fc9cda15363019690f4aaa9eede78945ec08cc7',
      '153597a19b56fe27b1dff53c97931c6e61f178efc9638cff3fef88ec91a821b1',
      'f302a88233b8ed0971530ae4f934f0c1c6264fea3a8054f237305771d1e44bca',
      '967d23bc58ea8cb29b7275a4e3eb9eebe27d0df3d34112ad150fc785e2cd4669',
      'c61c3d001cfcdb4d31fee1a1b31f06c4ce2cd35549bb3893d5ce8d0f6dcd70ed',
      '8166fb4eada752429a2135fde8f2eda71d1bfe79e26289067c305dfe66f93b77',
    ].includes(hash(normalized)));
  } else if (classifier) {
    assert.equal(hash(normalized),profile==='alpha'
      ? '5a1da5d8ba1aaba7b71a5facfb163233d2d2b408fa87c9ec81c0ac2156f625e6'
      : 'eedba5a878eb227e35042bd2e3ae11632b4679f2d1269b067b8d7aa2336b7f05');
  } else assert.equal(hash(normalized),walk ? 'ecec7756dbb89168a1e71e86cb0ff7ee62147d72b54146222060279c80d5fcf1'
     : predicate ? 'cb991c60f266bcb2b0ce3d1e48aa02b96389b32023d89aafc299576581b013c4' :
    guard ? '599a814a69874e58247159f14a9c6348b4227a848491182ffa2ffed530735a63' :
    '2ad417f6bc8880b835c01fd8eb7bb2f7eceeeb5e937c3cbe34f0ed45de191135');
  validateSnapshot(wire);
  const dir=fs.mkdtempSync('/tmp/runelle-cursor-');
  const run=tools(dir);
  const read=name=>fs.readFileSync(join(dir,name));
  try {
    const runtime=fs.readFileSync(join(__dirname,scan ? 'scan-runtime.S' : walk ? 'walk-runtime.S' : predicate ? 'predicate-runtime.S' : guard ? 'guard-runtime.S' : 'cursor-runtime.S'));
    assert.equal(hash(runtime),scan ? '0e53ea585e3a683caa7cb5b1932284912e901b3a925c6f77e50ffac645bc3aee' : walk ? '471a22a97131ab4f14f21632d9a4433cbc9fb834cab00c8a52128e3defa1d712'
       : predicate ? '3959bd8908375b6005f5de22c9fc5df6487caf897f924cb93d16ca6d2ca5511a' :
      guard ? 'beafa1dec8435a34a5d9a4504c74a0504057799871a801e1f552e0dd7777d40c' :
      '758788e8f69b6a2786ed1438df95e1c6262fcbc6a361446a7aacf4ca8b8ac913');
    fs.writeFileSync(join(dir,'runtime.S'),runtime,{flag:'wx'});
    fs.writeFileSync(join(dir,'verified.bin'),record.subarray(start),{flag:'wx'});
    fs.writeFileSync(join(dir,'snapshot.bin'),wire,{flag:'wx'});
    const flags=extra ? ['--defsym','CLASSIFY=1'] : [];
    if (token) flags.push('--defsym','TOKCELL=1');
    if (returns) flags.push('--defsym','RESULT=1');
    if (init) flags.push('--defsym','INIT=1');
    if (localPredicate) flags.push('--defsym','LIVE=1');
    if (outer) flags.push('--defsym','OUTER=1');
    if (dual) flags.push('--defsym','DUAL=1');
    if (arms) flags.push('--defsym','ARMS=1');
    if (choice) flags.push('--defsym','CHOICE=1');
    if (typed) flags.push('--defsym','TYPED=1');
    if (nested) flags.push('--defsym','NESTED=1');
    if (arith) flags.push('--defsym','ARITH=1');
    if (short) flags.push('--defsym','SHORT=1');
    if (pair) flags.push('--defsym','PAIR=1');
    if (literal) flags.push('--defsym','LITNUM=1');
    if (sequence) flags.push('--defsym','SEQUENCE=1');
    if (dispatch) flags.push('--defsym','DISPATCH=1');
    if (byte) flags.push('--defsym','TOKCH=1');
    if (mask) flags.push('--defsym','MASK=1');
    run('as','--64',...flags,'-o','witness.o','runtime.S');
    run('objcopy','-O','binary','-j','.text','witness.o','object.text');
    run('objcopy','-O','binary','-j','.rodata','witness.o','object.data');
    assert.deepEqual(read('object.data'),wire);
    const text=read('object.text');
    assert.deepEqual(text.subarray(0,size),expected.subarray(start));
    assert.equal(hash(text.subarray(size)),
      returns ? (short ? '389c72aaa97ea94eec8bd84779d9175b7d43f5c93942791a3c0935947752d0cd' :
        '3bf6e75801a275015a498b357c50b1a5c62b67a6e9b2f3473ba6343b265ca592') :
      init ? (short ? '498a3af6647ee87372a083adaa49e4184c180f01fce87ad5b7498e0eb7b4301b' :
        '69c18f0179b6cc36e70d4814875541532a530e55e38e1163d85d1f43c1dbaad7') :
      localPredicate ? (short ? '829e27efae1be414fae94f5f348a72e49883ec4b905f7f57f4401ec0d90d1229' :
        'eab2b289e1044e17177b52186df6e18b170e647285475ddb38055c67a73c2d5c') :
      outer ? (short ? '980490e6d8b2a97afd56b7dda6c04cd8dd02add3fbe3da68b90718dbbb49cde0' :
        '0a8398ee2688cbb7ed38c8c061a84f71cfac7b5577d078f99ad39505762c170c') :
      dual ? (short ? '37fbb3a0ac2b77bdae5666398216b0501cec3d44b71e2779abf80bc77b19de6c' :
        '976f8f56a7e26852890cbd7b4b0a243e236a10e49fe3b680c16b3a286b55861e') :
      arms ? (short ? '1411630ab740449cd6f592f821a51f74d3e4db7b411fb9be845b3991a6e743b5' :
        '7519f604c9c582c96fb3c9702bbc6815202b3dc64bc39a937cea33c603783d9f') :
      choice ? (short ? '069f231e0a407c6bc2eafd4f5a8ce8493e609e98a9f8f482c4b9352fc4a573e5' :
        '4aa03e670a4076ad6d3e651f8b02487363aaff5e00cda2e070580e79c4322099') :
      typed ? (short ? 'b7b2b323dcda9194e4f1beea875aeb0b8a988e951b4b7d61c82d431f6efebe24' :
        '24dc208b8bfa4a8d0d59eb7788cffe3a53b5fe1c612b96dff9b9bfc50f320dce') :
      nested ? (short ? '880e1f085de4e8765681de221a4b35acf3af436cbf3aa0b26f217af56f0f5711' :
        'b846a7359b1faf2af6fe773e750b0f0054929f47a05de8045a18e891b87f8510') :
      arith ? (short ? 'cf801e9823901f751f3b2224cf5834b0621abdeada06258a7dfafe38e3d87305' :
        '1fd1291fe24f5f89dead3f35b5c9cfca4b9636da3c165d3a041ed521d581b2f0') :
      short ? 'ca59c988ca8413de8600b03c7bf374a1d405b4448ea83cdb93d6bf52b778864e' :
      pair ? 'add34c43350678aba0b705077b6740c2f7a5d4190db59aa90c91e9b45786278f' :
      literal ? '4f17da6918a58d8e153c350ff28f24f0c5c60ad5d14ec7bb366bdc2946cb7036' :
      sequence ? '04b363a0ea3478d0e6cfed4da1fddcb169a134c5b880f63131799745f1d1b9c7' :
      scan ? 'd4c261cbf07efe1321eb59e21160571ef4d0bd96ad7efe6f59c0310eed0b79e7' :
      dispatch ? 'd11996613618de2dc010f791765f717bdeb657af97bb1fed88143bafcef39349' :
      byte ? 'df6b759dfe2314d30ebeeba2746557cdd3b6b711c9f5c3eac5351ff3b8d2e7e5' :
      token ? '1a6e501e220599810f62a132e2314f4a081595c9b51c60dfc84bc0162932ddcd' :
      classifier ? 'eaea7883b37a4ce2e6a49e79c57d3a2c53591b15f8c1f3c904dcd4d08acc15e9' :
      mask ? 'b02fdf0facdc688cea514649eed434aec6e82d673f469a292da01388a2e6a45b' :
      walk ? 'f42debe7619326741f9649a40dbff882bc101f33f233c8d95559105553056bc0'
       : predicate ? '756736df38a0d67f8d94c5ed503af5923920e417240c318b59eb447e4195a570' :
      guard ? 'ea4e40acffd73e3e688d166b2abd13c57024d93db34458bba103bc952788603c' :
      '8e680146e560a0ea1db29efe7f3b5953b34f34f10eeea23b86a644bbb96e8e51');
    run('ld','-nostdlib','-z','noexecstack','-Ttext=0x401000','-o','witness','witness.o');
    for (const name of ['witness.o','witness']) assert.match(run('readelf','-r',name),/no relocations/);
    const ph=run('readelf','-lW','witness');
    assert.match(ph,returns ? /Entry point 0x404811/ : init ? /Entry point 0x4047fb/ : outer ? /Entry point 0x40484b/ : dual ? /Entry point 0x404674/ : arms ? /Entry point 0x404417/ : choice ? /Entry point 0x4038f3/ : typed ? /Entry point 0x40318b/ : nested ? /Entry point 0x402cc3/ : arith ? /Entry point 0x402c79/ : pair ? /Entry point 0x4021ff/ : literal ? /Entry point 0x401f7f/ : sequence ? /Entry point 0x401cbe/ : scan ? /Entry point 0x40190e/ : dispatch ? /Entry point 0x40151e/ : byte ? /Entry point 0x40126e/ : token ? /Entry point 0x40125d/ : classifier ? /Entry point 0x401282/ : mask ? /Entry point 0x40123e/ : walk ? /Entry point 0x40122d/ : predicate ? /Entry point 0x40112f/ : guard ? /Entry point 0x4010ec/ : /Entry point 0x40112b/);
    assert.match(ph,/There are 4 program headers/);
    assert.match(ph,/GNU_STACK.* RW /);
    const loads=ph.split('\n').filter(s=>/^  LOAD /.test(s)).map(s=>s.trim().split(/\s+/));
    const dataOffset=arms ? 24576 : choice ? 20480 : arith ? 16384 : sequence || dispatch ? 12288 : 8192;
    const address=arms ? '0x0000000000406000' : choice ? '0x0000000000405000' : arith ? '0x0000000000404000' : sequence || dispatch ? '0x0000000000403000' : '0x0000000000402000';
    assert.deepEqual(loads,[
      ['LOAD','0x000000','0x0000000000400000','0x0000000000400000','0x000120','0x000120','R','0x1000'],
      ['LOAD','0x001000','0x0000000000401000','0x0000000000401000',extent,extent,'R','E','0x1000'],
      ['LOAD',arms ? '0x006000' : choice ? '0x005000' : arith ? '0x004000' : sequence || dispatch ? '0x003000' : '0x002000',address,address,dataSize,dataSize,'R','0x1000'],
    ]);
    const elf=read('witness');
    assert.deepEqual(elf.subarray(4096,4096+text.length),text);
    assert.deepEqual(elf.subarray(dataOffset,dataOffset+wire.length),wire);
    const listing=run('objdump','-d','-Mintel','--no-show-raw-insn','witness');
    const ops=new Map();
    for (const [,address,op] of listing.matchAll(/^\s*([a-f0-9]+):\s+(.+)$/gm))
      ops.set(parseInt(address,16)-0x401000,op.trim().replace(/\s+/g,' '));
    const sys=[],services=[],control=[];
    for (const [pc,op] of ops) {
      assert(!/\(bad\)|\(null\)/.test(op));
      if (op==='syscall') sys.push(pc);
      if (pc<size && op.includes('[')) {
        const m=/^call QWORD PTR \[r15\+0x(0|10|18|20)\]$/.exec(op);
        assert(m,op);
        services.push([pc,parseInt(m[1],16)]);
        continue;
      }
      if (!/^(?:j|call)/.test(op)) continue;
      const jump=/^(j\w+|call) ([0-9a-f]+) /.exec(op);
      assert(jump,op);
      const dest=parseInt(jump[2],16)-0x401000;
      assert(ops.has(dest));
      if (pc<size) control.push([pc,jump[1],dest]);
      else if (jump[1]==='call') assert.equal(dest,classifier && pc===0x374 ? 441 : 0);
      else assert(dest>=size);
    }
    const boundArms=arms;
    if (scan) {
      assert.deepEqual(sys,returns ? [0x3a95,0x4f71] : init ? [0x3a4b,0x4e40] : localPredicate ? [0x3a9b,0x4e3c] : outer ? [0x3a9b,0x4ddf] : dual ? [0x386e,0x4ad5] : boundArms ? [0x3603,0x46d4] : choice ? [0x2ab5,0x37c5] : typed ? [0x236c,0x2d43] : nested ? [0x1e72,0x2786] : arith ? [0x1e3b,0x26e6] : pair ? [0x138b,0x1a67] : literal ? [0x10dc,0x17b4] : sequence ? [0xdc4,0x12f4] : [0xa06,0xdfa]);
      // Each invocation has a depth trap. Only recursive profiles have
      // self calls, exactly the two operands targeting expr at 6132 or 7036.
      const calls=[[234,17],[273,37],[307,37],[358,37],[392,37],[437,37],[477,37],[533,37],[573,37],
        [645,253],[689,57],[736,37],[783,77],[810,17],[832,37],[879,77],[906,17],[928,253],[958,17],
        [1024,57],[1065,17],[1098,57],[1144,37],[1221,77],[1254,57],[1316,423],[1360,77],[1387,253],
        [1445,631],[1472,338],[1541,37],[1575,37],[1633,37],[1694,77],[1716,631],[1738,57],[1818,57],
        [1865,17],[1904,57],[1964,37],[2044,37],[2091,17],[2124,37],[2165,17],[2198,37],[2237,77],
        ...(sequence ? [[2271,57],[2354,1302],[2381,57],[2433,17],[2483,338],[2571,17],
          [2684,37],[2725,17],[2806,37],[2883,77],
          ...(literal ? [[3038,2998],[3119,2998],[3572,2998],[3611,3167],[3639,2998],[3701,2251],
            [3751,3018],[3773,3552],[3795,1302],
            ...(nested ? [[3845,17],[3927,3804],[3955,3864],[4080,4046],[4132,17],[4160,4046],
              [4241,4046],[4309,4046],[4368,4046],...Array.from({length:11},(_,i)=>[4458+50*i,3018]),
              [5014,3018],[5064,3018],[5114,3018],[5136,4289],[5211,3018],[5261,3018],[5283,4416],
              [5310,4289],[5385,3018],[5435,3018],[5457,4416],[5484,4289],[5559,3018],[5609,3018],
              [5659,3018],[5681,4416],
              ...(typed ? [[5708,4289],...Array.from({length:8},(_,i)=>[5783+50*i,3018]),
                [6160,4289],...Array.from({length:8},(_,i)=>[6235+50*i,3018]),
                ...[6618,6658,6714,6754,6826,6866,6922,6962].map(a=>[a,4289]),
                [7078,57],[7118,57],[7181,3687],[7208,4046],[7260,17],[7288,57],[7327,4066],[7349,1302],
                [7371,57],[7418,1302],[7440,6604],[7470,4289],[7510,4289],[7566,4289],[7634,4289],
                [7674,4289],[7742,17],[7764,7036],[7786,3941],[7808,57],[7855,1302],[7882,17],
                [7932,3018],[7954,7036],[7976,3941],[7998,4972],[8048,4289],[8088,4289],[8189,17],
                [8211,57],[8258,1302],[8285,17],[8312,17],[8334,4348],[8362,77],[8384,1302],[8406,7036],
                [8428,3864],[8477,17],[8504,57],[8556,17],[8578,57]]
              : [...[5714,5754,5810,5850,5922,5962,6018,6058].map(a=>[a,4289]),
              [6174,57],[6214,57],[6277,3687],[6304,4046],[6356,17],[6384,57],[6423,4066],[6445,1302],
              [6467,57],[6514,1302],[6536,5700],[6566,4289],[6606,4289],[6662,4289],[6730,17],
              [6752,6132],[6774,3941],[6796,57],[6843,1302],[6870,17],[6920,3018],[6942,6132],
              [6964,3941],[6986,4972],[7041,17],[7063,57],[7110,1302],[7137,17],[7164,17],[7186,4348],
              [7214,77],[7236,1302],[7258,6132],[7280,57],[7332,17],[7354,57]])]
            : pair ? [[3845,17],[3927,3804],[3955,3864],[4088,57],[4128,57],[4191,3687],[4218,17],
              ...(arith ? [[4266,4232],[4318,17],[4346,4232],[4427,4232],[4495,4232],[4554,4232],
                ...Array.from({length:11},(_,i)=>[4644+i*50,3018]),
                [5200,3018],[5250,3018],[5300,3018],[5322,4475],[5397,3018],[5447,3018],[5469,4602],
                [5496,4475],[5571,3018],[5621,3018],[5643,4602],[5670,4475],[5745,3018],[5795,3018],
                [5845,3018],[5867,4602],...[5900,5940,5996,6036,6108,6148,6204,6244].map(a=>[a,4475]),
                [6332,77],[6354,1302],[6382,57],[6421,4252],[6443,1302],[6465,57],[6512,1302],[6534,5886],
                [6564,4475],[6604,4475],[6660,4475],[6728,17],[6750,4046],[6772,3941],[6794,57],
                [6841,1302],[6868,17],[6918,3018],[6940,4046],[6962,3941],[6984,5158],[7039,17],
                [7061,57],[7108,1302],[7135,17],[7162,17],[7184,4534],[7206,57],[7258,17],[7280,57]]
              : [[4246,77],[4268,1302],[4290,4046],[4312,3941],[4334,57],[4381,1302],[4408,17],
              [4458,3018],[4480,4046],[4502,3941],[4524,57],[4576,17],[4598,57]])]
            : [[3818,77],[3840,1302],[3862,3687],[3884,57],[3936,17],[3958,57]])]
          : [[3012,57],[3052,57],[3115,2251],[3142,1302],
          [3165,77],[3187,1302],[3209,2998],[3231,2998],[3253,57]])] : [[2265,77],[2287,1302],[2309,57]])];
      const checked=[148,507,603,619,1118,1163,1179,1273,1652,1917];
      const jumps=[[12,typed?8348:nested?7200:arith?6318:pair?4232:literal?3804:sequence?3151:2251],[242,247],[791,818],[887,914],[966,971],[999,1229],[1073,1078],
        [1229,631],[1368,1302],[1453,2245],[1516,2245],[1799,1945],[1873,1878],[1945,2245],
        [2025,2245],[2099,2104],[2173,2178]];
      const arms=[[214,247],[655,1234],[716,1004],[763,796],[859,892],[938,971],[1045,1078],
        [1326,1373],[1397,1458],[1482,1521],[1607,1950],[1765,1804],[1845,1878],[1991,2030],
        [2071,2104],[2145,2178]];
      if (sequence) {
        checked.push(2658,2780,2825,2841,2964,...(literal ? [3051,3138,3197,3286,3388,3490,3658] : [3082]));
        jumps.push([2362,2367],[2414,2441],[2579,2584],[2733,2738],[2738,2743],[2891,2469],[2923,2992]);
        arms.push([2334,2367],[2408,2419],[2493,2896],[2551,2584],[2622,2743],[2705,2738],[2917,2928]);
        if (typed) {
          checked.push(4173,4260,4322,4387,6688,6784,6800,6896,6992,7008,7024,7148,7540,7596,7704,8118);
          jumps.push([3853,3858],[3908,3935],[4035,4040],[4113,4140],[5291,5296],[5465,5470],[5689,5694],
            [6141,6146],[6593,6598],[7189,8342],[7241,7268],[7615,7750],[7723,7750],[7863,7890],
            [8165,8170],[8170,8197],[8266,8293],[8293,8320],[8485,8490],[8537,8564]);
          arms.push([3825,3858],[3902,3913],[4001,4040],[4107,4118],[5163,5296],[5337,5470],[5511,5694],
            [5735,6146],[6187,6598],[7161,7194],[7235,7246],[7398,8298],[7450,8175],[7609,7620],
            [7717,7728],[7835,7868],[8131,8170],[8238,8271],[8457,8490],[8531,8542]);
        } else if (nested) {
          checked.push(4173,4260,4322,4387,5784,5880,5896,5992,6088,6104,6120,6244,6636,6692);
          jumps.push([3853,3858],[3908,3935],[4035,4040],[4113,4140],[5291,5296],[5465,5470],[5689,5694],
            [6285,7194],[6337,6364],[6711,6738],[6851,6878],[7022,7049],[7118,7145],[7145,7172],[7313,7340]);
          arms.push([3825,3858],[3902,3913],[4001,4040],[4107,4118],[5163,5296],[5337,5470],[5511,5694],
            [6257,6290],[6331,6342],[6494,7150],[6546,7027],[6705,6716],[6823,6856],[7090,7123],[7307,7318]);
        } else if (pair) {
          checked.push(4158);
          jumps.push([3853,3858],[3908,3935],[4035,4040],[4199,4226]);
          arms.push([3825,3858],[3902,3913],[4001,4040],[4171,4204]);
          if (arith) {
            checked.push(4359,4446,4508,4573,5970,6066,6082,6178,6274,6290,6306,6634,6690);
            jumps.push([4299,4326],[5477,5482],[5651,5656],[5875,5880],[6709,6736],
              [6849,6876],[7020,7047],[7116,7143],[7143,7170],[7239,7266]);
            arms.push([4293,4304],[5349,5482],[5523,5656],[5697,5880],[6492,7148],
              [6544,7025],[6703,6714],[6821,6854],[7088,7121],[7233,7244]);
          } else {
            jumps.push([4389,4416],[4557,4584]);
            arms.push([4361,4394],[4551,4562]);
          }
        } else {
          jumps.push(literal ? [3917,3944] : [3123,3128]);
          arms.push(literal ? [3911,3922] : [3095,3128]);
        }
        assert.equal(ops.get(2499),'dec r13d');
        assert.equal(ops.get(2777),'imul eax,edx');
      }
      if (choice) {
        // Common scanner and expression prefix through sp(). Pin the
        // distinct ceiling check, save/hole/fix helpers and statement tail.
        jumps[0][1]=8699;
        jumps.find(([pc])=>pc===7189)[1]=8356;
        calls.splice(calls.findIndex(([pc])=>pc>7208),Infinity,
          [7274,17],[7302,57],[7341,4066],[7363,1302],[7385,57],[7432,1302],[7454,6604],[7484,4289],
          [7524,4289],[7580,4289],[7648,4289],[7688,4289],[7756,17],[7778,7036],[7800,3941],[7822,57],
          [7869,1302],[7896,17],[7946,3018],[7968,7036],[7990,3941],[8012,4972],[8062,4289],[8102,4289],
          [8203,17],[8225,57],[8272,1302],[8299,17],[8326,17],[8348,4348],[8382,2998],[8421,4066],
          [8444,8362],[8494,3552],[8523,4289],[8568,2998],[8591,4289],[8668,4348],[8690,3167],[8713,77],
          [8735,1302],[8757,57],[8809,17],[8831,8362],[8859,57],[8898,4066],[8920,1302],[8970,7036],
          [8992,3864],[9063,17],[9113,3018],[9163,3018],[9213,3018],[9263,3018],[9285,8430],[9307,57],
          [9354,1302],[9381,17],[9431,7036],[9453,3804],[9475,57],[9522,1302],[9549,17],[9599,3018],
          [9627,2998],[9694,3552],[9716,8503],[9738,4348],[9760,4348],[9824,4066],[9846,57],[9893,1302],
          [9920,17],[9942,57],[9989,1302],[10016,17],[10066,7036],[10088,3804],[10110,57],[10157,1302],
          [10184,17],[10206,8503],[10228,57],[10275,1302],[10302,17],[10324,3687],[10373,17],[10400,57],
          [10452,17],[10474,57]);
        arms.splice(arms.findIndex(([pc])=>pc>7208),Infinity,
          [7249,7260],[7412,8312],[7464,8189],[7623,7634],[7731,7742],[7849,7882],[8145,8184],[8252,8285],
          [8784,8795],[9038,9049],[9334,9367],[9502,9535],[9873,9906],[9969,10002],[10137,10170],[10255,10288],
          [10353,10386],[10427,10438]);
        jumps.splice(jumps.findIndex(([pc])=>pc>7208),Infinity,
          [7255,7282],[7629,7764],[7737,7764],[7877,7904],[8179,8184],[8184,8211],[8280,8307],[8307,8334],
          [8790,8817],[9044,9071],[9362,9389],[9530,9557],[9901,9928],[9997,10024],[10165,10192],[10283,10310],
          [10381,10386],[10433,10460]);
        checked.splice(checked.findIndex(pc=>pc>7208),Infinity,
          7554,7610,7718,8132,8610,8626);
      }
      if (dual) {
        // Six helpers replace the single-binding body. Only the
        // existing expression prefix may recursively enter expr.
        jumps[0][1]=12156;
        calls.splice(calls.findIndex(([pc])=>pc>=8699),Infinity,
          [8888,4289],[9093,4289],[9298,8699],[9384,3018],[9434,3018],[9543,3018],[9570,17],[9684,3018],
          [9830,3018],[9869,57],[9915,17],[9943,57],[9982,4066],[10004,1302],[10026,9284],[10048,4348],
          [10076,57],[10123,1302],[10145,423],[10189,77],[10222,57],[10256,37],[10357,17],[10385,57],
          [10424,4066],[10446,4289],[10486,4289],[10542,4289],[10605,17],[10632,8699],[10662,17],[10689,1302],
          [10711,57],[10758,1302],[10785,17],[10807,57],[10847,57],[10910,3687],[10937,9849],[11019,3018],
          [11069,3018],[11119,3018],[11169,3018],[11219,3018],[11274,4289],[11313,4348],[11346,4289],[11385,4348],
          [11476,17],[11503,17],[11531,10062],[11553,10062],[11575,57],[11627,17],[11655,57],[11694,4066],
          [11716,1302],[11738,57],[11785,1302],[11812,17],[11834,9849],[11856,57],[11903,1302],[11930,17],
          [11980,3018],[12002,9849],[12024,4972],[12046,57],[12093,1302],[12120,17],[12142,4348],[12170,77],
          [12192,1302],[12214,57],[12266,17],[12288,8362],[12316,57],[12355,4066],[12377,1302],[12427,7036],
          [12449,3864],[12520,17],[12570,3018],[12620,3018],[12670,3018],[12720,3018],[12742,8430],[12764,57],
          [12811,1302],[12838,17],[12888,11517],[12910,9584],[12932,57],[12979,1302],[13006,17],[13056,3018],
          [13084,2998],[13151,3552],[13173,8503],[13195,4348],[13217,4348],[13281,4066],[13303,57],[13350,1302],
          [13377,17],[13399,57],[13446,1302],[13473,17],[13523,11517],[13545,9584],[13567,57],[13614,1302],
          [13641,17],[13663,8503],[13685,57],[13732,1302],[13759,17],[13781,3687],[13830,17],[13857,57],
          [13909,17],[13931,57]);
        arms.splice(arms.findIndex(([pc])=>pc>=8699),Infinity,
          [8790,9264],[8848,9059],[8909,8990],[9114,9195],[9308,9556],[9622,9843],[9777,9788],[9890,9901],
          [10103,11489],[10155,10202],[10288,11462],[10332,10343],[10585,10618],[10642,10675],[10738,10771],[10890,10923],
          [10966,10977],[11248,11326],[11602,11613],[11765,11798],[11883,11916],[12073,12106],[12241,12252],[12495,12506],
          [12791,12824],[12959,12992],[13330,13363],[13426,13459],[13594,13627],[13712,13745],[13810,13843],[13884,13895]);
        jumps.splice(jumps.findIndex(([pc])=>pc>=8699),Infinity,
          [8985,9054],[9054,9259],[9190,9259],[9259,8769],[9551,9578],[9783,9838],[9838,9584],[9896,9923],
          [10197,10131],[10338,10365],[10613,10618],[10670,10675],[10766,10793],[10918,10945],[10972,11177],[11321,11393],
          [11457,11484],[11484,11511],[11608,11635],[11793,11820],[11911,11938],[12101,12128],[12247,12274],[12501,12528],
          [12819,12846],[12987,13014],[13358,13385],[13454,13481],[13622,13649],[13740,13767],[13838,13843],[13890,13917]);
        checked.push(
          9026,9231,9485,9501,9728,10516,10572,10877,
          11429);
      } else if (boundArms) {
        // The four local helpers occupy [8699,11551). The main arm
        // calls now enter stmt and leave. No new recursive edges.
        jumps[0][1]=11551;
        calls.splice(calls.findIndex(([pc])=>pc>=8699),Infinity,
          [8844,4289],[9049,8699],[9135,3018],[9185,3018],[9294,3018],[9321,17],[9435,3018],[9581,3018],
          [9614,57],[9661,1302],[9683,423],[9727,77],[9760,57],[9794,37],[9873,17],[9906,57],
          [9945,4066],[9967,4289],[10007,4289],[10063,4289],[10126,17],[10153,8699],[10183,17],[10210,1302],
          [10232,57],[10279,1302],[10306,17],[10328,3687],[10378,3018],[10428,3018],[10478,3018],[10528,3018],
          [10578,3018],[10606,4289],[10645,4348],[10736,17],[10763,17],[10785,57],[10837,17],[10865,57],
          [10904,4066],[10926,1302],[10948,57],[10995,1302],[11022,17],[11050,57],[11096,17],[11124,57],
          [11163,4066],[11185,1302],[11207,9035],[11229,4348],[11251,57],[11298,1302],[11325,17],[11375,3018],
          [11397,3687],[11419,4972],[11441,57],[11488,1302],[11515,17],[11537,4348],[11565,77],[11587,1302],
          [11609,57],[11661,17],[11683,8362],[11711,57],[11750,4066],[11772,1302],[11822,7036],[11844,3864],
          [11915,17],[11965,3018],[12015,3018],[12065,3018],[12115,3018],[12137,8430],[12159,57],[12206,1302],
          [12233,17],[12283,9600],[12305,9335],[12327,57],[12374,1302],[12401,17],[12451,3018],[12479,2998],
          [12546,3552],[12568,8503],[12590,4348],[12612,4348],[12676,4066],[12698,57],[12745,1302],[12772,17],
          [12794,57],[12841,1302],[12868,17],[12918,9600],[12940,9335],[12962,57],[13009,1302],[13036,17],
          [13058,8503],[13080,57],[13127,1302],[13154,17],[13176,3687],[13225,17],[13252,57],[13304,17],
          [13326,57]);
        arms.splice(arms.findIndex(([pc])=>pc>=8699),Infinity,
          [8790,9015],[8865,8946],[9059,9307],[9373,9594],[9528,9539],[9641,10749],[9693,9740],[9826,10722],
          [9853,9886],[10106,10139],[10163,10196],[10259,10292],[10812,10823],[10975,11008],[11071,11082],[11278,11311],
          [11468,11501],[11636,11647],[11890,11901],[12186,12219],[12354,12387],[12725,12758],[12821,12854],[12989,13022],
          [13107,13140],[13205,13238],[13279,13290]);
        jumps.splice(jumps.findIndex(([pc])=>pc>=8699),Infinity,
          [8941,9010],[9010,8769],[9302,9329],[9534,9589],[9589,9335],[9735,9669],[9881,9886],[10134,10139],
          [10191,10196],[10287,10314],[10717,10744],[10744,10771],[10818,10845],[11003,11030],[11077,11104],[11306,11333],
          [11496,11523],[11642,11669],[11896,11923],[12214,12241],[12382,12409],[12753,12780],[12849,12876],[13017,13044],
          [13135,13162],[13233,13238],[13285,13312]);
        checked.push(
          8982,9236,9252,9479,10037,10093,10689);
      }
      if (outer) {
        // Same local search and publication through stmt. The two
        // additional back edges iterate declarations and arm statements.
        jumps[0][1]=12621;
        calls.splice(calls.findIndex(([pc])=>pc>=11517),Infinity,
          [11531,57],[11583,17],[11611,57],[11650,4066],[11672,1302],[11694,57],[11741,1302],[11768,17],
          [11790,9849],[11812,57],[11859,1302],[11886,17],[11936,3018],[11958,9849],[11980,4972],[12002,57],
          [12049,1302],[12076,17],[12098,4348],[12126,1302],[12176,57],[12237,10062],[12296,17],[12352,57],
          [12462,17],[12484,11517],[12607,17],[12635,77],[12657,12112],[12679,57],[12731,17],[12753,8362],
          [12781,57],[12820,4066],[12842,1302],[12892,7036],[12914,3864],[12985,17],[13035,3018],[13085,3018],
          [13135,3018],[13185,3018],[13207,8430],[13229,57],[13276,1302],[13303,17],[13353,12310],[13375,57],
          [13422,1302],[13449,17],[13499,3018],[13527,2998],[13594,3552],[13616,8503],[13638,4348],[13660,4348],
          [13724,4066],[13746,57],[13793,1302],[13820,17],[13842,57],[13889,1302],[13916,17],[13966,12310],
          [13988,57],[14035,1302],[14062,17],[14084,8503],[14106,57],[14153,1302],[14180,17],
          ...(returns ? [[14230,7036],[14252,3804],[14274,9584]] : [[14230,9849],[14252,9584]]),
          [14301,17],[14328,57],[14380,17],[14402,57]);
        arms.splice(arms.findIndex(([pc])=>pc>=11517),Infinity,
          [11558,11569],[11721,11754],[11839,11872],[12029,12062],[12203,12250],[12271,12282],[12379,12561],[12437,12448],
          [12582,12593],[12706,12717],[12960,12971],[13256,13289],[13402,13435],[13773,13806],[13869,13902],[14015,14048],
          [14133,14166],[14281,14314],[14355,14366]);
        jumps.splice(jumps.findIndex(([pc])=>pc>=11517),Infinity,
          [11564,11591],[11749,11776],[11867,11894],[12057,12084],[12245,12162],[12277,12304],[12443,12470],[12556,12338],
          [12588,12615],[12712,12739],[12966,12993],[13284,13311],[13430,13457],[13801,13828],[13897,13924],[14043,14070],
          [14161,14188],[14309,14314],[14361,14388]);
        checked.push(
          12528);
      }
      if (init) {
        // Replace the 152-byte literal/copy choice with a 28-byte
        // ceiling store and two 22-byte calls to expr and scalar.
        const first=calls.findIndex(([pc])=>pc===10807);
        assert(first>=0);
        calls.splice(first,4,[10835,7036],[10857,3804]);
        for (const [edges,site] of [[arms,10890],[jumps,10918],[checked,10877]]) {
          const i=edges.findIndex(edge=>(Array.isArray(edge)?edge[0]:edge)===site);
          assert(i>=0);
          edges.splice(i,1);
        }
      }
      // In lookup, local/value move before expr. The depth check
      // follows lookahead, with the comparison and arms inverted.
      // Transform the independent outer layout, never the disassembly.
      function relocate(pc) {
        // The extra scalar call moves the suffix after leave by 22.
        if (returns && (pc===14271 || pc>=14280)) return pc-80+22;
        if (init && pc>=10945) return pc-80;
        if (!localPredicate || pc<7036 || pc>=9584) return pc;
        if (pc>=8699) return pc-1663;
        if (pc<7194 || pc>=7418) return pc+885;
        if (pc>=7282) return pc+797;
        const site={7194:8079,7197:8238,7204:8245,7208:8249,7228:8226,
          7249:8270,7255:8298,7260:8303,7263:8279,7270:8286,7274:8290}[pc];
        assert(Number.isInteger(site));
        return site;
      }
      const edges=(kind,pairs)=>pairs.map(([a,b])=>[a,kind,b]);
      assert.deepEqual(control,[...edges('jmp',jumps),...edges('je',arms),...edges('call',calls),
        ...edges('jns',calls.map(([a])=>[a-11,a])),...(boundArms ? (outer ? [8799,9631,10164,12212,12388] : dual ? [8799,9631,10164] : [8799,9382,9702]).map(pc=>[pc,'jns',pc+11]) : []),[664,'jns',675],[1335,'jns',1346],...(sequence ? [[2502,'jns',2513]] : []),
        ...checked.map(a=>[a,'jno',a+11])]
        .map(([pc,kind,dest])=>[relocate(pc),kind,localPredicate && pc===8326 ? 7621 : localPredicate && pc===7255 ? 8303 : relocate(dest)])
        .sort((a,b)=>a[0]-b[0]));
      assert.deepEqual(services,[[87,0],...[48,68,129,193].map(a=>[a,16]),
        ...[104,168,991,1199,1293,1423,1508,1672,1791,1937,2017,2215].map(a=>[a,24]),
        ...(sequence ? [2324,2524,2595,2645,2760,2907,2951].map(a=>[a,16]) : []),
        ...(sequence ? [2305,2461,2861,2984].map(a=>[a,24]) : []),
        ...(literal ? [3009,3074,3184,3220,3273,3309,3375,3411,3477,3513].map(a=>[a,16]) : []),
        ...(literal ? [3091,3158,3248,3350,3452,3543,3589,3678,3729].map(a=>[a,24]) : []),
        ...(pair ? [3815,3875,3974].map(a=>[a,16]) : []),
        ...(dual ? [7228,8744,8780,8821,8865,8932,9007,9070,9137,9212,9275,9471,9601,9709,
              9767,10305,10956,11238,11410,...(outer ? [12261,12410,12509,12572,12933,13685,14271] :
                [12468,13242,13800])].map(a=>[a,16]) :
            boundArms ? [7228,8744,8780,8821,8888,8963,9026,9222,9352,9460,9518,9843,10670,11863,12637,13195].map(a=>[a,16]) : choice ? [7228,9011,9785,10343].map(a=>[a,16]) : typed ? [[8447,16]] : []),
        ...(nested ? [4057,4196,4339].map(a=>[a,16]) : arith ? [4243,4382,4525].map(a=>[a,16]) : []),
        ...(nested ? [4027,4213,4280,4407,...Array.from({length:11},(_,i)=>4436+50*i),
          4992,5042,5092,5189,5239,5363,5413,5537,5587,5637,
          ...(typed ? [...Array.from({length:8},(_,i)=>5761+i*50),...Array.from({length:8},(_,i)=>6213+i*50),
            7056,...(dual ? [7319,7924,8040,8171,8399,8472,8540,8646,8719,8761,8949,8977,9046,9154,
              9182,9251,9334,9362,9412,9521,9662,9748,9808,9960,10402,...(init?[10813]:[]),10997,11047,11097,
              11147,11197,11291,11363,11449,...(outer ? [11628,11914,12154,12330,12548,12798,12870,13013,13063,13113,13163,13331,
                13477,13544,13572,13702,13944,14208] :
                [11672,11958,12333,12405,12548,12598,12648,12698,12866,
              13034,13101,13129,13259,13501])] :
            boundArms ? [7319,7924,8040,8171,8399,8472,8540,8646,8719,8761,8905,8933,9002,9085,
              9113,9163,9272,9413,9499,9559,9923,10356,10406,10456,10506,10556,10623,10709,10882,11141,11353,
              11728,11800,11943,11993,12043,12093,12261,12429,12496,12524,12654,12896] : choice ? [7319,7924,8040,8171,8399,8472,8540,8646,8876,8948,9091,9141,9191,9241,
              9409,9577,9644,9672,9802,10044] : [7305,7910,8026,8157])] : [6152,6401,6898,7014])].map(a=>[a,24]) :
          arith ? [4027,4066,4399,4466,4593,...Array.from({length:11},(_,i)=>4622+50*i),
          5178,5228,5278,5375,5425,5549,5599,5723,5773,5823,6399,6896,7012].map(a=>[a,24]) :
          pair ? [4027,4066,4436].map(a=>[a,24]) : []),
        ...[28,671,1342,...(sequence?[2509]:[]),...(outer?[8806,9638,10171,12219,12395]:dual?[8806,9638,10171]:boundArms?[8806,9389,9709]:[]),...calls.map(([a])=>a-4),...checked.map(a=>a+7)].map(a=>[a,32])]
        .map(([pc,key])=>[relocate(pc),key])
        .sort((a,b)=>a[0]-b[0]));
      assert.equal(ops.get(1115),'imul eax,edx');
      for (const pc of [661,1332]) assert.equal(ops.get(pc),'dec r13d');
    } else if (dispatch) {
      assert.deepEqual(sys,[0x626,0x110b]);
      const traps=[28,135,210,243,283,324,339,379,420,436,477,511,562,596,641,663,
        693,707,734,797,866,900,958,988,1024,1104,1151,1184,1225,1258,1297];
      assert.deepEqual(services,[...[48,109,173,452].map(pc=>[pc,16]),
        [67,0],...[84,148,774,837,1001,1081,1279].map(pc=>[pc,24]),
        ...traps.map(pc=>[pc,32])].sort((a,b)=>a[0]-b[0]));
      const calls=[[214,17],[247,37],[287,37],[343,37],[383,37],[481,37],[515,37],[566,37],[600,37],
        [645,57],[667,233],[711,57],[738,461],[801,546],[870,37],[904,37],[962,37],[1028,37],
        [1108,37],[1155,17],[1188,37],[1229,17],[1262,37],[1301,441]];
      const jumps=[[12,631],[222,227],[719,653],[782,1287],[845,1287],[1009,1287],
        [1089,1287],[1163,1168],[1237,1242]];
      const branches=[[194,227],[677,724],[748,787],[811,850],[936,1014],[1055,1094],[1135,1168],[1209,1242]];
      const edges=(kind,pairs)=>pairs.map(([a,b])=>[a,kind,b]);
      assert.deepEqual(control,[...edges('jmp',jumps),...edges('je',branches),...edges('call',calls),
        ...edges('jns',calls.map(([a])=>[a-11,a])),[686,'jns',697],
        ...[128,317,413,429,981].map(a=>[a,'jno',a+11])].sort((a,b)=>a[0]-b[0]));
      assert.equal(ops.get(683),'dec r13d');
      assert.equal(ops.get(979),'sub eax,edx');
    } else if (walk) {
      assert.deepEqual(sys,byte ? [0x376,0x9e1] : token ? [0x365,0x985] : classifier ? [0x3d7,0x9fd] : mask ? [0x338,0x874] : [0x325,0x8d1]);
      const shift=pc=>pc+extra;
      if (classifier) {
        assert.match(ops.get(0x374),/^call 4011b9 /);
        for (const pc of [474,514]) {
          assert.equal(ops.get(pc),'setl al');
          assert.equal(ops.get(pc+3),'movzx eax,al');
        }
      }
      if (extra && !token) assert.equal(ops.get(shift(438)),'and eax,edx');
      assert.deepEqual(services,[[28,32],[48,16],[67,0],[84,24],[109,16],[135,32],[148,24],
        [173,16],[210,32],[243,32],[283,32],[324,32],[339,32],[379,32],[420,32],[436,32],
        ...(classifier ? [[457,32],[491,32]] : []),...(token ? [[452,16]] : []),
        ...[451,473,503,517].map(pc=>[shift(pc),32]),
        ...(byte ? [[570,32]] : []),...(token ? [[546+store,24]] : []),[shift(544)+store,32]]);
      assert.deepEqual(control,[[12,'jmp',shift(441)],[128,'jno',139],[194,'je',227],[203,'jns',214],
        [214,'call',17],[222,'jmp',227],[236,'jns',247],[247,'call',37],[276,'jns',287],
        [287,'call',37],[317,'jno',328],[332,'jns',343],[343,'call',37],[372,'jns',383],
        [383,'call',37],[413,'jno',424],[429,'jno',440],
        ...(classifier ? [[450,'jns',461],[461,'call',37],[484,'jns',495],[495,'call',37]] : []),
        ...[[444,'jns',455],[455,'call',57],[466,'jns',477],[477,'call',233],[487,'je',534],
          [496,'jns',507],[510,'jns',521],[521,'call',57],[529,'jmp',463]].map(([pc,op,to])=>[shift(pc),op,op==='call' ? to : shift(to)]),
        ...(byte ? [[563,'jns',574],[574,'call',37]] : []),
        [shift(537)+store,'jns',shift(548)+store],[shift(548)+store,'call',extra ? 441 : 37]]);
      assert.equal(ops.get(shift(493)),'dec r13d');
      assert.equal(ops.get(186),'setl al');
      for (const pc of [266,306,362,402]) assert.equal(ops.get(pc),'sete al');
    } else if (predicate) {
      assert.deepEqual(sys,[0x22a,0x594]);
      assert.deepEqual(services,[[28,16],[47,32],[87,32],[128,32],[143,32],[183,32],
        [224,32],[240,32],[255,0],[272,24],[290,32]]);
      assert.deepEqual(control,[[12,'jmp',245],[40,'jns',51],[51,'call',17],[80,'jns',91],
        [91,'call',17],[121,'jno',132],[136,'jns',147],[147,'call',17],[176,'jns',187],
        [187,'call',17],[217,'jno',228],[233,'jno',244],[283,'jns',294],[294,'call',37]]);
      for (const pc of [70,110,166,206]) {
        assert.equal(ops.get(pc),'sete al');
        assert.equal(ops.get(pc+3),'movzx eax,al');
      }
    } else if (guard) {
      assert.deepEqual(sys,[0x20e,0x5b0]);
      assert.deepEqual(services,[[28,32],[47,0],[64,24],[89,16],[115,32],[128,24],[153,16],[190,32],[223,32]]);
      assert.deepEqual(control,[[12,'jmp',213],[108,'jno',119],[174,'je',207],[183,'jns',194],
        [194,'call',17],[202,'jmp',207],[216,'jns',227],[227,'call',37]]);
      assert.equal(ops.get(166),'setl al');
    } else {
      assert.deepEqual(sys,[0x23c,0x5f5]);
      assert.deepEqual(services,[[27,0],[44,24],[69,16],[95,32],[108,24],[132,32],[155,16],
        [181,32],[203,32],[217,32],[244,32],[267,16],[286,32]]);
      assert.deepEqual(control,[[12,'jmp',276],[88,'jno',99],[125,'jns',136],[136,'call',17],
        [174,'jno',185],[187,'je',234],[196,'jns',207],[210,'jns',221],[221,'call',17],
        [229,'jmp',144],[237,'jns',248],[248,'call',17],[279,'jns',290],[290,'call',122]]);
      assert.equal(ops.get(193),'dec r13d');
    }
    const r=spawnSync('./witness',[],{cwd:dir,env,stdio:['ignore','pipe','pipe'],timeout:2000,maxBuffer:outer ? 195 : dual ? 170 : arms ? 160 : choice ? 234 : nested ? 74 : sequence ? 72 : 64});
    if (r.error) throw r.error;
    assert.deepEqual([r.status,r.stdout,r.stderr.length],[...result,0]);
    if (arith && !r.status) return r.stdout;
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
};
