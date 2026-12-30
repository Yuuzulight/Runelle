# Experimental scalar debugger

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

## Two execution modes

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

Both modes are standalone. They accept no paths or user expressions as
commands, cannot change variables or call a host, and do not attach to
another process. Ordinary Runelle execution, profiling and certificate
replay require no debugger settings.

## Commands

| Command | Behavior |
| --- | --- |
| `inspect` | Show the current stop without advancing. |
| `step` | Advance to the next expression visit or terminal result. |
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
current frame's checked Int and Bool parameters. For a repeat callback
these include its accumulator and index.

A `done` reply contains the final value. A `fault` reply identifies the
first failing operation and its frame after charged visits. For exhaustion,
it identifies the visit that could not be charged. A runtime fault is an
inspectable outcome, so the process can still exit successfully.

## Limits

Only standalone `program` and `system` sources accepted by `parseScalar`
are supported. Jobs, imports, byte inputs, strings, nominal data,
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
server have no debugger command. In themed scalar code the location
reader follows `geis` and points to the callee after contextual `invoke`.
Contracts remain inactive while stepping. The experimental `system wards`
and `system weaves` headers are outside this debugger profile.
