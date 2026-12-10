import { createHash, randomBytes, createPublicKey, verify } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import webauthn from '@passwordless-id/webauthn';

export const accounts = new Map([
  ['artur', 'Артур'],
  ['wife', 'Жена'],
]);
const minute = 60_000;
const lifetime = 30 * 24 * 60 * minute;
const token = () => randomBytes(32).toString('base64url');
const digest = (value) =>
  createHash('sha256').update(value).digest('base64url');

export class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function denied() {
  throw new AuthError(401, 'Проверьте код или повторите вход с Passkey.');
}

export function openStore(directory = process.env.LEDGER_AUTH_DIR || '.auth') {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(resolve(directory, 'accounts.sqlite'));
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS accounts (
      account TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE, code TEXT UNIQUE, deadline INTEGER,
      keyId TEXT UNIQUE, credential TEXT, counter INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, account TEXT NOT NULL, expires INTEGER NOT NULL);`);
  return db;
}

export function issueCode(db, account, recover = false) {
  if (!accounts.has(account)) throw Error('Выберите artur или wife.');
  const code = randomBytes(18).toString('base64url');
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = db
      .prepare('SELECT keyId FROM accounts WHERE account=?')
      .get(account);
    if (current?.keyId && !recover)
      throw Error('Ключ уже зарегистрирован. Для замены используйте recover.');
    db.prepare(
      `INSERT INTO accounts(account,handle,code,deadline) VALUES(?,?,?,?)
      ON CONFLICT(account) DO UPDATE SET code=excluded.code, deadline=excluded.deadline,
      keyId=NULL, credential=NULL, counter=0`,
    ).run(account, token(), digest(code), Date.now() + 30 * minute);
    db.prepare('DELETE FROM sessions WHERE account=?').run(account);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return code;
}

function cookie(req, name) {
  return (
    req.headers.cookie
      ?.split(/;\s*/)
      .find((s) => s.startsWith(name + '='))
      ?.slice(name.length + 1) || ''
  );
}
function setCookie(name, value, seconds) {
  return (
    name +
    '=' +
    value +
    '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=' +
    seconds
  );
}

export function createAuth(db, origin) {
  const url = new URL(origin);
  if (
    url.origin !== origin ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && url.hostname === 'localhost')
    )
  )
    throw Error(
      'LEDGER_ORIGIN должен быть HTTPS-адресом или http://localhost:порт.',
    );
  const pending = new Map();
  const attempts = new Map();
  function checkRequest(req) {
    if (
      req.headers.host !== url.host ||
      (req.method === 'POST' && req.headers.origin !== origin)
    )
      throw new AuthError(403, 'Недопустимый адрес запроса.');
  }
  function session(req) {
    return (
      db
        .prepare(
          'SELECT account,expires FROM sessions WHERE hash=? AND expires>?',
        )
        .get(digest(cookie(req, '__Host-ledger')), Date.now()) || null
    );
  }
  function throttle(req) {
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
      req.socket?.remoteAddress,
    );
    const ip =
      (local && req.headers['x-real-ip']) ||
      req.socket?.remoteAddress ||
      'local';
    const now = Date.now();
    for (const [k, v] of attempts) if (v.until <= now) attempts.delete(k);
    const entry = attempts.get(ip) || { count: 0, until: now + minute };
    if (++entry.count > 40 || (!attempts.has(ip) && attempts.size >= 2048))
      throw new AuthError(429, 'Повторите попытку через минуту.');
    attempts.set(ip, entry);
  }
  async function handle(path, req, res, body) {
    if (path === 'session' && req.method === 'GET')
      return { session: session(req) };
    if (req.method !== 'POST') throw new AuthError(405, 'Требуется POST.');
    if (path === 'logout' || path === 'logout-all') {
      const current = session(req);
      if (current && path === 'logout-all')
        db.prepare('DELETE FROM sessions WHERE account=?').run(current.account);
      else
        db.prepare('DELETE FROM sessions WHERE hash=?').run(
          digest(cookie(req, '__Host-ledger')),
        );
      res.setHeader('Set-Cookie', setCookie('__Host-ledger', '', 0));
      return { ok: true };
    }
    throttle(req);
    for (const [k, v] of pending) if (v.until <= Date.now()) pending.delete(k);
    if (path === 'register/options' || path === 'login/options') {
      if (pending.size >= 512)
        throw new AuthError(429, 'Повторите попытку позже.');
      let row;
      if (path === 'register/options') {
        if (typeof body.code !== 'string') denied();
        row = db
          .prepare('SELECT * FROM accounts WHERE code=? AND deadline>?')
          .get(digest(body.code), Date.now());
        if (!row) denied();
      }
      const id = token(),
        challenge = token();
      pending.set(id, {
        challenge,
        code: row?.code,
        until: Date.now() + 5 * minute,
      });
      res.setHeader('Set-Cookie', setCookie('__Host-ceremony', id, 300));
      const options = {
        challenge,
        domain: url.hostname,
        userVerification: 'required',
        timeout: 120000,
      };
      if (row)
        Object.assign(options, {
          user: { id: row.handle, name: accounts.get(row.account) },
          discoverable: 'required',
          customProperties: { attestation: 'none' },
        });
      return options;
    }
    if (!['register/finish', 'login/finish'].includes(path))
      throw new AuthError(404, 'Не найдено.');
    const id = cookie(req, '__Host-ceremony'),
      flow = pending.get(id);
    pending.delete(id);
    if (!flow || Boolean(flow.code) !== (path === 'register/finish')) denied();
    const expected = {
      challenge: flow.challenge,
      origin,
      domain: url.hostname,
      userVerified: true,
    };
    const assertion = body.credential;
    if (!assertion?.id || assertion.type !== 'public-key') denied();
    try {
      const client = webauthn.parsers.parseClient(
        assertion.response.clientDataJSON,
      );
      const raw = Buffer.from(
        assertion.response.authenticatorData,
        'base64url',
      );
      const auth = webauthn.parsers.parseAuthenticator(
        assertion.response.authenticatorData,
      );
      if (
        client.crossOrigin ||
        client.topOrigin ||
        client.challenge !== flow.challenge ||
        client.origin !== origin ||
        !auth.flags.userPresent ||
        !auth.flags.userVerified ||
        auth.rpIdHash.replace(/=+$/, '') !== digest(url.hostname)
      )
        denied();
      if (flow.code) {
        const info = await webauthn.server.verifyRegistration(
          assertion,
          expected,
        );
        if (!auth.flags.attestedData || raw.length < 55) denied();
        const idLength = raw.readUInt16BE(53);
        if (
          !idLength ||
          55 + idLength > raw.length ||
          raw.subarray(55, 55 + idLength).toString('base64url') !== assertion.id
        )
          denied();
        await webauthn.server.parseCryptoKey(
          info.credential.algorithm,
          info.credential.publicKey,
        );
        const result = db
          .prepare(
            `UPDATE accounts SET keyId=?,credential=?,counter=?,code=NULL,deadline=NULL
          WHERE code=? AND deadline>? AND keyId IS NULL`,
          )
          .run(
            assertion.id,
            JSON.stringify(info.credential),
            auth.signCount,
            flow.code,
            Date.now(),
          );
        if (!result.changes) denied();
        return { registered: true };
      }
      const row = db
        .prepare('SELECT * FROM accounts WHERE keyId=?')
        .get(assertion.id);
      if (
        !row ||
        assertion.response.userHandle?.replace(/=+$/, '') !==
          Buffer.from(row.handle).toString('base64url')
      )
        denied();
      if (
        client.type !== 'webauthn.get' ||
        (row.counter > 0 && auth.signCount <= row.counter)
      )
        denied();
      const credential = JSON.parse(row.credential);
      const publicKey = createPublicKey({
        key: Buffer.from(credential.publicKey, 'base64url'),
        format: 'der',
        type: 'spki',
      });
      // WebAuthn ES256 signatures use DER. OpenSSL handles variable-width integers directly.
      const clientHash = createHash('sha256')
        .update(Buffer.from(assertion.response.clientDataJSON, 'base64url'))
        .digest();
      if (
        !verify(
          'sha256',
          Buffer.concat([raw, clientHash]),
          publicKey,
          Buffer.from(assertion.response.signature, 'base64url'),
        )
      )
        denied();
      const value = token(),
        expires = Date.now() + lifetime;
      db.exec('BEGIN IMMEDIATE');
      try {
        if (
          !db
            .prepare(
              'UPDATE accounts SET counter=? WHERE keyId=? AND counter=?',
            )
            .run(auth.signCount, row.keyId, row.counter).changes
        )
          denied();
        db.prepare('DELETE FROM sessions WHERE expires<=? OR hash=?').run(
          Date.now(),
          digest(cookie(req, '__Host-ledger')),
        );
        db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(
          digest(value),
          row.account,
          expires,
        );
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      res.setHeader(
        'Set-Cookie',
        setCookie('__Host-ledger', value, lifetime / 1000),
      );
      return { session: { account: row.account, expires } };
    } catch {
      denied();
    }
  }
  return { checkRequest, session, handle };
}
