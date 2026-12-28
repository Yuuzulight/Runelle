'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parse, run, runResult, runEnumResult, evaluate } = require('./runelle/pure');
const bridge = require('./runelle/result');

function reject(code, action) {
  assert.throws(action, err => err && err.detail && err.detail.code === code,
    `expected Fault(${code})`);
}

function counted(expected, action) {
  const original = bridge.detach;
  let calls = 0;
  bridge.detach = (data, type, produce, options) => original(data, type, () => {
    calls++;
    return produce();
  }, options);
  try { return action(); }
  finally {
    bridge.detach = original;
    assert.equal(calls, expected);
  }
}

test('unit enums escape cleanly from root, functions, nested calls and branches', () => {
  const src = `
    program
    enum State(Idle, Ready, Done)
    fn next(s:State)->State {
      return match(s) {
        Idle() -> State.Ready(),
        Ready() -> State.Done(),
        Done() -> State.Idle()
      }
    }
    fn advance(n:Int, s:State)->State {
      return repeat(n, s, step)
    }
    fn step(s:State, i:Int)->State {
      return next(s)
    }
    return advance(2, State.Idle())
  `;
  // Note: advance calls step before step is declared -> order matters in Runelle.
  const ordered = `
    program
    enum State(Idle, Ready, Done)
    fn next(s:State)->State {
      return match(s) {
        Idle() -> State.Ready(),
        Ready() -> State.Done(),
        Done() -> State.Idle()
      }
    }
    fn step(s:State, i:Int)->State { return next(s) }
    fn advance(n:Int, s:State)->State { return repeat(n, s, step) }
    return advance(2, State.Idle())
  `;
  reject('Unknown', () => parse(src));
  const out = counted(1, () => runEnumResult(ordered, undefined, 'State'));
  assert.equal(Object.getPrototypeOf(out), null);
  assert.ok(Object.isFrozen(out));
  assert.deepEqual(Object.keys(out), ['tag']);
  assert.equal(out.tag, 'Done');
  assert.equal(Object.hasOwn(out, 'value'), false);
  assert.equal(Object.hasOwn(out, 'fields'), false);
  assert.equal(JSON.stringify(out), '{"tag":"Done"}');

  // Default runResult preserves backwards-compatible UnsupportedResult rejection.
  counted(0, () => reject('UnsupportedResult', () => runResult(ordered, undefined, 'State')));
  // Explicit allowEnums: true via runResult works identically.
  const out2 = runResult(ordered, undefined, 'State', { allowEnums: true });
  assert.equal(out2.tag, 'Done');
  assert.notEqual(out, out2);
});

test('payload enums escape through multi-level calls and nested structs/enums', () => {
  const src = `
    program
    struct Span(start:Int, width:Int)
    enum Leaf(Empty, Num:Int, Flag:Bool, Range:Span)
    enum Outer(Unit, Wrap:Leaf)
    fn makeSpan(a:Int, b:Int)->Span { return Span(a, b) }
    fn wrapSpan(a:Int, b:Int)->Leaf { return Leaf.Range(makeSpan(a, b)) }
    fn promote(l:Leaf)->Outer {
      return match(l) {
        Empty() -> Outer.Unit(),
        Num(n) -> Outer.Wrap(Leaf.Num(add(n, 1))),
        Flag(f) -> Outer.Wrap(Leaf.Flag(not(f))),
        Range(s) -> Outer.Wrap(Leaf.Range(Span(s.start, add(s.width, 2))))
      }
    }
    fn pipeline(x:Int)->Outer { return promote(wrapSpan(x, 5)) }
    return pipeline(10)
  `;
  const out = runEnumResult(src, undefined, 'Outer');
  assert.equal(Object.getPrototypeOf(out), null);
  assert.ok(Object.isFrozen(out));
  assert.deepEqual(Object.keys(out), ['tag', 'value']);
  assert.equal(out.tag, 'Wrap');

  assert.equal(Object.getPrototypeOf(out.value), null);
  assert.ok(Object.isFrozen(out.value));
  assert.deepEqual(Object.keys(out.value), ['tag', 'value']);
  assert.equal(out.value.tag, 'Range');

  assert.equal(Object.getPrototypeOf(out.value.value), null);
  assert.ok(Object.isFrozen(out.value.value));
  assert.deepEqual(Object.keys(out.value.value), ['start', 'width']);
  assert.equal(out.value.value.start, 10);
  assert.equal(out.value.value.width, 7);

  // Bool payload variant check.
  const boolOut = runEnumResult(src.replace('return pipeline(10)', 'return promote(Leaf.Flag(false))'), undefined, 'Outer');
  assert.equal(boolOut.tag, 'Wrap');
  assert.equal(boolOut.value.tag, 'Flag');
  assert.equal(boolOut.value.value, true);

  // Unit variant branch check.
  const unitOut = runEnumResult(src.replace('return pipeline(10)', 'return promote(Leaf.Empty())'), undefined, 'Outer');
  assert.deepEqual(Object.keys(unitOut), ['tag']);
  assert.equal(unitOut.tag, 'Unit');
});

