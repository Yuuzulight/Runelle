'use strict';

const { Fault } = require('../../runelle/check');
const { traceScalar } = require('../profiler');
const { locations } = require('./locations');

const MAX_COMMANDS = 1024;

function inspector(source) {
  const { program, visits, report, failure } = traceScalar(source);
  if (report.fault?.code === 'Engine' || visits.length !== report.fuel.used) throw new Fault('Trace');
  const sites = locations(program, source);
  let cursor = 0;
  let breakpoint = null;
  let commands = 0;
  let closed = false;

  function describe(visit) {
    const { frame, start } = sites.get(visit.node);
    return {
      line: start.line, column: start.column, operation: visit.node.kind,
      function: frame.name, depth: visit.depth,
      locals: frame.params.map((name, i) => ({
        name, type: frame.types[i],
        value: frame.types[i] === 'Bool' ? Boolean(visit.env[i]) : visit.env[i],
      })),
    };
  }
  function inspect() {
    const fuel = report.fuel.budget - cursor;
    if (cursor < visits.length) {
      return { status: 'paused', step: cursor, fuel, ...describe(visits[cursor]) };
    }
    if (failure) return { status: 'fault', step: cursor, fuel, code: report.fault.code, ...describe(failure) };
    return { status: 'done', step: cursor, fuel, value: report.value };
  }

  function command(text) {
    if (closed) return { status: 'closed' };
    if (++commands > MAX_COMMANDS) {
      closed = true;
      return { status: 'closed', error: 'CommandLimit' };
    }
    if (text === 'quit') {
      closed = true;
      return { status: 'closed' };
    }
    if (text === 'inspect') return inspect();
    if (text === 'back') cursor = Math.max(0, cursor - 1);
    else if (text === 'step') cursor = Math.min(visits.length, cursor + 1);
    else if (text === 'continue') {
      if (cursor < visits.length) cursor++;
      while (cursor < visits.length && visits[cursor].node !== breakpoint) cursor++;
    } else if (text === 'clear') {
      breakpoint = null;
      return { status: 'breakpoint', enabled: false };
    } else {
      const match = /^break ([1-9]\d{0,3})(?::([1-9]\d{0,3}))?$/.exec(text);
      if (!match) return { status: 'error', error: 'Command' };
      const line = Number(match[1]);
      const column = Number(match[2]);
      const hit = visits.find(({ node }) => {
        const site = sites.get(node).start;
        return site.line === line && (!match[2] || site.column === column);
      });
      if (!hit) return { status: 'error', error: 'NoVisit' };
      breakpoint = hit.node;
      return { status: 'breakpoint', enabled: true, line, column: sites.get(breakpoint).start.column };
    }
    return inspect();
  }
  return { initial: inspect(), command };
}

module.exports = { inspector };
