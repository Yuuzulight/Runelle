'use strict';
const { createApp } = require('../../runtime/app');

const handlers = {
  reducer: (state,event) => event.payload,
  view(rects,buffer) {
    for (const [i,[x,y,width,height,fill]] of rects.entries())
      buffer.rect(String(i),{x,y,width,height},{fill});
  },
};
function record(batches) {
  const app = createApp({initialState:[],...handlers});
  const frames = [];
  for (const payload of batches) {
    app.dispatch({type:'draw',payload});
    frames.push(app.stepFrame());
  }
  return { trace:JSON.parse(JSON.stringify(app.exportTrace())), frames };
}
const scene = [
  [[0,0,64,48,'#123456'],[3,4,31,18,'#Ff0080'],[10,10,15,20,'#00ff33']],
  [[63,47,1,1,'#fefdfc'],[0,0,1,1,'#010203']],
  [],
];
const capacity = Array.from({length:8}, (_,f) => Array.from({length:32}, (_,i) =>
  [2*i,0,2,48,'#' + (f*65536 + i*256 + f+i).toString(16).padStart(6,'0')]));
module.exports = { handlers, record, scene, capacity };
