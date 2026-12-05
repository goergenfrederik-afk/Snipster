// Vibeedit – automatische Updates: prüft regelmäßig, ob es eine neue Version gibt, lädt sie herunter,
// ersetzt die Programmdateien und startet den Server neu (nur wenn gerade nichts läuft).
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, spawn } = require('child_process');

const REPO = 'goergenfrederik-afk/Snipster';
const BRANCH = 'claude/great-keller-4g718h';
const SUB = 'vibeedit';
const BASE = process.env.VIBEEDIT_UPDATE_BASE; // nur für Tests
const PKG_URL = BASE ? `${BASE}/package.json` : `https://raw.githubusercontent.com/${REPO}/${BRANCH}/${SUB}/package.json`;
const ZIP_URL = BASE ? `${BASE}/update.zip` : `https://codeload.github.com/${REPO}/zip/refs/heads/${BRANCH}`;
const DIR = __dirname;

const newer = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
const run = (cmd, args, opts = {}) => new Promise((res, rej) => execFile(cmd, args, { timeout: 120000, ...opts }, (e, so, se) => (e ? rej(new Error((se || e.message).toString().slice(0, 300))) : res(so))));

async function fetchBuf(url, ms) {
  const ac = new AbortController(), to = setTimeout(() => ac.abort(), ms);
  try { const r = await fetch(url, { signal: ac.signal, headers: { 'cache-control': 'no-cache' } }); if (!r.ok) throw new Error('HTTP ' + r.status); return Buffer.from(await r.arrayBuffer()); }
  finally { clearTimeout(to); }
}
async function latestVersion() {
  const j = JSON.parse((await fetchBuf(PKG_URL + (BASE ? '' : '?t=' + Date.now()), 15000)).toString());
  return j.version;
}
function findDir(root) {
  // Archiv enthält <Repo-Branch>/vibeedit/…
  for (const a of fs.readdirSync(root)) {
    const p = path.join(root, a, SUB); if (fs.existsSync(path.join(p, 'package.json'))) return p;
    if (fs.existsSync(path.join(root, a, 'package.json')) && fs.existsSync(path.join(root, a, 'core.js'))) return path.join(root, a);
  }
  if (fs.existsSync(path.join(root, 'core.js'))) return root;
  return null;
}
// Neue Version herunterladen, prüfen und Dateien ersetzen. Gibt die neue Version zurück.
async function install(expect) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vibeedit-update-'));
  try {
    const zip = path.join(tmp, 'u.zip');
    fs.writeFileSync(zip, await fetchBuf(ZIP_URL, 180000));
    const out = path.join(tmp, 'x'); fs.mkdirSync(out);
    try { await run('unzip', ['-q', zip, '-d', out]); } catch { await run('tar', ['-xf', zip, '-C', out]); }
    const src = findDir(out);
    if (!src) throw new Error('Update-Archiv unvollständig');
    const ver = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8')).version;
    if (expect && ver !== expect) throw new Error(`Archiv hat Version ${ver}, erwartet ${expect}`);
    // Sicherheitscheck: alle JS-Dateien müssen sich laden lassen, sonst nichts anfassen
    for (const f of ['core.js', 'server.js', 'mcp.js', 'launch.js', 'updater.js', 'public/app.js', 'public/render.js', 'public/model.js']) {
      if (fs.existsSync(path.join(src, f))) await run(process.execPath, ['--check', path.join(src, f)]);
    }
    // Sicherung der alten Version, dann ersetzen
    const bak = path.join(process.env.VIBEEDIT_HOME || path.join(os.homedir(), '.vibeedit'), 'previous-version');
    fs.rmSync(bak, { recursive: true, force: true }); fs.mkdirSync(path.dirname(bak), { recursive: true });
    fs.cpSync(DIR, bak, { recursive: true, filter: (p) => !/node_modules|\.git$/.test(p) });
    fs.cpSync(src, DIR, { recursive: true, force: true });
    return ver;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
// Server neu starten: Helfer startet die neue Version und beendet die alte
function restart(logFile) {
  let fd = 'ignore'; try { fd = fs.openSync(logFile, 'a'); } catch {}
  const child = spawn(process.execPath, ['-e', `require(${JSON.stringify(path.join(DIR, 'core.js'))}).ensureServer().then(()=>process.exit(0),(e)=>{console.error(e.message);process.exit(1)})`], { detached: true, stdio: ['ignore', fd, fd], env: process.env, cwd: DIR });
  child.unref(); if (typeof fd === 'number') fs.closeSync(fd);
}

/**
 * Startet die Update-Prüfung. opts: { version, isBusy(), log(msg), onState({status, version, error}), logFile, enabled() }
 */
function startAutoUpdate(opts) {
  if (process.env.VIBEEDIT_NO_UPDATE || fs.existsSync(path.join(DIR, '..', '.git')) && !BASE) return { check: async () => null };
  let pending = null, busy = false;
  async function check(manual) {
    if (busy || (!manual && opts.enabled && !opts.enabled())) return null;
    busy = true;
    try {
      const v = await latestVersion();
      if (!newer(v, opts.version)) { if (manual) opts.onState({ status: 'current', version: opts.version }); return null; }
      pending = v;
      await applyWhenIdle();
      return v;
    } catch (e) { opts.log('Update-Prüfung: ' + e.message); if (manual) opts.onState({ status: 'error', error: e.message }); return null; }
    finally { busy = false; }
  }
  async function applyWhenIdle() {
    // Nicht mitten in einer KI-Antwort oder einem Export
    for (let i = 0; i < 360 && opts.isBusy(); i++) await new Promise((r) => setTimeout(r, 10000));
    if (opts.isBusy()) return;
    opts.onState({ status: 'installing', version: pending });
    opts.log(`Update ${opts.version} → ${pending} wird installiert…`);
    try { const v = await install(pending); opts.log(`Update ${v} installiert – Neustart`); opts.onState({ status: 'restarting', version: v }); setTimeout(() => restart(opts.logFile), 800); }
    catch (e) { opts.log('Update fehlgeschlagen: ' + e.message); opts.onState({ status: 'error', error: e.message }); }
  }
  setTimeout(() => check(false), 8000);
  setInterval(() => check(false), 3 * 60 * 60 * 1000).unref();
  return { check };
}

module.exports = { startAutoUpdate, newer, latestVersion, install };
