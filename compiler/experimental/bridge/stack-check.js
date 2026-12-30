'use strict';

// Fixed bootstrap ABI test. No source, code, branch target or fixture
// is selected by a caller. Only the pinned native stage output can run.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {join} = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {decode} = require('./hosted');
const hash = b => createHash('sha256').update(b).digest('hex');
const codeHash = 'c88056ce59e40503a0c84d3e18b65248d4d02eb70c0778cf3900b70d4b19ffb1';
const env = {PATH:'/usr/bin:/bin',LC_ALL:'C'};

// Independent assembly of this pinned nullary source. GNU as resolves
// all direct calls and branch displacements. Never link this object.
function assembly(source,mixed=false,pass=false) {
  const macros = fs.readFileSync(join(__dirname,'reader-reference.S'));
  assert.equal(hash(macros),'22a2ea84345e3dc4ea2204609e8e22d93f53679f3772fc7b544779b7c418f803');
  const text = macros.toString();
  const out = [text.slice(0,text.indexOf('.Lbad:'))];
  const sequence=mixed==='sequence' || mixed==='litnum' || mixed==='pair' || mixed==='arith' || mixed==='nested' || mixed==='typed' || mixed==='choice' || mixed==='arms' || mixed==='dual' || mixed==='outer' || mixed==='init' || mixed==='result';
  const staging=mixed==='stage';
  const dispatch=staging || mixed==='initial' || mixed==='scan' || sequence;
  const tokens = source.toString().match(/[a-z]+|Int|-?\d+|[^ \t\r\n]/g);
  const whole = staging || ['recursive','parse','root','descent','package','snapshot','current','currentData','boundary'].includes(mixed);
  const labels = new Set();
  let i = 0;
  const take = t => assert.equal(tokens[i++],t);
  function expr() {
    const t = tokens[i++];
    if (/^-?\d+$/.test(t)) return out.push('mov eax,'+t);
    take('(');
    if (labels.has(t)) out.push('invoke .L'+t);
    else if (t === 'read') out.push('service 0');
    else if (['write','get','abort'].includes(t)) {
      expr();
      out.push('mov ecx,eax','service '+({write:8,get:16,abort:32})[t]);
    } else {
      expr();
      take(',');
      // Forward absolute symbols force imm32 even for small literals.
      // GNU as chooses the instruction encodings and resolves all offsets.
      if ((staging || mixed==='current' || mixed==='currentData') && ['add','sub','band','mul'].includes(t) && /^-?\d+$/.test(tokens[i])) {
        const symbol='.Lrhs'+i, value=tokens[i++];
        const op={add:'add eax',sub:'sub eax',band:'and eax',mul:'imul eax,eax'}[t];
        out.push(op+', OFFSET FLAT:'+symbol,'.set '+symbol+','+value);
        if (t!=='band') out.push('jno 2f','trap 3','2:');
        take(')');
        return;
      }
      out.push('push rax');
      expr();
      if (t === 'put') out.push('store 0');
      else if (t === 'lt' || t === 'eq') out.push('compare '+(t === 'lt' ? 'setl' : 'sete'));
      else {
        out.push('mov edx,eax','pop rax');
        if (t === 'shr') out.push('mov ecx,edx','shr eax,cl');
        else if (t === 'band') out.push('and eax,edx');
        else {
          assert(t === 'add' || t === 'sub' || (mixed && t === 'mul'));
          out.push((t === 'mul' ? 'imul' : t)+' eax,edx','jno 2f','trap 3','2:');
        }
      }
    }
    take(')');
  }
  function block(art=false) {
    take('{');
    while (!['return','}'].includes(tokens[i])) {
      if (!['while','if'].includes(tokens[i])) { expr(); continue; }
      const tag = i, loop = tokens[i++] === 'while';
      out.push('.Lstart'+tag+':');
      expr();
      out.push('test eax,eax','{disp32} je .Lelse'+tag);
      if (loop && dispatch) out.push('dec r13d','jns 3f','trap 6','3:');
      block();
      out.push('{disp32} jmp .L'+(loop ? 'start' : 'end')+tag,'.Lelse'+tag+':');
      if (!loop) {
        take('else');
        block();
        out.push('.Lend'+tag+':');
      }
    }
    if (art) { take('return'); expr(); out.push('ret'); }
    take('}');
  }
  take('system');
  if (dispatch) {
    take('limit');
    const n=tokens[i++];
    if (staging) assert.equal(n,'496');
    else assert((mixed==='result' ? ['0','49','50','51','52','53','54','55','56','67','68','69','70','71','72','73','81','82','83','84','256'] : mixed==='init' ? ['0','10','11','16','17','23','24','25','49','50','51','52','63','64','66','67','68','70','71','256'] : mixed==='outer' ? ['0','16','17','23','24','43','44','45','46','57','58','59','60','61','255','256'] : mixed==='dual' ? ['0','21','22','29','30','32','33','34','72','73','74','255','256'] : mixed==='arms' ? ['0','19','20','21','22','47','48','49','50','255','256'] : mixed==='choice' ? ['0','1','2','3','4','19','20','21','22','255','256'] : sequence ? ['0','1','2','3','4','9','10','11','12','255','256'] : mixed==='scan' ? ['0','1','2','3','5','6','7','8','255','256'] : ['0','1','255','256']).includes(n));
    out[0]=out[0].replace('push r14','push r14\n    push r13')
      .replace('pop r14','pop r13\n    pop r14')
      .replace('mov r14d,512','mov r13d,'+n+'\n    mov r14d,512');
  }
  while (i < tokens.length) {
    take('art');
    const name = tokens[i++];
    assert(/^[a-z]{1,6}$/.test(name) && !labels.has(name));
    for (const t of ['(',')','-','>','Int']) take(t);
    out.push('.L'+name+':');
    // Recursive nullary profile registers the current label only
    // after the full signature. No forward or main calls.
    if (whole && name!=='main') labels.add(name);
    // The bootstrap and its block slice have recursive expr and body arts.
    if (['readerpass','compiler','block','header','loop','state','cursor','guard','predicate','walk','classify','tokcell'].includes(mixed) && ['expr','body'].includes(name)) labels.add(name);
    if (['result','init','outer','dual','arms','choice','typed','nested','recur','live','loads','scoped','block','header','loop','state','cursor','guard','predicate','walk','classify','tokcell'].includes(mixed) && name==='expr') labels.add(name);
    block(true);
    labels.add(name);
  }
  if (whole) {
    assert(labels.size>=1 && labels.size<=(['snapshot','current'].includes(mixed)?91:55) && [...labels].at(-1)==='main');
    if (staging) assert.equal(labels.size,11);
    else if (mixed==='currentData') assert([1,31,41].includes(labels.size));
    else if (mixed!=='boundary') assert.equal(labels.size,({recursive:39,parse:41,root:31,descent:2,package:47,snapshot:91,current:91})[mixed]);
    return out.join('\n')+'\n';
  }
  if (mixed==='nullary') {
    assert(labels.size>=1 && labels.size<=14 && [...labels].at(-1)==='main');
    return out.join('\n')+'\n';
  }
  assert.equal(labels.size,pass ? 11 : ({readerpass:39,result:38,init:38,outer:38,dual:36,arms:34,choice:30,typed:27,nested:27,arith:27,pair:20,litnum:16,sequence:12,scan:10,initial:8,compiler:55,bind:29,value:31,param:36,call:41,args:40,decl:46,entry:46,top:47,graph:48,nest:48,tree:47,math:49,shift:49,signature:6,pushes:7,recur:25,live:36,loads:37,scoped:42,block:45,header:45,loop:46,state:52,cursor:52,guard:51,predicate:51,walk:52,classify:52,tokcell:52,wide:49})[mixed] || (mixed ? 27 : 18));
  return out.join('\n')+'\n';
}