test('enums inside nominal struct fields and collections with exhaustive match cross-check', () => {
  const src = `
    program
    enum Status(Ok:Int, Err:Int, Pending)
    struct Entry(id:Int, status:Status)
    collection Entries(Entry, 4)
    struct Report(items:Entries, summary:Status)
    fn classify(v:Int)->Status {
      return if lt(v, 0) { Status.Err(v) } else {
        if eq(v, 0) { Status.Pending() } else { Status.Ok(v) }
      }
    }
    fn score(acc:Int, e:Entry, idx:Int)->Int {
      return add(acc, match(e.status) {
        Ok(n) -> add(n, idx),
        Err(code) -> code,
        Pending() -> 0
      })
    }
    fn build()->Report {
      return Report(
        Entries().push(Entry(1, classify(10))).push(Entry(2, classify(0))).push(Entry(3, classify(-4))),
        Status.Ok(Entries().push(Entry(1, classify(10))).push(Entry(2, classify(0))).push(Entry(3, classify(-4))).fold(0, score))
      )
    }
    return build()
  `;
  const report = runEnumResult(src, undefined, 'Report');
  assert.equal(Object.getPrototypeOf(report), null);
  assert.ok(Object.isFrozen(report));
  assert.ok(Object.isFrozen(report.items));
  assert.equal(report.items.length, 3);
  assert.equal(report.items[0].id, 1);
  assert.equal(report.items[0].status.tag, 'Ok');
  assert.equal(report.items[0].status.value, 10);
  assert.equal(report.items[1].status.tag, 'Pending');
  assert.equal(Object.hasOwn(report.items[1].status, 'value'), false);
  assert.equal(report.items[2].status.tag, 'Err');
  assert.equal(report.items[2].status.value, -4);
  assert.equal(report.summary.tag, 'Ok');
  assert.equal(report.summary.value, 6);

  // Cross-check via scalar run() exhaustive match on returned enum inside struct.
  const scalarProgram = src.replace(
    'return build()',
    'return match(build().summary) { Ok(v) -> v, Err(c) -> c, Pending() -> -99 }'
  );
  assert.equal(run(scalarProgram), report.summary.value);
});

