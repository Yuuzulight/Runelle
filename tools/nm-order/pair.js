'use strict';

const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const hash = bytes => require('node:crypto').createHash('sha256').update(bytes).digest('hex');
const exec = cp.execFileSync;

// No tool call or version query ahead of the two measurements.
function measure(options) {
  const start = process.hrtime.bigint();
  try {
    const stdout = exec('nm', ['-S','main'], options);
    return { us:Number((process.hrtime.bigint()-start)/1000n), stdout };
  } catch (error) {
    return { us:Number((process.hrtime.bigint()-start)/1000n), stdout:error.stdout, error };
  }
}

// Independent of nm. Check one global function, section identity, bounds,
// size and every instruction byte, including when nm had no output.
function witness(options, code) {
  const dump = exec('readelf',['-W','-S','-s','main'],options).toString();
  const rows = dump.split('\n').filter(line => line.endsWith(' execute'));
  assert.equal(rows.length,1);
  const symbol = /^\s*\d+:\s+([0-9a-f]+)\s+(\d+)\s+FUNC\s+GLOBAL\s+DEFAULT\s+(\d+) execute$/.exec(rows[0]);
  const text = /^\s*\[\s*(\d+)\] \.text\s+PROGBITS\s+(\w+)\s+(\w+)\s+(\w+)\s+00\s+AX\s/m.exec(dump);
  assert(symbol && text && text[1] === symbol[3] && Number(symbol[2]) === code.length);
  const address = parseInt(symbol[1],16);
  const delta = address - parseInt(text[2],16);
  assert(delta >= 0 && delta + code.length <= parseInt(text[4],16));
  const offset = parseInt(text[3],16) + delta;
  const image = fs.readFileSync(path.join(options.cwd,'main'));
  assert(image.subarray(offset,offset+code.length).equals(code));
  return address;
}

function report(label, result, options, code) {
  const { error, stdout, us } = result;
  let verified = false, matched = false;
  try {
    const address = witness(options,code);
    verified = true;
    if (!error) {
      const rows = stdout.toString().split('\n').filter(line => line.endsWith(' execute'));
      const sym = rows.length === 1 && /^([0-9a-f]+) ([0-9a-f]+) T execute$/.exec(rows[0]);
      matched = Boolean(sym && parseInt(sym[1],16) === address && parseInt(sym[2],16) === code.length);
    }
  } catch { /* Report a failed witness and fail the test below. */ }
  const signal = error?.signal;
  fs.writeSync(1,'\nNM_PAIR '+JSON.stringify({ label, us, deadlineMs:options.timeout,
    status:error ? (Number.isInteger(error.status) ? error.status : null) : 0,
    error:error ? (error.code === 'ETIMEDOUT' ? 'ETIMEDOUT' : 'other') : null,
    signal:signal ? (['SIGTERM','SIGKILL'].includes(signal) ? signal : 'other') : null,
    stdoutBytes:stdout?.length ?? null, stderrBytes:error?.stderr?.length ?? null,
    executeSize:code.length, readelfVerified:verified, nmMatches:error ? null : matched })+'\n');
  return matched;
}

const testFile = path.resolve(__dirname,'../../compiler/experimental/form-native.test.js');
if (process.argv[1] === testFile) {
  let pending = true;
  cp.execFileSync = function(file,args,options) {
    if (!pending || file !== 'nm') return exec.apply(this, arguments);
    assert.deepEqual(args,['-S','main']);
    assert.equal(options.timeout,5000);
    assert.deepEqual(options.env,{PATH:'/usr/bin:/bin',LC_ALL:'C'});
    pending = false;
    const form = fs.readFileSync(path.join(options.cwd,'main.o'));
    assert.equal(hash(form),'88594bfb32dea4a6988113227d341b93499422afde825d4b6b2437632ed430ae');
    const scalar = require('../../compiler/experimental/linux-x64').compile('program return 0','linux-x64').object;
    assert.equal(hash(scalar),'094ced3bf760021fb69f64fbcbd3ca562ef82cbadf8d64d779a38409e7539d3d');
    const cwd = fs.mkdtempSync(path.join(options.cwd,'control-'));
    const control = {...options,cwd};
    fs.writeFileSync(path.join(cwd,'main'),scalar,{flag:'wx',mode:0o400});
    const first = measure(control);
    const second = measure(options);
    const a = report('scalar-object',first,control,scalar.subarray(480));
    const b = report('linked-forms1',second,options,form.subarray(480));
    if (first.error || second.error) throw first.error || second.error;
    assert(a && b);
    return second.stdout;
  };
}
