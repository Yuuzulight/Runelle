'use strict';

const SCHEMA_VERSION = 'runelle.diagnostics/v1';
const SEVERITIES = Object.freeze(['error', 'warning', 'info', 'hint']);
const SEVERITY_ORDER = Object.freeze({ error: 0, warning: 1, info: 2, hint: 3 });
const CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const MAX_FILE_LENGTH = 2048;
const MAX_MESSAGE_LENGTH = 1024;
const MAX_HINT_LENGTH = 512;

function isNonNegInt(n) {
  return Number.isSafeInteger(n) && n >= 0;
}

function isPosInt(n) {
  return Number.isSafeInteger(n) && n >= 1;
}

function validatePosition(pos, label, errors) {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) {
    errors.push(label + ' must be an object');
    return false;
  }
  let ok = true;
  if (!isPosInt(pos.line)) { errors.push(label + '.line must be a positive integer'); ok = false; }
  if (!isPosInt(pos.column)) { errors.push(label + '.column must be a positive integer'); ok = false; }
  if (!isNonNegInt(pos.offset)) { errors.push(label + '.offset must be a non-negative integer'); ok = false; }
  return ok;
}

function validateSpan(span, label, errors) {
  if (!span || typeof span !== 'object' || Array.isArray(span)) {
    errors.push(label + ' must be an object');
    return;
  }
  if (typeof span.file !== 'string' || !span.file.length || span.file.length > MAX_FILE_LENGTH) {
    errors.push(label + '.file must be a non-empty string (<= ' + MAX_FILE_LENGTH + ' chars)');
  }
  const startOk = validatePosition(span.start, label + '.start', errors);
  const endOk = validatePosition(span.end, label + '.end', errors);
  if (startOk && endOk) {
    if (span.end.offset < span.start.offset) {
      errors.push(label + '.end.offset must be >= start.offset');
    }
    if (span.end.line < span.start.line ||
        (span.end.line === span.start.line && span.end.column < span.start.column)) {
      errors.push(label + '.end must not precede start');
    }
  }
}

function validateFixHint(fixHint, errors) {
  if (fixHint === null) return;
  if (!fixHint || typeof fixHint !== 'object' || Array.isArray(fixHint)) {
    errors.push('fix_hint must be null or an object');
    return;
  }
  if (typeof fixHint.summary !== 'string' || !fixHint.summary.length ||
      fixHint.summary.length > MAX_HINT_LENGTH) {
    errors.push('fix_hint.summary must be a non-empty string (<= 512 chars)');
  }
  if (fixHint.replacement !== undefined &&
      (typeof fixHint.replacement !== 'string' || fixHint.replacement.length > MAX_HINT_LENGTH)) {
    errors.push('fix_hint.replacement must be a string (<= 512 chars)');
  }
  if (fixHint.span !== undefined) {
    validateSpan(fixHint.span, 'fix_hint.span', errors);
  }
}

function validateDiagnostic(diag) {
  const errors = [];
  if (!diag || typeof diag !== 'object' || Array.isArray(diag)) {
    return { valid: false, errors: ['diagnostic must be an object'] };
  }
  if (typeof diag.code !== 'string' || !CODE_PATTERN.test(diag.code)) {
    errors.push('code must match ' + CODE_PATTERN.source);
  }
  if (!SEVERITIES.includes(diag.severity)) {
    errors.push('severity must be one of ' + SEVERITIES.join(', '));
  }
  validateSpan(diag.span, 'span', errors);
  if (typeof diag.message !== 'string' || !diag.message.length ||
      diag.message.length > MAX_MESSAGE_LENGTH) {
    errors.push('message must be a non-empty string (<= 1024 chars)');
  }
  if (!Object.hasOwn(diag, 'fix_hint')) {
    errors.push('fix_hint is required (may be null)');
  } else {
    validateFixHint(diag.fix_hint, errors);
  }
  return { valid: errors.length === 0, errors };
}