test('cross-check existing token.runelle, records.runelle, and scan.runelle with escaping enum detachment', () => {
  const scanSrc = fs.readFileSync('scan.runelle', 'utf8').replaceAll('\r\n', '\n').trimEnd();
  const tail = 'return match(classify(repeat(length(input()),Span(0,0),scan)))';
  const cut = scanSrc.indexOf(tail);
  assert.ok(cut > 0);
  const scanEnumSrc = scanSrc.slice(0, cut) + 'return classify(repeat(length(input()),Span(0,0),scan))';

  for (const [text, expectedTag, expectedWidth] of [
    ['', 'Empty', null],
    ['12345+6', 'Digits', 5],
    ['abc', 'Other', 1],
  ]) {
    const buf = Buffer.from(text);
    const detached = runEnumResult(scanEnumSrc, buf, 'Token');
    // Mutating caller buffer after evaluation has no effect.
    if (buf.length > 0) buf[0] = 0x58;
    assert.equal(detached.tag, expectedTag);
    assert.equal(Object.getPrototypeOf(detached), null);
    assert.ok(Object.isFrozen(detached));
    const scalar = run(scanSrc, Buffer.from(text));
    if (expectedTag === 'Empty') {
      assert.equal(scalar, 0);
      assert.equal(Object.hasOwn(detached, 'value'), false);
    } else if (expectedTag === 'Digits') {
      assert.equal(detached.value.start, 0);
      assert.equal(detached.value.width, expectedWidth);
      assert.equal(scalar, detached.value.width);
    } else {
      assert.equal(detached.value.start, 0);
      assert.equal(detached.value.width, expectedWidth);
      assert.equal(scalar, -1);
    }
  }

  // records.runelle returns Tokens collection containing struct Token(kind:Kind, ...).
  const recSrc = fs.readFileSync('records.runelle', 'utf8').replaceAll('\r\n', '\n').trimEnd();
  const recTail = 'return check(Tokens().push(Token(Kind.Name(),0,3)).push(Token(Kind.Plus(),3,1)))';
  assert.ok(recSrc.endsWith(recTail));
  const recTokensSrc = recSrc.slice(0, -recTail.length) +
    'return Tokens().push(Token(Kind.Name(),0,3)).push(Token(Kind.Plus(),3,1))';
  const tokens = runEnumResult(recTokensSrc, undefined, 'Tokens');
  assert.equal(tokens.length, 2);
  assert.equal(tokens[0].kind.tag, 'Name');
  assert.equal(tokens[1].kind.tag, 'Plus');
  assert.equal(tokens[0].width + tokens[1].width, run(recSrc));
});

test('nominal enum identity, exhaustive match and forbidden Bytes payload checks', () => {
  // Identical shape enums remain nominally distinct.
  reject('Type', () => parse(
    'program enum A(X:Int) enum B(X:Int) fn f(a:A)->Int{return match(a){X(n)->n}} return f(B.X(1))'
  ));
  // Non-exhaustive match on returned enum is rejected.
  reject('NonExhaustive', () => parse(
    'program enum E(A,B:Int) fn make()->E{return E.A()} return match(make()){A()->1}'
  ));
  // Unknown variant is rejected.
  reject('UnknownVariant', () => parse(
    'program enum E(A) fn make()->E{return E.B()} return match(make()){A()->0}'
  ));
  // Bytes inside an UNSELECTED enum variant is still rejected before evaluation.
  counted(0, () => reject('UnsupportedResult', () => runEnumResult(
    'program input Bytes enum E(Ok, Raw:Bytes) return E.Ok()',
    Buffer.from('abc'),
    'E'
  )));
  // Bytes inside a struct nested in an enum variant is rejected before evaluation.
  counted(0, () => reject('UnsupportedResult', () => runEnumResult(
    'program input Bytes struct Box(b:Bytes) enum E(Empty, Full:Box) return E.Empty()',
    Buffer.from('abc'),
    'E'
  )));
  // Invalid options fail closed.
  reject('ResultOptions', () => runResult('program enum E(A) return E.A()', undefined, 'E', null));
  reject('ResultOptions', () => runResult('program enum E(A) return E.A()', undefined, 'E', { allowEnums: 'yes' }));
  reject('ResultOptions', () => runResult('program enum E(A) return E.A()', undefined, 'E', []));
});

