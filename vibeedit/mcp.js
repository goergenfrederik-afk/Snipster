#!/usr/bin/env node
// Vibeedit – MCP-Server (stdio). Claude Desktop, Claude Code und Codex starten diese Datei.
// Leitet Tool-Aufrufe an den lokalen Vibeedit-Server weiter (startet ihn bei Bedarf im Hintergrund).
'use strict';
const core = require('./core');

let agent = 'KI';
let ready = null;
const inflight = new Map();
const log = (...a) => process.stderr.write('[vibeedit] ' + a.join(' ') + '\n');
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const friendly = (info) => {
  const n = String((info && info.name) || '').toLowerCase();
  if (n.includes('claude-code') || n.includes('claude code')) return 'Claude Code';
  if (n.includes('claude') || n.includes('local-agent')) return 'Claude';
  if (n.includes('codex')) return 'Codex';
  if (n.includes('chatgpt') || n.includes('openai')) return 'ChatGPT';
  return (info && info.name) || 'KI';
};

function server() {
  if (!ready) ready = core.ensureServer().catch((e) => { ready = null; throw e; });
  return ready;
}

async function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => id !== undefined && send({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => id !== undefined && send({ jsonrpc: '2.0', id, error: { code, message } });
  try {
    switch (method) {
      case 'initialize':
        agent = friendly(params && params.clientInfo);
        server().then(() => core.request('POST', '/api/agent/hello', { agent })).catch((e) => log(e.message));
        return reply({
          protocolVersion: (params && params.protocolVersion) || '2025-06-18',
          capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
          serverInfo: { name: 'vibeedit', title: 'Vibeedit – KI-Video-Editor', version: core.VERSION },
          instructions: core.INSTRUCTIONS,
        });
      case 'ping': return reply({});
      case 'tools/list': return reply({ tools: core.TOOLS });
      case 'tools/call': {
        await server();
        const ac = new AbortController(); inflight.set(id, ac);
        // Bei langem Warten (Live-Modus) regelmäßig Fortschritt melden, damit die App nicht abbricht
        const token = params._meta && params._meta.progressToken;
        let n = 0; const beat = token != null ? setInterval(() => send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ++n, message: 'Vibeedit wartet…' } }), 15000) : null;
        try {
          const r = await core.request('POST', '/api/agent/call', { tool: params.name, args: params.arguments || {}, agent }, ac.signal);
          if (r.status !== 200) return reply({ content: [{ type: 'text', text: '❌ ' + (r.body.error || 'Serverfehler') }], isError: true });
          return reply(r.body);
        } finally { clearInterval(beat); inflight.delete(id); }
      }
      case 'notifications/cancelled': {
        const ac = params && inflight.get(params.requestId); if (ac) ac.abort();
        return;
      }
      case 'resources/list': return reply({ resources: [] });
      case 'prompts/list': return reply({ prompts: core.PROMPTS });
      case 'prompts/get': {
        if (!params || params.name !== 'live') return fail(-32602, 'Unbekannter Prompt');
        return reply({ description: core.PROMPTS[0].description, messages: [{ role: 'user', content: { type: 'text', text: core.LIVE_PROMPT } }] });
      }
      default:
        if (id === undefined) return; // Notification
        return fail(-32601, 'Methode nicht gefunden: ' + method);
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    if (method === 'tools/call') return reply({ content: [{ type: 'text', text: '❌ ' + e.message }], isError: true });
    fail(-32603, e.message);
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch { log('Ungültiges JSON'); continue; }
    if (Array.isArray(msg)) msg.forEach(handle); else handle(msg);
  }
});
process.stdin.on('end', () => {
  core.request('POST', '/api/agent/hello', { agent, bye: true }).catch(() => {}).finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 500);
});
// Präsenz melden, damit die Vorschau „Claude verbunden“ anzeigen kann
setInterval(() => { if (ready) core.request('POST', '/api/agent/hello', { agent }).catch(() => {}); }, 20000).unref();
