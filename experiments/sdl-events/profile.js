'use strict';
const { createApp, replayTrace } = require('../../runtime/app');
const { isDeepStrictEqual } = require('node:util');

const names = ['left','right','close'];
const config = {
  initialState:{x:2,closed:false},
  limits:{maxEvents:8,maxEventsPerFrame:1,maxTraceFrames:8,maxCommands:1,maxFrameFuel:4},
  overflow:'reject',
  reducer({x,closed},event) {
    if (closed) throw Error('AfterClose');
    if (event.type === 'close') return {x,closed:true};
    if (!['left','right'].includes(event.type)) throw Error('UnknownAction');
    const next = x + (event.type === 'left' ? -1 : 1);
    return {x:Math.max(0,Math.min(4,next)),closed:false};
  },
  view({x,closed},buffer) {
    if (!closed) buffer.rect('cursor',{x,y:0,width:1,height:1},{fill:'#ffffff'});
  },
};

const baseline = createApp(config).exportTrace();

function validate(events) {
  if (!events.length || events.length>8) throw Error('EventLimit');
  let closed = false;
  for (const [index,event] of events.entries()) {
    if (closed) throw Error('AfterClose');
    if (event?.seq !== index) throw Error('EventOrder');
    if (!names.includes(event.type) || event.payload !== null) throw Error('UnknownAction');
    closed = event.type === 'close';
  }
  if (!closed) throw Error('MissingClose');
}

function decode(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length%2 || bytes.length>16) throw Error('EventPacket');
  const events = Array.from({length:bytes.length/2}, (_,i) => ({
    seq:bytes[2*i],type:names[bytes[2*i+1]-1],payload:null,
  }));
  validate(events);
  return events;
}

function verify(trace,expected) {
  if (!Array.isArray(trace?.frames) || trace.frames.length>8) throw Error('EventLimit');
  const events = trace.frames.map(frame => {
    if (!Array.isArray(frame?.events) || frame.events.length!==1) throw Error('EventBatch');
    return frame.events[0];
  });
  validate(events);
  // The runtime hashes state and commands but does not bind event sequence
  // numbers, the original queue policy or the initial state to these hashes.
  if (trace.overflow !== baseline.overflow || !isDeepStrictEqual(trace.limits,baseline.limits) ||
      !isDeepStrictEqual(trace.initialState,baseline.initialState)) throw Error('ProfileMismatch');
  if (!isDeepStrictEqual(events,expected)) throw Error('InputMismatch');
  return replayTrace(trace,config);
}

function record(bytes) {
  const events = decode(bytes);
  const app = createApp(config);
  for (const event of events) app.dispatch(event);
  const live = app.runUntilIdle({maxFrames:8});
  const trace = JSON.parse(JSON.stringify(app.exportTrace()));
  const replay = verify(trace,events);
  if (!isDeepStrictEqual(live,replay.frames)) throw Error('ReplayMismatch');
  return {trace,frames:live};
}
module.exports = { decode, record, verify };
