#!/usr/bin/env node
// Vibeedit – legt ein Programm „Vibeedit“ auf den Schreibtisch (Doppelklick öffnet den Editor).
// Aufruf: npm run desktop
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const PORT = +process.env.VIBEEDIT_PORT || 7337;
const DIR = __dirname;
const NODE = process.execPath;
const ICON = path.join(DIR, 'assets', 'icon.png');

function mac() {
  const app = path.join(os.homedir(), 'Desktop', 'Vibeedit.app');
  const q = (s) => JSON.stringify(s); // AppleScript-String
  const log = path.join(os.homedir(), '.vibeedit', 'server.log');
  const script = `-- Vibeedit starten
on run
  set serverOK to false
  try
    do shell script "curl -s -m 1 http://127.0.0.1:${PORT}/api/ping | grep -q vibeedit"
    set serverOK to true
  end try
  if not serverOK then
    do shell script "mkdir -p ~/.vibeedit; cd " & quoted form of ${q(DIR)} & " && VIBEEDIT_PORT=${PORT} nohup " & quoted form of ${q(NODE)} & " server.js --no-open > " & quoted form of ${q(log)} & " 2>&1 &"
    repeat 40 times
      delay 0.15
      try
        do shell script "curl -s -m 1 http://127.0.0.1:${PORT}/api/ping | grep -q vibeedit"
        set serverOK to true
        exit repeat
      end try
    end repeat
  end if
  if not serverOK then
    display dialog "Vibeedit konnte nicht starten. Details: ~/.vibeedit/server.log" buttons {"OK"} default button 1 with icon caution
    return
  end if
  set opened to false
  repeat with b in {"Google Chrome", "Microsoft Edge", "Brave Browser", "Arc"}
    try
      do shell script "open -na " & quoted form of (b as text) & " --args --app=http://localhost:${PORT} --window-size=1500,920"
      set opened to true
      exit repeat
    end try
  end repeat
  if not opened then open location "http://localhost:${PORT}"
end run
`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vibeedit-app-'));
  try {
    const src = path.join(tmp, 'Vibeedit.applescript');
    fs.writeFileSync(src, script);
    fs.rmSync(app, { recursive: true, force: true });
    execFileSync('osacompile', ['-o', app, src]);
    // Eigenes Icon
    try {
      const set = path.join(tmp, 'icon.iconset'); fs.mkdirSync(set);
      for (const s of [16, 32, 128, 256, 512]) {
        execFileSync('sips', ['-z', String(s), String(s), ICON, '--out', path.join(set, `icon_${s}x${s}.png`)], { stdio: 'ignore' });
        execFileSync('sips', ['-z', String(s * 2), String(s * 2), ICON, '--out', path.join(set, `icon_${s}x${s}@2x.png`)], { stdio: 'ignore' });
      }
      execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(app, 'Contents', 'Resources', 'applet.icns')]);
      execFileSync('touch', [app]);
    } catch (e) { console.log('  ⚠️  Icon konnte nicht gesetzt werden (' + e.message.split('\n')[0] + ') – das Programm funktioniert trotzdem.'); }
    console.log(`  ✅ Programm „Vibeedit“ liegt auf deinem Schreibtisch → Doppelklick öffnet den Editor.`);
    console.log('     Tipp: In den Dock ziehen, dann ist es immer griffbereit.');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function windows() {
  const lnk = path.join(os.homedir(), 'Desktop', 'Vibeedit.cmd');
  fs.writeFileSync(lnk, `@echo off\r\ncd /d "${DIR}"\r\nstart "" /min "${NODE}" server.js\r\n`);
  console.log('  ✅ Vibeedit.cmd liegt auf dem Desktop.');
}

function linux() {
  const dir = path.join(os.homedir(), 'Desktop');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'vibeedit.desktop');
  fs.writeFileSync(f, `[Desktop Entry]\nType=Application\nName=Vibeedit\nExec=sh -c 'cd "${DIR}" && "${NODE}" server.js'\nIcon=${ICON}\nTerminal=false\n`);
  fs.chmodSync(f, 0o755);
  console.log('  ✅ vibeedit.desktop liegt auf dem Desktop.');
}

if (require.main === module) {
  try { (process.platform === 'darwin' ? mac : process.platform === 'win32' ? windows : linux)(); }
  catch (e) { console.log('  ⚠️  Desktop-Programm: ' + e.message); process.exitCode = 1; }
}
module.exports = { mac, windows, linux };
