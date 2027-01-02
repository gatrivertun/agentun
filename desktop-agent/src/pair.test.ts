import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pairingCode, readEnv, servePairing } from './pair.ts';

test('pairing code carries the phone address and key', () => {
  const code = pairingCode('wss://x.workers.dev/ws/desktop', 'agm_1');
  const raw = Buffer.from(code.split('c=')[1], 'base64url').toString();
  assert.deepEqual(JSON.parse(raw), { u: 'wss://x.workers.dev/ws/mobile', t: 'agm_1' });
});

test('pairing page opens only through its own local address', async () => {
  const { url, server } = await servePairing('agentun://pair?c=abc');
  const get = (u: string, host?: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      http
        .get(u, { headers: host ? { host } : {} }, (res) => {
          let body = '';
          res.on('data', (d) => (body += d));
          res.on('end', () => resolve({ status: res.statusCode!, body }));
        })
        .on('error', reject);
    });
  try {
    const ok = await get(url);
    assert.equal(ok.status, 200);
    assert.match(ok.body, /<svg/);
    assert.equal((await get(new URL('/', url).href)).status, 404);
    assert.equal((await get(url, 'evil.example')).status, 404);
  } finally {
    server.close();
  }
});

test('.env saved by Windows PowerShell is read from the first line', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'env-')), '.env');
  fs.writeFileSync(file, '\uFEFFRELAY_WS_URL=wss://x/ws/desktop\r\nMOBILE_TOKEN=agm_1\r\n');
  assert.deepEqual({ ...readEnv(file) }, { RELAY_WS_URL: 'wss://x/ws/desktop', MOBILE_TOKEN: 'agm_1' });
});
