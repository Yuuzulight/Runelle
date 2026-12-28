'use strict';

const { Fault } = require('./check');
const { tokenizePure: tokenize } = require('./strings');
const MAX_MODULES = 16;
const MAX_SOURCE = 32768;

// The host supplies text only. Module identifiers never become paths.
function link(source, sources, parseUnit) {
  const entry = tokenize(source);
  if (!Array.isArray(sources) || sources.length > MAX_MODULES) throw new Fault('ModuleLimit');
  const units = new Map();
  let total = source.length;
  for (let i = 0; i < sources.length; i++) {
    const text = sources[i];
    const unit = tokenize(text);
    total += text.length;
    if (total > MAX_SOURCE) throw new Fault('ModuleLimit');
    const [keyword,name] = unit.tokens;
    if (!['module','domain'].includes(keyword?.word) || !/^[A-Za-z_]\w*$/.test(name?.word ?? ''))
      throw new Fault('ModuleHeader',name?.line ?? 1);
    // A classic importer can legally spell names reserved in a domain.
    // Check the defining header before indexing it, even if it is unused.
    if (keyword.word === 'domain' && ['generate','authority','requires'].includes(name.word)) {
      const error = new Fault('Reserved',name.line);
      error.detail.module = name.word;
      throw error;
    }
    if (units.has(name.word)) throw new Fault('DuplicateModule',name.line);
    units.set(name.word,unit);
  }

  const active = new Set();
  const compiled = new Map();
  function resolve(name,key,line) {
    const unit = units.get(name);
    function fail(code) {
      const error = new Fault(code,line);
      error.detail.reference = name + '.' + key;
      throw error;
    }
    if (!unit) fail('MissingModule');
    if (active.has(name)) fail('ModuleCycle');
    if (!compiled.has(name)) {
      active.add(name);
      try {
        compiled.set(name,parseUnit(unit,name,resolve));
      } catch (error) {
        if (error instanceof Fault) error.detail.module ??= name;
        throw error;
      } finally {
        active.delete(name);
      }
    }
    const target = compiled.get(name);
    if (!target.functions.has(key)) fail('MissingExport');
    if (!target.exposed.has(key)) fail('PrivateExport');
    return target.exposed.get(key);
  }
  const program = parseUnit(entry,null,resolve);
  if (compiled.size !== units.size) throw new Fault('UnusedModule');
  return program;
}

module.exports = { link, MAX_MODULES };
