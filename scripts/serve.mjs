// Local HTTPS static server: meets the secure-context requirement for getUserMedia
// on the iPhone over Wi-Fi. Generates a self-signed certificate (SAN with the LAN IP)
// on first run using openssl.

import https from 'node:https';
import http from 'node:http';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 8443;
const CERT_DIR = join(root, '.certs');
const KEY = join(CERT_DIR, 'key.pem');
const CERT = join(CERT_DIR, 'cert.pem');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wav': 'audio/wav',
  '.ico': 'image/x-icon',
};

function lanIps() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

function ensureCert(ip) {
  if (existsSync(KEY) && existsSync(CERT)) return true;
  mkdirSync(CERT_DIR, { recursive: true });
  const san = ['DNS:localhost', 'IP:127.0.0.1', `IP:${ip}`].join(',');
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        KEY,
        '-out',
        CERT,
        '-days',
        '365',
        '-subj',
        '/CN=app-grabacion',
        '-addext',
        `subjectAltName=${san}`,
      ],
      { stdio: 'pipe' }
    );
    return true;
  } catch (err) {
    console.error('No se pudo generar el certificado con openssl:', err.message);
    return false;
  }
}

function handler(req, res) {
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'https://localhost').pathname);
  } catch {
    res.writeHead(400).end('Bad request');
    return;
  }
  if (urlPath === '/') urlPath = '/index.html';

  const target = normalize(join(root, urlPath));
  if (!target.startsWith(root + sep) && target !== root) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  if (!existsSync(target) || !statSync(target).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    return;
  }

  const type = MIME[extname(target)] || 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    'Cache-Control': 'no-cache',
    'Service-Worker-Allowed': '/',
  };
  res.writeHead(200, headers);
  createReadStream(target).pipe(res);
}

const ip = lanIps()[0] || '127.0.0.1';

if (ensureCert(ip)) {
  const server = https.createServer(
    { key: readFile(KEY), cert: readFile(CERT) },
    handler
  );
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`\n  Servidor HTTPS listo:\n`);
    console.log(`  Local:   https://localhost:${PORT}`);
    for (const a of lanIps()) console.log(`  iPhone:  https://${a}:${PORT}`);
    console.log(`\n  En el iPhone aceptá el aviso de certificado ("Mostrar detalles" → "Visitar")\n`);
  });
} else {
  const server = http.createServer(handler);
  server.listen(3080, '0.0.0.0', () => {
    console.log(`\n  Servidor HTTP (solo localhost, getUserMedia requiere HTTPS):`);
    console.log(`  http://localhost:3080\n`);
  });
}

function readFile(p) {
  return readFileSync(p);
}
