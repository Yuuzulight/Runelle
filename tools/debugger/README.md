# Experimental pure debugger

Start a live session from the repository root.

```sh
node --permission --allow-fs-read=. tools/debugger/stdin.js --live
```

Paste one JSON string containing the complete Runelle source, including
the surrounding quotes. Use `\n` for line breaks. Send each command on
a separate line.

```text
"system\nart tick(total:Int,i:Int)->Int {\n  return add(total,i)\n}\nreturn repeat(3,0,tick)"
break 3
continue
continue
inspect
step
clear
continue
quit
```

The first response pauses before the root expression with 10000 fuel.
The two continues stop at `add` on line 3 with index 0 and then 1.
The step enters the first argument. After clearing the breakpoint the
program finishes with value 3 after 12 charges.

## Execution modes

**Live** (`--live`) checks the source and walks its syntax for locations.
A debugger-local generator suspends before each expression charge. It
retains pending arguments, selected branches and loop state across
commands. Primitive arithmetic uses the Runelle evaluator on already
computed scalar operands. The debugger accounts for each source visit
once, including function bodies and repeat iterations. Quitting discards
the continuation. This mode has no rewind or recorded history.

**Trace** (omit `--live`) records one complete run in memory with the
Runelle profiler before responding. Commands move a cursor through
that fixed execution. This mode supports `back`, including after a fault.

**Live data** (`--live-data`) extends live stepping to a checked subset of
`pure.parse` with an Int or Bool result. Try this session from the root.

```sh
node --permission --allow-fs-read=. tools/debugger/stdin.js --live-data
```

```text
"system\nform Row(ok:Bool,n:Int)\ncollection Rows(Row,2)\nart total(a:Int,row:Row,i:Int)->Int {\n  return if row.ok { add(a,row.n) } else { a }\n}\nreturn Rows().push(generate Row(true,7)).push(Row(false,8)).fold(0,total)"
break 5:17
continue
inspect
step
continue
clear
continue
quit
```

The breakpoint selects the field name `ok`. The first stop shows the
row with `true` and 7. The next stop shows the row with `false` and 8,
with the accumulator already at 7. The program returns 7.

Supported additions include form construction and projection, enum
construction and `match`, empty collections, `push`, `at`, `size`, `fold`,
`any`, `all`, `map` and `filter`. A method or field stop precedes evaluation
of its receiver. A constructor stop starts at `generate` when present.
All calls share 4096 collection slots and 10000 expression visits.
Jobs, modules, byte inputs, strings, constants, traits and generics are
outside this mode. Live data has no rewind.

To inspect an enum payload, start another live data session.

```text
"system\nelement Value(Empty,Some:Int)\nreturn match(Value.Some(41)){\n  Some(n)->add(n,1),\n  Empty()->div(1,0) }"
break 4
continue
inspect
continue
quit
```

The stop at `add` shows `n` as an Int with value 41. The subject runs
once. Only the selected arm runs, even when the source lists variants
in a different order from the declaration. Payloads are visible within
their arm, including nested matches, and disappear on exit. Entering an
arm does not increase call depth. The example returns 42.

For a short-circuit predicate, try this live data session.

```text
"program\ncollection N(Int,3)\nfn hit(x:Int,i:Int)->Bool {\n  return eq(div(6,x),2)\n}\nreturn N().push(6).push(3).push(0).any(hit)"
break 4
continue
continue
continue
quit
```

The receiver is built first. The named, checked predicate sees the item
and its zero-based index in collection order. Stops show `(6,0)` and
`(3,1)`. The second call returns true, so `any` skips the division by
zero in the third call. With `all` the first false result ends the
search. An empty collection calls no predicate and yields false for
`any` or true for `all`. Skipped calls consume no fuel.

To follow a collection through two callbacks, start a fresh session.

```text
"system\ncollection N(Int,3)\ncollection Flags(Bool,4)\nart keep(x:Int,i:Int)->Bool {\n  return not(eq(i,1))\n}\nart atStart(x:Int,i:Int)->Bool {\n  return eq(i,0)\n}\nart first(xs:Flags)->Bool {\n  return xs.at(0)\n}\nreturn first(N().push(3).push(4).push(7).filter(keep).map(Flags,atStart))"
break 5
continue
continue
continue
break 8
continue
continue
break 11
continue
continue
quit
```

The filter visits all three elements in order and retains 3 and 7.
Mapping starts again at index zero. The `first` frame shows the completed
`Flags` value with items `[true,false]`. The checker requires the named
destination to accommodate the receiver's declared capacity. Omitting
the destination keeps the receiver's nominal type. Each retained item
costs one slot after its callback returns. Partial collections stay private
and closing a paused session discards them. Only checked, non-generic
functions declared in the same source can serve as callbacks.

The in-process `dataInspector(source)` returns frozen local snapshots.
Collections list ordered `items`, forms list named fields, and enum
values include their `variant` and optional payload. Each stop previews
at most 128 values across the frame, counting containers. A container's
`omitted` count describes its remaining direct children. A local beyond
the limit has `omitted: true`. Truncation never changes execution.

