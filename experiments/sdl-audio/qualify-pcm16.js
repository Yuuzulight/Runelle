'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { encodePcm16Wav, decodePcm16Wav } = require('../../runtime/wav');
const { fixture, encodeReplay } = require('./profile');

function signal(rate, channels, frames) {
  const samples = [];
  let ramp = rate;
  for (let i = 0; i < frames; i++) {
    const left = i === 0 ? -32768 : i === 1 ? 32767 : i === 2 ? 0 :
      (ramp < 32768 ? ramp : ramp - 65536);
    samples.push(left);
    if (channels === 2) samples.push(-1 - left);
    ramp = (ramp + 997) & 65535;
  }
  return samples;
}

function packet(rate, channels, frames) {
  const profile = rate + (channels === 1 ? '-mono' : '-stereo');
  const samples = signal(rate, channels, frames);
  const wav = encodePcm16Wav(profile, samples);
  const decoded = decodePcm16Wav(wav);
  assert.deepEqual(decoded, { profile, sampleRate: rate, channels, frames, samples });
  const replay = encodePcm16Wav(decoded.profile, decoded.samples);
  assert.deepEqual(replay, wav);
  return replay;
}

function qualify() {
  if (process.argv.length !== 3 || process.argv[2] !== '--allow-dummy-audio') {
    throw Error('Requires --allow-dummy-audio');
  }
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires Linux x64');
  const cwd = fs.mkdtempSync('/tmp/runelle-pcm16-');
  function build(name, flags = []) {
    const exe = path.join(cwd, name);
    const r = spawnSync('/usr/bin/cc', ['-std=c11', '-Wall', '-Wextra', '-Werror', ...flags,
      path.join(__dirname, 'dummy.c'), '-l:libSDL2-2.0.so.0', '-o', exe],
      {cwd, env: {PATH:'/usr/bin:/bin', TMPDIR:cwd}, timeout:15000, maxBuffer:16384});
    assert.equal(r.status, 0, r.error?.message || r.stderr?.toString());
    return exe;
  }
  function run(exe, input, status, args = ['--dummy-pcm16-only']) {
    const r = spawnSync(exe, args, {cwd, input, env:{SDL_AUDIODRIVER:'dummy'},
      timeout:5000, killSignal:'SIGKILL', maxBuffer:1024, encoding:'utf8'});
    assert.equal(r.status, status, r.error?.message || r.stderr);
    assert.equal(r.stderr, '');
    if (status) assert.equal(r.stdout, '');
    return r.stdout;
  }
  try {
    const exe = build('dummy');
    const full = packet(48000, 2, 8192);
    run(exe, full, 2, []);
    run(exe, full, 2, ['--dummy-pcm16-only', 'extra']);
    run(exe, full, 3, ['--dummy-output-only']);
    run(exe, encodeReplay(fixture(1)), 3);
    for (const index of [0, 4, 8, 12, 16, 20, 22, 24, 28, 32, 34, 36, 40, 44, 46, full.length-1]) {
      const bad = Buffer.from(full);
      bad[index] ^= 1;
      run(exe, bad, 3);
    }
    const partial = Buffer.from(full.subarray(0, -2));
    partial.writeUInt32LE(partial.length-8, 4);
    partial.writeUInt32LE(partial.length-44, 40);
    const unsupported = Buffer.from(full);
    unsupported.writeUInt32LE(96000, 24);
    unsupported.writeUInt32LE(384000, 28);
    for (const bad of [partial, unsupported, full.subarray(0, 43), Buffer.concat([full, Buffer.of(0)]),
      encodePcm16Wav('8000-mono', [0]), encodePcm16Wav('44100-mono', [0]),
      encodePcm16Wav('48000-stereo', Array(960).fill(0))]) run(exe, bad, 3);

    // Exit codes 8 and 9 survive only when the shared cleanup checks pass.
    run(build('mismatch', ['-DTEST_FORMAT_MISMATCH']), full, 8);
    run(build('abort', ['-DTEST_ABORT_QUEUED']), full, 9);

    let bytes = 0;
    for (const rate of [44100, 48000]) for (const channels of [1, 2]) {
      for (const frames of [rate / 100, 8192]) {
        const wav = packet(rate, channels, frames);
        const report = run(exe, wav, 0);
        const queued = frames * channels * 2;
        assert.equal(report, 'dummy hz=' + rate + ' channels=' + channels + ' frames=' +
          frames + ' queued=' + queued + ' remaining=0 closed\n');
        process.stdout.write(report);
        bytes += queued;
      }
    }

    // Rebuild all eight legacy packets from the offline WAV round trip,
    // preserving the RDA1 sequence numbers and bytes on the original path.
    for (let n = 1; n <= 8; n++) {
      const trace = fixture(n);
      const samples = trace.frames.flatMap(frame => frame.events[0].payload);
      const decoded = decodePcm16Wav(encodePcm16Wav('8000-mono', samples));
      const replay = Buffer.alloc(5 + n * 257);
      replay.write('RDA1');
      replay[4] = n;
      for (let i = 0; i < n; i++) {
        replay[5 + i * 257] = i;
        for (let j = 0; j < 128; j++) {
          replay.writeInt16LE(decoded.samples[i * 128 + j], 6 + i * 257 + j * 2);
        }
      }
      assert.deepEqual(replay, encodeReplay(trace));
      assert.equal(run(exe, replay, 0, ['--dummy-output-only']),
        'queued=' + n * 256 + ' remaining=0 closed\n');
    }
    console.log('PCM16 dummy passed: ' + bytes + ' new bytes, 36 legacy blocks, 27 refusals, 2 cleanup probes');
  } finally {
    fs.rmSync(cwd, {recursive:true, force:true});
  }
}
if (require.main === module) qualify();
