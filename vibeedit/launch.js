#!/usr/bin/env node
// Vibeedit – vom Desktop-Programm aufgerufen: Server (neueste Version) sicherstellen und Fenster öffnen.
'use strict';
const { execFile } = require('child_process');
const core = require('./core');
const URL = core.URL_BASE;
function openWindow() {
  if (process.platform !== 'darwin') return core.openBrowser();
  const browsers = ['Google Chrome', 'Microsoft Edge', 'Brave Browser'];
  (function next(i) {
    if (i >= browsers.length) return execFile('open', [URL]);
    execFile('open', ['-na', browsers[i], '--args', `--app=${URL}`, '--window-size=1500,920'], (err) => { if (err) next(i + 1); });
  })(0);
}
core.ensureServer().then(() => { openWindow(); setTimeout(() => process.exit(0), 1500); })
  .catch((e) => { console.error(e.message); process.exit(1); });
