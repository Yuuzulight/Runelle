'use strict';

const { Fault } = require('../../runelle/check');
const { traceScalar } = require('../profiler');
const { locations } = require('./locations');
const { liveSession } = require('./live');

const { snapshot, parsePath, pathSnapshot } = require('./data');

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

function moduleInspector(source, sources) {
  const count = Array.isArray(sources) ? sources.length : 0;
  if (!Number.isInteger(count) || count < 1 || count > require('../../runelle/modules').MAX_MODULES)
    throw new Fault('ModuleLimit');
  // Checking and location replay must see the same immutable source strings.
  return open(source, true, false, Array.from({ length: count }, (_, i) => sources[i]));
}

function open(source, live, data, sources) {
  const linked = !!sources;
  let session = live ? liveSession(source, data, sources) : playback(source);
  const sites = locations(session.program, source, sources);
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

  function location(visit) {
    const { frame, start, owner } = sites.get(visit.node);
    return {
      ...(linked && { module: owner }),
      line: start.line, column: start.column, operation: visit.node.kind,
      function: frame.name, depth: visit.depth,
    };
  }
  function describe(visit) {
    const { frame } = sites.get(visit.node);
    return {
      ...location(visit),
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

  // Return detached locations for the stack and preview only one frame
  // per request. Reading a caller never moves the execution cursor.
  function readStack(depth, path, selectors) {
    let current = state.visit ?? state.failure;
    if (!current || (depth !== undefined && depth > current.depth)) {
      return { status: 'error', error: 'NoFrame' };
    }
    const position = { step: state.step, fuel: session.budget - state.step };
    if (depth === undefined) {
      const frames = [];
      for (; current; current = current.caller) frames.push(Object.freeze(location(current)));
      return Object.freeze({ status: 'stack', ...position, frames: Object.freeze(frames) });
    }
    while (current.depth > depth) current = current.caller;
    const { frame } = sites.get(current.node);
    if (selectors) {
      const item = pathSnapshot(session.program.data, frame, current.env, selectors);
      if (!item) return { status: 'error', error: 'NoValue' };
      return Object.freeze({ status: 'value', ...position, ...location(current), path, ...item });
    }
    return Object.freeze({ status: 'frame', ...position, ...location(current),
      locals: snapshot(session.program.data, frame, current.env) });
  }

  function command(text) {
    if (!session) return { status: 'closed' };
    if (++commands > MAX_COMMANDS || text === 'quit') {
      close();
      return commands > MAX_COMMANDS ? { status: 'closed', error: 'CommandLimit' } : { status: 'closed' };
    }
    if (text === 'inspect') return inspect();
    if (live && text === 'stack') return readStack();
    if (live && typeof text === 'string' && text.startsWith('frame ')) {
      const match = text.length <= 64 && /^frame (0|[1-9]\d?)(?: (.+))?$/.exec(text);
      if (!match) return { status: 'error', error: 'Command' };
      const depth = Number(match[1]);
      if (!match[2]) return readStack(depth);
      const selectors = data && parsePath(match[2]);
      if (!selectors) return { status: 'error', error: 'Command' };
      return readStack(depth, match[2], selectors);
    }
    if (text === 'back' && session.back) state = session.back();
    else if (text === 'step') state = session.advance();
    else if (text === 'continue' || (live && (text === 'step over' || text === 'step out'))) {
      const start = state.visit;
      if (text === 'step out' && start?.depth === 0) return { status: 'error', error: 'NoFrame' };
      while (state.visit) {
        state = session.advance();
        const next = state.visit;
        if (!next || next.node === breakpoint) break;
        if (text === 'step over' && next.level <= start.level) break;
        if (text === 'step out' && next.depth < start.depth) break;
      }
    } else if (text === 'clear') {
      breakpoint = null;
      return { status: 'breakpoint', enabled: false };
    } else {
      let owner = null;
      if (linked) {
        if (typeof text !== 'string' || text.length > 64) return { status: 'error', error: 'Command' };
        const prefix = /^break ([A-Za-z_]\w*):/.exec(text);
        if (prefix) {
          owner = prefix[1];
          text = 'break ' + text.slice(prefix[0].length);
        }
      }
      const match = /^break ([1-9]\d{0,3})(?::([1-9]\d{0,3}))?$/.exec(text);
      if (!match) return { status: 'error', error: 'Command' };
      const line = Number(match[1]);
      const column = Number(match[2]);
      const matches = node => {
        if (linked && sites.get(node).owner !== owner) return false;
        const site = sites.get(node).start;
        return site.line === line && (!match[2] || site.column === column);
      };
      // Live breakpoints must not look ahead to determine reachability.
      const hit = live ? [...sites.keys()].find(matches) : session.visits.find(v => matches(v.node))?.node;
      if (!hit) return { status: 'error', error: live ? 'NoSite' : 'NoVisit' };
      breakpoint = hit;
      return { status: 'breakpoint', enabled: true, ...(linked && { module: owner }), line, column: sites.get(hit).start.column };
    }
    return inspect();
  }
  return { initial: inspect(), command, close };
}

module.exports = { inspector, dataInspector, moduleInspector };