test('prototype isolation, mutation immutability and shared value deep copy', () => {
  const src = `
    program
    struct Inner(__proto__:Int, constructor:Bool)
    enum Weird(__proto__, constructor:Inner, toString:Int)
    struct Pair(a:Weird, b:Weird)
    fn dup(w:Weird)->Pair { return Pair(w, w) }
    return dup(Weird.constructor(Inner(7, true)))
  `;
  const pair = runEnumResult(src, undefined, 'Pair');
  assert.equal(Object.getPrototypeOf(pair), null);
  assert.equal(Object.getPrototypeOf(pair.a), null);
  assert.equal(Object.getPrototypeOf(pair.a.value), null);
  assert.equal(pair.a.tag, 'constructor');
  assert.equal(pair.a.value.__proto__, 7);
  assert.equal(pair.a.value.constructor, true);

  // Shared enum and nested struct produce distinct frozen copies.
  assert.notEqual(pair.a, pair.b);
  assert.notEqual(pair.a.value, pair.b.value);
  assert.ok(Object.isFrozen(pair));
  assert.ok(Object.isFrozen(pair.a));
  assert.ok(Object.isFrozen(pair.a.value));
  assert.throws(() => { pair.a.tag = 'hacked'; }, TypeError);
  assert.throws(() => { pair.a.value.__proto__ = 99; }, TypeError);
  assert.throws(() => { pair.a.extra = 1; }, TypeError);

  // Unit variant named __proto__ does not touch Object.prototype.
  const unitProto = runEnumResult(
    'program enum Weird(__proto__, Ok) return Weird.__proto__()',
    undefined,
    'Weird'
  );
  assert.equal(Object.getPrototypeOf(unitProto), null);
  assert.equal(unitProto.tag, '__proto__');
  assert.equal(Object.prototype.tag, undefined);
});

