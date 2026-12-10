import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createLedgerServer } from '../server.mjs';
import { newLedger, saveStatement } from '../public/ledger.mjs';

// Exercise the actual Node request handler without opening a network port.
async function request(server, url, method = 'GET', data = '', headers = {}) {
  const req = Object.assign(Readable.from([Buffer.from(data)]), {
    url,
    method,
    headers,
  });
  return new Promise((resolve, reject) => {
    const res = {
      setHeader() {},
      writeHead(status, headers) {
        this.status = status;
        this.headers = headers;
      },
      end(body) {
        resolve({ ...this, body });
      },
    };
    Promise.resolve(server.listeners('request')[0](req, res)).catch(reject);
  });
}
const auth = { checkRequest() {}, session: () => ({ account: 'artur' }) };
const headers = {
  'content-type': 'application/octet-stream',
  'x-account-currency': 'AMD',
  'x-file-name': 'statement.pdf',
};
test('PDF → строгая схема → предварительный просмотр → защита от повторной загрузки', async () => {
  const file = '%PDF-1.7\nsynthetic statement fixture\n%%EOF';
  const row = {
    date: '2026-12-01',
    time: '09:15',
    amount: '-100.01',
    currency: 'AMD',
    description: 'Shop',
    bankRef: '42',
    category: 'food',
    issue: null,
  };
  let calls = 0;
  const server = createLedgerServer({
    apiKey: 'test',
    auth,
    fetch: async (url, opts) => {
      calls++;
      const payload = JSON.parse(opts.body);
      assert.equal(url, 'https://api.openai.com/v1/responses');
      assert.equal(payload.text.format.strict, true);
      assert.deepEqual(
        payload.text.format.schema.properties.rows.items.required.sort(),
        Object.keys(row).sort(),
      );
      assert.equal(
        payload.input[0].content[0].file_data.split(',')[1],
        Buffer.from(file).toString('base64'),
      );
      return Response.json({
        status: 'completed',
        output: [
          {
            content: [
              {
                type: 'output_text',
                text: JSON.stringify({ rows: [row], warnings: [] }),
              },
            ],
          },
        ],
      });
    },
  });
  const preview = async () => {
    const res = await request(server, '/api/statement', 'POST', file, headers);
    assert.equal(res.status, 200);
    return JSON.parse(res.body);
  };
  const first = await preview(),
    second = await preview();
  assert.equal(calls, 2);
  assert.equal(first.fileHash, second.fileHash);
  const s = newLedger(),
    account = s.accounts[0];
  first.rows[0].selected = true;
  saveStatement(s, account, first);
  assert.throws(() => saveStatement(s, account, second), /уже сохранён/);
  assert.equal(s.transactions[0].cents, '-10001');
  assert.equal(s.transactions[0].bankRef, '42');
});
test('каждый файл оболочки PWA доступен, исходный сервер скрыт', async () => {
  const server = createLedgerServer({ auth });
  for (const path of [
    '/',
    '/index.html',
    '/styles.css',
    '/app.mjs',
    '/entry.mjs',
    '/passkey/client.js',
    '/passkey/utils.js',
    '/storage.mjs',
    '/ledger.mjs',
    '/manifest.webmanifest',
    '/sw.js',
    '/icon.png',
    '/icon-192.png',
  ]) {
    const res = await request(server, path);
    assert.equal(res.status, 200, path);
    assert.ok(res.body.length > 0);
  }
  assert.equal((await request(server, '/server.mjs')).status, 404);
});
test('ошибка при отсутствии ключа, неверной сигнатуре и незавершённом ответе', async () => {
  const post = (server, data) =>
    request(server, '/api/statement', 'POST', data, headers);
  assert.equal(
    (await post(createLedgerServer({ apiKey: '', auth }), '%PDF-1')).status,
    503,
  );
  const server = createLedgerServer({
    apiKey: 'test',
    auth,
    fetch: async () => Response.json({ status: 'incomplete' }),
  });
  assert.equal((await post(server, 'image')).status, 415);
  assert.equal((await post(server, '%PDF-1')).status, 422);
});
