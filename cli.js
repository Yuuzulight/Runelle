'use strict';

const fs = require('node:fs');
const { check } = require('./runelle/check');
const { createRunner } = require('./runelle');

const SCHEMA_VERSION = '1.0';

function read(file, limit, binary = false) {
  const fd = fs.openSync(file, 'r');
  const bytes = Buffer.alloc(limit + 1);
  let n = 0;
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('File');
    while (n < bytes.length) {
      const size = fs.readSync(fd, bytes, n, bytes.length - n);
      if (!size) break;
      n += size;
    }
  } finally { fs.closeSync(fd); }
  if (n === bytes.length) throw new Error(binary ? 'InputLimit' : 'Source');
  if (binary) return bytes.subarray(0,n);
  if (!require('node:buffer').isUtf8(bytes.subarray(0,n))) throw new Error('InvalidUtf8');
  return bytes.toString('utf8', 0, n);
}

function parseArgs(argv) {
  let format = 'text';
  let formatSeen = false;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const expectsInputPath = positional.length === 3 &&
      positional[0] === 'run-modules' && positional[2] === '--input';
    if (!expectsInputPath && (arg === '--format' || arg.startsWith('--format='))) {
      if (formatSeen) throw new Error('InvalidFormat: duplicate --format option');
      formatSeen = true;
      const value = arg === '--format' ? argv[++i] : arg.slice('--format='.length);
      if (value !== 'text' && value !== 'json')
        throw new Error('InvalidFormat: expected text or json');
      format = value;
      continue;
    }
    positional.push(arg);
  }
  return { format, positional };
}

function canonicalCommand(rawMode) {
  if (rawMode === 'invoke') return 'run';
  if (rawMode === 'inspect') return 'check';
  return typeof rawMode === 'string' && rawMode.length ? rawMode : null;
}

function formatDiagnostic(error) {
  const d = error?.detail;
  if (d && typeof d.code === 'string') {
    let message = d.code;
    if (d.module || d.reference) {
      message = [d.code, d.module ?? '<entry>', 'line', d.line,
        ...(d.reference ? [d.reference] : [])].join(' ');
    } else if (d.code.startsWith('Constant') && typeof d.line === 'number') {
      message = `${d.code} line ${d.line}`;
    }
    const diagnostic = { code: d.code, message };
    if (typeof d.module === 'string') diagnostic.module = d.module;
    if (typeof d.line === 'number') diagnostic.line = d.line;
    if (typeof d.reference === 'string') diagnostic.reference = d.reference;
    if (typeof d.droppedAt === 'number') diagnostic.droppedAt = d.droppedAt;
    return diagnostic;
  }
  const msg = String(error?.message || error || 'Error');
  if (msg.startsWith('Usage:')) return { code: 'Usage', message: msg };
  if (msg.startsWith('InvalidFormat')) return { code: 'InvalidFormat', message: msg };
  if (typeof error?.code === 'string') return { code: error.code, message: msg };
  if (error instanceof SyntaxError) return { code: 'InvalidEvidence', message: msg };
  const code = /^[A-Za-z][A-Za-z0-9_-]*$/.test(msg) ? msg : (error?.name || 'Error');
  return { code, message: msg };
}

function emitJson(payload) {
  console.log(JSON.stringify(payload));
}