function reference(base) {
  const stack = [], bytes = [], trace = [];
  function mark(site,displacement) {
    trace.push(bytes.length,base+stack.length,site,displacement);
  }
  for (let i=0;i<2;i++) {
    bytes.push(133,192,15,132);
    stack.push(bytes.length);
    bytes.push(0,0,0,0);
    mark(stack.at(-1),0);
  }
  for (let i=0;i<2;i++) {
    bytes.push(195);
    const site = stack.pop(), delta = bytes.length-(site+4);
    const word = Buffer.alloc(4);
    word.writeInt32LE(delta);
    bytes.splice(site,4,...word);
    mark(site,delta);
  }
  bytes.push(195);
  mark(4,10);
  return Buffer.from([...trace,...bytes]);
}

function checkAssembly(source,bytes,branch,pass=false) {
  const mixed = typeof branch === 'string' ? branch : !!branch;
  const cwd = fs.mkdtempSync('/tmp/runelle-stack-check-');
  function assemble(input) {
    const run = (tool,args,input) => execFileSync(tool,args,{cwd,env,input,timeout:2000,maxBuffer:65536});
    run('as',['--64','--defsym','RAW=1','-o','oracle.o'],input);
    assert.match(run('readelf',['-r','oracle.o']).toString(),/no relocations/);
    run('objcopy',['-O','binary','-j','.text','oracle.o','oracle.bin']);
    return fs.readFileSync(join(cwd,'oracle.bin'));
  }
  try {
    assert.deepEqual(assemble(assembly(source,mixed,pass)),bytes);
    if (['stage','recursive','parse','root','descent','package','snapshot','current','currentData','boundary','readerpass','nullary','result','init','outer','dual','arms','choice','typed','nested','arith','pair','litnum','sequence','scan','initial','compiler','bind','value','param','call','args','decl','entry','top','graph','nest','tree','math','shift','signature','pushes','recur','live','loads','scoped','block','header','loop','state','cursor','guard','predicate','walk','classify','tokcell','wide'].includes(mixed)) return;
    if (mixed) {
      for (const loop of [true,false]) {
        const jump = loop ? '1b' : '2f';
        const data = assemble('.intel_syntax noprefix\n.text\n1: mov eax,0\ntest eax,eax\n{disp32} je 2f\n{disp32} jmp '+jump+'\n2:\n');
        assert.deepEqual(data,branch(loop,0));
      }
      return;
    }
    const data = assemble('.intel_syntax noprefix\n.text\ntest eax,eax\n{disp32} je 2f\ntest eax,eax\n{disp32} je 1f\nret\n1: ret\n2: ret\n');
    assert.deepEqual(data,reference(0).subarray(20));
  } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
}