test('depth, compact JSON size and traversal node budgets for escaping enums', () => {
  // Depth bound: 7 structs wrapping a unit enum = height 8 (allowed); 8 structs = height 9 (ResultDepth).
  function nestedUnitEnum(structCount) {
    let defs = 'enum U(A) ';
    let name = 'U';
    let expr = 'U.A()';
    for (let i = 0; i < structCount; i++) {
      defs += `struct S${i}(v:${name}) `;
      name = `S${i}`;
      expr = `${name}(${expr})`;
    }
    return runEnumResult('program ' + defs + 'return ' + expr, undefined, name);
  }
  assert.equal(nestedUnitEnum(7).v.v.v.v.v.v.v.tag, 'A');
  counted(0, () => reject('ResultDepth', () => nestedUnitEnum(8)));

  // Depth bound for payload enums: 7 chained payload enums wrapping Int = height 8; 8 = height 9.
  function nestedPayloadEnum(enumCount) {
    let defs = '';
    let name = 'Int';
    let expr = '1';
    for (let i = 0; i < enumCount; i++) {
      defs += `enum E${i}(W:${name}) `;
      name = `E${i}`;
      expr = `${name}.W(${expr})`;
    }
    return runEnumResult('program ' + defs + 'return ' + expr, undefined, name);
  }
  assert.equal(nestedPayloadEnum(7).value.value.value.value.value.value.value, 1);
  counted(0, () => reject('ResultDepth', () => nestedPayloadEnum(8)));

  // Shared enum schema height memoization cannot bypass depth cap.
  const sharedDeep = `
    program
    enum E0(W:Int)
    struct S1(a:E0, b:E0)
    struct S2(v:S1)
    struct S3(v:S2)
    struct S4(v:S3)
    struct S5(v:S4)
    struct S6(v:S5)
    struct S7(v:S6)
    return S7(S6(S5(S4(S3(S2(S1(E0.W(1),E0.W(2))))))))
  `;
  counted(0, () => reject('ResultDepth', () => runEnumResult(sharedDeep, undefined, 'S7')));

  // Compact JSON byte budget: exact 4096 passes, 4097 rejects with ResultSize.
  // Unit enum inside struct: {"<pad>":0,"e":{"tag":"A"}} -> 22 + pad.length bytes.
  const unitExact = runEnumResult(
    'program enum U(A) struct R(' + 'x'.repeat(4074) + ':Int,e:U) return R(0,U.A())',
    undefined,
    'R'
  );
  assert.equal(Buffer.byteLength(JSON.stringify(unitExact)), 4096);
  reject('ResultSize', () => runEnumResult(
    'program enum U(A) struct R(' + 'x'.repeat(4075) + ':Int,e:U) return R(0,U.A())',
    undefined,
    'R'
  ));

  // Payload enum inside struct: {"<pad>":0,"e":{"tag":"B","value":0}} -> 32 + pad.length bytes.
  const payloadExact = runEnumResult(
    'program enum P(B:Int) struct R(' + 'y'.repeat(4064) + ':Int,e:P) return R(0,P.B(0))',
    undefined,
    'R'
  );
  assert.equal(Buffer.byteLength(JSON.stringify(payloadExact)), 4096);
  reject('ResultSize', () => runEnumResult(
    'program enum P(B:Int) struct R(' + 'y'.repeat(4065) + ':Int,e:P) return R(0,P.B(0))',
    undefined,
    'R'
  ));

  // Direct collection of payload enums hitting exact 4096 vs 4097 JSON bytes:
  // 64 elements of {"tag":"<42 chars>","value":1} (62 bytes each) + 63 commas + 2 brackets = 4033 bytes;
  // 64 elements of {"tag":"<43 chars>","value":1} (63 bytes each) + 63 commas + 2 brackets = 4097 bytes (ResultSize).
  const enumArr = nameLen => runEnumResult(
    'program enum P(' + 'V'.repeat(nameLen) + ':Int) collection C(P,64) ' +
    'fn addOne(c:C,i:Int)->C{return c.push(P.' + 'V'.repeat(nameLen) + '(1))} ' +
    'return repeat(64,C(),addOne)',
    undefined,
    'C'
  );
  assert.equal(Buffer.byteLength(JSON.stringify(enumArr(42))), 4033);
  reject('ResultSize', () => enumArr(43));

  // Traversal node budget: 512 visits pass, 513 fail with ResultTraversal (well under 4096 JSON bytes).
  // R(1) + ERows(1 + 10*(1+24) = 251) + IRows(1 + 5*(1+50) = 256) + p1(P.V(0): 2) + p2(P.V(0): 2) = 512.
  const repeated = extra => runEnumResult(
    'program enum U(A) enum P(V:Int) collection ERow(U,24) collection ERows(ERow,10) ' +
    'collection IRow(Int,50) collection IRows(IRow,5) ' +
    'struct R(es:ERows,is:IRows,p1:P,p2:P' + (extra ? ',n:Int' : '') + ') ' +
    'fn addU(r:ERow,i:Int)->ERow{return r.push(U.A())} ' +
    'fn addI(r:IRow,i:Int)->IRow{return r.push(0)} ' +
    'fn share(er:ERow,ir:IRow,p:P)->R{return R(ERows()' + '.push(er)'.repeat(10) +
    ',IRows()' + '.push(ir)'.repeat(5) + ',p,p' + (extra ? ',0' : '') + ')} ' +
    'return share(repeat(24,ERow(),addU),repeat(50,IRow(),addI),P.V(0))',
    undefined,
    'R'
  );
  const ok = counted(1, () => repeated(false));
  assert.equal(ok.es[9][23].tag, 'A');
  assert.equal(ok.p1.tag, 'V');
  assert.equal(ok.p1.value, 0);
  assert.notEqual(ok.es[0][0], ok.es[1][0]);
  assert.notEqual(ok.p1, ok.p2);
  assert.ok(Buffer.byteLength(JSON.stringify(ok)) < 4096);
  counted(1, () => reject('ResultTraversal', () => repeated(true)));
});

