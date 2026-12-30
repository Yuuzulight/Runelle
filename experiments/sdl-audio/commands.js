'use strict';
const { types } = require('node:util');
const { encodeReplay } = require('./profile');

// Internal, trusted host only. The producer gets only the write handle.
// The host retains the one-shot transport and the authority to submit.
function openDummyAudio(grant, consume) {
  if (!grant || types.isProxy(grant) || Object.getOwnPropertyDescriptor(grant,'allowDummyAudio')?.value !== true)
    throw Error('AudioDenied');
  if (typeof consume !== 'function') throw Error('MissingAdapter');
  let phase = 'recording';
  let firstFault;
  const commands = [];

  function release(state) {
    phase = state;
    commands.length = 0;
    consume = null;
  }
  function check(expected) {
    if (firstFault) throw firstFault;
    if (phase !== expected) throw Error('AudioClosed');
  }
  function fail(error) {
    firstFault = error;
    release('failed');
    throw error;
  }
  function pcm(frameIndex, samples) {
    check('recording');
    if (commands.length === 8) fail(Error('CommandLimit'));
    if (frameIndex !== commands.length) fail(Error('FrameOrder'));
    if (types.isProxy(samples) || !Array.isArray(samples) || samples.length !== 128)
      fail(Error('BlockSize'));
    const copy = [];
    for (let i=0; i<128; i++) {
      // Reject holes and accessors without calling user code.
      const value = Object.getOwnPropertyDescriptor(samples,i)?.value;
      if (!Number.isInteger(value) || value < -32768 || value > 32767)
        fail(Error('InvalidSample'));
      copy.push(value === 0 ? 0 : value);
    }
    commands.push(Object.freeze({op:'pcm',frameIndex,samples:Object.freeze(copy)}));
  }

  function submit(trace) {
    check('recording');
    if (!commands.length) fail(Error('EmptyAudio'));
    phase = 'verifying';
    const packet = Buffer.alloc(5 + commands.length*257);
    try {
      packet.write('RDA1');
      packet[4] = commands.length;
      let offset = 5;
      for (const command of commands) {
        packet[offset++] = command.frameIndex;
        for (const sample of command.samples) offset = packet.writeInt16LE(sample,offset);
      }
      // The independent path replays the existing app trace, including
      // state hashes, event order and command counts, before any submission.
      const replayed = encodeReplay(trace);
      const matched = packet.equals(replayed);
      replayed.fill(0);
      if (!matched) throw Error('AudioReplayMismatch');
      const sink = consume;
      release('closed');
      // Synchronous borrowing only. No retry even if the sink throws.
      const accepted = sink(packet);
      if (accepted !== true) throw Error('AdapterRefused');
    } catch (error) {
      fail(error instanceof Error ? error : Error('AdapterFailure'));
    } finally {
      packet.fill(0);
    }
  }
  function close() {
    if (phase === 'recording') release('closed');
  }
  return Object.freeze({writer:Object.freeze({pcm}),submit,close});
}

module.exports = {openDummyAudio};
