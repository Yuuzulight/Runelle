'use strict';
const { createApp } = require('../../runtime/app');
const { tileHandlers } = require('./profile');

function recordTiles(layers) {
  const app = createApp({initialState:null,...tileHandlers,
    limits:{maxEvents:1,maxEventsPerFrame:1,maxTraceFrames:8,maxCommands:32,maxStateBytes:4096}});
  const frames = [];
  for (const payload of layers) {
    app.dispatch({type:'tile',payload});
    frames.push(app.stepFrame());
  }
  return {frames,trace:JSON.parse(JSON.stringify(app.exportTrace()))};
}
function layers(batches,full=false) {
  return batches.map((rects,i) => {
    const w = full ? 16 : [7,1,13][i], h = full ? 16 : [5,1,9][i];
    const x = i%2 ? 64-w : i*3, y = i%2 ? 48-h : i*4;
    const data = Buffer.alloc(w*h*4);
    for (let j=0; j<w*h; j++) {
      const col = j%w, row = Math.floor(j/w);
      data.set([(17*col+3*i)&255,(31*row+i)&255,255-i*7,(col+row+i)%3 ? 255 : 0],4*j);
    }
    return {rects,tile:{x,y,w,h,rgba:data.toString('hex')}};
  });
}
module.exports = { recordTiles, layers };