test('runtime invalid/unknown tags and corrupt internal enum values fail closed', () => {
  const data = new Map([
    ['E', {
      kind: 'enum',
      members: new Map([
        ['Unit', { index: 0, type: undefined }],
        ['Num', { index: 1, type: 'Int' }],
      ]),
    }],
  ]);

  const badRuntimeValues = [
    null,
    42,
    { tag: -1, fields: [] },
    { tag: 2, fields: [] },
    { tag: 1.5, fields: [] },
    { tag: NaN, fields: [] },
    { tag: 'Unit', fields: [] },
    { tag: 0, fields: [1] },       // unit variant with unexpected payload
    { tag: 1, fields: [] },        // payload variant with missing payload
    { tag: 1, fields: [1, 2] },    // payload variant with extra payload
    { tag: 0, fields: 'bad' },     // non-array fields
  ];
  for (const bad of badRuntimeValues) {
    reject('InvalidEnumTag', () => bridge.detach(data, 'E', () => bad, { allowEnums: true }));
  }

  // Corrupt schema definition with non-contiguous tag index fails before produce().
  const badSchema = new Map([
    ['E', { kind: 'enum', members: new Map([['A', { index: 2, type: undefined }]]) }],
  ]);
  let ran = false;
  reject('InvalidEnumTag', () => bridge.detach(badSchema, 'E', () => { ran = true; return { tag: 0, fields: [] }; }, { allowEnums: true }));
  assert.equal(ran, false);

  // Direct evaluate() match fails closed on invalid tag or mismatched field arity.
  const prog = parse('program enum E(A,B:Int) fn f(e:E)->Int{return match(e){A()->1,B(x)->x}} return 0');
  const body = prog.functions.get('f').body;
  assert.equal(evaluate(body, [{ tag: 0, fields: [] }]), 1);
  assert.equal(evaluate(body, [{ tag: 1, fields: [9] }]), 9);
  reject('InvalidEnumTag', () => evaluate(body, [{ tag: 2, fields: [] }]));
  reject('InvalidEnumTag', () => evaluate(body, [{ tag: -1, fields: [] }]));
  reject('InvalidEnumTag', () => evaluate(body, [{ tag: 0, fields: [1] }]));
  reject('InvalidEnumTag', () => evaluate(body, [{ tag: 1, fields: [] }]));
});

test('corrupt sparse arrays cannot bypass 4096-byte limit or validation in detach', () => {
  const data = new Map([
    ['Ints', { kind: 'collection', element: 'Int', capacity: 64 }],
    ['Bools', { kind: 'collection', element: 'Bool', capacity: 64 }],
    ['E', {
      kind: 'enum',
      members: new Map([
        ['Unit', { index: 0, type: undefined }],
        ['Num', { index: 1, type: 'Int' }],
        ['Flag', { index: 2, type: 'Bool' }],
      ]),
    }],
    ['Pair', {
      kind: 'struct',
      members: new Map([
        ['a', { index: 0, type: 'Int' }],
        ['b', { index: 1, type: 'Bool' }],
      ]),
    }],
  ]);

  // Large sparse collection whose JSON serialization would exceed 4096 bytes.
  reject('ResultValue', () => bridge.detach(data, 'Ints', () => new Array(2000)));
  reject('ResultValue', () => bridge.detach(data, 'Bools', () => new Array(1024)));
  reject('ResultSize', () => bridge.detach(data, 'Ints', () => new Array(5000)));

  // Collection with a single interior sparse hole.
  const withHole = [1, 2, 3];
  delete withHole[1];
  reject('ResultValue', () => bridge.detach(data, 'Ints', () => withHole));

  // Sparse fields array on payload enum variants (both Int and Bool payloads).
  reject('InvalidEnumTag', () => bridge.detach(
    data, 'E', () => ({ tag: 1, fields: new Array(1) }), { allowEnums: true }
  ));
  reject('InvalidEnumTag', () => bridge.detach(
    data, 'E', () => ({ tag: 2, fields: new Array(1) }), { allowEnums: true }
  ));

  // Sparse fields array on struct and corrupt non-boolean Bool payload.
  const sparseStructFields = [7, 1];
  delete sparseStructFields[1];
  reject('ResultValue', () => bridge.detach(data, 'Pair', () => ({ fields: sparseStructFields })));
  reject('ResultValue', () => bridge.detach(data, 'Pair', () => ({ fields: new Array(2) })));
  reject('ResultValue', () => bridge.detach(data, 'Pair', () => ({ fields: [7, undefined] })));
  reject('ResultValue', () => bridge.detach(data, 'Pair', () => ({ fields: [7, 'yes'] })));
});
