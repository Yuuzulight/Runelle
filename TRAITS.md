# Trait-constrained selection

The pure interpreter supports a single binary predicate per trait. This
extends [generic selection](GENERICS.md) to choose between two values using
a comparison specific to their type.

    trait Earlier { fn before(Self,Self)->Bool }
    fn lower(a:Int,b:Int)->Bool { return lt(a,b) }
    impl Earlier for Int = lower;
    fn earliest<T:Earlier>(a:T,b:T)->T {
      return if Earlier.before(a,b) { a } else { b }
    }

The [earliest example](examples/traits/earliest.runelle) binds the same
trait to integers and source spans. Integer comparison uses the values.
Span comparison uses the starting offsets and returns the entire chosen
record. The [preference example](examples/traits/preferred.runelle) uses
a Boolean predicate.

| Command | Expected value |
| --- | --- |
| `node cli.js run examples/traits/earliest.runelle` | 42 |
| `node cli.js run examples/traits/preferred.runelle` | true |

## Resolution and evaluation

Declare traits and implementations in the function section, after data types.
A trait has exactly one method of shape (Self, Self) -> Bool. Each impl
explicitly names a previously checked ordinary function in scope. It must
accept two values of the exact same concrete type and return Bool. Nominal
types with identical fields remain distinct. The checker does not infer
implementations or prove that the predicate obeys ordering laws.

A constrained template takes two arguments of its single type parameter
and returns that type. Its condition applies the named trait method to both
parameters once each, in either order. The branches return distinct parameters
in either order. Arbitrary method calls outside this shape are unsupported.

At each explicit specialization the checker looks up the implementation
for that trait and concrete type in the defining unit. The binding must
precede the first use, including uses in dead branches. Unused templates
require no concrete binding. The resulting call target references the
checked function directly. No lookup occurs at runtime. Modules can export
ordinary scalar wrappers. Trait declarations, implementation tables and
templates stay private to each unit.

Both selector arguments evaluate eagerly, left to right. The predicate runs
once and only the selected parameter is read by the branch. Calls share
the existing 10000 fuel, storage and text budgets. The expanded height limit
of 64 includes the predicate body. With lower above, an identity repeat as
the first argument and an integer literal as the second, the fixed cost is
13 expression visits plus one per iteration. The boundary is 9987 iterations.

## Diagnostics and limits

- TraitLimit caps each unit at 8 traits. ImplementationLimit caps it at
  16 explicit bindings in total. The existing 16-template and 16-instance
  budgets include constrained selectors. Repeated uses share a specialization.
- UnknownTrait, DuplicateTrait and TraitSignature reject undeclared names,
  duplicate declarations and unsupported predicate signatures.
- UnknownImplementation means the named function is unavailable.
  ImplementationType rejects wrong arity, parameter or result types and
  generic targets. DuplicateImplementation rejects a second binding for
  the same pair. MissingImplementation rejects an unbound specialization.
- TraitMethod rejects a mismatched qualifier or method. GenericSignature,
  GenericBody and Syntax cover invalid selector forms.
- Standalone scalar proof search, replay and emission reject trait programs
  with UnsupportedTraits even when a declaration is unused. Modules retain
  UnsupportedModules. Job backends reject pure program syntax with Syntax.

Run traits.test.js under the guarded serial Node environment before relying
on these examples. The subset excludes general generic bodies, multiple
bounds, default methods, trait exports, dynamic dispatch, proof rules and
compiled trait support.
