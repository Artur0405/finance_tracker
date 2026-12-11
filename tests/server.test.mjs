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
    transferParty: null,
    ownershipUnclear: false,
    descriptionIncomplete: false,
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

test('Batch использует запрос Standard и доставляет результат после рестарта только исходному аккаунту и устройству', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const row = {
    description: 'Аптека',
    date: '2026-12-01',
    time: '12:01',
    currency: 'AMD',
    amount: '-800',
    category: 'health',
    bankRef: null,
    issue: null,
  };
  const logs = t.mock.method(console, 'info', () => {});
  const usage = { input_tokens: 427, output_tokens: 73 };
  const output = {
    model: 'test-model',
    usage,
    status: 'completed',
    output: [
      {
        content: [
          {
            type: 'output_text',
            text: JSON.stringify({ warnings: [], rows: [row] }),
          },
        ],
      },
    ],
  };
  let job,
    standard,
    uploads = 0,
    owner = 'artur';
  const opts = {
    db,
    apiKey: 'test',
    auth: { checkRequest() {}, session: () => owner && { account: owner } },
    fetch: async (url, req) => {
      switch (new URL(url).pathname) {
        case '/v1/responses':
          standard = JSON.parse(req.body);
          return Response.json(output);
        case '/v1/files':
          uploads++;
          job = JSON.parse(await req.body.get('file').text());
          return Response.json({ id: 'file-in' });
        case '/v1/batches':
          assert.equal(JSON.parse(req.body).input_file_id, 'file-in');
          return Response.json({ id: 'batch-test' });
        case '/v1/batches/batch-test':
          return Response.json({
            status: 'completed',
            output_file_id: 'file-out',
          });
        case '/v1/files/file-out/content':
          return new Response(
            JSON.stringify({
              custom_id: job.custom_id,
              response: { status_code: 200, body: output },
            }) + '\n',
          );
        default:
          throw Error(url);
      }
    },
  };
  const h = {
    ...headers,
    'x-import-device': 'a'.repeat(32),
    'x-import-mode': 'batch',
    'x-profile': 'state',
    'x-account': 'bank-1',
  };
  const pdf = '%PDF-1.7 test';
  let server = createLedgerServer(opts);
  const standardResult = await request(
    server,
    '/api/statement',
    'POST',
    pdf,
    headers,
  );
  const submit = () => request(server, '/api/statement', 'POST', pdf, h);
  const res = await submit();
  assert.equal(res.status, 202);
  assert.equal((await submit()).body, res.body);
  assert.equal(uploads, 1);
  assert.deepEqual(job.body, standard);
  assert.equal(standard.model, process.env.OPENAI_MODEL || 'gpt-6.1-terra');
  server = createLedgerServer(opts);
  server.emit('listening');
  t.after(() => server.emit('close'));
  const path = '/api/batches/' + job.custom_id;
  let result;
  for (let i = 0; i < 30; i++) {
    result = await request(server, path, 'GET', '', h);
    if (result.status === 200) break;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(result.body), JSON.parse(standardResult.body));
  assert.equal(
    (
      await request(server, path, 'GET', '', {
        ...h,
        'x-import-device': 'b'.repeat(32),
      })
    ).status,
    404,
  );
  owner = 'wife';
  assert.equal((await request(server, path, 'POST', '', h)).status, 404);
  owner = null;
  assert.equal((await request(server, path, 'GET', '', h)).status, 401);
  owner = 'artur';
  assert.equal((await request(server, path, 'POST', '', h)).status, 200);
  assert.equal(
    (await request(server, '/api/batches', 'GET', '', h)).body,
    '[]',
  );
  assert.deepEqual(
    logs.mock.calls.map((c) => JSON.parse(c.arguments[0])),
    ['standard', 'batch'].map((mode) => ({
      event: 'openai_token_usage',
      mode,
      model: 'test-model',
      ...usage,
    })),
  );
});

test('Незавершённый ответ учитывает сообщённые токены; отсутствие счётчиков не создаёт фиктивного расхода', async (t) => {
  const logs = t.mock.method(console, 'info', () => {});
  for (const usage of [null, { input_tokens: 52, output_tokens: 0 }]) {
    const server = createLedgerServer({
      auth,
      apiKey: 'test',
      model: 'test-model',
      fetch: async () => Response.json({ status: 'incomplete', usage }),
    });
    assert.equal(
      (await request(server, '/api/statement', 'POST', '%PDF-1', headers))
        .status,
      422,
    );
  }
  assert.equal(logs.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(logs.mock.calls[0].arguments[0]), {
    event: 'openai_token_usage',
    mode: 'standard',
    model: 'test-model',
    input_tokens: 52,
    output_tokens: 0,
  });
});
