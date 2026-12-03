import {createHash, createHmac} from 'node:crypto';

export const tokenHash = token => createHash('sha256').update(token).digest('hex');

export function iceServers(secret, urls, token, now) {
  const username = `${Math.floor(now) + 3600}:${tokenHash(token).slice(0, 20)}`;
  const credential = createHmac('sha1', secret).update(username).digest('base64');
  return [{urls, username, credential}];
}

export function reply(request, response, origins, status, data = {}) {
  const body = JSON.stringify(data);
  const headers = {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin',
    'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Length': Buffer.byteLength(body),
  };
  if (origins.includes(request.headers.origin)) headers['Access-Control-Allow-Origin'] = request.headers.origin;
  response.writeHead(status, headers).end(body);
}
