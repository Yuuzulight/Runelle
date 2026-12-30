'use strict';
const { replayTrace } = require('../../runtime/app');

const width = 64, height = 48, maxFrames = 8, maxRects = 32;

// Only trusted in-process app traces and handlers. Replay first, then
// preflight the entire batch. No side effect or partial frame on refusal.
function encodeReplay(trace, handlers) {
  return encode(trace,handlers,false);
}
function encode(trace,handlers,tiles) {
  if (!Array.isArray(trace?.frames) || trace.frames.length < 1 ||
      trace.frames.length > maxFrames) throw Error('FrameLimit');
  const { frames } = replayTrace(trace, handlers);
  const bytes = [82, 68, 86, tiles ? 50 : 49, frames.length]; // RDV2 or RDV1
  for (const {commands,state} of frames) {
    if (commands.length > maxRects) throw Error('RectangleLimit');
    bytes.push(commands.length);
    for (const {op,bounds,fill} of commands) {
      if (op !== 'rect') throw Error('UnsupportedCommand');
      if (!/^#[0-9a-fA-F]{6}$/.test(fill)) throw Error('InvalidColor');
      const {x,y,width:w,height:h} = bounds;
      if (x < 0 || y < 0 || w < 1 || h < 1 || x > width-w || y > height-h)
        throw Error('OutsideViewport');
      bytes.push(x,y,w,h,...Buffer.from(fill.slice(1),'hex'));
    }
    if (tiles) {
      const {x,y,w,h,rgba} = state.tile;
      bytes.push(x,y,w,h,...Buffer.from(rgba,'hex'));
    }
  }
  return Buffer.from(bytes);
}

// Private event state. Host app commands stay unchanged. The state hash
// covers the tile and rectangle inputs, commandsHash covers the base layer.
function validate(state) {
  if (!state || typeof state !== 'object' || Object.keys(state).length !== 2)
    throw Error('InvalidLayer');
  const {rects,tile} = state;
  if (!Array.isArray(rects) || rects.length > 32 ||
      rects.some(r => !Array.isArray(r) || r.length !== 5 || !r.slice(0,4).every(Number.isSafeInteger) ||
        typeof r[4] !== 'string' || r[4].length !== 7)) throw Error('InvalidLayer');
  if (!tile || typeof tile !== 'object' || Object.keys(tile).length !== 5) throw Error('MissingTile');
  const {x,y,w,h,rgba} = tile;
  if (![x,y,w,h].every(Number.isSafeInteger) || w < 1 || h < 1 ||
      w > 16 || h > 16 || x < 0 || y < 0 || x > 64-w || y > 48-h)
    throw Error('TileBounds');
  if (typeof rgba !== 'string' || rgba.length !== w*h*8 || !/^[0-9a-f]+$/.test(rgba))
    throw Error('TileBytes');
  for (let i=6; i<rgba.length; i+=8)
    if (!['00','ff'].includes(rgba.slice(i,i+2))) throw Error('TileAlpha');
}
const tileHandlers = Object.freeze({
  reducer: (_,event) => event.payload,
  view(state,buffer) {
    validate(state);
    for (const [i,[x,y,width,height,fill]] of state.rects.entries())
      buffer.rect(String(i),{x,y,width,height},{fill});
  },
});
function encodeTiles(trace) {
  if (!Array.isArray(trace?.frames) || !trace.frames.length || trace.frames.length > 8)
    throw Error('FrameLimit');
  for (const [i,{events}] of trace.frames.entries()) {
    if (!Array.isArray(events) || events.length !== 1 || events[0]?.type !== 'tile' || events[0].seq !== i)
      throw Error('VideoOrder');
    validate(events[0].payload);
  }
  return encode(trace,tileHandlers,true);
}

module.exports = { encodeReplay, encodeTiles, tileHandlers, width, height };