function prepare(compiler,compilerBytes) {
  assert.equal(hash(compilerBytes),'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895');
  const compile = decode(compilerBytes,true);
  const suffix = fs.readFileSync(join(__dirname,'stack-probe.inc'));
  assert.equal(hash(suffix),'8a4d9717b1cf4f4535587674bc31f239e82d1346683ee6df352e19cf9b9d1dee');
  const lines = compiler.toString().split('\n');
  const source = Buffer.from([...lines.slice(0,2),...lines.slice(55,87),suffix.toString()].join('\n'));
  assert.equal(hash(source),'1774a236a6d0bbf8cd03857a1bb6c52ffa67024ab0821e90481cd8f644574885');
  const {bytes,status} = compile(source);
  assert.equal(status,0);
  assert.equal(hash(bytes),codeHash);
  const interpret = decode(bytes,true);
  checkAssembly(source,bytes);
  const rows = [];
  function add(record,success=false) {
    const input = Buffer.from(record);
    const expected = {status:success ? 0 : 2,bytes:success ? reference(record[0]) : Buffer.alloc(0)};
    assert.deepEqual(interpret(input),expected);
    rows.push({input,expected});
  }
  for (const base of [0,1,125,126,127,128]) add([base,19,0],base<=126);
  for (let capacity=0;capacity<19;capacity++) add([0,capacity,0]);
  for (const base of [0,126]) for (let fault=1;fault<=8;fault++) add([base,19,fault]);
  for (const record of [[],[0],[0,19],[0,19,0,0],[129,19,0],[255,19,0],[0,20,0],[0,19,9]]) add(record);
  assert.equal(rows.length,49);
  return {source,bytes,rows};
}

