'use strict';
const { replayTrace } = require('../../runtime/app');

const width = 64, height = 48, maxFrames = 8, maxRects = 32;

// Only trusted in-process app traces and handlers. Replay first, then
// preflight the entire batch. No side effect or partial frame on refusal.
function encodeReplay(trace, handlers) {
  if (!Array.isArray(trace?.frames) || trace.frames.length < 1 ||
      trace.frames.length > maxFrames) throw Error('FrameLimit');
  const { frames } = replayTrace(trace, handlers);
  const bytes = [82, 68, 86, 49, frames.length]; // RDV1
  for (const {commands} of frames) {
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
  }
  return Buffer.from(bytes);
}

module.exports = { encodeReplay, width, height };
