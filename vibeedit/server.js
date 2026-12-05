#!/usr/bin/env node
// Vibeedit – Editor starten:  npm start
'use strict';
const core = require('./core');
const background = process.argv.includes('--background');
process.on('uncaughtException', (e) => console.error('[vibeedit] Fehler:', e && e.message));
process.on('unhandledRejection', (e) => console.error('[vibeedit] Fehler:', e && e.message));
core.start().then(() => {
  console.log(`\n  🎬 Vibeedit ${core.VERSION} läuft: ${core.URL_BASE}\n  Verbinde Claude oder Codex: npm run setup\n`);
  if (!background && !process.argv.includes('--no-open')) core.openBrowser();
}).catch((e) => {
  if (e.code === 'EADDRINUSE') {
    // Läuft dort wirklich Vibeedit – oder ein anderes Programm?
    return core.ping().then((isVibeedit) => {
      if (isVibeedit) { console.log(`Vibeedit läuft bereits: ${core.URL_BASE}`); if (!background) core.openBrowser(); process.exit(0); }
      console.error(`\n  ❌ Port ${core.PORT} ist von einem anderen Programm belegt.\n  Starte Vibeedit auf einem anderen Port:  VIBEEDIT_PORT=7338 npm start\n`);
      process.exit(1);
    });
  }
  console.error(e); process.exit(1);
});
