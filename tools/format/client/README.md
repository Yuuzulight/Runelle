# In-memory editor fixture

From the repository root on Node 22.13 or later run

```sh
node --test tools/format/client/editor.test.js
```

The first four tests launch the checkout's `node cli.js lsp` over framed
stdio. The child has read access to the checkout with filesystem writes
and child processes disabled. A test-only preload fails the process if it
calls exported Runelle evaluation or host runner entry points. The editor
keeps a single unsaved buffer. It never opens its URI, saves a file, installs
an extension or starts the debugger. Two additional tests supply incompatible
capabilities and invalid edits directly to the client.

The fixture requests formatting only on explicit opt-in and after negotiating
full sync, UTF-16 and a formatting provider. Each open or change creates a
new immutable local snapshot. A request captures that snapshot and sends
its version. A reply applies only if the same snapshot is still open.
Closing and reopening the same URI starts a new lifetime even if its text
and version match. An accepted edit advances the version and sends a full
change so a second request sees the new buffer.

The client expects Runelle's single whole-document edit or an empty array.
It assumes a trusted local server. This fixture does not model independent
dependency changes, remote collaboration, incremental sync or asynchronous
editor transactions. Standard formatting replies carry no version. The
fixture compares and replaces synchronously within one event-loop turn.
An editor that awaits another operation before applying must check again
at commit time or use a version-checked editor transaction. Diagnostics are
displayed separately and cannot establish freshness.
