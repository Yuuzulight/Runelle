'use strict';
const { createApp, replayTrace } = require('../../runtime/app');

// Only the fixed test reducer can supply PCM. No audio command is added.
const config = Object.freeze({
  initialState: null,
  reducer: (_, event) => event.payload,
  view() {},
  limits: Object.freeze({maxEvents:1,maxEventsPerFrame:1,maxTraceFrames:8,maxStateBytes:1024}),
});

function fixture(count, writer) {
  const app = createApp(config);
  for (let frame=0; frame<count; frame++) {
    const samples = Array.from({length:128}, (_,i) => {
      if (i === 0) return -32768;
      if (i === 1) return 32767;
      if (i === 2) return 0;
      return ((frame * 128 + i) * 61) - 31000;
    });
    app.dispatch({type:'block',payload:samples});
    const live = app.stepFrame();
    writer?.pcm(live.frameIndex,live.state);
  }
  return JSON.parse(JSON.stringify(app.exportTrace()));
}

function encodeReplay(trace) {
  if (!Array.isArray(trace?.frames) || !trace.frames.length || trace.frames.length > 8)
    throw Error('FrameLimit');
  const {frames} = replayTrace(trace,config);
  const packet = Buffer.alloc(5 + frames.length * 257);
  packet.write('RDA1');
  packet[4] = frames.length;
  let offset = 5;
  for (const {frameIndex,events,state} of frames) {
    if (events.length !== 1 || events[0].seq !== frameIndex || events[0].type !== 'block')
      throw Error('InvalidEvent');
    if (!Array.isArray(state) || state.length !== 128) throw Error('BlockSize');
    packet[offset++] = frameIndex;
    for (const sample of state) {
      if (!Number.isInteger(sample) || sample < -32768 || sample > 32767)
        throw Error('InvalidSample');
      offset = packet.writeInt16LE(sample,offset);
    }
  }
  return packet;
}

module.exports = {fixture,encodeReplay,config};
