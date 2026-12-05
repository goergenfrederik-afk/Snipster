#!/usr/bin/env node
// Vibeedit – meldet Claude Code dauerhaft für den Vibeedit-Chat an.
// Aufruf: npm run login   (nutzt „claude setup-token“: ein Jahr gültig, läuft über dein Claude-Abo)
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');
const { execFileSync, spawnSync } = require('child_process');
const core = require('./core');

const HOME = process.env.VIBEEDIT_HOME || path.join(os.homedir(), '.vibeedit');
const FILE = path.join(HOME, 'claude-token');

function findClaude() {
  const h = os.homedir();
  const cands = [process.env.CLAUDE_PATH, path.join(h, '.local/bin/claude'), path.join(h, '.claude/local/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude', path.join(h, '.npm-global/bin/claude'), path.join(h, '.bun/bin/claude'), 'claude'].filter(Boolean);
  for (const c of cands) { try { if (/claude/i.test(execFileSync(c, ['--version'], { encoding: 'utf8', timeout: 10000 }))) return c; } catch {} }
  try { const p = execFileSync(process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash', ['-lic', 'command -v claude'], { encoding: 'utf8', timeout: 10000 }).trim().split('\n').pop(); if (p.startsWith('/')) return p; } catch {}
  return null;
}

(async () => {
  console.log('\n🎬 Vibeedit – Claude anmelden\n');
  const claude = findClaude();
  if (!claude) { console.log('  ⚠️  Claude Code nicht gefunden. Erst installieren:  npm i -g @anthropic-ai/claude-code\n'); process.exit(1); }
  console.log('  1) Gleich öffnet sich der Browser. Melde dich mit deinem Claude-Konto an und bestätige.');
  console.log('  2) Danach zeigt das Terminal einen langen Schlüssel, der mit  sk-ant-oat  beginnt.\n');
  spawnSync(claude, ['setup-token'], { stdio: 'inherit' });
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const tok = (await new Promise((r) => rl.question('\n  Kopiere den Schlüssel (sk-ant-oat…) und füge ihn hier ein, dann Enter: ', r))).trim().replace(/\s+/g, '');
  rl.close();
  if (!/^sk-ant-/.test(tok)) { console.log('\n  ⚠️  Das sieht nicht nach dem Schlüssel aus (muss mit sk-ant- beginnen). Bitte nochmal:  npm run login\n'); process.exit(1); }
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(FILE, tok + '\n', { mode: 0o600 }); fs.chmodSync(FILE, 0o600);
  console.log('\n  ✅ Gespeichert (nur auf deinem Mac, in ~/.vibeedit/claude-token).');
  try { if (await core.ping()) { await core.request('POST', '/api/admin/agent-reload', {}); console.log('  ✅ Vibeedit nutzt die Anmeldung ab sofort – schreib einfach im Chat.\n'); } else console.log('  Öffne jetzt Vibeedit per Doppelklick und schreib im Chat.\n'); }
  catch { console.log('  Öffne jetzt Vibeedit per Doppelklick und schreib im Chat.\n'); }
})();