async function runCommand(positional, format) {
  const [rawMode, file, ...extra] = positional;
  const mode = canonicalCommand(rawMode);
  if (mode === 'run-modules' || mode === 'check-modules') {
    const { MAX_MODULES } = require('./runelle/modules');
    let inputPath;
    if (mode === 'run-modules' && extra[0] === '--input') {
      extra.shift();
      inputPath = extra.shift();
      if (!inputPath) throw new Error('Usage: run-modules ENTRY --input INPUT LIBRARY ...');
    }
    if (!file || !extra.length || extra.length > MAX_MODULES)
      throw new Error('Usage: node cli.js run-modules|check-modules ENTRY LIBRARY ... (1-16 libraries)');
    const pure = require('./runelle/pure');
    const source = read(file,32768);
    const sources = extra.map(path => read(path,32768));
    if (mode === 'run-modules') {
      if (inputPath && !pure.parse(source,sources).hasInput) throw new Error('UnexpectedInput');
      const input = inputPath ? read(inputPath,pure.MAX_BYTES,true) : undefined;
      const value = pure.run(source,input,sources);
      if (format === 'json')
        return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: value });
      return console.log(value);
    }
    pure.parse(source,sources);
    if (format === 'json')
      return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: 'OK' });
    return console.log('OK');
  }
  if (!file || (mode === 'run' ? extra.length > 1 : extra.length !== Number(mode === 'replay')) ||
      !['check','run','verify','replay'].includes(mode))
    throw new Error('Usage: node cli.js check|verify FILE or run FILE [INPUT] or replay FILE EVIDENCE');
  const source = read(file,32768);
  if (mode === 'verify' || mode === 'replay') {
    if (/^[ \t\r\n]*(?:module|domain)\b/.test(source)) throw new Error('UnsupportedModules');
    if (!/^[ \t\r\n]*(?:program|system)\b/.test(source)) throw new Error('UnsupportedJob');
    const report = mode === 'verify' ? require('./runelle/verify').verify(source)
      : require('./runelle/replay').replayReport(source, JSON.parse(read(extra[0],262144).replace(/^\uFEFF/, '')));
    const failed = report.some(item => item.status !== 'proved');
    if (failed) process.exitCode = 1;
    if (format === 'json') {
      if (!failed) {
        return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: report });
      }
      const hasRefuted = report.some(item => item.status === 'refuted');
      const code = hasRefuted ? 'ContractRefuted' : 'ContractUnknown';
      const names = report.filter(item => item.status !== 'proved').map(item => item.name).join(', ');
      return emitJson({
        schemaVersion: SCHEMA_VERSION,
        command: mode,
        ok: false,
        exitCode: 1,
        result: report,
        diagnostic: { code, message: `${code}: ${names}` },
      });
    }
    console.log(JSON.stringify(report));
    return;
  }
  if (/^[ \t\r\n]*(?:program|system)\b/.test(source)) {
    const pure = require("./runelle/pure");
    if (mode === 'run') {
      if (!extra.length) {
        const value = pure.run(source);
        if (format === 'json')
          return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: value });
        return console.log(value);
      }
      if (!pure.parse(source).hasInput) throw new Error('UnexpectedInput');
      const value = pure.run(source,read(extra[0],pure.MAX_BYTES,true));
      if (format === 'json')
        return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: value });
      return console.log(value);
    }
    pure.parse(source);
    if (format === 'json')
      return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: 'OK' });
    return console.log("OK");
  }
  if (extra.length) throw new Error('UnexpectedInput');
  check(source);
  if (mode === 'check') {
    if (format === 'json')
      return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: 'OK' });
    return console.log('OK');
  }
  const runner = createRunner({
    note: { read: () => 'Hello, Runelle!' },
    authorize: op => op === 'read',
  });
  const out = await runner.run(source);
  if (out.error) {
    const err = new Error(out.error.code);
    err.detail = out.error;
    throw err;
  }
  if (format === 'json')
    return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: out.value });
  console.log(out.value);
}

async function main(argv) {
  let format = 'text';
  let command = null;
  try {
    const parsed = parseArgs(argv);
    format = parsed.format;
    command = canonicalCommand(parsed.positional[0]);
    await runCommand(parsed.positional, format);
  } catch (error) {
    process.exitCode = 1;
    if (format === 'json') {
      emitJson({
        schemaVersion: SCHEMA_VERSION,
        command,
        ok: false,
        exitCode: 1,
        diagnostic: formatDiagnostic(error),
      });
      return;
    }
    const d = error?.detail;
    if (d?.module || d?.reference)
      console.error(d.code, d.module ?? '<entry>', 'line', d.line, ...(d.reference ? [d.reference] : []));
    else if (d?.code.startsWith('Constant')) console.error(d.code, 'line', d.line);
    else console.error(error.code || error.message);
  }
}

main(process.argv.slice(2));
