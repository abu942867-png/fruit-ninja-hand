/* ==========================================================================
 * server.js —— 零依赖静态服务器（仅 Node 内置 http 模块）
 * 用法：node server.js [--port 7100] [--host 0.0.0.0]
 *       也支持 --port=7100 写法。默认端口 7100。
 * 摄像头需要安全上下文：请通过 http://localhost:端口 访问。
 * ======================================================================== */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

/* ---------- 命令行参数解析 ---------- */
function parseArgs(argv) {
  const opts = { port: 7100, host: '0.0.0.0' };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' && i + 1 < argv.length) {
      opts.port = parseInt(argv[++i], 10);
    } else if (a.startsWith('--port=')) {
      opts.port = parseInt(a.slice('--port='.length), 10);
    } else if (a === '--host' && i + 1 < argv.length) {
      opts.host = argv[++i];
    } else if (a.startsWith('--host=')) {
      opts.host = a.slice('--host='.length);
    }
  }
  if (!Number.isFinite(opts.port) || opts.port <= 0 || opts.port > 65535) {
    console.error('无效端口号，使用默认 7100');
    opts.port = 7100;
  }
  return opts;
}

const { port, host } = parseArgs(process.argv);
const ROOT = __dirname;

/* ---------- MIME 类型 ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav'
};

const server = http.createServer((req, res) => {
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch (e) {
    res.writeHead(400);
    res.end('400 Bad Request');
    return;
  }

  if (urlPath === '/' || urlPath === '') urlPath = '/index.html';

  // 防路径穿越：解析后必须仍在 ROOT 之内
  const filePath = path.normalize(path.join(ROOT, urlPath));
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403);
    res.end('403 Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found: ' + urlPath);
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(data);
  });
});

server.listen(port, host, () => {
  console.log('==============================================');
  console.log('  手势切水果 · 本地服务器已启动');
  console.log('  本机访问（摄像头可用）: http://localhost:' + port + '/');
  console.log('  局域网访问（无摄像头）: http://' + host + ':' + port + '/');
  console.log('  按 Ctrl+C 停止');
  console.log('==============================================');
});
