'use strict';

const fs = require('node:fs');
const { check, Fault } = require('../runelle/check');

const ops = new Map([
  ['snapshot', 'Op::Snapshot'], ['read', 'Op::Read'],
  ['compare', 'Op::Compare'], ['cue', 'Op::Cue'],
]);

function emitRust(source) {
  const job = check(source);
  if (job.count > 16 || job.total > 512) throw new Fault('Limit');
  const slots = new Map();
  function slot(name) {
    if (!slots.has(name)) throw new Fault('Type');
    return slots.get(name);
  }
  function operation(op) {
    if (!ops.has(op)) throw new Fault('Grant');
    return ops.get(op);
  }
  const body = [];
  let largest = 0;
  for (const { op, id, args, max, children } of job.steps) {
    if (op === 'parallel') {
      largest = Math.max(largest, max);
      const pair = children.map(child => {
        slots.set(child.id, slots.size);
        return '(' + operation(child.op) + ', ' + slot(child.id) + ', ' + child.max + ')';
      });
      body.push('frame.join(host, [' + pair.join(', ') + '])?;');
      continue;
    }
    if (op === 'drop') {
      body.push('frame.release(' + slot(id) + ');');
      continue;
    }
    if (op === 'read' || op === 'snapshot') largest = Math.max(largest, max);
    const inputs = op === 'compare' ? args.map(slot) : [0, 0];
    if (id) slots.set(id, slots.size);
    body.push('frame.call(host, ' + operation(op) + ', ' + (id ? slot(id) : 0) +
      ', ' + max + ', [' + inputs.join(', ') + '])?;');
  }
  const live = Math.min(job.live, 2 ** 21);
  if (largest > live) throw new Fault('Limit');
  const core = fs.readFileSync(__dirname + '/core.rs', 'utf8').replaceAll('\r\n', '\n');
  // Never interpolate identifiers, paths, or raw source.
  return `#![no_std]
#![forbid(unsafe_code)]
const LEGACY: bool = ${job.legacyPage};
${core}
pub const ARENA_SIZE: usize = ${live};
pub fn run<'a>(host: &mut impl Host, limits: Limits, storage: &'a mut [u8])
    -> Result<Output<'a>, Fault> {
    let deadline = host.now_ms().saturating_add(limits.elapsed_ms.min(${Math.min(10000, job.elapsed)}));
    let live = storage.len().min(limits.live).min(ARENA_SIZE);
    if live < ${largest} || limits.calls < ${job.count}${job.total ? ' || limits.tokens < ' + job.total : ''} {
        return Err(Fault::Limit);
    }
    let grants = &[${job.required.map(operation).join(', ')}];
    authorize(host, deadline, grants)?;
    let mut frame = Frame { arena: &mut storage[..live], slots: [Slot::default(); 16],
        used: 0, deadline, grants };
    frame.arena.fill(0);
    ${body.join('\n    ')}
    control(host, deadline)?;
    Ok(Output { frame, result: ${slot(job.result)} })
}
`;
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Fault('Usage');
    const path = process.argv[2];
    const stat = fs.statSync(path);
    if (!stat.isFile() || stat.size > 32768) throw new Fault('Source');
    process.stdout.write(emitRust(fs.readFileSync(path, 'utf8')));
  } catch (error) {
    console.error(error instanceof Fault ? error.message : 'Source');
    process.exitCode = 1;
  }
}
module.exports = { emitRust };
