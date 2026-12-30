# Earlier calls in typed slots

From the repository root, use a trusted in-memory Typed IR v1 module.

    const { lower } = require('./compiler/scalar');
    const { fromScalarIR } = require('./ir/schema');
    const { lowerCalls, compileCalls } = require('./compiler/experimental/typed-slots');
    const mod = fromScalarIR(lower('program fn twice(x:Int)->Int{return add(x,x)} return twice(21)'));
    const plan = lowerCalls(mod);
    const { type, text } = compileCalls(mod, 'linux-x64');

Compilation validates and replans from the module. The diagnostic plan is detached and never accepted as compiler input. No loader, CLI switch, file parser or public ABI is added. This private experiment assumes ordinary data objects from the trusted compiler.

## Invariants

* ir/validator.js checks all definitions, branch scopes, operand and result types, parameter indices and the earlier-only call rule. The empty-parameter entry must be last here. The proof allows at most eight functions including entry, eight Int or Bool parameters each, 32 values and 64 instructions per function counting both arms, and four nested conditionals. Unused functions and arms are checked too. Repeat, effects, recursion, forward references and other unsupported instructions fail closed.
* SSA definitions run once in instruction order. Explicit charges from scalar conversion stay where the converter put them. A call pays its own instruction cost before entering another frame. Already computed argument words are copied by value in reverse stack order. Repeated operands may read the same slot. Parameter reads have their own costs. Only the selected arm runs and its yield supplies the join slot.
* edi holds shared remaining fuel. The validator requires at least one unit of minimum local cost per function, including on either branch. With at most 10,000 units and no loops there are at most 10,000 completed function returns plus at most eight unfinished activations. No extra entry or return charge is synthesized.
* Each activation saves rbp and reserves 128 bytes. The caller pushes at most eight 8-byte words including odd-arity padding, keeping 16-byte alignment before call. Argument zero starts at rbp+16 and the last possible starts at +72. At most seven internal calls are live. The stack bound below incoming rsp is 8 × 136 + 7 × 72 = 1,592 bytes, excluding the external return address and host.
* Private helpers return a word in eax with carry clear. Faults set carry and unwind one frame per return. A caller tests carry before stack cleanup or any use of the result. Each leave discards pending arguments. The SysV entry alone sign-extends normal Int results, returns positive fault tags and reports fuel in rdx as in the original proof. Carry at that external boundary is ignored.

## Focused qualification

    node --test compiler/experimental/typed-slots/*.test.js
    node compiler/experimental/typed-slots/linux-proof.js --calls

The Linux x64 gate accepts only fixed trusted fixtures. It derives assembly independently from validated definitions, checks exact GNU as bytes, absence of relocations and final linked symbol bytes before execution, then compares both result or first fault and remaining fuel to ir/evaluator.js. The 34 modules comprise 11 source cases before and after optimization plus 12 focused cases. Each runs at 78 budgets including the observed boundary and its valid neighbors. This samples budgets and shapes. It is neither a general native verifier nor evidence for other platforms.

The original 28 ordered text digests remain pinned to the 69a1ebd evidence. The separate folded-fuel adapter still covers the entire 27-case optimized corpus. This slots proof accepts 19 of those 27 before and after optimization and refuses all eight repeat cases. No automatic fallback connects the two.
