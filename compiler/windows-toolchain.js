'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function fileExists(file) {
  try { return fs.statSync(file).isFile(); }
  catch { return false; }
}

function discoverInstall(roots) {
  for (const root of roots) {
    const vswhere = path.join(root, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
    if (!fileExists(vswhere)) continue;
    try {
      const install = execFileSync(vswhere, [
        '-latest', '-products', '*',
        '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        '-property', 'installationPath',
      ], { encoding: 'utf8', windowsHide: true, timeout: 10000 }).trim();
      if (path.isAbsolute(install)) return install;
    } catch {
      // Standard installation roots still work if vswhere is unavailable.
    }
  }
}

function newestFile(roots, pattern, version) {
  const matches = [];
  for (const root of roots) {
    if (!root || !path.isAbsolute(root) || !fs.existsSync(root)) continue;
    for (const relative of fs.globSync(pattern, { cwd: root })) {
      const file = path.resolve(root, relative);
      if (fileExists(file)) matches.push(file);
    }
  }
  matches.sort((a, b) =>
    version(a).localeCompare(version(b), 'en', { numeric: true }) ||
    a.localeCompare(b, 'en', { numeric: true }));
  return matches.at(-1);
}

function resolveWindowsToolchain(env = process.env, findInstall = discoverInstall) {
  const roots = [...new Set([env['ProgramFiles(x86)'], env.ProgramFiles, env.ProgramW6432].filter(root => root && path.isAbsolute(root)))];
  let link = env.RUNELLE_LINK;
  if (!link) {
    const version = file => /[/\\]MSVC[/\\]([^/\\]+)[/\\]/i.exec(file)?.[1] ?? '';
    const install = findInstall(roots);
    link = newestFile([install], 'VC/Tools/MSVC/*/bin/Hostx64/x64/link.exe', version) ||
      newestFile(roots, 'Microsoft Visual Studio/*/*/VC/Tools/MSVC/*/bin/Hostx64/x64/link.exe', version);
    if (!link) throw new Error('Missing MSVC x64 link.exe');
  }

  let lib = env.RUNELLE_KERNEL32;
  if (!lib) {
    const version = file => /[/\\]Lib[/\\]([^/\\]+)[/\\]/i.exec(file)?.[1] ?? '';
    lib = newestFile([env.WindowsSdkDir], 'Lib/*/um/x64/kernel32.[lL][iI][bB]', version) ||
      newestFile(roots, 'Windows Kits/10/Lib/*/um/x64/kernel32.[lL][iI][bB]', version);
    if (!lib) throw new Error('Missing Windows SDK x64 kernel32.lib');
  }
  return { link, lib };
}

module.exports = { resolveWindowsToolchain };
