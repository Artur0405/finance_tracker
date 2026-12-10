import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createAuth, issueCode, openStore } from '../auth.mjs';
import { createLedgerServer } from '../server.mjs';

const origin = 'https://tracker.04052001.xyz';
const host = new URL(origin).host;
const sha = (value) => createHash('sha256').update(value).digest();
const encode = (value) => Buffer.from(value).toString('base64url');

// Exercise the HTTP handler, SQLite and WebAuthn verification using signed assertions.
function browser(app, jar = new Map()) {
  return async (path, body, headers = {}) => {
    const req = Object.assign(
      Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []),
      {
        method: body ? 'POST' : 'GET',
        url: path.startsWith('/') ? path : '/api/auth/' + path,
        headers: {
          host,
          origin,
          'content-type': 'application/json',
          cookie: [...jar].map(([k, v]) => k + '=' + v).join('; '),
          ...headers,
        },
      },
    );
    let status, result;
    const res = {
      setHeader(k, v) {
        if (k === 'Set-Cookie') {
          assert.match(v, /HttpOnly; Secure; SameSite=Strict/);
          jar.set(...v.split(';')[0].split('='));
        }
      },
      writeHead(code) {
        status = code;
      },
      end(data) {
        result = JSON.parse(data);
      },
    };
    await app.listeners('request')[0](req, res);
    return { status, result };
  };
}
function device(call) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const id = encode(sha(spki));
  let handle;
  async function prepare(type, code, overrides = {}) {
    const reg = type === 'register';
    const { result: options } = await call(
      type + '/options',
      reg ? { code } : {},
    );
    if (reg) handle = options.user.id;
    const cd = Buffer.from(
      JSON.stringify({
        type: reg ? 'webauthn.create' : 'webauthn.get',
        challenge: options.challenge,
        origin: overrides.origin || origin,
      }),
    );
    const ad = Buffer.concat([
      sha(overrides.host || host),
      Buffer.from([overrides.flags ?? (reg ? 69 : 5), 0, 0, 0, 0]),
      ...(reg ? [Buffer.alloc(16), Buffer.from([0, 32]), sha(spki)] : []),
    ]);
    const response = {
      clientDataJSON: encode(cd),
      authenticatorData: encode(ad),
    };
    if (reg)
      Object.assign(response, {
        publicKey: encode(spki),
        publicKeyAlgorithm: -7,
      });
    else {
      response.userHandle = Buffer.from(handle)
        .toString('base64')
        .replaceAll('+', '-')
        .replaceAll('/', '_'); // library includes padding
      const signed = Buffer.concat([ad, sha(cd)]);
      response.signature = encode(sign('sha256', signed, privateKey));
    }
    return { credential: { type: 'public-key', id, response } };
  }
  return {
    prepare,
    async finish(type, code) {
      return call(type + '/finish', await prepare(type, code));
    },
  };
}

test('Два Passkey, изоляция сессий, одноразовый код, восстановление и защищённый импорт', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-auth-'));
  const db = openStore(dir);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const app = createLedgerServer({ auth: createAuth(db, origin), apiKey: '' });
  const a = browser(app),
    w = browser(app),
    phone = device(a),
    second = device(w);
  assert.equal((await a('/api/statement', {})).status, 401);
  assert.equal((await a('register/options', { code: 'wrong' })).status, 401);
  assert.equal(
    (await a('login/options', {}, { origin: 'https://other.example' })).status,
    403,
  );
  assert.equal(
    (await a('session', null, { host: 'other.example' })).status,
    403,
  );
  for (const [account, client, authenticator] of [
    ['artur', a, phone],
    ['wife', w, second],
  ]) {
    const code = issueCode(db, account);
    assert.equal((await authenticator.finish('register', code)).status, 200);
    assert.equal((await client('register/options', { code })).status, 401);
    const body = await authenticator.prepare('login');
    assert.equal(
      (await client('login/finish', body)).result.session?.account,
      account,
    );
    assert.equal((await client('login/finish', body)).status, 401);
    assert.equal((await client('session')).result.session.account, account);
    assert.equal(
      (
        await client(
          '/api/statement',
          {},
          { 'content-type': 'application/octet-stream' },
        )
      ).status,
      503,
    );
  }
  const bad = await phone.prepare('login');
  bad.credential.response.signature = 'AAAA';
  assert.equal((await a('login/finish', bad)).status, 401);
  assert.equal((await a('logout-all', {})).status, 200);
  assert.equal((await a('session')).result.session, null);
  assert.equal((await phone.finish('login')).status, 200);
  const recovery = issueCode(db, 'artur', true);
  assert.equal((await a('session')).result.session, null);
  assert.equal((await phone.finish('login')).status, 401);
  assert.equal((await w('session')).result.session.account, 'wife');
  const replacement = device(a);
  assert.equal((await replacement.finish('register', recovery)).status, 200);
  assert.equal(
    (await replacement.finish('login')).result.session.account,
    'artur',
  );
});

test('Проверка домена, подтверждения пользователя, срока и сохранения сессии', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-restart-'));
  let db = openStore(dir);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const jar = new Map();
  const makeBrowser = () =>
    browser(createLedgerServer({ auth: createAuth(db, origin) }), jar);
  const client = makeBrowser(),
    phone = device(client);
  const code = issueCode(db, 'artur');
  const noVerification = await phone.prepare('register', code, { flags: 65 });
  assert.equal((await client('register/finish', noVerification)).status, 401);
  assert.equal((await phone.finish('register', code)).status, 200);
  for (const overrides of [
    { host: 'other.example' },
    { origin: 'https://other.example' },
    { flags: 1 },
  ]) {
    const body = await phone.prepare('login', undefined, overrides);
    assert.equal((await client('login/finish', body)).status, 401);
  }
  assert.equal((await phone.finish('login')).status, 200);
  db.close();
  db = openStore(dir);
  const afterRestart = makeBrowser();
  assert.equal((await afterRestart('session')).result.session.account, 'artur');
  db.exec('UPDATE sessions SET expires=0');
  assert.equal((await afterRestart('session')).result.session, null);
  const expired = issueCode(db, 'wife');
  db.exec("UPDATE accounts SET deadline=0 WHERE account='wife'");
  assert.equal(
    (await afterRestart('register/options', { code: expired })).status,
    401,
  );
});
