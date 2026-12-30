# Review the optional live step controls

## Verify the input

- [ ] Start with frozen #259 at `0788fd9f130c9f4eafbf19efc04b48dcfec07999`. For a separate step-control review, take #266 at `9800ecdaca21dfcde820999de743504c8104801a` once, then #277 at `ad79fba32a9706f64be930715138b4d926764c3c`. Keep the proof branch outside the product tree.
- [ ] For standalone #277, verify tree `60f92e3894825d39fffae5b9372902267ace72d1` and parent #266. For a later combined checkout, compare its entire tools/debugger directory with #277 and record any differences. Confirm all four test files from #266 are unchanged. The only new test file is steps.test.js.
- [ ] Use a clean trusted checkout and Node 22.24.0 for comparison with hosted results. Run from the checkout root in Bash. The commands below assume the proof commit is available locally. Fetch just the proof branch if needed.

```sh
git fetch origin refs/heads/tooling/dialect-live-data-proof
git log -1 --format='%H %T %P'
git diff --exit-code ad79fba32a9706f64be930715138b4d926764c3c HEAD -- tools/debugger
node --test --test-reporter=tap --test-concurrency=1 tools/debugger/*.test.js
git show 83b4a72782c258bcb887682028bb0dee127575e4:.github/debugger-review/replay.cjs | node
```

The harness reads only the debugger README for commands, starts both live modes with Node's read permission limited to the checkout, and compares every JSON line after normalizing CRLF. It bounds each of four sessions to 16 input lines, 2048 bytes of input, 65536 output bytes and 10 seconds. It never evaluates source from a debugger command. The eight-reply baseline came from #266 job 162997765028 and matched jobs 162997765278 and 162997765352. The new ten-reply expectation is explicit in the harness. The suite separately sends interactive requests one at a time before EOF.

## Check behavior

- [ ] Require 46/46 tests with no skips, cancellations or failures. Check that both modes match both transcripts. The original caller example returns 5 after nine visits. The step-control example returns 15 after eleven visits.
- [ ] Manually follow the step example in tools/debugger/README.md. Verify the breakpoint interrupts step over at line 3 column 17 before division. Confirm the caller at line 6 column 28 has Int y = 2. Stack and frame reads leave 9994 fuel. Step out twice must reach line 6 column 37 and line 8 column 35 before completion.
- [ ] Verify a paused root rejects step out with NoFrame without moving. The trace cursor must reject both new commands. A breakpoint in a later callback should still interrupt step out. Closing at that point must discard pending work.
- [ ] Confirm the first failing frame survives a division or fuel fault. No later overflow may replace it. Verify command exhaustion, immutable previews, maximum stack depth and LSP rejection of execution requests.
- [ ] Record runner OS and architecture, Node version, head, tree, exact test counts and transcript outcome. A cancelled or unassigned job provides no platform evidence. Do not transfer a parent draft's platform results to the child.
