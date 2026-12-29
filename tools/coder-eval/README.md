# Runelle coder evaluator: first MVP (draft)

This is a **synthetic fixture test**, not a trained model, model benchmark or
training dataset export. It pins the stable Runelle parser/interpreter at
`fc568f752a98d31c1ed78c643219c28623324f89`. It is independent of Mana, its
live adapters and experimental spell dialect proposals. Run the tests with
`node --test coder-eval.test.js` from the repository root.

## Fixed evaluation

- 160 original tasks; 16 whole families of 10 variants each. Ten development
  families (100 tasks) and six held-out families (60 tasks) are frozen by
  family, with distinct lineage keys per variant. This is a semantic-family
  split, not a random row split or evidence of generalization beyond these
  fixtures.
- Three visible samples and 24 distinct hidden inputs per task. Inputs include
  signed 32-bit limits, threshold neighbors, division/overflow and
  deterministic seeded variations. The manifest hash pins order and values.
- The oracle implements checked arithmetic independently using BigInt and
  explicitly models lazy branches and left-to-right evaluation. Reference
  solutions are checked using the actual Runelle parser and pure interpreter
  against every oracle outcome, not merely string matching.
- `getPrompt(id)` supplies only the signature, natural-language task,
  subset rules and public examples. `checkVisible(id,source)` returns only
  public feedback and static status. `scoreFrozen(id,source)` gives aggregate
  hidden counts; it must be called once per frozen candidate, never used as
  repair feedback. The fixture source is inspectable: these are held-out
  cases by procedure, not a secret benchmark or evidence that a model has
  never seen them. Keep the generator, answers and scorer inaccessible to
  candidate-generation tools in a future experiment.

## Execution boundary

Only one `domain solution export art solve(...)` with the exact task
signature and a return expression is accepted. The lexical/grammar gate
permits scalar Int/Bool literals, parameters, conditional expressions,
and add/sub/mul/div/lt/eq/not. It rejects additional modules/exports,
imports, unknown calls, recursive calls, strings, host/jobs/capabilities,
unmerged vocabulary and other otherwise legal Runelle. The official parser
then validates types. Policy diagnostics are not compiler diagnostics.
Expected arithmetic faults are scored explicitly. The trusted entry links
only the supplied candidate module and passes validated literal inputs.
Source, token, expression-node and nesting caps limit work before parsing;
the interpreter has its own fuel/depth limits. There is no native compilation,
Wasm execution, shell command, network, file access or model call in scoring.

This is a logical subset gate, **not** a claim of OS-level sandboxing. Before
evaluating actual model-generated programs, run the scorer in an isolated,
read-only offline worker with explicit time, memory/output and process
limits, no secrets or user files, and ensure hidden examples cannot be
read by inference/repair tools. No such model runs are performed here.

## Later experiment (not authorized by this fixture)

A. Deterministic reference builder sanity check (existing test).
B. Unmodified compact local coder, fixed prompt and public few-shots.
C. Same model and prompt with retrieval of only pinned stable language
   documentation (exclude fixture sources and held-out tasks).
D. Same candidate model with constrained structured source output and
   strict gate; at most two repair attempts using visible feedback only.

Freeze settings, model/revision, quantization, seed, prompts and family split
before comparison. Record policy acceptance, compiler acceptance, visible
pass, hidden pass@1, hidden pass by up to three attempts, repair recovery,
correct expected faults and rejection of unsupported/effectful constructs.
Report each family, not just the aggregate. Separately measure generation
token/s, latency, peak VRAM and actual useful correct results per wall-clock
time on the intended hardware. Do not promote experimental syntax or
attribute reference-solution success to a model.

Only if these baselines demonstrate a material gap, confirm rights to train
on the repository and any added material (no training/export authorization
inferred from test-harness permission), then consider staged budgets of
500, 2,000 and 5,000 distinct verified training records. These are empirical
pilot sizes, not performance promises. Track source/license/revision,
generator/hash/seed, semantic family and derivation lineage; exact hash
deduplicate and review near duplicates before partitioning. Preserve this
frozen holdout and introduce fresh unseen problem families for final
validation. No held-out answers in training or retrieval. Keep any adapter,
model weights and inference experiment separate from Mana's live paths.
No downloaded weights, training, external data, export or performance
results are included in this PR.
