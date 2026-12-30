'use strict';

const fs = require('node:fs');
const os = require('node:os');
const { check } = require('./runelle/check');
const { createRunner } = require('./runelle');

const SCHEMA_VERSION = '1.0';
const MAX_OBJECT_BYTES = 16 * 1024 * 1024;

function readBytes(file, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch (error) {
    if (error && error.code === 'ENXIO') throw new Error('File');
    throw error;
  }
  const bytes = Buffer.alloc(maxBytes);
  let n = 0;
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('File');
    while (n < bytes.length) {
      const size = fs.readSync(fd, bytes, n, bytes.length - n);
      if (!size) break;
      n += size;
    }
  } finally { fs.closeSync(fd); }
  return bytes.subarray(0, n);
}

function read(file, limit, binary = false) {
  const bytes = readBytes(file, limit + 1);
  if (bytes.length === limit + 1) throw new Error(binary ? 'InputLimit' : 'Source');
  if (binary) return bytes;
  if (!require('node:buffer').isUtf8(bytes)) throw new Error('InvalidUtf8');
  return bytes.toString('utf8');
}

const statisticsCommands = new Set([
  'experimental-statistics', 'experimental-win64-statistics', 'experimental-linux-x64-statistics'
]);

function parseArgs(argv) {
  let format = 'text';
  let formatSeen = false;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const expectsInputPath = positional.length === 3 &&
      (positional[0] === 'run-modules' || statisticsCommands.has(positional[0])) &&
      positional[2] === '--input';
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

function containsUnsafePathOrDetail(msg) {
  if (/[\r\n]/.test(msg)) return true;
  const roots = [os.homedir(), process.cwd(), os.tmpdir()];
  try { roots.push(fs.realpathSync(os.tmpdir())); } catch {}
  for (const r of roots) {
    if (r && r.length > 1 && msg.includes(r)) return true;
  }
  if (/(?:^|[\s'"`(:=])(?:\/[^\s'"`),]+|[A-Za-z]:[\\/][^\s'"`),]+)/.test(msg)) return true;
  return false;
}

function isSystemError(error) {
  if (!error || typeof error.code !== 'string') return false;
  return error.errno !== undefined ||
    error.syscall !== undefined ||
    error.path !== undefined ||
    error.code.startsWith('ERR_') ||
    /^E[A-Z0-9_]+$/.test(error.code);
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
  if (error instanceof SyntaxError) {
    return { code: 'InvalidEvidence', message: 'InvalidEvidence' };
  }
  const msg = String(error?.message || error || 'Error');
  if (msg.startsWith('Usage:')) return { code: 'Usage', message: msg };
  if (msg.startsWith('InvalidFormat')) return { code: 'InvalidFormat', message: msg };
  if (typeof error?.code === 'string') {
    if (isSystemError(error) || containsUnsafePathOrDetail(msg)) {
      return { code: error.code, message: error.code };
    }
    return { code: error.code, message: msg };
  }
  if (/^[A-Za-z][A-Za-z0-9_-]*$/.test(msg)) return { code: msg, message: msg };
  const fallback = typeof error?.name === 'string' && /^[A-Za-z][A-Za-z0-9_-]*$/.test(error.name)
    ? error.name : 'Error';
  return { code: fallback, message: fallback };
}

function emitJson(payload) {
  console.log(JSON.stringify(payload));
}

async function runCommand(positional, format) {
  const [rawMode, file, ...extra] = positional;
  const mode = canonicalCommand(rawMode);

  if (mode === 'lsp') {
    if (file || extra.length) throw new Error('Usage: node cli.js lsp');
    const { startStdioServer } = require('./tools/lsp');
    startStdioServer(process.stdin, process.stdout);
    return;
  }

  if (mode === 'format') {
    const usage = 'Usage: node cli.js format [--check | --write] [--library] ENTRY [LIBRARY ...]';
    let tool;
    try { tool = require.resolve('./tools/format/index.js'); }
    catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
    }
    const json = result => emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result });
    if (file === '--help' && !extra.length) {
      const help = [
        usage,
        'By default, prints the formatted entry to stdout. Supply all required libraries explicitly.',
        '--library selects the first library instead of the entry.',
        '--write replaces only the selected file after verification. Cannot combine with --check.',
        '--check emits no source. NeedsFormatting exits 1. Other errors also exit 1.',
        '--format=json returns a JSON report.',
        tool ? 'Formatter entry found.' : 'Formatter missing. Use a checkout with tools/format.'
      ];
      if (format === 'json') return json({ usage, readOnly: false, entryPresent: Boolean(tool), help });
      return console.log(help.join('\n'));
    }
    if (!tool) throw new Error('UnsupportedProfile');
    const report = require(tool).formatFiles(positional.slice(1), usage);
    if (report.check && report.changed) throw new Error('NeedsFormatting');
    if (format === 'json') return json(report.check || report.write ? 'OK' : report.output);
    if (!report.check && !report.write) process.stdout.write(report.output);
    return;
  }

  if (mode === 'enhance' && extra.includes('--report')) {
    if (!file || file.startsWith('-') || extra.length !== 1 || extra[0] !== '--report')
      throw new Error('Usage: node cli.js enhance FILE --report');
    // The experimental report is available only in a full source checkout.
    // Do not import optional optimizer code when running any other command.
    let tool;
    try { tool = require.resolve('./tools/enhance'); }
    catch (error) {
      if (error.code === 'MODULE_NOT_FOUND') throw new Error('UnsupportedEnhance');
      throw error;
    }
    const report = require(tool).enhanceReport(read(file, 32768));
    if (format === 'json')
      return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: report });
    return emitJson(report);
  }

  if (mode === 'pkg') {
    const sub = file;
    const usage = 'Usage: node cli.js pkg lock|check|run ROOT_DIR [--store DIR] [--stdlib DIR] [--lockfile PATH] [--input FILE] [--write] [--no-lockfile]';
    if (!['lock', 'check', 'run'].includes(sub)) throw new Error(usage);
    let rootDir;
    let storeDir;
    let stdlibDir;
    let lockfilePath;
    let inputPath;
    let write = false;
    let noLockfile = false;
    for (let i = 0; i < extra.length; i++) {
      const arg = extra[i];
      if (arg === '--store') { storeDir = extra[++i]; if (!storeDir) throw new Error(usage); }
      else if (arg === '--stdlib') { stdlibDir = extra[++i]; if (!stdlibDir) throw new Error(usage); }
      else if (arg === '--lockfile') { lockfilePath = extra[++i]; if (!lockfilePath) throw new Error(usage); }
      else if (arg === '--input') {
        if (sub !== 'run') throw new Error(usage);
        inputPath = extra[++i];
        if (!inputPath) throw new Error(usage);
      } else if (arg === '--write') {
        if (sub !== 'lock') throw new Error(usage);
        write = true;
      } else if (arg === '--no-lockfile') {
        if (sub === 'lock') throw new Error(usage);
        noLockfile = true;
      } else if (arg.startsWith('-')) {
        throw new Error(usage);
      } else if (!rootDir) {
        rootDir = arg;
      } else {
        throw new Error(usage);
      }
    }
    if (!rootDir) throw new Error(usage);
    const pkgRunner = require('./pkg/runner');
    if (sub === 'lock') {
      const res = pkgRunner.buildLockfile({ rootDir, storeDir, stdlibDir, lockfilePath, write });
      const summary = {
        action: 'lock',
        lockfileDigest: res.lockfileDigest,
        resolvedOrder: res.resolvedOrder,
        wrote: write,
        lockfile: res.lockfile,
      };
      if (format === 'json')
        return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: summary });
      if (write) return console.log('OK', res.lockfileDigest);
      process.stdout.write(res.text);
      return;
    }
    if (sub === 'check') {
      const res = pkgRunner.checkPackage({
        rootDir, storeDir, stdlibDir, lockfilePath, requireLockfile: !noLockfile,
      });
      if (format === 'json')
        return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: res });
      return console.log('OK');
    }
    const pure = require('./runelle/pure');
    const input = inputPath ? read(inputPath, pure.MAX_BYTES, true) : undefined;
    const res = pkgRunner.runPackage({
      rootDir, storeDir, stdlibDir, lockfilePath, requireLockfile: !noLockfile, input,
    });
    if (format === 'json')
      return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: res });
    return console.log(res.value);
  }

  if (mode === 'profile') {
    const usage = 'Usage: node cli.js profile FILE [--input INPUT] [--max-fuel N] [--max-trace N] [LIBRARY ...]';
    if (!file) throw new Error(usage);
    let inputPath;
    let maxFuel;
    let maxTraceEvents;
    const libPaths = [];
    for (let i = 0; i < extra.length; i++) {
      const arg = extra[i];
      if (arg === '--input') {
        inputPath = extra[++i];
        if (!inputPath) throw new Error(usage);
      } else if (arg === '--max-fuel') {
        const raw = extra[++i];
        if (!raw || !/^\d+$/.test(raw)) throw new Error(usage);
        maxFuel = Number(raw);
      } else if (arg === '--max-trace') {
        const raw = extra[++i];
        if (!raw || !/^\d+$/.test(raw)) throw new Error(usage);
        maxTraceEvents = Number(raw);
      } else if (arg.startsWith('-')) {
        throw new Error(usage);
      } else {
        libPaths.push(arg);
      }
    }
    const { MAX_MODULES } = require('./runelle/modules');
    if (libPaths.length > MAX_MODULES) throw new Error(usage);
    const pure = require('./runelle/pure');
    const { profilePure } = require('./tools/profiler');
    const source = read(file, 32768);
    const sources = libPaths.map(p => read(p, 32768));
    const input = inputPath ? read(inputPath, pure.MAX_BYTES, true) : undefined;
    const prof = profilePure(source, {
      input,
      sources,
      ...(maxFuel !== undefined ? { maxFuel } : {}),
      ...(maxTraceEvents !== undefined ? { maxTraceEvents } : {}),
    });
    const report = JSON.parse(prof.toJSON());
    const failed = report.status !== 'ok';
    if (failed) process.exitCode = 1;
    if (format === 'json') {
      if (!failed) {
        return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: report });
      }
      const code = report.fault?.code || 'Fault';
      const diag = { code, message: code };
      if (typeof report.fault?.line === 'number') diag.line = report.fault.line;
      return emitJson({
        schemaVersion: SCHEMA_VERSION,
        command: mode,
        ok: false,
        exitCode: 1,
        result: report,
        diagnostic: diag,
      });
    }
    console.log(JSON.stringify(report));
    return;
  }

  if (mode === 'provenance') {
    const sub = file;
    const usage = 'Usage: node cli.js provenance verify LEDGER_FILE [--root DIR] [--require-canonical] or provenance hash ROOT_DIR REL_PATH';
    const prov = require('./bootstrap/provenance');
    if (sub === 'hash') {
      if (extra.length !== 2 || !extra[0] || !extra[1]) throw new Error(usage);
      const info = prov.hashFile(extra[0], extra[1]);
      if (format === 'json')
        return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: info });
      return console.log(`${info.sha256}  ${info.path}`);
    }
    if (sub === 'verify') {
      let ledgerFile;
      let rootDir;
      let requireCanonical = false;
      for (let i = 0; i < extra.length; i++) {
        const arg = extra[i];
        if (arg === '--root') {
          rootDir = extra[++i];
          if (!rootDir) throw new Error(usage);
        } else if (arg === '--require-canonical') {
          requireCanonical = true;
        } else if (arg.startsWith('-')) {
          throw new Error(usage);
        } else if (!ledgerFile) {
          ledgerFile = arg;
        } else {
          throw new Error(usage);
        }
      }
      if (!ledgerFile) throw new Error(usage);
      const rawBytes = readBytes(ledgerFile, prov.MAX_PAYLOAD_BYTES + 1);
      const res = prov.verifyLedger(rawBytes, {
        ...(rootDir !== undefined ? { rootDir } : {}),
        requireCanonical,
      });
      const summary = {
        schema: res.ledger.schema,
        ledgerSha256: res.ledgerSha256,
        sources: res.ledger.sources.length,
        stages: res.ledger.stages.length,
        artifacts: res.ledger.artifacts.length,
        verification: res.ledger.verification,
      };
      if (format === 'json')
        return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: summary });
      return console.log('OK', res.ledgerSha256);
    }
    throw new Error(usage);
  }

  if (mode === 'prelink') {
    const usage = 'Usage: node cli.js prelink OBJECT_FILE [--target auto|coff-x64|macho-arm64]';
    let objFile;
    let target = 'auto';
    const args = file ? [file, ...extra] : [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--target') {
        target = args[++i];
        if (!['auto', 'coff-x64', 'macho-arm64'].includes(target)) throw new Error(usage);
      } else if (arg.startsWith('-')) {
        throw new Error(usage);
      } else if (!objFile) {
        objFile = arg;
      } else {
        throw new Error(usage);
      }
    }
    if (!objFile) throw new Error(usage);
    const rawBytes = read(objFile, MAX_OBJECT_BYTES, true);
    const prelink = require('./bootstrap/prelink-validate');
    const res = target === 'coff-x64' ? prelink.validateCoffX64(rawBytes)
      : target === 'macho-arm64' ? prelink.validateMachoArm64(rawBytes)
      : prelink.validateObject(rawBytes);
    const summary = {
      format: res.format,
      fileSize: res.fileSize,
      sections: res.sections.length,
      symbols: res.format === 'macho-arm64' ? (res.symtab ? res.symtab.nsyms : 0) : res.symbols.length,
    };
    if (format === 'json')
      return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: summary });
    return console.log(`OK ${summary.format} sections=${summary.sections} symbols=${summary.symbols}`);
  }

  if (process.platform === 'linux' && (mode === 'build' || mode === 'native')) {
    if (!file || (mode === 'build' ? extra.length !== 1 || !extra[0] : extra.length !== 0))
      throw new Error('Usage: build FILE NEW_OUTPUT or native FILE');
    const app = require('./tools/linux/app');
    const source = read(file, 32768);
    if (mode === 'build') {
      app.build(source, extra[0]);
      if (format === 'json')
        return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: extra[0] });
      return;
    }
    const value = app.native(source);
    if (format === 'json')
      return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: value });
    return console.log(value);
  }
  if (mode === 'build' || (mode === 'native' && process.platform === 'darwin')) {
    if (!file || (mode === 'build' ? extra.length !== 1 || !extra[0] : extra.length !== 0))
      throw new Error('Usage: build FILE NEW_OUTPUT or native FILE');
    const app = require('./tools/macos/app');
    const source = read(file, 32768);
    if (mode === 'build') {
      app.build(source, extra[0]);
      if (format === 'json')
        return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: extra[0] });
      return;
    }
    const value = app.native(source);
    if (format === 'json')
      return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: value });
    return console.log(value);
  }
  if (statisticsCommands.has(mode)) {
    if (extra.length !== 4 || extra[0] !== '--input' ||
        [file, ...extra.slice(1)].some(p => !p || p.startsWith('-')))
      throw new Error('Usage: ' + mode + ' ENTRY --input INPUT ASCII BOUNDS');
    const linux = process.platform === 'linux';
    if (process.arch !== 'x64' || (!linux && process.platform !== 'win32') ||
        (mode !== 'experimental-statistics' &&
         mode !== (linux ? 'experimental-linux-x64-statistics' : 'experimental-win64-statistics')))
      throw new Error('UnsupportedTarget');
    let backend;
    try {
      backend = linux ? require.resolve('./compiler/experimental/statistics-linux-cli')
                      : require.resolve('./compiler/experimental/statistics-cli');
    }
    catch { throw new Error('UnsupportedProfile'); }
    // Reject special files before opening a potentially blocking FIFO.
    if (linux && [file, ...extra.slice(1)].some(p => !fs.statSync(p).isFile())) throw new Error('File');
    const { runStatistics } = require(backend);
    const sources = [file, extra[2], extra[3]].map(p => read(p, 32768));
    const input = read(extra[1], require('./runelle/pure').MAX_BYTES, true);
    const result = runStatistics(sources, input);
    if (format === 'json')
      return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result });
    return console.log(result);
  }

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
    const source = read(file, 32768);
    const sources = extra.map(p => read(p, 32768));
    if (mode === 'run-modules') {
      if (inputPath && !pure.parse(source, sources).hasInput) throw new Error('UnexpectedInput');
      const input = inputPath ? read(inputPath, pure.MAX_BYTES, true) : undefined;
      const value = pure.run(source, input, sources);
      if (format === 'json')
        return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: value });
      return console.log(value);
    }
    pure.parse(source, sources);
    if (format === 'json')
      return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: 'OK' });
    return console.log('OK');
  }
  if (!file || (mode === 'run' ? extra.length > 1 : extra.length !== Number(mode === 'replay')) ||
      !['native', 'check', 'run', 'verify', 'replay'].includes(mode))
    throw new Error('Usage: node cli.js check|verify|native FILE or run FILE [INPUT] or replay FILE EVIDENCE or build|pkg|profile|provenance|prelink|lsp');
  const source = read(file, 32768);
  if (mode === 'native') {
    const value = require('./compiler/native').native(source);
    if (format === 'json')
      return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: value });
    return console.log(value);
  }
  if (mode === 'verify' || mode === 'replay') {
    if (/^[ \t\r\n]*(?:module|domain)\b/.test(source)) throw new Error('UnsupportedModules');
    if (!/^[ \t\r\n]*(?:program|system)\b/.test(source)) throw new Error('UnsupportedJob');
    const report = mode === 'verify' ? require('./runelle/verify').verify(source)
      : require('./runelle/replay').replayJson(source, read(extra[0], 262144));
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
    const pure = require('./runelle/pure');
    if (mode === 'run') {
      if (!extra.length) {
        const value = pure.run(source);
        if (format === 'json')
          return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: value });
        return console.log(value);
      }
      if (!pure.parse(source).hasInput) throw new Error('UnexpectedInput');
      const value = pure.run(source, read(extra[0], pure.MAX_BYTES, true));
      if (format === 'json')
        return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: value });
      return console.log(value);
    }
    pure.parse(source);
    if (format === 'json')
      return emitJson({ schemaVersion: SCHEMA_VERSION, command: mode, ok: true, exitCode: 0, result: 'OK' });
    return console.log('OK');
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
    else if ((command === 'format' && d?.line) || d?.code.startsWith('Constant')) console.error(d.code, 'line', d.line);
    else console.error(error.code || error.message);
  }
}

main(process.argv.slice(2));
