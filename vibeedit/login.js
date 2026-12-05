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

const strip = (t) => String(t).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '').replace(/\r/g, '');
// Schlüssel aus Text holen – auch wenn das Terminal ihn auf mehrere Zeilen umgebrochen hat
function extractToken(text) {
  const lines = strip(text).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/sk-ant-oat[A-Za-z0-9_-]+/);
    if (!m) continue;
    let tok = m[0];
    // Fortsetzungszeilen anhängen, solange sie nur aus Schlüssel-Zeichen bestehen
    for (let j = i + 1; j < lines.length; j++) { const l = lines[j].trim(); if (!l || !/^[A-Za-z0-9_-]+$/.test(l)) break; tok += l; }
    return tok;
  }
  return null;
}
// Eingefügten Text sammeln (auch mehrzeilig) bis kurz nichts mehr kommt
function readPaste(prompt) {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    let buf = '', timer = null;
    process.stdin.setEncoding('utf8'); process.stdin.resume();
    const done = () => { process.stdin.pause(); process.stdin.removeListener('data', on); resolve(buf); };
    const on = (d) => { buf += d; clearTimeout(timer); timer = setTimeout(() => { if (/sk-ant-/.test(buf) || buf.trim()) done(); }, 1200); };
    process.stdin.on('data', on);
  });
}
// Prüfen, ob Claude mit dieser Anmeldung wirklich antwortet
function verify(claude, token) {
  const env = { ...process.env };
  // Mit Schlüssel: einen evtl. gesetzten API-Key ignorieren, damit wirklich das Abo genutzt (und geprüft) wird
  if (token) { env.CLAUDE_CODE_OAUTH_TOKEN = token; delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN; } else delete env.CLAUDE_CODE_OAUTH_TOKEN;
  const r = spawnSync(claude, ['-p', 'Antworte nur mit: OK', '--model', 'haiku', '--output-format', 'json', '--tools', '', '--setting-sources', '', '--strict-mcp-config'], { env, encoding: 'utf8', timeout: 90000, cwd: os.tmpdir() });
  let j = null; try { j = JSON.parse(String(r.stdout || '').trim().split('\n').pop()); } catch {}
  if (j && !j.is_error) return { ok: true };
  return { ok: false, detail: ((j && j.result) || r.stderr || r.stdout || (r.error && r.error.message) || 'keine Antwort').toString().replace(/\s+/g, ' ').slice(0, 240) };
}
function save(tok) { fs.mkdirSync(HOME, { recursive: true }); fs.writeFileSync(FILE, tok + '\n', { mode: 0o600 }); fs.chmodSync(FILE, 0o600); }
async function reload() { try { if (await core.ping()) await core.request('POST', '/api/admin/agent-reload', {}); } catch {} }

(async () => {
  console.log('\n🎬 Vibeedit – Claude anmelden\n');
  const claude = findClaude();
  if (!claude) { console.log('  ⚠️  Claude Code nicht gefunden. Erst installieren:  npm i -g @anthropic-ai/claude-code\n'); process.exit(1); }

  // 1) Vorhandenen Vibeedit-Schlüssel prüfen
  let old = null; try { old = fs.readFileSync(FILE, 'utf8').replace(/\s+/g, ''); } catch {}
  if (old && !process.argv.includes('--neu')) {
    process.stdout.write('  Prüfe gespeicherte Anmeldung… ');
    const v = verify(claude, old);
    if (v.ok) { console.log('✅ funktioniert.'); await reload(); console.log('  Vibeedit ist bereit – schreib einfach im Chat.\n'); return; }
    console.log('❌ ' + v.detail); fs.rmSync(FILE, { force: true });
  }

  // 2) Neuen Schlüssel erzeugen – Ausgabe wird mitgeschnitten, damit du nichts kopieren musst
  console.log('  1) Gleich öffnet sich der Browser. Melde dich mit deinem Claude-Konto an und bestätige.');
  console.log('  2) Danach holt Vibeedit sich den Schlüssel automatisch.');
  console.log('  ⚠️  Der Schlüssel ist wie ein Passwort – die Ausgabe unten nicht kopieren oder weitergeben.\n');
  const log = path.join(os.tmpdir(), 'vibeedit-login-' + process.pid + '.txt');
  let tok = null;
  try {
    const args = process.platform === 'darwin' ? ['-q', log, claude, 'setup-token'] : ['-q', '-c', JSON.stringify(claude) + ' setup-token', log];
    const r = spawnSync('script', args, { stdio: 'inherit' });
    if (r.error) throw r.error;
    tok = extractToken(fs.readFileSync(log, 'utf8'));
  } catch { spawnSync(claude, ['setup-token'], { stdio: 'inherit' }); }
  finally { fs.rmSync(log, { force: true }); }

  if (!tok) {
    const pasted = await readPaste('\n  Kopiere den ganzen Schlüssel (beginnt mit sk-ant-oat, evtl. über mehrere Zeilen) und füge ihn hier ein: ');
    tok = extractToken(pasted) || pasted.replace(/\s+/g, '');
  }
  if (!/^sk-ant-/.test(tok || '')) { console.log('\n  ⚠️  Kein Schlüssel gefunden. Bitte nochmal:  npm run login\n'); process.exit(1); }

  process.stdout.write('\n  Prüfe Anmeldung… ');
  const v = verify(claude, tok);
  if (v.ok) {
    save(tok); console.log('✅ Claude antwortet. Gespeichert nur auf deinem Mac (~/.vibeedit/claude-token).');
    await reload(); console.log('  Fertig – öffne Vibeedit und schreib im Chat.\n'); return;
  }
  console.log('❌ ' + v.detail);
  // 3) Ausweg: normale Claude-Code-Anmeldung
  process.stdout.write('  Prüfe normale Claude-Code-Anmeldung… ');
  const v2 = verify(claude, null);
  if (v2.ok) { console.log('✅ funktioniert – Vibeedit nutzt die.'); await reload(); console.log(''); return; }
  console.log('❌ ' + v2.detail);
  console.log('\n  Bitte im Terminal  claude  starten, dort  /login  eingeben und anmelden. Danach nochmal:  npm run login\n');
  process.exit(1);
})();
