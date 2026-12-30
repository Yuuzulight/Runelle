'use strict';
const { types } = require('node:util');
const video = require('../sdl-dummy/profile');
const { handlers } = require('../sdl-dummy/fixtures');
const audio = require('../sdl-audio/profile');
const { openDummyAudio } = require('../sdl-audio/commands');

// Trusted host only. No SDL, file or process access in this module.
function openOutput(grant, adapter) {
  if (!grant || types.isProxy(grant)) throw Error('OutputDenied');
  const allowed = key => Object.getOwnPropertyDescriptor(grant,key)?.value === true;
  const draw = allowed('allowDummyVideo');
  const play = allowed('allowDummyAudio');
  if (!draw && !play) throw Error('OutputDenied');
  if (typeof adapter?.close !== 'function' ||
      (draw && typeof adapter.video !== 'function') ||
      (play && typeof adapter.audio !== 'function')) throw Error('MissingAdapter');

  let phase = 'recording', fault, pixels;
  const normalize = e => e instanceof Error ? e : Error('AdapterFailure');
  function recording() {
    if (fault) throw fault;
    if (phase !== 'recording') throw Error('OutputClosed');
  }
  function finish() {
    phase = 'closed';
    pcm?.close();
    pixels?.fill(0);
    pixels = undefined;
    try { adapter.close(); }
    catch (e) { fault ??= normalize(e); }
    adapter = null;
    if (fault) throw fault;
  }
  function sendVideo() {
    if (draw && adapter.video(pixels) !== true) throw Error('VideoRefused');
  }
  // openDummyAudio calls this only after comparing live commands to replay.
  // Preflight the native helper's narrower sample allowlist before video too.
  const pcm = play ? openDummyAudio({allowDummyAudio:true}, packet => {
    const expected = audio.encodeReplay(audio.fixture(packet[4]));
    const matches = packet.equals(expected);
    expected.fill(0);
    if (!matches) throw Error('UnsupportedPCM');
    sendVideo();
    if (adapter.audio(packet) !== true) throw Error('AudioRefused');
    return true;
  }) : null;

  const writer = play ? Object.freeze({
    pcm(index,samples) {
      recording();
      try { pcm.writer.pcm(index,samples); }
      catch (e) { fault = normalize(e); finish(); }
    },
  }) : undefined;

  function submit(videoTrace, audioTrace) {
    recording();
    phase = 'submitting';
    try {
      if (draw !== (videoTrace !== undefined)) throw Error('VideoGrantMismatch');
      if (play !== (audioTrace !== undefined)) throw Error('AudioGrantMismatch');
      if (draw && videoTrace?.frames?.[0]?.events?.[0]?.type === 'tile') {
        pixels = video.encodeTiles(videoTrace);
      } else if (draw) {
        pixels = video.encodeReplay(videoTrace,handlers);
        for (const [i,frame] of videoTrace.frames.entries()) {
          const [event] = frame.events;
          if (frame.events.length !== 1 || event.type !== 'draw' || event.seq !== i)
            throw Error('VideoOrder');
        }
      }
      if (draw && play && pixels[4] !== audioTrace?.frames?.length) throw Error('FrameMismatch');
      if (play) pcm.submit(audioTrace);
      else sendVideo();
    } catch (e) { fault = normalize(e); }
    finally { finish(); }
  }
  function close() {
    if (phase === 'recording') finish();
  }
  return Object.freeze({ writer, submit, close });
}
module.exports = { openOutput };
