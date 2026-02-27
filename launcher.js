#!/usr/bin/env node
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');
const WebSocket = require('ws');

// Use global fetch if available (Node 18+), otherwise dynamic import node-fetch
async function myFetch(...args) {
  if (typeof fetch === 'function') return fetch(...args);
  const nf = await import('node-fetch');
  return nf.default(...args);
}

const CONFIG_FILE = path.join(__dirname, 'config.json');
let config = { server: 'http://localhost:3000', privateKeyPath: null };
try { config = { ...config, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) }; } catch (e) { /* use defaults */ }

const pcName = os.hostname();

function registerWindowsProtocol() {
  if (process.platform !== 'win32') return;
  try {
    const exe = process.execPath.replace(/"/g, '');
    const keyBase = 'HKCU\\Software\\Classes\\chatroom';
    execSync(`reg add "${keyBase}" /ve /d "URL:Chatroom Protocol" /f`);
    execSync(`reg add "${keyBase}" /v "URL Protocol" /f`);
    execSync(`reg add "${keyBase}\\shell\\open\\command" /ve /d "\"${exe}\" \"%1\"" /f`);
    // Note: this registers chatroom:// links to open the launcher for the current user
  } catch (e) {
    // non-fatal
  }
}

(async function main(){
  try {
    // attempt to register protocol on Windows so website can invoke the launcher
    registerWindowsProtocol();

    // Check if launched via protocol: args like "chatroom://connect?server=...&token=..."
    const protoArg = process.argv.slice(1).find(a => typeof a === 'string' && a.startsWith('chatroom:'));
    let tokenOverride = null;
    let serverOverride = null;
    if (protoArg) {
      try {
        const u = new URL(protoArg);
        tokenOverride = u.searchParams.get('token');
        serverOverride = u.searchParams.get('server');
      } catch (e) { /* ignore */ }
    }

    const serverToUse = serverOverride || config.server.replace(/\/$/, '');

    let token = tokenOverride;
    if (!token) {
      // sign and request token
      let signature = null;
      if (config.privateKeyPath && fs.existsSync(config.privateKeyPath)) {
        const key = fs.readFileSync(config.privateKeyPath, 'utf8');
        const sign = crypto.createSign('sha256');
        sign.update(pcName);
        sign.end();
        signature = sign.sign(key, 'base64');
      }

      const res = await myFetch(serverToUse + '/auth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pcName, signature })
      });

      if (!res.ok) {
        console.error('Auth failed:', res.status, await res.text());
        process.exit(1);
      }

      const body = await res.json();
      token = body.token;
      if (!token) { console.error('No token received'); process.exit(1); }
    }

    const wsProto = serverToUse.startsWith('https') ? 'wss' : 'ws';
    const serverHost = serverToUse.replace(/https?:\/\//, '');
    const wsUrl = `${wsProto}://${serverHost}/?token=${encodeURIComponent(token)}`;

    const socket = new WebSocket(wsUrl);
    socket.on('open', () => {
      console.log('Connected to chat. Type messages and press Enter.');
      process.stdin.resume();
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', d => {
        const txt = d.toString().trim();
        if (!txt) return;
        socket.send(txt);
      });
    });

    socket.on('message', (data) => {
      try { const msg = JSON.parse(data.toString()); console.log(`[${msg.from||'system'}] ${msg.text||msg.system||data.toString()}`); } catch (e) { console.log('<<', data.toString()); }
    });

    socket.on('close', () => { console.log('Disconnected'); process.exit(0); });
    socket.on('error', (err) => { console.error('Socket error', err.message); process.exit(1); });

  } catch (err) {
    console.error('Launcher error:', err.message || err);
    process.exit(1);
  }
})();