function validateDiagnosticReport(report) {
  const errors = [];
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return { valid: false, errors: ['report must be an object'] };
  }
  if (report.schema !== SCHEMA_VERSION) {
    errors.push('schema must equal ' + SCHEMA_VERSION);
  }
  if (!Array.isArray(report.diagnostics)) {
    errors.push('diagnostics must be an array');
  } else {
    for (let i = 0; i < report.diagnostics.length; i++) {
      const res = validateDiagnostic(report.diagnostics[i]);
      if (!res.valid) {
        for (const e of res.errors) errors.push('diagnostics[' + i + '].' + e);
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

function createDiagnostic({ code, severity = 'error', span, message, fix_hint = null }) {
  const record = {
    code,
    severity,
    span: {
      file: span?.file,
      start: { ...span?.start },
      end: { ...span?.end },
    },
    message,
    fix_hint: fix_hint === null ? null : {
      summary: fix_hint.summary,
      ...(fix_hint.replacement !== undefined ? { replacement: fix_hint.replacement } : {}),
      ...(fix_hint.span !== undefined ? { span: fix_hint.span } : {}),
    },
  };
  const check = validateDiagnostic(record);
  if (!check.valid) {
    const err = new Error('InvalidDiagnostic: ' + check.errors.join('; '));
    err.errors = check.errors;
    throw err;
  }
  return Object.freeze(record);
}

function clampFileName(file) {
  if (typeof file !== 'string' || !file.length) return '<memory>';
  if (file.length <= MAX_FILE_LENGTH) return file;
  return file.slice(0, MAX_FILE_LENGTH - 3) + '...';
}

function lineSpanFromSource(source, lineNumber, file = '<memory>') {
  const text = typeof source === 'string' ? source : '';
  const safeFile = clampFileName(file);
  const lines = text.split('\n');
  const clampedLine = Math.max(1, Math.min(Number.isSafeInteger(lineNumber) ? lineNumber : 1, Math.max(1, lines.length)));
  let offset = 0;
  for (let i = 0; i < clampedLine - 1; i++) {
    offset += lines[i].length + 1;
  }
  const lineText = lines[clampedLine - 1] ?? '';
  const trimmedStart = lineText.search(/\S/);
  const startCol = trimmedStart >= 0 ? trimmedStart + 1 : 1;
  const startOffset = offset + (trimmedStart >= 0 ? trimmedStart : 0);
  const endCol = Math.max(startCol, lineText.trimEnd().length + 1);
  const endOffset = offset + Math.max(trimmedStart >= 0 ? trimmedStart : 0, lineText.trimEnd().length);
  return {
    file: safeFile,
    start: { line: clampedLine, column: startCol, offset: startOffset },
    end: { line: clampedLine, column: endCol, offset: endOffset },
  };
}

const FAULT_METADATA = Object.freeze({
  Syntax: {
    message: 'Syntax error in Runelle source',
    fix_hint: { summary: 'Check keyword spelling, delimiters, and statement structure at this line' },
  },
  Type: {
    message: 'Type mismatch in expression or declaration',
    fix_hint: { summary: 'Ensure operand, argument, and return types match the declared signature' },
  },
  OWN02: {
    message: 'Use of moved or dropped owned value',
    fix_hint: { summary: 'Avoid referencing bindings after they have been moved or dropped' },
  },
  Unit: {
    message: 'Unsupported or invalid budget unit',
    fix_hint: { summary: 'Use supported units: B, KiB, MiB for bytes; ms, s for elapsed; tok for tokens' },
  },
  Grant: {
    message: 'Invalid or duplicate capability grant',
    fix_hint: { summary: 'Use valid Host.Read/Transform/Notify grants without duplicating operation kinds' },
  },
  Limit: {
    message: 'Static or runtime resource limit exceeded',
    fix_hint: { summary: 'Reduce step count, nesting depth, or raise the declared budget within host caps' },
  },
  Overflow: {
    message: 'Signed 32-bit integer overflow',
    fix_hint: { summary: 'Guard arithmetic operands so results stay within [-2147483648, 2147483647]' },
  },
  Division: {
    message: 'Integer division by zero',
    fix_hint: { summary: 'Check that the divisor is non-zero before calling div(a, b)' },
  },
  Bounds: {
    message: 'Index out of bounds',
    fix_hint: { summary: 'Verify 0 <= index < length before indexing' },
  },
  NonExhaustive: {
    message: 'Non-exhaustive match expression',
    fix_hint: { summary: 'Add match arms for every variant of the enum type' },
  },
  Reserved: {
    message: 'Use of reserved keyword as identifier',
    fix_hint: { summary: 'Rename the identifier so it does not collide with a reserved keyword' },
  },
  Unknown: {
    message: 'Reference to undeclared identifier or function',
    fix_hint: { summary: 'Declare the binding or function before its first use' },
  },
  ConstantCycle: {
    message: 'Cyclic dependency between constant initializers',
    fix_hint: { summary: 'Break the cycle so constant dependencies form a DAG' },
  },
  Duplicate: {
    message: 'Duplicate declaration name in scope',
    fix_hint: { summary: 'Choose a distinct name for the binding, type, or function' },
  },
});

function clampText(value, maxLen) {
  const str = String(value);
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen - 3) + '...';
}

function fromRunelleFault(fault, { file = '<memory>', source = '' } = {}) {
  const detail = fault?.detail ?? {};
  const code = typeof detail.code === 'string' && CODE_PATTERN.test(detail.code)
    ? detail.code
    : (typeof fault?.message === 'string' && CODE_PATTERN.test(fault.message) ? fault.message : 'Engine');
  const meta = FAULT_METADATA[code] ?? {
    message: 'Runelle diagnostic fault: ' + code,
    fix_hint: null,
  };
  let message = meta.message;
  if (detail.droppedAt !== undefined) {
    message += ' (previously moved or dropped at line ' + detail.droppedAt + ')';
  }
  if (detail.module) {
    message += ' [module: ' + clampText(detail.module, 128) + ']';
  }
  if (detail.reference) {
    message += ' [ref: ' + clampText(detail.reference, 128) + ']';
  }
  message = clampText(message, MAX_MESSAGE_LENGTH);
  const span = lineSpanFromSource(source, detail.line ?? 1, detail.module ? detail.module + '.runelle' : file);
  return createDiagnostic({
    code,
    severity: 'error',
    span,
    message,
    fix_hint: meta.fix_hint,
  });
}

function sortDiagnostics(diagnostics) {
  return [...diagnostics].sort((a, b) => {
    if (a.span.file !== b.span.file) return a.span.file < b.span.file ? -1 : 1;
    if (a.span.start.offset !== b.span.start.offset) return a.span.start.offset - b.span.start.offset;
    if (SEVERITY_ORDER[a.severity] !== SEVERITY_ORDER[b.severity]) {
      return SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    }
    if (a.code !== b.code) return a.code < b.code ? -1 : 1;
    return a.message < b.message ? -1 : a.message > b.message ? 1 : 0;
  });
}

function createDiagnosticReport(diagnostics, { pretty = false } = {}) {
  const sorted = sortDiagnostics(diagnostics);
  const report = {
    schema: SCHEMA_VERSION,
    diagnostics: sorted,
  };
  const check = validateDiagnosticReport(report);
  if (!check.valid) {
    throw new Error('InvalidDiagnosticReport: ' + check.errors.join('; '));
  }
  return pretty ? JSON.stringify(report, null, 2) : JSON.stringify(report);
}

module.exports = {
  SCHEMA_VERSION,
  SEVERITIES,
  createDiagnostic,
  validateDiagnostic,
  validateDiagnosticReport,
  lineSpanFromSource,
  fromRunelleFault,
  sortDiagnostics,
  createDiagnosticReport,
};
