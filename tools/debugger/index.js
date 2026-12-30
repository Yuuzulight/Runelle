'use strict';

const { Fault } = require('../../runelle/check');
const { traceScalar } = require('../profiler');
const { locations } = require('./locations');
const { liveSession } = require('./live');

const { snapshot } = require('./data');

const MAX_COMMANDS = 1024;

function playback(source) {
  const { program, visits, report, failure } = traceScalar(source);
  if (report.fault?.code === 'Engine' || visits.length !== report.fuel.used) throw new Fault('Trace');
  let step = -1;
  function current() {
    if (step < visits.length) return { step, visit: visits[step] };
    return failure ? { step, failure, code: report.fault.code } : { step, value: report.value };
  }
  return {
    program, budget: report.fuel.budget, visits,
    advance() { step = Math.min(visits.length, step + 1); return current(); },
    back() { step = Math.max(0, step - 1); return current(); },
  };
}

function inspector(source, live = false) {
  return open(source, live, false);
}

function dataInspector(source) {
  return open(source, true, true);
}

function open(source, live, data) {
  let session = live ? liveSession(source, data) : playback(source);
  const sites = locations(session.program, source);
  let state = session.advance();
  let breakpoint = null;
  let commands = 0;

  // An embedding may keep the command handle after closing. Release the
  // checked program, suspended frames, source sites and any trace history.
  function close() {
    if (!session) return;
    session.close?.();
    sites.clear();
    state = null;
    breakpoint = null;
    session = null;
  }

  function describe(visit) {
    const { frame, start } = sites.get(visit.node);
    return {
      line: start.line, column: start.column, operation: visit.node.kind,
      function: frame.name, depth: visit.depth,
      locals: data ? snapshot(session.program.data, frame, visit.env) : frame.params.map((name, i) => ({
        name, type: frame.types[i],
        value: frame.types[i] === 'Bool' ? Boolean(visit.env[i]) : visit.env[i],
      })),
    };
  }
  function inspect() {
    const { step, visit, failure, code, value } = state;
    const fuel = session.budget - step;
    if (visit) return { status: 'paused', step, fuel, ...describe(visit) };
    if (failure) return { status: 'fault', step, fuel, code, ...describe(failure) };
    return { status: 'done', step, fuel, value };
  }

  function command(text) {
    if (!session) return { status: 'closed' };
    if (++commands > MAX_COMMANDS || text === 'quit') {
      close();
      return commands > MAX_COMMANDS ? { status: 'closed', error: 'CommandLimit' } : { status: 'closed' };
    }
    if (text === 'inspect') return inspect();
    if (text === 'back' && session.back) state = session.back();
    else if (text === 'step') state = session.advance();
    else if (text === 'continue') {
      while (state.visit) {
        state = session.advance();
        if (state.visit?.node === breakpoint) break;
      }
    } else if (text === 'clear') {
      breakpoint = null;
      return { status: 'breakpoint', enabled: false };
    } else {
      const match = /^break ([1-9]\d{0,3})(?::([1-9]\d{0,3}))?$/.exec(text);
      if (!match) return { status: 'error', error: 'Command' };
      const line = Number(match[1]);
      const column = Number(match[2]);
      const matches = node => {
        const site = sites.get(node).start;
        return site.line === line && (!match[2] || site.column === column);
      };
      // Live breakpoints must not look ahead to determine reachability.
      const hit = live ? [...sites.keys()].find(matches) : session.visits.find(v => matches(v.node))?.node;
      if (!hit) return { status: 'error', error: live ? 'NoSite' : 'NoVisit' };
      breakpoint = hit;
      return { status: 'breakpoint', enabled: true, line, column: sites.get(hit).start.column };
    }
    return inspect();
  }
  return { initial: inspect(), command, close };
}

module.exports = { inspector, dataInspector };
