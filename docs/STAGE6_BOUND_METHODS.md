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

The method must declare `self` first, accept zero to three additional `i64` arguments and return `i64`. The implementation must match before struct flattening. Only a record with one direct `i64` field fits this representation. Inherent methods alone do not satisfy the trait. Duplicate concrete method symbols are ambiguous and rejected. For example, `Apply::eval.bound(Other { base: 7i64 })` fails if only `Offset` has the grant, even if both share the same layout. Existing ordinary method calls keep their static path. This feature does not define whole-trait objects, multiword receivers, shared library dispatch or an exported trait-object ABI.

## Closure limits

Closure literals accept up to seven distinct scalar parameter names and capture up to eight distinct enclosing scalar locals by value. A parameter hides an outer name. Repeated reads, including [interpolation holes](STAGE6_SCOPES.md), use one capture per distinct name. An excess capture, vector capture, aggregate capture or duplicate parameter causes a compile-time refusal (exit 2). Capture discovery scans names in the body and can conservatively count a reused local name inside a nested block. Use distinct local names in nested scopes. Handles are copied as values with the same lifetime obligations as the original handle. A multi-capture or floating-point closure still requires releasing its environment once after the final use, as in [showcase 03](../examples/stage6/03_generics_traits_closures.runelle).

## Local replay

With the self-hosted Linux x64 compiler and its Stage 6 runtime object, run

```sh
node tests/stage6-dispatch.js /path/to/rc6 /path/to/runtime-stage6-vheap.o
```

This compiles and executes the example (13 then 42), verifies argument order and receiver lifetime, exercises the closure limits, replays showcase 03 and checks that failed compilations leave no output object.
