# Stage 6 bound trait methods

A bound method is one dynamically dispatched operation. In the [working example](../examples/stage6/ergonomics/bound_trait.runelle), the caller receives the same type from either branch.

```runelle
fn select(scale: bool, n: i64) -> Fn(i64) -> i64 {
  return if scale {
    Apply::eval.bound(Scale { factor: n })
  } else {
    Apply::eval.bound(Offset { base: n })
  }
}
fn invoke(f: Fn(i64) -> i64, x: i64) -> i64 { return f(x) }
```

The compiler resolves each binding by the declared trait, method and concrete nominal receiver. It evaluates the receiver once in the selected branch and copies its single `i64` field into the existing inline `Fn` environment. The other word identifies the checked implementation. The value may outlive the original local. Invoking it evaluates arguments left to right and calls the stored implementation indirectly with the copied field as its first argument. Reassigning the original receiver leaves the bound value unchanged. There is no environment handle to free.

The method must declare `self` first, accept zero to three additional `i64` arguments and return `i64`. The implementation must match before struct flattening. Only a record with one direct `i64` field fits this representation. Inherent methods alone do not satisfy the trait. Duplicate concrete method symbols are ambiguous and rejected. For example, `Apply::eval.bound(Other { base: 7i64 })` fails if only `Offset` has the grant, even if both share the same layout. Existing ordinary method calls keep their static path. The single-method form does not define multiword receivers, shared library dispatch or an exported trait-object ABI.

## Local multi-method objects

The [trait object example](../examples/stage6/ergonomics/trait_object.runelle) chooses one implementation at runtime and uses two methods on the same receiver.

```runelle
let chosen = if scale {
  Transform::object(Scale { factor:9i64 })
} else {
  Transform::object(Offset { base:7i64 })
}
let saved = chosen
r6_print_i64(chosen.value())
return saved.apply(6i64)
```

Only the chosen receiver is evaluated. The object contains a private type tag and an inline copy of its one direct `i64` field. Copies survive reassignment of the original record. Both branches must bind the same nominal trait. An existing implemented method named `object` keeps its ordinary call meaning.

Each trait used this way can have one to four distinct methods and one to eight concrete implementations. Every implementation must satisfy every method signature, including unused methods. Each method accepts `self` followed by zero or one `i64` argument and returns `i64`. A call evaluates its explicit argument once, checks the tag and branches to a direct call. An unmatched tag traps. The object contains no function or data pointers.

Local objects are immutable. They support copies and same-trait joins in `if` and `match`, including bare match arms. They have no visible fields or scalar conversion.

## Private object calls on native targets

Use `dyn Trait` in a private, non-generic function signature to pass or return an object. Declare the trait first. The compiler checks all implementations when compiling the body, so the implementations may follow the function. Existing record types named `dyn` retain their meaning.

```runelle
fn choose(k:i64, a:dyn Transform, b:dyn Transform)->dyn Transform {
  return match k { 0 => a, _ => b }
}
fn apply(t:dyn Transform, x:i64)->i64 {
  return t.apply(x)
}
```

Each argument is evaluated once, left to right. Object parameters and results use the existing two integer lanes by value. The compiler checks the exact trait before flattening. Adjacent integers and same-layout records cannot supply those lanes. A signature using objects accepts at most six argument lanes, with one lane each for `i64` or `bool`. These two scalars and objects are the only supported parameter and result types. End the body with an explicit top-level `return` so no path falls through.

Entry points, exports, extern declarations, C ABI mode, function references, service bindings and generic object signatures remain unsupported. No external ABI carries objects.

The private native convention passes the tag first and copied payload
second. The six-lane limit is shared across targets. Linux x64 uses
SysV integer argument registers. Windows x64 uses four register lanes
and two stack lanes after the 32-byte home area. Both x64 backends
return the pair in RAX and RDX. ARM64 ELF and Mach-O pass up to x0–x5
and return in x0 and x1. This private pair return is never exported
as a platform C interface. Wasm, PTX and SPIR-V reject these signatures.

The Linux tests execute the calls. The Win64 and ARM64 tests inspect
foreign objects, stack slots and direct transfers. They do not qualify
runtime behavior or Windows exception unwinding.