All modes are standalone. They accept no paths or user expressions as
commands, cannot change variables or call a host, and do not attach to
another process. Ordinary Runelle execution, profiling and certificate
replay require no debugger settings.

## Inspect a live caller

Start `node --permission --allow-fs-read=. tools/debugger/stdin.js --live`
and send one line at a time. The same example works with `--live-data`.

```text
"system\nart inner(x:Int)->Int {\n  return invoke div(8,x)\n}\nart outer(y:Int)->Int {\n  return invoke add(invoke inner(y),1)\n}\nreturn invoke outer(2)"
break 3
continue
stack
frame 1
step
continue
quit
```

At step 5, `stack` lists three locations from the active expression
outward. Depth 2 is the division on line 3. Depth 1 is the call to
`inner` on line 6, column 28. Depth 0 is the root call on line 8.
`frame 1` shows the caller's Int parameter `y` with value 2. Reading a
frame leaves the active expression unchanged. The next step enters the
literal 8. Continuing returns 5.

Live stack summaries contain up to 64 source locations and no values.
Use the displayed depth to read one frame's frozen preview, bounded to
128 values. A match payload appears only in the frame that owns its arm.
The first fault preserves its stack until close. A returned frame or a
completed program gives `NoFrame`. Frame reads count toward the command
limit but spend no evaluation fuel. There is no expression evaluator.

Use the checkout debugger for these commands. The `node cli.js lsp`
server offers diagnostics and definition navigation and rejects execution
requests. It never starts an evaluation session for an open document.

## Step across an expression or leave a call

Start another `--live` or `--live-data` session and send these lines.

```text
"system\nart inner(x:Int)->Int {\n  return invoke div(8,x)\n}\nart outer(y:Int)->Int {\n  return invoke add(invoke inner(y),1)\n}\nreturn invoke mul(invoke outer(2),3)"
step
break 3:17
step over
stack
frame 1
step out
step out
step over
quit
```

The first step reaches the call to `outer`. Stepping over would normally
land on the final literal 3. Here the breakpoint interrupts it before
the division. The caller has `y = 2`. Stepping out twice stops on the
literal 1 in `outer` and then the literal 3 at the root. The final step
over completes the multiplication and returns 15 after 11 visits.

Both commands advance the same live session. A breakpoint, first fault
or completion ends the command immediately. No pending step request is
retained. A step over includes all operands, calls and callbacks of the
current expression. A step out runs until the next expression at a lower
call depth, which can include more iterations of the same callback.
A callback breakpoint can still stop each iteration. At a paused root,
`step out` returns `NoFrame` without advancing. At a terminal stop both
commands return the existing outcome. Use `quit` at any pause to cancel.

## Inspect a nested value

Start with `node --permission --allow-fs-read=. tools/debugger/stdin.js --live-data`
and send these lines.

```text
"system\nform Row(n:Int,ok:Bool)\ncollection Rows(Row,2)\nelement Box(Empty,Full:Rows)\nart divide(x:Int)->Int {\n  return invoke div(8,x)\n}\nart use(box:Box)->Int {\n  return match(box){Full(xs)->invoke divide(xs.at(0).n),Empty()->0}\n}\nreturn invoke use(Box.Full(Rows().push(Row(2,true)).push(Row(0,false))))"
break 6:17
continue
frame 1 box.Full[1].ok
frame 1 xs[0].n
frame 2 x
frame 1 box.Empty
inspect
step out
quit
```

The division pauses at step 18 with 9982 fuel. The first path returns
Bool `false` at the caller's call site (line 9, column 38). The next two
reads both return Int 2. The inactive variant returns `NoValue`.
The division is still pending at line 6, column 17. Stepping out
finishes with Int 4 and 9979 fuel.

Begin with a parameter or active match binding in the requested frame.
Append a case-sensitive field name or active payload variant with a dot,
or a zero-based collection index in brackets (one or two decimal digits,
no leading zeros). Each read gets a fresh frozen preview of up to 128
values, so you can reach items omitted from a larger preview. Reads
count toward the command limit and spend no execution fuel.

Missing names, inactive or payload-free variants, wrong selector types
and out-of-range indices return `NoValue`. An unavailable frame returns
`NoFrame`. Expressions, calls, assignments, malformed paths and path
requests outside live data mode return `Command`. The 64-byte command
frame limit still applies, so some long paths cannot be requested.

## Step through imported scalar functions

Run `node --permission --allow-fs-read=. tools/debugger/stdin.js --live-modules`.
Send one JSON array of source strings on a single line. The entry comes
first, followed by all its dependencies in any order. Names come from
checked `module` or `domain` headers. No path or URL is resolved.

```text
["system access Count.sum\nreturn invoke sum(3)","domain Count access Math.tick\nexport art sum(n:Int)->Int {\n  return repeat(n,1,tick)}","domain Math\nexport art tick(x:Int,i:Int)->Int {\n  return invoke add(x,i)}"]
break Math:3:17
continue
stack
frame 1
step out
continue
continue
quit
```

