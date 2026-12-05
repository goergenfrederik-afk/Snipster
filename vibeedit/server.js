#!/usr/bin/env node
// Vibeedit – Editor starten:  npm start
'use strict';
const core = require('./core');
const background = process.argv.includes('--background');
const noOpen = background || process.argv.includes('--no-open');
process.on('uncaughtException', (e) => console.error('[vibeedit] Fehler:', e && e.message));
process.on('unhandledRejection', (e) => console.error('[vibeedit] Fehler:', e && e.message));

async function main(retry) {
  try {
    await core.start();
    console.log(`\n  🎬 Vibeedit ${core.VERSION} läuft: ${core.URL_BASE}\n  Verbinde Claude oder Codex: npm run setup\n`);
    if (!noOpen) core.openBrowser();
  } catch (e) {
    if (e.code !== 'EADDRINUSE') { console.error(e); process.exit(1); }
    // Läuft dort Vibeedit (evtl. eine alte Version) – oder ein anderes Programm?
    const info = await core.pingInfo();
    if (info && info.version === core.VERSION) { console.log(`Vibeedit läuft bereits: ${core.URL_BASE}`); if (!noOpen) core.openBrowser(); process.exit(0); }
    if (info && !retry) { console.log(`Alte Vibeedit-Version ${info.version || ''} läuft noch – wird durch ${core.VERSION} ersetzt…`); await core.stopOldServer(); return main(true); }
    console.error(`\n  ❌ Port ${core.PORT} ist von einem anderen Programm belegt.\n  Starte Vibeedit auf einem anderen Port:  VIBEEDIT_PORT=7338 npm start\n`);
    process.exit(1);
  }
}
main();