## Scoped receiver closures on native targets

[Receiver scope](../examples/stage6/ergonomics/receiver_scope.runelle) combines direct object calls, implicit buffer cleanup and integer interpolation. Inside a function taking an immutable `chosen:dyn Transform`, write

```runelle
using apply = |x:i64| -> i64 { chosen.apply(x) } {
  return apply(6i64)
}
```

The binding exists only inside the block. Its only use is a direct call.
Capture exactly one immutable trait object, take zero or one explicit
`i64` argument and return an `i64` expression. The receiver's tag and
value occupy two hidden integer argument lanes. Its immutable local
remains live throughout the block, including nested calls. No closure
environment is allocated or returned. The compiler rejects assignment,
aliasing, recapture, field access and collisions with the generated
closure function name. Use ordinary scalar closures for other captures.

## Returning an owned scalar closure

[Calibration example](../examples/stage6/ergonomics/owned_factory.runelle)
uses the Spell dialect and two scoped buffers. The same factory in
standard syntax looks like this.

```runelle
fn calibrate(scale:i64, bias:i64)->owned Fn(i64)->i64 {
  return |reading:i64| -> i64 { reading * scale + bias }
}

fn main()->i64 {
  using score = calibrate(2, 5) {
    geis score(3) == 11
  }
  return 0
}
```

The environment outlives the factory call. The compiler evaluates the
two arguments once from left to right, then returns both immutable
`i64` snapshots in declaration order, including unused parameters.
Each invocation evaluates the input once and passes the two snapshots
and the input to the same private direct target. No code address, heap
allocation or borrowed reference crosses the return boundary. Destruction
is trivial. The two scalar lanes die at the end of the caller's `using`
scope, including exits through `return`, `?`, `break` and `continue`.
There is no environment handle to free and no promise of memory erasure.
Other owners in the scope keep their ordinary cleanup order.

This first profile accepts a private, non-generic factory declared before
its caller, exactly two distinct `i64` parameters, and a single return of a
literal with one distinct `i64` input and an `i64` result. The body uses
ordinary checked expression semantics. Define the factory outside
methods and use a fresh name that does not collide with a type or
contextual initializer. The compiler rejects unqualified or indirect
acquisition, ordinary assignment, forwarding, aliasing, recapture and
access to the hidden lanes. Only direct calls on the scoped binding
are available. You can pass a checked byte value as an argument, but
the buffer itself cannot be captured.

The private return uses the same native two-integer register convention
as the object pair above. It has no external or device ABI. Ordinary
`Fn` values retain their existing explicit environment management.
General heap-backed owned captures would require a typed destructor
and proof of a single owner through joins, forwarding and aliases.

## Closure limits

Ordinary closure literals accept up to seven distinct scalar parameter names and capture up to eight distinct enclosing scalar locals by value. A parameter hides an outer name. Repeated reads, including [interpolation holes](STAGE6_SCOPES.md), use one capture per distinct name. An excess capture, vector capture, aggregate capture or duplicate parameter causes a compile-time refusal (exit 2). Capture discovery scans names in the body and can conservatively count a reused local name inside a nested block. Use distinct local names in nested scopes. Handles are copied as values with the same lifetime obligations as the original handle. A multi-capture or floating-point closure still requires releasing its environment once after the final use, as in [showcase 03](../examples/stage6/03_generics_traits_closures.runelle).

## Local replay

With the self-hosted Linux x64 compiler and its Stage 6 runtime object, run

```sh
node tests/stage6-dispatch.js /path/to/rc6 /path/to/runtime-stage6-vheap.o
node tests/stage6-owned-factory.js /path/to/rc6 /path/to/runtime-stage6-vheap.o
node tests/stage6-receiver-scope.js /path/to/rc6 /path/to/runtime-stage6-vheap.o
node tests/stage6-object-targets.js /path/to/rc6
node tests/stage6-object-calls.js /path/to/rc6 /path/to/runtime-stage6-vheap.o
```

This compiles and executes the example (13 then 42), verifies argument order and receiver lifetime, exercises the closure limits, replays showcase 03 and checks that failed compilations leave no output object.
