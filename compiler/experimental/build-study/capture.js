'use strict';
// Only in an untimed build. Copy the actual CLI inputs for rustc probes.
const fs = require('node:fs');
const path = require('node:path');
const write = fs.writeFileSync;
fs.writeFileSync = (file,...args) => {
  const result = write(file,...args);
  if (['scalar.rs','main.rs'].includes(path.basename(file)))
    write(path.basename(file),...args);
  return result;
};
