// Local preview: the static files plus the room API, with rooms held in memory.
// Loopback only. Usage: npm run dev   (PORT=8765 by default)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const room = require('../api/room.js');

const root = path.join(__dirname, '..');
const FILES = { '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/game.js': 'game.js', '/cities.js': 'cities.js' };
const port = Number(process.env.PORT) || 8765;

http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname === '/api/room') return room(req, res);
  const file = FILES[pathname];
  if (!file) return res.writeHead(404).end('Not found');
  res.writeHead(200, { 'Content-Type': `${file.endsWith('.html') ? 'text/html' : 'text/javascript'}; charset=utf-8`, 'Cache-Control': 'no-store' });
  fs.createReadStream(path.join(root, file)).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`));
