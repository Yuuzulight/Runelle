'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { sequence } = require('./sequence');

const source = require.resolve('../sdl-completion/notify.runelle');
function launch({mode, flags}) {
  const args = mode === '--deny' ? [require.resolve('../../cli'), 'run', source] :
    [require.resolve('../sdl-cooperative/run'), ...flags, ...(mode ? [mode] : [])];
  return spawnSync(process.execPath, args, {
    cwd:path.resolve(__dirname, '../..'), env:{PATH:'/usr/bin:/bin'},
    timeout:25000, maxBuffer:4096, killSignal:'SIGINT',
  });
}

try {
  const results = sequence(process.argv.slice(2), fs.readFileSync(source, 'utf8'), launch);
  for (const result of results) console.log(JSON.stringify(result));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
