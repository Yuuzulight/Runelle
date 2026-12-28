# Generic identity and selection

This interpreter increment accepts one explicit type parameter on two
function shapes. Both examples use the existing program grammar.

    fn identity<T>(value:T)->T { return value }
    fn choose<T>(flag:Bool,yes:T,no:T)->T {
      return if flag { yes } else { no }
    }

The parameter names are local. The identity body must return its sole
argument. The selector must test its first argument and return its two
other arguments in either order, one per branch. The checker validates
these shapes before use, including unused declarations.

## Examples

- `node cli.js run examples/generics/choose.runelle` should print 42.
  The call uses Bool and Int instances of the same identity function.
- `node cli.js run examples/generics/span.runelle` should print 5.
  Selection returns a nominal Span, then ordinary field access reads width.

Write a concrete type at each call, for example `identity<Int>(7)`.
The argument may be Int, Bool, a previously declared record, enum or
collection, or Bytes or String in a unit enabling that type. Type names
resolve in the defining unit. Private generic helpers can be used in
ordinary exported functions. Generic functions cannot be exported directly.

## Evaluation and limits

Each unit allows 16 generic declarations and 16 distinct pairs of function
and concrete type across all declarations. Each pair produces one checked
call target containing parameter nodes and, for selection, an if node.
Repeated calls reuse that target during the parse. The cache is local to
one source unit and is discarded with the parsed program. Unused functions
and both branches of if count toward specialization limits. There is no
recursive template expansion or source interpolation.

Specialization consumes no runtime fuel. Calls retain the ordinary
10000-unit evaluation budget and existing depth, storage and source limits.
Arguments evaluate eagerly from left to right. Even an unselected argument
can fault. The selector body charges only its condition and selected
parameter in addition to the if node. Existing if expressions remain lazy.

## Diagnostics and scope

- GenericParameter, GenericArity and GenericSignature reject invalid type
  parameters, incorrect type argument counts and unsupported signatures.
  GenericBody or Syntax rejects unsupported bodies, including recursion.
- GenericArgument requires an explicit call type. NotGeneric rejects type
  arguments on ordinary functions and scalar operators such as `add<Int>`.
  With `program input Bytes`, the built-in `byte` expects an opening
  parenthesis immediately after its name, so `byte<Int>(input(),0)` raises
  Syntax. Without that header, an ordinary function named `byte` follows
  the ordinary call rule and `byte<Int>(1)` raises NotGeneric.
- Type rejects mismatched values, extra value arguments and unknown concrete
  types. Built-in Bytes and String require their respective headers.
  Duplicate rejects name collisions.
- GenericLimit and InstantiationLimit bound declarations and concrete pairs.
- GenericExport and GenericCallback reject direct exports and direct use
  as repeat or fold steps. Use a typed ordinary wrapper where appropriate.
- Standalone proof search, replay and scalar emission reject even unused
  generic declarations with UnsupportedGenerics. Modules keep
  UnsupportedModules. Job backends reject program syntax with Syntax.

The focused fixtures are in generics.test.js. This subset does not provide
inference, generic data declarations, multiple type parameters, arbitrary
generic function bodies, generic contracts or compiled instances.
See [trait-constrained selection](TRAITS.md) for the additional binary predicate form.
