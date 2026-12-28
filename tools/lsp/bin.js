#!/usr/bin/env node
'use strict';

const { startStdioServer } = require('./server');

startStdioServer(process.stdin, process.stdout);
