#!/usr/bin/env node
// Vibeedit – trägt den MCP-Server in Claude Desktop, Claude Code und Codex ein.
// Aufruf: npm run setup        (nur anzeigen: npm run setup -- --dry-run)
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const DRY = process.argv.includes('--dry-run');
const NODE = process.execPath;
const MCP = path.join(__dirname, 'mcp.js');
const ok = (m) => console.log('  ✅ ' + m), info = (m) => console.log('  ·  ' + m), warn = (m) => console.log('  ⚠️  ' + m);
const has = (cmd) => { try { execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' }); return true; } catch { return false; } };
const backup = (f) => { if (fs.existsSync(f)) fs.copyFileSync(f, f + '.vibeedit-backup'); };

console.log('\n🎬 Vibeedit einrichten\n');

// 1) Claude Desktop
const claudeCfg = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support/Claude/claude_desktop_config.json')
  : process.platform === 'win32' ? path.join(process.env.APPDATA || '', 'Claude/claude_desktop_config.json')
  : path.join(os.homedir(), '.config/Claude/claude_desktop_config.json');
try {
  if (!fs.existsSync(path.dirname(claudeCfg))) info('Claude Desktop nicht gefunden – übersprungen (https://claude.ai/download)');
  else {
    let cfg = {};
    if (fs.existsSync(claudeCfg)) { const raw = fs.readFileSync(claudeCfg, 'utf8').trim(); if (raw) cfg = JSON.parse(raw); }
    cfg.mcpServers = cfg.mcpServers || {};
    cfg.mcpServers.vibeedit = { command: NODE, args: [MCP] };
    if (!DRY) { backup(claudeCfg); fs.writeFileSync(claudeCfg, JSON.stringify(cfg, null, 2)); }
    ok('Claude Desktop eingetragen → Claude einmal komplett beenden (⌘Q) und neu öffnen');
  }
} catch (e) { warn('Claude Desktop: ' + e.message + ' – Konfiguration bitte von Hand eintragen (siehe README)'); }

// 2) Claude Code
if (has('claude')) {
  try {
    if (!DRY) {
      try { execFileSync('claude', ['mcp', 'remove', 'vibeedit', '-s', 'user'], { stdio: 'ignore' }); } catch {}
      execFileSync('claude', ['mcp', 'add', 'vibeedit', '-s', 'user', '--', NODE, MCP], { stdio: 'ignore' });
    }
    ok('Claude Code eingetragen (für alle Projekte)');
  } catch (e) { warn('Claude Code: ' + e.message); }
} else warn('Claude Code nicht gefunden → damit Claude automatisch im Vibeedit-Chat antwortet:  npm i -g @anthropic-ai/claude-code  und dann einmal  claude  (anmelden)');

// 3) Codex
const codexDir = path.join(os.homedir(), '.codex'), codexCfg = path.join(codexDir, 'config.toml');
if (fs.existsSync(codexDir) || has('codex')) {
  try {
    let toml = fs.existsSync(codexCfg) ? fs.readFileSync(codexCfg, 'utf8') : '';
    toml = toml.replace(/\n?\[mcp_servers\.vibeedit\][\s\S]*?(?=\n\[|$)/, '');
    const block = `\n[mcp_servers.vibeedit]\ncommand = ${JSON.stringify(NODE)}\nargs = [${JSON.stringify(MCP)}]\ntool_timeout_sec = 600\n`;
    if (!DRY) { fs.mkdirSync(codexDir, { recursive: true }); backup(codexCfg); fs.writeFileSync(codexCfg, toml.replace(/\s*$/, '\n') + block); }
    ok('Codex eingetragen → Codex neu starten');
  } catch (e) { warn('Codex: ' + e.message); }
} else info('Codex nicht gefunden – übersprungen');

// 4) Programm auf dem Schreibtisch (Doppelklick startet Vibeedit)
if (process.platform === 'darwin') {
  if (DRY) ok('Vibeedit.app würde auf den Schreibtisch gelegt');
  else { try { require('./desktop').mac(); } catch (e) { warn('Desktop-Programm: ' + e.message); } }
}

// 5) ffmpeg
const ff = ['ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].some((p) => { try { execFileSync(p, ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } });
if (ff) ok('ffmpeg gefunden → Export als MP4 mit Originalton');
else warn('ffmpeg fehlt → Export nur als Browser-Aufnahme, kein Quality Booster. Für MP4:  brew install ffmpeg');

// 6) whisper.cpp für Auto-Untertitel
const wh = ['whisper-cli', '/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli', 'whisper-cpp'].some((p) => { try { execFileSync(p, ['--help'], { stdio: 'ignore' }); return true; } catch { return false; } });
if (wh) ok('whisper.cpp gefunden → Auto-Untertitel aus dem Ton (lokal)');
else info('Auto-Untertitel (optional): brew install whisper-cpp   – das Sprachmodell lädt Vibeedit beim ersten Mal selbst');

// 7) Claude für den Vibeedit-Chat dauerhaft anmelden
const tokFile = path.join(process.env.VIBEEDIT_HOME || path.join(os.homedir(), '.vibeedit'), 'claude-token');
if (!DRY && has('claude') && !fs.existsSync(tokFile) && process.stdin.isTTY) {
  console.log('\n  Jetzt noch Claude für den Vibeedit-Chat anmelden (einmalig):');
  require('child_process').spawnSync(NODE, [path.join(__dirname, 'login.js')], { stdio: 'inherit' });
} else if (fs.existsSync(tokFile)) ok('Claude ist für den Vibeedit-Chat angemeldet');

console.log(`\nFertig${DRY ? ' (Probelauf, nichts geändert)' : ''}! Öffne Vibeedit per Doppelklick auf dem Schreibtisch (oder  npm start).\nDann tippst oder sprichst du im Vibeedit-Chat – Claude antwortet automatisch. (Falls Claude „nicht angemeldet“ meldet:  npm run login)\n`);
