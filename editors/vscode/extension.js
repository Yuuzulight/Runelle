'use strict';

const path = require('node:path');
const fs = require('node:fs');

let client = null;

function resolveServerPath(vscode, configuredPath) {
  if (path.isAbsolute(configuredPath)) return configuredPath;
  const folders = vscode.workspace.workspaceFolders || [];
  for (const folder of folders) {
    const candidate = path.join(folder.uri.fsPath, configuredPath);
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.resolve(__dirname, '../..', configuredPath);
}

function startClient(vscode, outputChannel) {
  let languageClient;
  try {
    languageClient = require('vscode-languageclient/node');
  } catch {
    outputChannel.appendLine(
      'Runelle syntax highlighting is active. Install vscode-languageclient in editors/vscode to enable full LSP 3.17 features via tools/lsp/runelle-lsp.js.',
    );
    return null;
  }

  const config = vscode.workspace.getConfiguration('runelle.lsp');
  const nativeRel = config.get('nativeBinaryPath', '').trim();
  let serverOptions;
  if (nativeRel) {
    const nativeBin = resolveServerPath(vscode, nativeRel);
    serverOptions = {
      run: { command: nativeBin, args: [], transport: languageClient.TransportKind.stdio },
      debug: { command: nativeBin, args: [], transport: languageClient.TransportKind.stdio },
    };
  } else {
    const nodePath = config.get('nodePath', 'node');
    const serverRel = config.get('serverPath', 'tools/lsp/runelle-lsp.js');
    const serverScript = resolveServerPath(vscode, serverRel);
    serverOptions = {
      run: { command: nodePath, args: [serverScript], transport: languageClient.TransportKind.stdio },
      debug: { command: nodePath, args: [serverScript], transport: languageClient.TransportKind.stdio },
    };
  }

  const clientOptions = {
    documentSelector: [{ scheme: 'file', language: 'runelle' }, { scheme: 'untitled', language: 'runelle' }],
    outputChannel,
    initializationOptions: {
      delimiterHints: config.get('delimiterHints', true),
      repeatDefinitions: config.get('repeatDefinitions', true),
      autoResolveStdlib: config.get('autoResolveStdlib', true),
      enableEffectDiagnostics: config.get('enableEffectDiagnostics', true),
    },
  };

  const lc = new languageClient.LanguageClient('runelle', 'Runelle Language Server', serverOptions, clientOptions);
  lc.start();
  return lc;
}

function activate(context) {
  const vscode = require('vscode');
  const outputChannel = vscode.window.createOutputChannel('Runelle LSP');
  context.subscriptions.push(outputChannel);

  client = startClient(vscode, outputChannel);

  const restartCmd = vscode.commands.registerCommand('runelle.restartServer', async () => {
    if (client) {
      await client.stop();
      client = null;
    }
    client = startClient(vscode, outputChannel);
  });
  context.subscriptions.push(restartCmd);
}

function deactivate() {
  return client ? client.stop() : undefined;
}

module.exports = { activate, deactivate };
