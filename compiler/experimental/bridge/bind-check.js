'use strict';

// One checked block of literal initializers. No supplied source, external
// plan, branch target, executable data or prepopulated locals.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {createHash} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {decode} = require('./hosted');
const stack = require('./stack-check');
const special = require('./mixed-special');
const read = file => fs.readFileSync(join(__dirname,file),'utf8');
function pin(bytes,hash) {
  assert.equal(createHash('sha256').update(bytes).digest('hex'),hash);
  return bytes;
}

// Build positions from fixture tokens, without running the bootstrap scanner.
function model(text,base) {
  const names = new Set(), data = [], stackTrace = [], life = [];
  const statements = [...text.matchAll(/bind\s+([a-z]+)\s*=\s*(-?\d+)/g)];
  assert(statements.length && statements.length<=16 && base<=127);
  function event(depth,name,tok,pos) {
    stackTrace.push(base+depth,name,data.length,tok,text.charCodeAt(pos)||-1,pos+1);
  }
  for (const [i,m] of statements.entries()) {
    let name = 0;
    for (const c of m[1]) name = name*32+c.charCodeAt(0)-96;
    name+=256;
    assert(!names.has(name));
    names.add(name);
    event(1,name,name,text.indexOf('=',m.index));
    const imm = Buffer.alloc(4);
    imm.writeInt32LE(Number(m[2]));
    data.push(184,...imm);
    if (!i) data.push(85,72,137,229);
    data.push(80);
    const next = statements[i+1];
    event(0,name,next ? 75460 : 125,next ? next.index+4 : text.indexOf('}')+1);
    life.push(i+1,data.length);
  }
  for (let i=names.size;i>0;i--) {
    data.push(89);
    life.push(i-1,data.length);
  }
  data.push(93);
  const record = Buffer.alloc(1141);
  record.set(data);
  stackTrace.forEach((n,i)=>record.writeInt32LE(n,117+4*i));
  life.forEach((n,i)=>record.writeInt32LE(n,885+4*i));
  return {bytes:Buffer.from(data),record};
}
function fixtures(compile,interpret) {
  const rows = [];
  function frame(text,base=0,cap=117,error=false) {
    const wire = Buffer.alloc(8210);
    wire.set([base,cap,82,78,83,66,1,1,error ? 3 : 0]);
    wire.writeUInt16LE(text.length,10);
    wire.write(text,14,'ascii');
    return wire;
  }
  const reject = (input,status=2)=>rows.push({input,status,bytes:Buffer.alloc(0)});
  const many = n=>'{'+Array.from({length:n},(_,i)=>' bind '+String.fromCharCode(97+i)+'='+i).join('')+'}';
  const one = '{bind x=1}';
  const good = [one,'{ bind abc = -2147483648 bind xyz = 2147483647 }',
    '{\n bind x=0000\tbind xx = -0 bind xxx = 17 }',many(15),many(16),one.padStart(8193)];
  for (const text of good) {
    const {bytes} = model(text,0);
    assert.deepEqual(interpret(Buffer.from(text)),{status:0,bytes});
    // The complete pinned compiler emits this block between the while
    // guard and the backward E9. Its output only enters this comparison.
    const full = compile(Buffer.from('system art main()->Int { while 0 '+text+' return 0 }'));
    assert.equal(full.status,0);
    const expected = Buffer.concat([Buffer.from('41be00020000e900000000b80000000085c00f8400000000','hex'),
      bytes,Buffer.from('e900000000b800000000c3','hex')]);
    expected.writeInt32LE(bytes.length+5,20);
    expected.writeInt32LE(-18-bytes.length,25+bytes.length);
    assert.deepEqual(full.bytes,expected);
    for (const base of [0,127]) rows.push({
      input:frame(text,base,bytes.length),status:0,bytes:model(text,base).record,
    });
  }
  const n = rows.length;
  for (const text of ['{}','{1}','{bind x=}','{bind x=-}','{bind x=1 bind x=2}',
    '{bind a=1 bind b=2 bind a=3}','{bind return=1}','{bind if=1}','{bind while=0}',
    '{bind x=2147483648}','{bind z=-2147483649}','{bind a=1 bind b=2147483648}',
    '{bind a=1 bind b=a}','{bind a=1.x}','{bind x=1 return 0}','{bind x=1}x',
    '{bind z=1','{bind x=1}{}',many(17)]) {
    assert.deepEqual(interpret(Buffer.from(text)),{status:2,bytes:Buffer.alloc(0)},text);
    reject(frame(text));
  }
  for (let i=0;i<117;i++) reject(frame(many(16),127,i));
  for (let i=0;i<one.length;i++) reject(frame(one.slice(0,i)));
  for (const base of [128,129,255]) reject(frame(one,base));
  reject(frame(one,0,118));
  reject(frame(one,0,12,true),3);
  // number() scans '}' and fetches one lookahead before leave().
  reject(frame(one,0,11,true),3);
  reject(frame(one+' ',0,11,true)); // final release fails before the next scan
  reject(frame(one+' ',0,12,true),3);
  reject(frame(one,0,4,true)); // immediate cannot fit before scanning '}'
  reject(frame('{bind x=2147483648',0,117,true)); // digit fault before bump
  reject(frame('{bind x=2147483647',0,117,true),3);
  reject(frame('{bind a=1 bind a=',0,117,true)); // duplicate before '=' consumption
  reject(frame(one.padStart(8194),0,117,true));
  reject(frame(one).subarray(0,-1));
  const dirty = frame(one);
  dirty[8209]=1;
  reject(dirty);
  const failures = rows.length-n;
  rows.push(...rows.slice(0,n));
  return {rows,successes:n*2,failures};
}