// The trusted system linker and bootstrap runtime remain outside the
// compiler blob. Check the private section, call ABI and direct targets.
function linked(dir,bytes,mixed=false) {
  const file = ['stage2','stage3','traversal','tick','dispatch','accumulate','sequence','litnum','operands','arith','nested','typed','choice','arms','dual','outer','init','result','readerpass','regenerated','recursive','parse','root','descent','package','snapshot','current','frontend','backend','refusalParse','refusalRoot','cellParse','cellRoot','stateParse','stateRoot','bumpParse','bumpRoot','eatParse','eatRoot','spaceParse','spaceRoot','stage'].includes(mixed) ? mixed : ['lower','bind','value','param','call','args','decl','entry','top','graph','nest','tree','math','shift','signature','pushes','recur','live','loads','scoped','block','header','loop','state','cursor','guard','predicate','walk','classify','tokcell'].includes(mixed) ? 'special' : mixed ? 'mixed' : 'stack';
  const pins = {
    refusalParse:'15de32f5502ad2d19c2da461aa6d6e21bc2069f8d0d4af391e4d5a99a4868561',
    refusalRoot:'d58ef475162ef017be95b0abd7ea117707d37033e2b65e789c1b68e1dc4afc8c',
    cellParse:'49c8994ef70a578714cafcf98c8a4fb1359938d2054f581e285b80f2344ad75b',
    cellRoot:'28e7256a196fb8f7d8cebcbb8ea4a3c5f324f3c64e87882bd36c886416ce916b',
    stateParse:'d2364bfacf3d9dc3090c490016b7c78eec760b2c83c0076b50a959484694db50',
    stateRoot:'b37984dccc67e270d827089535a35808060897cbcace5d886ebd5ecbca29f803',
    bumpParse:'f88d6ecec10ee5c154db6c0c6486871724f4d1c4c7e1dec6d3f90126da349c06',
    bumpRoot:'8b0a27eb489c45f13479de7f9e07de9118f315360e9ad3eb30279c7729f8d8b6',
    eatParse:'93c778717049216b9579e33d7b8793cfc51556ab534649b163324a76cb8626de',
    eatRoot:'6b115d4447a89ea383c33ba092b17f97a8a3a888a571c97fd5bb40a8876effb4',
    spaceParse:'b4c4d233abe91ffb968a6bd714bab899a875a2b335a4b13cac210376a2369fa9',
    spaceRoot:'7e175afa91ebf410bdb5cab823980367d54b6c297dae48178af761e8ad71865e',
    stage:'900abc6e3a684cfb22fd75b2bbd969ee527588f8bb068012f2a514516eeabd96',
    frontend:'f4bb5975ab0981990db6fc151d63dadb54ff6ac1f331911a0df628d1525c0ff9',
    backend:'0cfbdfb7f7fe9ea6339872d58ba03fe2046281b81c5f59b0fdc085dbbf75229e',
    snapshot:'d520699395480e9618afd0b165140c1b519e5bcb84cd76e2acf96b7aff3ba8f4',
    current:'3b5925c8ddcf01233167feb499df7b78ef509d96f687694a0a88127901904aaf',
    package:'d56f4efc605c27139af6f43b9ac2ae562098c8f6119f7d587e747dc35d1a37ff',
    recursive:'90a1e499ceb769801511f5486cad70452aa07ed2e7045ee91cca0bd2305ed506',
    parse:'dc2c9675f72273d402415e70286d0d656cbe5d5d903fe940ba512e4891c6abc3',
    root:'fa638f426061b68f8c925027f75282f5937f5431413a1da877aac3b400bd911a',
    descent:'3845d615e4b1b1ae57cca049a024e91230d352ee2f3a56412bb523d6191416e0',
    readerpass:'046b753bab01201c39920561b286866c93c89a39086feb69780bb0b098d5e026',
    regenerated:'30e1792ca085cff87f43179bdb5cfdf28eb76ab33665cc13a9d99d1c99a5b504',
    result:'3788f12ddf21514dfee2a97f50fa5e690b2cd469339a06d482a9ac43e6642500',
    init:'9fc914e38b71acc6086277c3ab2ca87b86fe9b2022c07f2358432ea5932ccb56',
    outer:'ed41ee35e3dd082a4496403ac8b95d8eb6471a9ac6b1fad0e0be03af18ad27e1',
    dual:'b111d3d4e70229fc1eb0fce8f60b5d28259e773bfe5eea479edc36e88ecc83b8',
    arms:'d83fefb74f205fa7434b02280f2bede01394fb64f83055303666991d247a4dfe',
    choice:'d0bfb86f20ea678ecba531cee309edb5f284aa5d67752f68ae35c8f7cb0e685d',
    typed:'31ea363d7e33b53d72eb78777f8da061bfc8e2f0f574dc2394790b0c302d46da',
    nested:'e6811df72aff4f2711516175ea3b6bce8bc1b9212523104e22f0aeb5182fb0a7',
    arith:'f7adb9a407fcce99245f637938a6107bb36c1c3c6a8f9ed259b4a8ee30c4f623',
    operands:'730f246cb9b8588cb84217a65e255c107cf43f0c1e7142b55dc111b39bfa4e39',
    litnum:'865c84ea6616ed1167cf3a33e92be52cc804e00c5e3fb3d9057acb5119d76c7a',
    sequence:'9b9d32f430c4f7f923725ecf7e02021023cf50410a11d6826910364c3121636b',
    accumulate:'b9d09803cb4d6110ac0b556246acdd91ba3f1c309839f8d22504661c55f7e7f3',
    dispatch:'cb4daef11433ffda2f57cf0d4ed7f1daa8eb9027c9c006229c1d9364f5bf0ad3',
    stage2:'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895',
    stage3:'718027c77e482e47bac1174423b46d4220e126ee210705e6cf575cbde853f895',
    tick:'29dccec3ae1dec5424737fcf7074174f705313650d417f5aac05404a41a931a0',
    traversal:'7cd28e486c57d3cf00a0afb5b225fbdb36269444e438cd425eae45eb4e374e4a',
    bind:'4bde7d72e7c51a4b6fa5d283c72ca1f5111b2a62667ba8e2426b351a9b0a97f6',
    tokcell:'f0c620f107243e06526d8a8aa70eaa4dcabfff4778bbd30fad0fcaf94b653148',
    classify:'f0c620f107243e06526d8a8aa70eaa4dcabfff4778bbd30fad0fcaf94b653148',
    walk:'1926ec9142b4ee723672e84754fd103e0b17d62205b3258c99db81773df3ddd6',
    predicate:'99747a1516d500d995c24f39db18b2e4e62ed3b1af836c5c17f8adc4cf59a8aa',
    guard:'6cdc8bf8ae6912661ceac7f6b1a0f9fbdf795116b63104c0f206d506d8765fda',
    cursor:'1bd8f0375d4c591d76e91833afd05ad7bb070947d12700efcf52fef6e9514607',
    state:'8a4aa78e688616fa3c4e1bc19c694f69b3e2dcf7fca08953ac34893c547a11da',
    loop:'b7bb331dcd3d8a56abab35d18b20405497818494381b23128d628d6dd5b70143',
    header:'ead50cebb42c33ab324b4b88395b4f64d9a76aa4cd1d92ca893a60834c63f72f',
    block:'70af3ef414ce5fda9822bd39dbedc46f4e41f0c8b2a4ac11e030a5a15792ee3b',
    scoped:'666a3cb16931edb930858eb92bc35fb35a00f25b4e7afa5eb432c3447df1c902',
    loads:'fa23e97a2715bc67e621517dcb04dcacbc54c33dc5abfb7a592d92ff0125c66c',
    live:'f8e1cc787db4009c3364133305286ef70df612514c226170a1cde00325721aa0',
    recur:'14b66546f50e2647b1c48b63d8a41c983f0f9c63c53dcab2caf6af62a1bf636d',
    pushes:'a21134b95b34e1632e6206be7e47de099053132bfd490727e312e7190a752a25',
    signature:'b3262dc71f59d1f4db5b9488e2a07148201efa21cd2dfbb17b5cc80d2850de9c',
    shift:'b03e289d6323ffd9210755509f641b73e34da549718fa442ab643f2d1ac38a9d',
    math:'6fdbeea8f3abcf6250d3b8f0709655e3a42aebacf34f3f91f928f9675839f9c4',
    tree:'4889a21517efc7a99b4cc166a3f54111010d1f499c9af9a0b10ff09c2dc7208f',
    nest:'5b0910b84dccc0fdbbe66ead5d601c0c742725e9b8fb1839413fa9fa2d0360cb',
    graph:'f51919f1d51745f239f9ca36cc7458ab81b9e36f41cef6971da4f0c078cd8ceb',
    top:'e6d3941d1b2489f3a74e7332586d9854e25847a85e0fc548a39a95fb808f5c4a',
    entry:'665e02cd537963103bb131c6f673335d2045d61426ed01c9d4ca192c0e96c94c',
    decl:'3b59d071c77925245c3eee7604d65f5adb847087f86a9300f928e140d53c9c8c',
    args:'47911275f16afb24e068ed5122a34646b447a688f34969deb7cf25e44aac7c4c',
    call:'45fac0755c1302adff897c6b5afe9d0d958ae3014f32073a1fa89f39eca68df0',
    param:'8e04429224b250d191cff5d5877a0ebee8ed17fb8f29fd948466fd66f6e9e476',
    value:'46e7d1a3d38cb8c134a70f38faf50e0f5ea0b4a0b8ad2660b180883c01b66b47',
    lower:'8979aee414a0deaf621702f76c77eeebb1f7c86dc7bbaeed703320ac31f4a57e',
    true:'94118b5174e5f5f76cff9e62dcc38935668ff4e3ed20fe9f3c784636887d6cc5',
    false:codeHash,
  };
  assert.equal(hash(bytes),pins[mixed]);
  function inspect(tool,args) {
    return execFileSync(tool,args,{cwd:dir,env,timeout:2000,maxBuffer:['call','args','decl','entry','top','graph','nest','tree','math','shift','signature','pushes','recur','live','loads','scoped','block','header','loop','state','cursor','guard','predicate','walk','classify','tokcell','tick','dispatch','accumulate','sequence','litnum','operands','arith','nested','typed','choice','arms','dual','outer','init','result','readerpass','regenerated','recursive','parse','root','descent','package','snapshot','current','frontend','backend','refusalParse','refusalRoot','cellParse','cellRoot','stateParse','stateRoot','bumpParse','bumpRoot','eatParse','eatRoot','spaceParse','spaceRoot','stage'].includes(mixed) ? 1048576 : 524288}).toString();
  }
  const sections = inspect('readelf',['-SW',file]);
  const section = sections.split('\n').filter(line=>line.includes(' .runelle '));
  assert.equal(section.length,1);
  const match = /\.runelle\s+PROGBITS\s+(\w+)\s+(\w+)\s+(\w+)\s+00\s+AX\s/.exec(section[0]);
  assert(match);
  const [start,offset,length] = match.slice(1).map(s=>parseInt(s,16));
  assert.deepEqual(fs.readFileSync(join(dir,file)).subarray(offset,offset+length),bytes);
  const segments = inspect('readelf',['-lW',file]);
  assert.match(segments,/GNU_STACK.* RW /);
  assert(!/LOAD.*RWE/.test(segments));
  const listing = inspect('objdump',['-d','-j','.runelle','-Mintel','--no-show-raw-insn',file]);
  const ops = new Map();
  for (const line of listing.split('\n')) {
    const m = /^\s*([a-f0-9]+):\s+(.+)$/.exec(line);
    if (m) ops.set(parseInt(m[1],16),m[2].trim().replace(/\s+/g,' '));
  }
  if (mixed==='stage') assert.equal(ops.get(start),'mov r13d,0x1f0');
  assert.equal(ops.get(start+(mixed==='stage'?6:0)),'mov r14d,0x200');
  const services = new Set();
  for (const op of ops.values()) {
    assert(!/syscall|\(bad\)|\(null\)/.test(op));
    if (op.includes('[')) {
      const service = /^call QWORD PTR \[r15(?:\+0x(0|8|10|18|20))?\]$/.exec(op);
      assert(service,op);
      services.add(parseInt(service[1] || '0',16));
    } else if (/^(call|j)/.test(op)) {
      const target = /^(?:call|jmp|je|jns|jno) ([a-f0-9]+) /.exec(op);
      assert(target && ops.has(parseInt(target[1],16)),op);
    }
  }
  assert.deepEqual(services,new Set([0,8,16,24,32]));
  return ops.size;
}
module.exports = {prepare,linked,checkAssembly,assembly};
