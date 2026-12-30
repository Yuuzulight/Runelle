'use strict';
const { isDeepStrictEqual: same } = require('node:util');
const { createApp, replayTrace } = require('../../runtime/app');

const config = {
  initialState: null, overflow: 'reject',
  limits: {maxEvents:8, maxEventsPerFrame:1, maxTraceFrames:8, maxCommands:3},
  reducer(_, event) {
    return event.type === 'close' ? null : { ...event.payload, index:event.seq };
  },
  view(state, buffer) {
    if (!state) return;
    const {width, height, index:i} = state;
    const half = Math.floor(width / 2);
    function rect(name, x, y, w, h, rgb) {
      buffer.rect(name, {x, y, width:w, height:h}, {fill:'#' + Buffer.from(rgb).toString('hex')});
    }
    rect('base', 0, 0, width, height, [10+i, 20, 30]);
    rect('right', half, 0, width-half, height, [40, 50+i, 60]);
    rect('bottom', 0, height-1, width, 1, [70, 80, 90+i]);
  },
};

function decode(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 5 || bytes.length > 37 ||
      bytes.toString('latin1',0,4) !== 'RDR1' || bytes[4] < 2 ||
      bytes.length !== 5 + 4 * bytes[4]) throw Error('Packet');
  const events = [];
  let remaining = 24576;
  for (let i = 0; i < bytes[4]; i++) {
    const [seq, op, width, height] = bytes.subarray(5 + 4*i, 9 + 4*i);
    if (seq !== i) throw Error('EventOrder');
    if (i === bytes[4]-1) {
      if (op !== 2 || width || height) throw Error('MissingClose');
      events.push({seq, type:'close', payload:null});
      break;
    }
    if (op !== 1) throw Error('UnexpectedEvent');
    if (!width || !height || width > 128 || height > 128 || width*height > 8192)
      throw Error('Dimensions');
    remaining -= width * height;
    if (remaining < 0) throw Error('PixelLimit');
    events.push({seq, type:'resize', payload:{width, height}});
  }
  return events;
}

// Trusted synthetic traces only. Bind sequence, inputs and profile in
// addition to the runtime's state and command hashes.
function verify(bytes, trace) {
  const events = decode(bytes);
  const policy = createApp(config).exportTrace();
  if (!same(policy.limits, trace.limits) || trace.initialState !== null ||
      trace.overflow !== policy.overflow || !Array.isArray(trace.frames) ||
      trace.frames.length !== events.length ||
      !trace.frames.every((frame,i) => same(frame.events,[events[i]]))) throw Error('InputMismatch');
  return replayTrace(trace, config).frames;
}

function record(bytes) {
  const app = createApp(config);
  for (const event of decode(bytes)) app.dispatch(event);
  const frames = app.runUntilIdle({maxFrames:8});
  const trace = JSON.parse(JSON.stringify(app.exportTrace()));
  if (!same(verify(bytes, trace), frames)) throw Error('ReplayMismatch');
  return trace;
}

// Rasterize the replayed rectangles in command order, independently of SDL.
function reference(bytes, trace) {
  const frames = verify(bytes, trace);
  const image = [];
  for (const {state, commands} of frames) {
    if (!state) continue;
    const rgba = Buffer.alloc(state.width * state.height * 4);
    for (const {bounds, fill} of commands) {
      const pixel = Buffer.from(fill.slice(1) + 'ff', 'hex');
      const {x, y, width, height} = bounds;
      for (let row = y; row < y + height; row++) {
        const start = 4 * (row * state.width + x);
        rgba.fill(pixel, start, start + 4 * width);
      }
    }
    image.push(rgba);
  }
  return Buffer.concat(image);
}
module.exports = { decode, record, reference };