// Input spans and machine images are pinned independently per closure.
const profiles = {
  bind: {
    cells:7800, spans:[[244,255],[263,271]],
    source:'ee3ef351740195d604e1ad29ed385a27cd26625a686be06fd134536a454c23ca',
    raw:'910121f280e390826061b0521eece5057dd5e880d834ca78fd38fc92a01c7ec9',
    lower:'0358b0159060bc5581e4acb57c2437159a6b29c7379e8ce9198419c3860c9baa',
    pass:'4bde7d72e7c51a4b6fa5d283c72ca1f5111b2a62667ba8e2426b351a9b0a97f6',
    direct:'cee4ef2b45d515b9243ae637e6aff4c608c43dbdcfeafd90646ff37c40d35b6b',
    cases:fixtures,
  },
  value: {
    cells:8800, spans:[[244,255]],
    source:'4e210f25a2b2798c42df3e2ffe80234d851a9650b373a08f434d56efee7900c6',
    raw:'ed39f4e72e57aa4d0a579e0e4e1e62d440549a967f39fc072462daa71e232aaf',
    lower:'08e744a55a61c6aafbbb11b1cfc59bfa0e5a9186e9cf91c049288a9c5d58802d',
    pass:'46e7d1a3d38cb8c134a70f38faf50e0f5ea0b4a0b8ad2660b180883c01b66b47',
    direct:'eb8cdba9a0ea289a1011d19e02b5ad5f559f82826903dc81d749f8dc9b69b12f',
    cases:require('./value-check'),
  },
  tokcell: {
    cells:24000,
    source:'f38b7c4f9c72d92f8b5dcf16533909eced6381391dfbda18fa78d70a9ee100c0',
    raw:'1f969529a6f4ee5d8bddd3d9515b0431e5e7979407525ab976607cf87ba0fdbd',
    lower:'1320e1ee2fe759bef42a0a9e36463344738981477058122a1346e11ccda28f50',
    pass:'f0c620f107243e06526d8a8aa70eaa4dcabfff4778bbd30fad0fcaf94b653148',
    direct:'f851cd23119264ceee50991298ae35b75635e0e8654be8d511756817740ab113',
    cases:require('./tokcell-check'),
  },
  classify: {
    cells:24000,
    source:'fca1bf77a156527e97cc645b19f20a7d71d116a41cbb7fa626fc7a63bf5e11cc',
    raw:'d16edead4a2d4ddf2d130f9cae52e9308ecfba06e1e7ff0aa501b85b4648bd80',
    lower:'1320e1ee2fe759bef42a0a9e36463344738981477058122a1346e11ccda28f50',
    pass:'f0c620f107243e06526d8a8aa70eaa4dcabfff4778bbd30fad0fcaf94b653148',
    direct:'f5af3125147b7e08473b9763ab2e97ca78546ec3ed1448c746c8ed002865067b',
    cases:require('./classify-check'),
  },
  walk: {
    cells:24000,
    source:'cd61469b72045d6e60dae0fa68efa50be926f96d54b5a9f0f6dce63d8cdbfd13',
    raw:'6a9437da0a70e74fe552cd6c17470433ebf2633d35106c0bb97c942d205aa37b',
    lower:'ac28f8588b9176884d546e5bb2c1c2bb6355549bf9de12c8ea68e32b42036f34',
    pass:'1926ec9142b4ee723672e84754fd103e0b17d62205b3258c99db81773df3ddd6',
    direct:'a2863a55355f96eb901599ade0d21c9e18dea3c3be0d03f8bea9a88cb17eee62',
    cases:require('./walk-check'),
  },
  predicate: {
    cells:24000,
    source:'9c11fc98d1e3387ee26bdc2f32ea8046e4710b3993a5c9130130c588c2702957',
    raw:'d50f32b6d151feeb30a7d84acb75f588c7d3878a21cc2ad366722099784711f5',
    lower:'2104a825e35ff75bde9d565f6d3e6fff8e7c79d55f3c0b3a5d4d5791d49a18c3',
    pass:'99747a1516d500d995c24f39db18b2e4e62ed3b1af836c5c17f8adc4cf59a8aa',
    direct:'768ea74eb2718cacac8c78ed9b58cfa97f6fae8d841619ac07cbad479fca6f1f',
    cases:require('./predicate-check'),
  },
  guard: {
    cells:24000,
    source:'f289f14fbcaebafbf5883c8d9e372b6f4e27d37ae31dc7bf98729ad4557b6a0c',
    raw:'60cbe9d23e71f79945069aa1bacfac38353cc2ad53e4db5562b4d3a2d395c796',
    lower:'e65aec61f8ab940f229524c0c048a705da06394fd51c835cb0b0dc81b3b0f666',
    pass:'6cdc8bf8ae6912661ceac7f6b1a0f9fbdf795116b63104c0f206d506d8765fda',
    direct:'d459ccfc3c6d3b873a6fdbd76d8c6d6e87884627cc970a1888f84fac56e84d92',
    cases:require('./guard-check'),
  },
  cursor: {
    cells:24000,
    source:'30c8c3c0b44112d96872a06e99af3d5e8beb9b1c48a1836948a073565f62f6b7',
    raw:'cf7e921cabe0478308a76f257a71a818b7de96c2731b633487e042fc84e4b96e',
    lower:'311b83c0910b9f5795a67e0bd1617c01b0f6f83250084684dd174460b2a3d427',
    pass:'1bd8f0375d4c591d76e91833afd05ad7bb070947d12700efcf52fef6e9514607',
    direct:'9dc0091663321a6d249a2d1e15482063e16c013a4ea16a457a4bdd3d0272e84c',
    cases:require('./cursor-check'),
  },
  state: {
    cells:24000,
    source:'ce3af5c0c0051b9394144fe05b829061b63b35d890a2709eaa17af8456d1c4b5',
    raw:'70904c97e2fc96d58521cb5a11d7ca82a64104de801cfa26aa2d7ffc0dd5b202',
    lower:'8466c736f2be1aeb68e75a9c54ca1e3889ce5f42a28747bde68a57526d7d979f',
    pass:'8a4aa78e688616fa3c4e1bc19c694f69b3e2dcf7fca08953ac34893c547a11da',
    direct:'76121db874e3f0513b49bf4db268719d95b5bca87f4248e30c8689a89cc2ff12',
    cases:(compile,source)=>require('./cell-check')(compile),
  },
  loop: {
    cells:20000,
    source:'f62d01fe53850f305cc1a2f4be515ef2d865167fa22ab7b602735d4754807b06',
    raw:'9bd42d2e5a2bc3dec8772e53e6a81311de25f0d0b68eab4733b3a27f543d11a4',
    lower:'e6ea3dbc5a94adc42b985c629d65895a26600e295430c328942b61cea1bfdea4',
    pass:'b7bb331dcd3d8a56abab35d18b20405497818494381b23128d628d6dd5b70143',
    direct:'63bfa95534ced77776d7918ba77647a75e7f8b10ee0062c353c7b2619fc09b13',
    cases:(compile,source)=>require('./top-check')(compile,source,'loop'),
  },
  header: {
    cells:20000,
    source:'ad7dfd47717e163707c50974f1a002e6ce4038b49cea76a4e91466c508df96e5',
    raw:'3448ade1c358911e93f9233c2ba501935c507b9c5d540da46f769d37e786a06f',
    lower:'a1bcbbf75a7e0d9650e5a539aa4119d205aa7a42e048394044b456a66c71fd07',
    pass:'ead50cebb42c33ab324b4b88395b4f64d9a76aa4cd1d92ca893a60834c63f72f',
    direct:'29d8a095e78771cc69df70a0fa35ba4ed82cd7fb7ddfbf19636201c1e7ad6a1e',
    cases:(compile,source)=>require('./top-check')(compile,source,'header'),
  },
  block: {
    cells:20000,
    source:'299390c5bf8e2ef16a14c1904f72b98326fe169e94fd53fcc2e02dc1b4c59626',
    raw:'7d317f633d2d619533d3a22780e1cd6e2608557b2f7b3af03dff0f38b2cc8701',
    lower:'d26e1883385fe5c316ca72d786d4ae818b9d1540ad370ee4fd34fee37c7edcb5',
    pass:'70af3ef414ce5fda9822bd39dbedc46f4e41f0c8b2a4ac11e030a5a15792ee3b',
    direct:'7beede0df504d4f7d9064b44e723aef0530fef14c5786e909dfb9cffc9030ecf',
    cases:(compile,source)=>require('./top-check')(compile,source,'block'),
  },
  scoped: {
    cells:20000,
    source:'4e2ad3328e6f79595aa29beb2812040513b432fdb28db1ce66ebe8f3b21ab985',
    raw:'250b056d3f9316b4bf0a3e3c18f0d5041ede9ff36f1c44bbeea9f08ded8531c3',
    lower:'7fe6dfa5bbb93dd5d789d031e010813d928983c7e8f151d20fa12a835030a839',
    pass:'666a3cb16931edb930858eb92bc35fb35a00f25b4e7afa5eb432c3447df1c902',
    direct:'8280df06b1453be865f5891632922d00ac2a61f79eed38e98b6cc9f0f8d26172',
    cases:(compile,source)=>require('./top-check')(compile,source,'scoped'),
  },
  loads: {
    cells:20000,
    source:'8b6d60bc30e4c4fc076235b2ea7ffbea3a34fb272f215fe393e0f7b3c6b29c7c',
    raw:'d6d68f4c264f806e0c961401a2ec34b4740b7a07ce62581d294592e649f6699d',
    lower:'c5609de7b6c34324016d61bb18c64f93d8f874c59d71262f56b22750541e0f65',
    pass:'fa23e97a2715bc67e621517dcb04dcacbc54c33dc5abfb7a592d92ff0125c66c',
    direct:'99b38e54db170acbd8aeac08d621bd0017b94aead9bdc16775c2855c4f434d89',
    cases:(compile,source)=>require('./top-check')(compile,source,'loads'),
  },
  live: {
    cells:20000,
    source:'ff46b38d2186f63e8b0f4bee78f3aaacc24148d986c6787776ae41a6120074da',
    raw:'1d6f04524d40cf2b38c788da2224745ac38c71e483eba96b0c18293a800261a0',
    lower:'a811baa541d68e41c35b857778ee35eafcdd31f01aa4d0e772d6aac6874b645e',
    pass:'f8e1cc787db4009c3364133305286ef70df612514c226170a1cde00325721aa0',
    direct:'ab31d3e4ccc8274fe649f3b5ffeb513bac7900ce2689f758ebb6d4f386a827a5',
    cases:require('./live-check'),
  },
  recur: {
    cells:12000,
    source:'6f933ba02f4a3da9bebb3420454d4d6d475be0dd7b7c13dca9e9a984fb34f13a',
    raw:'1c4bd4ebea93f73b4083e1fa4f4ae25d8c3b4c560fd19e14907ea187eb4280fc',
    lower:'03d374c7390d7e03e8f2186c1ec5200fdc9e89a274a7c68e86ca7be2444c26f0',
    pass:'14b66546f50e2647b1c48b63d8a41c983f0f9c63c53dcab2caf6af62a1bf636d',
    direct:'5e8d6e74842e51d5e02c03599a73e1c34d096de5277e6273c9c2efff4957f958',
    cases:require('./recur-check'),
  },
  pushes: {
    cells:2000,
    source:'f95277cf3138cb0cdc153aa635e233e2633eb9cabf810609190559918b53e00b',
    raw:'230659e9f0a0e9b76129fad2a26b88f739faa11cfa22330fb4b5d903ece83aa3',
    lower:'361667670f43e8335081fabc1b54c96c994f8b5096a64d5650ae8d0b8ae117a3',
    pass:'a21134b95b34e1632e6206be7e47de099053132bfd490727e312e7190a752a25',
    direct:'b77948c7071b1490aa486c15319bc3ecf75c8acdba85297210b88bb21388f2c7',
    cases:compile=>require('./signature-check')(compile,true),
  },
  signature: {
    cells:2000,
    source:'13055ee5edf5fec79f8de55df70fb4b7dc88b6b700695db7f010a36c81842a35',
    raw:'bd70009f40585467d9f4e15147cb5e81972ee071788d00dbf2ae24c73d052c88',
    lower:'276ee444ada996ae3843fa99f30251a11a84a6e9b351e043a4886c498659d0bf',
    pass:'b3262dc71f59d1f4db5b9488e2a07148201efa21cd2dfbb17b5cc80d2850de9c',
    direct:'0c570d87692bd38dc787cb5a6e24752b004d88e250147418ecc9cf4eeacf19af',
    cases:require('./signature-check'),
  },
  shift: {
    cells:23000, spans:[[182,191],[109,133],[234,272]],
    source:'38685aea83f396d9817e42a75487e0efa9287742e9f30891a712606d4d2f88b2',
    raw:'755e762e55957a803327946caf02c517050b2ff1c05982d0e6da02379a9c0fd6',
    lower:'1f1ed62222c3ab5c8475b82302b16eb60963441f3bb88ed3ffcf9d54be9635f1',
    pass:'b03e289d6323ffd9210755509f641b73e34da549718fa442ab643f2d1ac38a9d',
    direct:'e78c12c0663f3399bcf6ac787bbc8fead2ccee12e4b5cd2ee46ed51ef8b406d0',
    cases:(compile,interpret)=>require('./top-check')(compile,interpret,'shift'),
  },
  math: {
    cells:23000, spans:[[182,191],[109,133],[234,272]],
    source:'07edba0ff0026552a48ce60de0db90f0cc60ae2535dd52548319ca9b8fcbbd9f',
    raw:'cda17bbc430055970084e882227962bb850231e1a56e3bc0e8bcdf6abfca2a0f',
    lower:'1b6aac40f7b1c15acb8facdef2d85b96e2fffdc0674616cc8602ef53cb3e11c1',
    pass:'6fdbeea8f3abcf6250d3b8f0709655e3a42aebacf34f3f91f928f9675839f9c4',
    direct:'91149f1fabf96be79ba371c6e27d8b1153d46997213cf51c97712f34dc40f98c',
    cases:(compile,interpret)=>require('./top-check')(compile,interpret,'math'),
  },
  tree: {
    cells:23000, spans:[[182,191],[109,133],[234,272]],
    source:'6e62cafcc5c455ff5337356090c109ebeca42204c9013a0a9ddd108868b61ead',
    raw:'fc8ae36ccba55d8ee5c301e6e5ee121f0fb55ef66c28809ee2c29c218ebf9ecb',
    lower:'22c8c7fbc2387e4caf887c5570be1fe0985410b1f55c75ee693c33dcf66ae434',
    pass:'4889a21517efc7a99b4cc166a3f54111010d1f499c9af9a0b10ff09c2dc7208f',
    direct:'9af05441399135e2a2dbb1649d43e8d8abf514ccef971341bf07dc81eb11a9df',
    cases:(compile,interpret)=>require('./top-check')(compile,interpret,'tree'),
  },
  nest: {
    cells:21000, spans:[[182,191],[109,133],[234,272]],
    source:'506ac08448d37a228b7df184a3d768816935bd303cea5906ecb1fef0372f0a61',
    raw:'146ace80fd8b36e1dff92fc0d99d946e4d17f364c2116cb458918daecaa71bf4',
    lower:'45ec44a6403c145e5252d9b9fda3c41486f5bfa9624c7b93e10e5d54530848fc',
    pass:'5b0910b84dccc0fdbbe66ead5d601c0c742725e9b8fb1839413fa9fa2d0360cb',
    direct:'dd78d7bafbbc428c0558b134862cd1dc7e25e6c6afd2c651bc9036911d758af2',
    cases:(compile,interpret)=>require('./top-check')(compile,interpret,'nest'),
  },
  graph: {
    cells:21000, spans:[[182,191],[109,133],[234,272]],
    source:'7252476d912ceddf796a0ec07c1ec577c73ae730330eb320ffbc208f66f3cf42',
    raw:'f6d551359293f82c228baf9992c8e2ac0e5cea8d400ebb82b10acfc5e5c1cb3b',
    lower:'10789e5619de927e70d7504c167c04b8444a6777266cd581aeada77fc8694eda',
    pass:'f51919f1d51745f239f9ca36cc7458ab81b9e36f41cef6971da4f0c078cd8ceb',
    direct:'9aad8df7fa12ca17530eceb1b5bbc6d03e8899269bc2a41fe578f57e0f013564',
    cases:(compile,interpret)=>require('./top-check')(compile,interpret,true),
  },
  top: {
    cells:21000, spans:[[182,191],[109,133],[234,272]],
    source:'a7c339a6ce7ed51c1ac89e6025fedde5e17f4f473bae0bd24cf5f640ffe4fa42',
    raw:'1c4f0d902ed230cc6054d5c469537c93f61c8933df8773b768cabae0b84aa717',
    lower:'959955ead803c50de7f3896eedb74b1404f898ee36535ab57fb25c5e933bda70',
    pass:'e6d3941d1b2489f3a74e7332586d9854e25847a85e0fc548a39a95fb808f5c4a',
    direct:'2e5c385761a5a21429147ba80a2ab23ece1259f3181e699625e851c379fdcd32',
    cases:require('./top-check'),
  },
  entry: {
    cells:21000, spans:[[182,191],[109,133],[234,272]],
    source:'f683d653475351d983c5876e905bbbf2cd07dcbad493299c58a3911fb1110ae1',
    raw:'0f0226fabdd27d3f26935931a1f7013fecb5e22e1d1637a28b42246aa9943ee7',
    lower:'7a4461d835011ea39f17a0bdb6699e79714cb84831f46bc069d5006eac9d5c6d',
    pass:'665e02cd537963103bb131c6f673335d2045d61426ed01c9d4ca192c0e96c94c',
    direct:'f3f4cf7f7074851a930afd46b9f2d345939b0fdc3b1750e13d1a146bca2a2192',
    cases:require('./entry-check'),
  },
  decl: {
    cells:21000, spans:[[182,191],[109,133],[234,272]],
    source:'346513a05e2c03015ebee3640d3927ad7cbb1aeb68d974a07c94728c0af42e9e',
    raw:'a91329e0b9ca7384feae1d81a4ce7080d6ce8a5ab98737a34c4a5329695325ff',
    lower:'7f2e4e246ac2e81e9eadc2200c609f8a92408fa1fe0fe9ac4eaaf51541a185f5',
    pass:'3b59d071c77925245c3eee7604d65f5adb847087f86a9300f928e140d53c9c8c',
    direct:'6a83550d6c3eb309389133ce0d0334fd25d022650d43654502257d2f256455b5',
    cases:require('./decl-check'),
  },
  args: {
    cells:12600, spans:[[182,191],[109,133],[234,272]],
    source:'9b45f1b7097b5fc63fd6107d68bb45352df402b5144defcd3d30057ad712c727',
    raw:'69c35a58da7bf2e369c1d425381c09245bd9ffd7460013042e26ff348e8c5e46',
    lower:'59a986a8d802d03596cd7b6dbb1d938f3296d1edebd29fc5fae253d2e0d08c89',
    pass:'47911275f16afb24e068ed5122a34646b447a688f34969deb7cf25e44aac7c4c',
    direct:'f7b55a3af7b979af7b5aa375ca1a21333b747f7a42fa77715084a5a7d222282e',
    cases:require('./args-check'),
  },
  call: {
    cells:15400, spans:[[109,122],[126,133],[234,272]],
    source:'015647b85b338219e974033ee7c800ef1c509d480ced275e1b61f3bd0c148cf3',
    raw:'dc839646a5c2402afb62689c98ee030769d7daadff0fbddd50f2e56f24a4366b',
    lower:'8c1d7eff14e8b6b2ee9682767b168a8b29641e14f9e2b943429ac5671a435b65',
    pass:'45fac0755c1302adff897c6b5afe9d0d958ae3014f32073a1fa89f39eca68df0',
    direct:'8060bc08ab68e96bb6d299b230a714ad878e46597888c300a73e4120d1307adc',
    cases:require('./call-check'),
  },
  param: {
    cells:11300, spans:[[234,272]],
    source:'cc34a013f89c523671c77a3320aa4b76f8697dd30ada3628be7d93f0acfccf5d',
    raw:'6984a0c0a97ca019b2215c407ce03e4668baeeaa3eb14dd93f6870290aaa466d',
    lower:'2b4cf7d03f1a244f00a4c46d0b961fa52e52bf70e94f678b49425be6575bcb37',
    pass:'8e04429224b250d191cff5d5877a0ebee8ed17fb8f29fd948466fd66f6e9e476',
    direct:'d59412edca34426627c730e36661ff65a7851d415863edf64ef6e48b321e4d10',
    cases:require('./param-check'),
  },
};
function topSource(read) {
  const args=read('args-probe.inc').split('art finish()')[0]
    .replace('art arg()', 'art inner()')
    .replace('art caller()', read('top-probe.inc')+'art caller()');
  return read('call-probe.inc').split('art arg()')[0]+args+
    read('decl-probe.inc').split('art main()')[0]+read('top-main.inc');
}
// Specialize one nested invocation of the same checked caller. Its
// argument can only be a leaf, so the probe itself remains acyclic.
function nestSource(read) {
  const base=topSource(read);
  const caller=base.slice(base.indexOf('art caller()'),base.indexOf('art decl()'));
  const unary=caller.replace('art caller()', 'art unary()').replace('    arg()', '    inner()');
  return base.slice(0,base.indexOf('art arg()'))+unary+read('nest-arg.inc')+
    caller+read('nest-probe.inc');
}
// Keep the same declaration scope, replacing recursive argument descent
// with an explicit stack of signature, target and remaining arity.
function treeSource(read) {
  const base=topSource(read);
  const decl=read('nest-probe.inc')
    .replace('if eq(tok(),get(300)) {} else { bad() }',
      'if add(eq(tok(),get(300)),eq(tok(),get(301))) {} else { bad() }')
    .replace('    if eq(get(12),get(301)) {} else { bad() }','');
  return base.slice(0,base.indexOf('art arg()'))+read('tree-call.inc')+decl;
}
// Same declarations and leaf reference routine as TREE. Include only
// the three checked arithmetic cases of the pinned binary() routine.
function mathSource(read,lines) {
  const base=treeSource(read);
  const decl=base.slice(base.indexOf('art decl()'))
    .replace('if add(eq(tok(),get(300)),eq(tok(),get(301)))','if branch()');
  const binary=[...lines.slice(150,155),...lines.slice(160,162)].join('\n')+'\n';
  return base.slice(0,base.indexOf('art inner()'))+binary+read('math-call.inc')+decl;
}
function wideSource(read,lines) {
  return mathSource(read,lines)
    .replace('lt(get(21),4)','lt(get(21),5)')
    .replace('lt(get(20),7)','lt(get(20),9)');
}
// Keep WIDE's traversal and take the logical shift case verbatim from
// binary(). Token 19986 is a binary operator, never a call target.
function shiftSource(read,lines) {
  assert(lines[156].includes('if eq(top(),19986)'));
  return wideSource(read,lines)
    .replace(lines[154],lines[154]+'\n'+lines[156])
    .replace('add(eq(tok(),20386),eq(tok(),14252))',
      'add(eq(tok(),20386),add(eq(tok(),14252),eq(tok(),19986)))');
}
function tokcellSource(lines) {
  // cell() requires the digit token before number(), excluding a sign.
  // Reuse the exact comparison layout for nonnegative literals 0..2.
  return classifySource(lines).replace('add(eq(get(6),0),eq(get(6),2))',
    'add(lt(get(6),2),eq(get(6),2))');
}
function classifySource(lines) {
  return walkSource(lines)
    .replace(lines[158]+'\n'+lines[159],lines[158]+'\n'+lines[159]+'\n'+lines[155])
    .replace('add(eq(top(),660),eq(top(),17332))','add(eq(top(),660),add(eq(top(),67268),eq(top(),17332)))')
    .replace('if lt(get(11),5) { decl()', 'if lt(get(11),6) { decl()');
}
function walkSource(lines) {
  // Expression statements only. Keep both original comparison arms,
  // the full body with tick and the named entry path.
  const body=['art stmt()->Int { expr() return 0 }',...lines.slice(79,87),
    ...lines.slice(133,140),...lines.slice(381,404)].join('\n');
  return predicateSource(lines)
    .replace(lines[158],lines.slice(158,160).join('\n'))
    .replace('eq(top(),433)),eq(top(),17332)','eq(top(),433)),add(eq(top(),660),eq(top(),17332))')
    .replace(/art stmt\(\)[\s\S]*?art formal/,body+'\nart formal')
    .replace('if lt(get(11),3) { decl()', 'if lt(get(11),5) { decl()');
}
function predicateSource(lines) {
  // Use the original eq arm (Bool tag 63) and the compiler's
  // named entry lookup. There is no top-level expression fallback.
  return guardSource(lines)
    .replace(lines[159],lines[158])
    .replace('eq(top(),660)),eq(top(),17332)','eq(top(),433)),eq(top(),17332)')
    .replace('if lt(get(11),2) { decl()', 'if lt(get(11),3) { decl()')
    .replace(/  if eq\(tok\(\),609900366\) \{\n    if lookup\(\)[\s\S]*?  if eq\(tok\(\),-1\)/,
      [lines[517],lines[518],'  if eq(tok(),-1)'].join('\n'));
}
function guardSource(lines) {
  // Use the pinned if arm in place of while. The Bool result of lt
  // feeds truth(). The only abort payload in bad() is literal 2.
  const body=blockSource(lines).match(/art save\(\)[\s\S]*?art formal/)[0];
  return cursorSource(lines)
    .replace(/art save\(\)[\s\S]*?art formal/,body)
    .replace(lines[153],lines[159])
    .replace('eq(top(),20386)),eq(top(),17332)', 'eq(top(),660)),eq(top(),17332)')
    .replace(lines[297]+'\n} else { if eq(top(),7604) {',
      [lines[297],lines[298],'} else { if add(eq(top(),7604),eq(top(),1130324)) {'].join('\n'))
    .replace('\nput(4,16) emit()\n',
      '\nif eq(top(),1130324) { if eq(get(6),2) {} else { bad() } put(4,32) emit() } else { put(4,16) emit() }\n');
}
function cursorSource(lines) {
  return stateSource(lines)
    .replace(lines[308],lines[307]+'\n'+lines[308])
    .replace(lines[330]+'\n} }',lines[330]+'\n} } }');
}
function stateSource(lines) {
  // Only a literal index can be parsed here. number() leaves the
  // checked immediate in cell 6 even after scan().
  const helpers=[...lines.slice(122,126),...lines.slice(140,154),lines[157],...lines.slice(160,162),
    ...lines.slice(178,191),'art cell()->Int {',' if eq(tok(),0) {} else { bad() } number()',
    ' if add(eq(get(6),0),eq(get(6),2)) {} else { bad() } return 0','}'];
  const intrinsic=[
    'if add(add(eq(top(),1412),eq(top(),20386)),eq(top(),17332)) {',
    lines[296].replace('expr()', 'if eq(top(),17332) { cell() } else { expr() }'),lines[297],
    '} else { if eq(top(),7604) {',lines[301].replace('expr()','cell()'),
    'put(4,16) emit()',lines[305],lines[306]];
  return loopSource(lines).replace(lines.slice(178,186).join('\n')+'\n','')
    .replace('art expr()',helpers.join('\n')+'\nart expr()')
    .replace(lines[308],intrinsic.join('\n')+'\n'+lines[308])
    .replace(lines[330]+'\n'+lines[334],lines[330]+'\n} }\n'+lines[334])
    .replace('  } else { bad() }\n  return 0\n}\nart save()',lines[378]+'\n  return 0\n}\nart save()');
}
function loopSource(lines) {
  // body() takes only the while arm. Keep tick, leave and both
  // displacement calculations verbatim from the pinned compiler.
  const block=[...lines.slice(79,87),...lines.slice(133,140),...lines.slice(381,384),
    '    if eq(tok(),24389253) {',...lines.slice(385,394),'      } else { bad() }',...lines.slice(400,404)];
  return scopedSource(lines).replace(/art body\(\)[\s\S]*?art formal/,block.join('\n')+'\nart formal')
    .replace(lines[503],lines.slice(493,504).join('\n'));
}
function blockSource(lines) {
  // Syntactic inventory only, over the hash-pinned bootstrap source.
  const counts=lines.join('\n').split(/^art /m).slice(1).map(fn=>{
    let depth=0,count=0;
    for (const token of fn.match(/\bif\b|[{}]/g)) {
      if (token==='if' && depth===1) count++;
      if (token==='{') depth++;
      if (token==='}') depth--;
    }
    assert.equal(depth,0);
    return [fn.split('(')[0],count];
  });
  assert.equal(counts.length,55);
  assert.deepEqual(counts.filter(([,n])=>n>=8).sort(),[['binary',8],['decl',15]]);

  // Retain the actual if arm, excluding while and its loop budget path.
  const block=[...lines.slice(79,87),...lines.slice(381,384),
    '    if eq(tok(),550) {',...lines.slice(385,387),...lines.slice(388,391),
    ...lines.slice(395,399),...lines.slice(400,404)];
  return scopedSource(lines).replace(/art body\(\)[\s\S]*?art formal/,block.join('\n')+'\nart formal');
}
function scopedSource(lines) {
  const stmt=[...lines.slice(355,373),'    } else { bad() }',
    '  } else { bad() }',...lines.slice(379,384),'    stmt()',...lines.slice(401,404)];
  // Keep only the pinned immutable binding arm and one function scope.
  return loadsSource(lines)
    .replace('art expr()',lines.slice(244,271).join('\n')+'\nart expr()')
    .replace(' } else { param() }\n'+lines[337],lines[335]+'\n'+lines[337])
    .replace('art formal()',stmt.join('\n')+'\nart formal()')
    .replace(lines[484].replace('body() ',''),lines[484])
    .replace(lines[488].replace('leave() ',''),lines[488]);
}
function loadsSource(lines) {
  const slot=lines.slice(167,178).join('\n');
  const param=[...lines.slice(234,237),'  if get(60) { bad() } else {}',
    ...lines.slice(240,244)].join('\n');
  // Only the no-locals, Int branch of value() is reachable here.
  return liveSource(lines).replace(slot+'\n','')
    .replace('art expr()',slot+'\n'+param+'\nart expr()')
    .replace(' } else { bad() }\n'+lines[337], ' } else { param() }\n'+lines[337]);
}
function liveSource(lines) {
  // Extend the pinned recursive slice with ordinary Int declarations.
  // No statement blocks, named types, program header or implicit main.
  return [recurSource(lines).split('art main()')[0].trimEnd(),
    ...lines.slice(162,186),...lines.slice(404,415),lines[415].replace('named()','bad()'),
    ...lines.slice(416,441),...lines.slice(452,455),...lines.slice(456,458),
    lines[458],lines[459]+' bad() }',...lines.slice(464,484),
    lines[484].replace('body() ',''),...lines.slice(485,488),
    lines[488].replace('leave() ',''),...lines.slice(489,493),
    ...lines.slice(503,505),' while eq(tok(),get(17)) { if lt(get(11),2) { decl() } else { bad() } }',
    ' if get(11) {} else { bad() }',...lines.slice(508,516),
    ' } else { bad() }',lines[520],' return 0','}'].join('\n');
}
function recurSource(lines) {
  // Keep the literal and ordinary call paths of the pinned expr. Remove
  // constructors, intrinsics and variable fallback. Require a full call.
  return [...lines.slice(0,79),...lines.slice(87,122),...lines.slice(126,133),
    ...lines.slice(271,275),lines[277].split('else { ')[1].split(' }')[0],
    ...lines.slice(293,295),...lines.slice(308,331),lines[334],
    ' } else { bad() }',...lines.slice(337,339),...lines.slice(353,355),
    'art main()->Int {',' bump() scan()',
    ' if eq(tok(),get(12)) {} else { bad() }',
    ' expr()',' if eq(tok(),-1) {} else { bad() }',' return 0','}'].join('\n');
}
function pushesSource(lines) {
  return [...lines.slice(0,2),lines[71],lines[77],...lines.slice(109,122),...lines.slice(72,77),
    'art main()->Int {',...lines.slice(308,313),'  return 0','}'].join('\n');
}
function signatureSource(lines) {
  return [...lines.slice(0,2),lines[71],lines[77],...lines.slice(109,122),
    'art main()->Int {',...lines.slice(308,311),'  return 0','}'].join('\n');
}
function prepare(compiler,compilerBytes,live=false) {
  const profile = ['tokcell','classify','walk','predicate','guard','cursor','state','loop','header','block','scoped','loads','live','recur','pushes','signature','shift','wide','math','tree','nest','graph','top','entry','decl','args','call','param'].includes(live) ? live : live ? 'value' : 'bind';
  const pins = profile==='wide' ? {
    ...profiles.math,
    source:'c409f2f8755bb2a4e3d43e1225c8cc83254ddc8ed1aa20778d2d68569507fc4f',
    raw:'57ae1b47480eccd0d289b46552708c4081280ea75aae3bbc7afe404ff3a73dec',
    direct:'3ff45aed94d05965e3a8e7f9116d363d602e222302d2325ff7ec518f1538c117',
    cases:(compile,interpret)=>require('./top-check')(compile,interpret,'wide'),
  } : profiles[profile];
  const lines = compiler.toString().split('\n');
  // Share the pinned formal/binding and argument specializations verbatim.
  const body = profile === 'tokcell' ? tokcellSource(lines)
    : profile === 'classify' ? classifySource(lines)
    : profile === 'walk' ? walkSource(lines)
    : profile === 'predicate' ? predicateSource(lines)
    : profile === 'guard' ? guardSource(lines)
    : profile === 'cursor' ? cursorSource(lines)
    : profile === 'state' ? stateSource(lines)
    : profile === 'loop' ? loopSource(lines)
    : profile === 'header' ? blockSource(lines).replace(lines[503],lines.slice(493,504).join('\n'))
    : profile === 'block' ? blockSource(lines)
    : profile === 'scoped' ? scopedSource(lines)
    : profile === 'loads' ? loadsSource(lines)
    : profile === 'live' ? liveSource(lines)
    : profile === 'recur' ? recurSource(lines)
    : profile === 'pushes' ? pushesSource(lines)
    : profile === 'signature' ? signatureSource(lines)
    : profile === 'shift' ? shiftSource(read,lines)
    : profile === 'wide' ? wideSource(read,lines)
    : profile === 'math' ? mathSource(read,lines)
    : profile === 'tree' ? treeSource(read)
    : profile === 'nest' ? nestSource(read)
    : profile === 'graph' ? topSource(read).split('art decl()')[0]+read('graph-probe.inc')
    : profile === 'top' ? topSource(read) : profile === 'entry'
    ? read('decl-probe.inc').split('art main()')[0]+read('entry-probe.inc')
    : read(profile+'-probe.inc');
  const probe = profile === 'decl' || profile === 'entry'
    ? read('call-probe.inc').split('art arg()')[0]+read('args-probe.inc').split('art finish()')[0]+body
    : body;
  const source = pin(Buffer.from(['signature','pushes','recur','live','loads','scoped','block','header','loop','state','cursor','guard','predicate','walk','classify','tokcell'].includes(profile) ? probe : [...lines.slice(0,109),...lines.slice(167,182),
    ...pins.spans.flatMap(([a,b])=>lines.slice(a,b)),probe].join('\n')),pins.source);
  const compile = decode(compilerBytes,true);
  const raw = compile(source);
  assert.equal(raw.status,0);
  const bytes = pin(raw.bytes,pins.raw);
  stack.checkAssembly(source,bytes,profile);
  const template = read('mixed-lower.runelle').split('\n');
  const size = s=>s.replaceAll('6975',String(bytes.length)).replaceAll('7007',String(bytes.length+32))
    .replaceAll('7100',String(pins.cells));
  // The limit arm changes only main. Reuse the identical service sites before it.
  const cells=profile==='state' || profile==='cursor';
  const guarded=profile==='guard' || profile==='predicate' || (profile==='walk' || profile==='classify' || profile==='tokcell');
  let sites=read((guarded ? 'guard' : cells ? 'loop' : profile==='wide' ? 'math' : profile)+'-sites.inc');
  if (profile==='header' || profile==='loop' || cells || guarded) {
    const original=read('block-sites.inc').split('\n').slice(0,672).join('\n')+'\n'+read('header-sites.inc');
    const rows=original.split('\n');
    // tick and the while arm replace sites 443–504. All subsequent
    // service positions move by the same 365 bytes.
    // Guard keeps the if arm, replacing only the intrinsic region.
    sites=guarded ? rows.slice(0,275).join('\n')+'\n'+sites+
      rows.slice(375).join('\n').replace(/put\(4,(\d+)\)/g,(_,pc)=>'put(4,'+(Number(pc)+3976)+')')
      : profile==='header' ? original : rows.slice(0,442).join('\n')+'\n'+sites+
      rows.slice(504).join('\n').replace(/put\(4,(\d+)\)/g,(_,pc)=>'put(4,'+(Number(pc)+365)+')');
  }
  if (cells) {
    const rows=sites.split('\n');
    // New intrinsic dispatch replaces the expr region. The suffix
    // retains all its old service kinds, shifted by 3065 bytes.
    sites=rows.slice(0,275).join('\n')+'\n'+read('state-sites.inc')+
      rows.slice(375).join('\n').replace(/put\(4,(\d+)\)/g,(_,pc)=>'put(4,'+(Number(pc)+3065)+')');
    if (profile==='cursor') {
      // Insert the pinned read arm before ordinary call resolution.
      const before=sites.split('\n');
      sites=before.slice(0,409).join('\n')+'\n'+read('cursor-sites.inc')+
        before.slice(409).join('\n').replace(/put\(4,(\d+)\)/g,(_,pc)=>'put(4,'+(Number(pc)+304)+')');
    }
  }
  if (profile==='predicate' || (profile==='walk' || profile==='classify' || profile==='tokcell')) {
    // Equality has the same site layout as signed comparison. Only
    // the named main entry changes the final dispatch sequence.
    sites=sites.split('\n').slice(0,863).join('\n')+'\n'+read('predicate-sites.inc');
  }
  if ((profile==='walk' || profile==='classify' || profile==='tokcell')) {
    // Preserve predicate sites in each unchanged span around lt,
    // binary dispatch and the combined statement and loop bodies.
    const old=sites.split('\n'), added=read('walk-sites.inc').trimEnd().split('\n');
    const move=(start,end,delta)=>old.slice(start,end).map(row=>
      row.replace(/put\(4,(\d+)\)/,(_,pc)=>'put(4,'+(Number(pc)+delta)+')'));
    sites=[...old.slice(0,345),...added.slice(0,17),...move(345,388,420),
      ...added.slice(17,27),...move(396,529,476),...added.slice(27),...move(635,874,106),''].join('\n');
  }
  if (profile==='classify' || profile==='tokcell') {
    // Two new emit calls and a longer dispatch expression. Preserve
    // every unchanged service kind around these seven new sites.
    const old=sites.split('\n'), added=read('classify-sites.inc').trimEnd().split('\n');
    const move=(start,end,delta)=>old.slice(start,end).map(row=>
      row.replace(/put\(4,(\d+)\)/,(_,pc)=>'put(4,'+(Number(pc)+delta)+')'));
    sites=[...old.slice(0,366),...added.slice(0,5),...move(366,406,144),
      ...added.slice(5),...move(406,883,200),''].join('\n');
  }
  if (cells || guarded) {
    // bind() never writes cell 7. Reuse consecutive equal kinds to
    // keep the pass below the bootstrap's 61440-byte output ceiling.
    let last;
    sites=sites.replace(/ put\(7,(-?\d+)\)/g,(m,k)=>last===k ? '' : (last=k,m));
  }
  const lower = pin(Buffer.from(size(template.slice(0,57).join('\n'))+'\n'+sites+
    size(template.slice(-7).join('\n'))),pins.lower);
  const pass = compile(lower);
  assert.equal(pass.status,0);
  pin(pass.bytes,pins.pass);
  stack.checkAssembly(lower,pass.bytes,null,true);
  const direct = decode(pass.bytes,true)(bytes);
  assert.equal(direct.status,0);
  pin(direct.bytes,pins.direct);
  assert.deepEqual(direct.bytes,special.oracle(source,live ? profile : true));
  const cases = pins.cases;
  const extra={};
  if (profile==='block') for (const name of ['pair','series','deep'])
    extra[name]=require('./top-check')(compile,source,name);
  return {extra,source,lower,bytes,pass:pass.bytes,direct:direct.bytes,...(['tokcell','classify','walk','predicate','guard','cursor','state','loop','header','block','scoped','loads','live','recur'].includes(profile) ? cases(compile,profile==='cursor' || guarded ? lines : source) : cases(compile,decode(bytes,true)))};
}
function verify(dir,bind,live=false) {
  const profile = ['tokcell','classify','walk','predicate','guard','cursor','state','loop','header','block','scoped','loads','live','recur','pushes','signature','shift','wide','math','tree','nest','graph','top','entry','decl','args','call','param'].includes(live) ? live : live ? 'value' : 'bind';
  special.verify(dir,bind,bind,live ? profile : true);
  verifyRows(dir,bind,profile,live);
  if (profile==='block') for (const name of ['pair','series','deep'])
    verifyRows(join(dir,'..',name),bind.extra[name],name,true);
}
function verifyRows(dir,bind,profile,live) {
  for (const [i,{input,status,bytes}] of bind.rows.entries()) {
    const r = spawnSync('./direct',[],{
      cwd:dir,input,timeout:2000,maxBuffer:2048,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},
    });
    if (r.error) throw r.error;
    assert.deepEqual([r.status,r.stderr.length],[status,0],profile+' row '+i);
    if (['pair','series','deep','header','loop','state','cursor','guard','predicate','walk','classify','tokcell'].includes(profile) && !status) bind.validate(r.stdout,input[0],i);
    else if (live && !status) bind.validate(r.stdout,input[0]);
    assert.deepEqual(r.stdout,bytes,profile+' trace '+i);
    if (['tokcell','classify','walk','predicate','guard','cursor','state','loop','header','deep','series','pair','block','scoped','loads','top','graph','nest','tree','math','wide','shift'].includes(profile) && !status) bind.witness(i,r.stdout);
  }
  console.log(profile,bind.successes,['tokcell','classify','walk','predicate','guard','cursor','state','loop','header','deep','series','pair','block','scoped','loads','live','recur','pushes'].includes(profile) ? 'stack traces and' : profile==='signature' ? 'signature traces and' : 'local lifetime traces and',bind.failures,'empty rejections');
}
module.exports = {prepare,verify};
