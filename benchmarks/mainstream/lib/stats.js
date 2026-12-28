'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MIB = 1048576;

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function summarizeSeries(values) {
  const clean = values.filter(v => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (clean.length === 0) {
    return { count: 0, median: null, p25: null, p75: null, iqr: null, p95: null, min: null, max: null };
  }
  const p25 = percentile(clean, 25);
  const median = percentile(clean, 50);
  const p75 = percentile(clean, 75);
  const p95 = percentile(clean, 95);
  return {
    count: clean.length,
    median,
    p25,
    p75,
    iqr: p75 - p25,
    p95,
    min: clean[0],
    max: clean[clean.length - 1],
  };
}

function fmt(val, digits = 3) {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'n/a';
  return val.toFixed(digits);
}

function aggregateRecords(records) {
  const groups = new Map();
  for (const row of records) {
    const key = `${row.workload_id}|${row.mode}|${row.arm}`;
    if (!groups.has(key)) {
      groups.set(key, {
        platform: row.platform,
        workload_id: row.workload_id,
        mode: row.mode,
        measurement_scope: row.measurement_scope || 'process_end_to_end',
        arm: row.arm,
        units: row.units || null,
        unit_label: row.unit_label || null,
        rows: [],
      });
    }
    groups.get(key).rows.push(row);
  }

  const summaries = [];
  for (const group of groups.values()) {
    const okRows = group.rows.filter(r => r.status === 'ok');
    const failedRows = group.rows.filter(r => r.status === 'failed');
    const unsupportedRows = group.rows.filter(r => r.status === 'unsupported');

    const wall = summarizeSeries(okRows.map(r => r.wall_ms));
    const rssMib = summarizeSeries(
      okRows
        .map(r => (typeof r.peak_rss_bytes === 'number' ? r.peak_rss_bytes / MIB : null))
        .filter(v => v !== null)
    );

    let throughput = null;
    if (group.units && wall.median && wall.median > 0) {
      throughput = group.units / (wall.median / 1000);
    }

    const status =
      unsupportedRows.length > 0 && okRows.length === 0 && failedRows.length === 0
        ? 'unsupported'
        : failedRows.length > 0
          ? 'failed'
          : 'ok';

    const note =
      unsupportedRows[0]?.detail ||
      failedRows[0]?.detail ||
      okRows[0]?.detail ||
      '';

    summaries.push({
      platform: group.platform,
      workload_id: group.workload_id,
      mode: group.mode,
      measurement_scope: group.measurement_scope,
      arm: group.arm,
      status,
      trials_ok: okRows.length,
      trials_failed: failedRows.length,
      trials_unsupported: unsupportedRows.length,
      median_ms: wall.median,
      p95_ms: wall.p95,
      iqr_ms: wall.iqr,
      min_ms: wall.min,
      max_ms: wall.max,
      median_rss_mib: rssMib.median,
      max_rss_mib: rssMib.max,
      throughput,
      unit_label: group.unit_label || '',
      note,
    });
  }
  return summaries;
}

function writeJsonl(filePath, records) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const content = records.map(r => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '');
  fs.writeFileSync(filePath, content, 'utf8');
}

function csvEscape(value) {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(str)) return '"' + str.replaceAll('"', '""') + '"';
  return str;
}

function writeSummaryCsv(filePath, summaries) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const headers = [
    'platform',
    'workload_id',
    'mode',
    'measurement_scope',
    'arm',
    'status',
    'trials_ok',
    'trials_failed',
    'trials_unsupported',
    'median_ms',
    'p95_ms',
    'iqr_ms',
    'min_ms',
    'max_ms',
    'median_rss_mib',
    'max_rss_mib',
    'throughput',
    'unit_label',
    'note',
  ];
  const lines = [headers.join(',')];
  for (const s of summaries) {
    lines.push(headers.map(h => csvEscape(s[h])).join(','));
  }
  fs.writeFileSync(filePath, lines.join('\n') + '\n', 'utf8');
}

function writeSummaryMarkdown(filePath, manifest, summaries) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lines = [];
  lines.push(`# Runelle Mainstream Benchmark Summary — ${manifest.platform}`);
  lines.push('');
  lines.push(`- **Platform:** ${manifest.platform}`);
  lines.push(`- **Commit SHA:** \`${manifest.commit_sha}\``);
  lines.push(`- **Timestamp (UTC):** ${manifest.run_timestamp_utc}`);
  lines.push(`- **OS / Arch:** ${manifest.os_version} (\`${manifest.arch}\`, node \`${manifest.node_arch}\`)`);
  lines.push(`- **CPU / RAM:** ${manifest.cpu_brand} / ${manifest.memory_gib ?? 'unknown'} GiB`);
  lines.push(`- **Power State:** ${manifest.power_state}`);
  lines.push(
    `- **Load Average (1m / 5m / 15m):** ${manifest.load_avg.m1} / ${manifest.load_avg.m5} / ${manifest.load_avg.m15}`
  );
  lines.push(`- **Tool Versions:**`);
  for (const [tool, version] of Object.entries(manifest.tool_versions)) {
    lines.push(`  - \`${tool}\`: \`${version}\``);
  }
  lines.push('');
  lines.push('> **Measurement notes:**');
  lines.push(`> - All numbers apply strictly to **${manifest.platform}** on the pinned commit and inputs above.`);
  lines.push('> - `cold_exec` (single invocation) and `batch_end_to_end` (fresh child process executing N repeats) both have `measurement_scope = process_end_to_end`: wall-clock times include child process spawn, `/usr/bin/time -l` wrapper, and launcher/VM startup plus batch work. They are not startup-free in-process steady-state measurements.');
  lines.push('> - Peak RSS (MiB) is parsed from macOS `/usr/bin/time -l` (`maximum resident set size` in bytes / `1048576`) and includes launcher/VM overhead for interpreted or Wasm-runtime arms (`node`, `python3`, `wasmtime`, `runelle-node`, `runelle-wasm`).');
  lines.push('> - Trials run in interleaved forward/reversed arm order. Wins, ties, losses, and `unsupported` arms are reported side by side.');
  lines.push('');

  const byWorkload = new Map();
  for (const s of summaries) {
    if (!byWorkload.has(s.workload_id)) byWorkload.set(s.workload_id, []);
    byWorkload.get(s.workload_id).push(s);
  }

  for (const [workloadId, rows] of byWorkload.entries()) {
    lines.push(`## ${workloadId}`);
    lines.push('');
    lines.push(
      '| Mode | Scope | Arm | Status | OK / Fail | Median (ms) | p95 (ms) | IQR (ms) | Min (ms) | Max (ms) | Median RSS (MiB) | End-to-End Rate | Notes |'
    );
    lines.push('| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
    for (const r of rows) {
      const tp = r.throughput ? `${fmt(r.throughput, 1)} ${r.unit_label}` : 'n/a';
      lines.push(
        `| ${r.mode} | ${r.measurement_scope} | \`${r.arm}\` | ${r.status} | ${r.trials_ok}/${r.trials_failed} | ${fmt(r.median_ms)} | ${fmt(r.p95_ms)} | ${fmt(r.iqr_ms)} | ${fmt(r.min_ms)} | ${fmt(r.max_ms)} | ${fmt(r.median_rss_mib, 2)} | ${tp} | ${r.note} |`
      );
    }
    lines.push('');
  }

  fs.writeFileSync(filePath, lines.join('\n'), 'utf8');
}

module.exports = {
  MIB,
  percentile,
  summarizeSeries,
  aggregateRecords,
  writeJsonl,
  writeSummaryCsv,
  writeSummaryMarkdown,
};