The first stop inside `tick` has 9995 fuel. Its caller is the `repeat`
in `Count.sum` at 3:10, with `n = 3`. The entry calls `sum` at 2:15.
The breakpoint interrupts `step out` at the next iteration. The final
result is 4 after 14 charges.

Use `break Math:3` for the first expression on line 3 of Math. A bare
`break 3` targets only the entry. Location replies include `module`,
which is null for the entry. The same coordinates can be valid in
multiple units. An unknown module or missing site returns `NoSite`
and leaves the current breakpoint in place.

This mode uses the closed `parseScalarModules` profile. Supply 1–16
reachable modules, at most 8192 UTF-16 units each including the entry
and 32768 total. The entire encoded array must fit the existing 49155-byte
frame. Qualified breakpoint commands must fit 64 bytes. This profile
excludes contracts, constants, generic functions, traits, input, strings
and composite types. It supports live scalar stepping and frame inspection
only. It shares one execution budget across the entire graph.

## Commands

| Command | Behavior |
| --- | --- |
| `inspect` | Show the current stop without advancing. |
| `stack` | List live call sites, innermost first, while paused or faulted. |
| `frame 1` | Preview one live frame by depth without selecting it. |
| `frame 1 box.Full[1].ok` | Read one typed path in `--live-data` while paused or faulted. |
| `step` | Advance to the next expression visit or terminal result. |
| `step over` | Finish the current expression in live mode. |
| `step out` | Resume until the next shallower live frame. |
| `back` | Rewind one visit in trace mode only. |
| `break 3` | Select one expression on line 3 as the sole breakpoint. |
| `break 3:10` | Select the expression starting at that exact position. |
| `clear` | Remove the breakpoint. |
| `continue` | Advance to the next hit or the end. |
| `quit` | Close immediately. EOF also ends the session. |

Live mode chooses the first expression in source order on the requested
line. An untaken branch can have a breakpoint but will never stop.
Trace mode chooses the first recorded visit on the line. Contract clauses
have no executable sites. A bad command or missing site leaves the
current stop and breakpoint unchanged.

Each input line gets one JSON reply. A `paused` reply describes the
expression **before** its fuel charge. `step` counts completed charges.
`fuel` is the remaining budget at that point. Lines and UTF-16 columns
start at one. `function` is null at the root. `locals` lists only the
current frame's checked parameters and active match payloads. A repeat
callback includes its accumulator and index.

A `done` reply contains the final value. A `fault` reply identifies the
first failing operation and its frame after charged visits. For exhaustion,
it identifies the visit that could not be charged. A runtime fault is an
inspectable outcome, so the process can still exit successfully.

## Limits

The default trace and `--live` modes accept only standalone `program`
and `system` sources accepted by `parseScalar`. Jobs, imports, byte inputs, strings, nominal data,
collections, constants, traits and generics are excluded. The ordinary
8192 UTF-16 source limit and 10000 fuel budget apply. Trace mode holds at
most 10000 charged visits plus one failure location. The source frame
allows 49155 bytes and command frames allow 64 bytes, counting a trailing
CR but excluding LF. The session allows 1024 commands. Invalid source,
bad UTF-8, oversized frames, extra CLI arguments or exceeding the command
budget close the session with exit code 1.

## Suspension and closure

Checking covers every function body before the first pause. Recursive and
forward calls fail checking, including unused declarations. Scalar functions
have named parameters only. A stop shows the active frame, including typed
repeat parameters, without exposing callers' bindings or pending operands.
There is no asynchronous interrupt during a `continue`. It returns at the
next breakpoint, the first fault or completion within the shared fuel budget.

A terminal result stays available for `inspect` until the session closes.
Closing on `quit`, EOF, invalid framing or command exhaustion releases the
continuation and source mappings without evaluating the remaining work.
In-process clients can also call `close()` on the inspector handle. The
operation is idempotent. Further commands on that handle return `closed`.

## Review profile

Run this tool from the checkout. The installed interpreter and language
server have no debugger command. Scalar and live data sessions use the
same source positions. In themed code a call starts at the callee after
contextual `invoke`, even across a line break. A function named `invoke`
still has a stop at its own name. Neither the marker nor a `geis` or
`ensures` clause adds a visit. Contracts remain inactive while stepping.
The experimental `system wards` and `system weaves` headers are outside
this debugger profile.

For example, in a fresh `--live-data` session, send these lines.

```text
"system\ncollection N(Int,2)\nart build()->N { return N().push(3) }\nart rise(x:Int,i:Int)->Int\n  geis invoke lt(0,x)\n{ return invoke add(x,1) }\nreturn invoke build().map(rise).at(0)"
break 7:15
continue
break 6:17
break 5
continue
continue
quit
```

Execution pauses at `build` and then `add`. Line 5 reports `NoSite`
without replacing the pending breakpoint on line 6. The result is 4.
