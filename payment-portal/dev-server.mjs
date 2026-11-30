import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 5174);
const apiBaseUrl = (process.env.PAYMENT_API_BASE_URL || 'http://localhost:4000/api').replace(/\/+$/, '');
const page = (await readFile(resolve('code.html'), 'utf8')).replaceAll('__PAYMENT_API_BASE_URL__', apiBaseUrl);

if (page.includes('__PAYMENT_API_BASE_URL__')) {
  throw new Error('Payment portal API URL was not configured.');
}

createServer((request, response) => {
  if (request.url !== '/' && request.url !== '/index.html') {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not found');
    return;
  }

  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end(page);
}).listen(port, host, () => {
  console.log(`Good Morning payment portal running at http://${host}:${port}/`);
  console.log(`Using API ${apiBaseUrl}`);
});
