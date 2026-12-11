import { logTokenUsage } from './token-usage.mjs';
import { randomUUID } from 'node:crypto';

const ttl = 7 * 86400_000;
const failed =
  'Batch не обработан. Закройте задание и загрузите выписку повторно.';
function problem(status, message) {
  return Object.assign(new Error(message), { status });
}

export function createBatchQueue(db, config, parseResult) {
  db.exec(`CREATE TABLE IF NOT EXISTS statement_jobs(
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, device TEXT NOT NULL, profile TEXT NOT NULL,
    account TEXT NOT NULL, hash TEXT NOT NULL, status TEXT NOT NULL, remote TEXT, result TEXT,
    updated INTEGER NOT NULL, UNIQUE(owner,device,profile,account,hash))`);
  db.prepare(
    "UPDATE statement_jobs SET status='failed' WHERE status='submitting'",
  ).run();
  const sql = (q) => db.prepare(q);
  async function upstream(path, init = {}) {
    const response = await config.fetch('https://api.openai.com/v1/' + path, {
      ...init,
      headers: { Authorization: 'Bearer ' + config.apiKey, ...init.headers },
      signal: AbortSignal.timeout(90000),
    });
    if (!response.ok)
      throw problem(
        response.status === 429 ? 429 : 502,
        'OpenAI не принял запрос Batch (' + response.status + ').',
      );
    return response;
  }
  async function submit(owner, device, profile, account, { fileHash, body }) {
    if (!profile || !account || profile.length > 200 || account.length > 200)
      throw problem(400, 'Выберите профиль и счёт.');
    const existing = sql(
      'SELECT id,status FROM statement_jobs WHERE owner=? AND device=? AND profile=? AND account=? AND hash=?',
    ).get(owner, device, profile, account, fileHash);
    if (existing) return existing;
    if (
      sql('SELECT COUNT(*) AS n FROM statement_jobs WHERE owner=?').get(owner)
        .n >= 100
    )
      throw problem(429, 'Сначала завершите предыдущие импорты Batch.');
    const id = randomUUID();
    sql(
      "INSERT INTO statement_jobs(id,owner,device,profile,account,hash,status,updated) VALUES(?,?,?,?,?,?,'submitting',?)",
    ).run(id, owner, device, profile, account, fileHash, Date.now());
    try {
      const form = new FormData();
      form.set('purpose', 'batch');
      form.set('expires_after[anchor]', 'created_at');
      form.set('expires_after[seconds]', '172800');
      form.set(
        'file',
        new Blob(
          [
            JSON.stringify({
              custom_id: id,
              method: 'POST',
              url: '/v1/responses',
              body,
            }) + '\n',
          ],
          { type: 'application/jsonl' },
        ),
        'statement.jsonl',
      );
      const file = await (
        await upstream('files', { method: 'POST', body: form })
      ).json();
      const remote = await (
        await upstream('batches', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            endpoint: '/v1/responses',
            input_file_id: file.id,
            completion_window: '24h',
            output_expires_after: { anchor: 'created_at', seconds: 604800 },
          }),
        })
      ).json();
      sql("UPDATE statement_jobs SET remote=?,status='pending' WHERE id=?").run(
        remote.id,
        id,
      );
      return { id, status: 'pending' };
    } catch (error) {
      sql("UPDATE statement_jobs SET status='failed' WHERE id=?").run(id);
      throw error;
    }
  }
  let working = false;
  async function poll() {
    if (working) return;
    working = true;
    try {
      const now = Date.now();
      sql(
        "UPDATE statement_jobs SET status='failed',updated=? WHERE status='pending' AND updated<?",
      ).run(now, now - ttl);
      sql(
        "UPDATE statement_jobs SET status='failed',result=NULL,updated=? WHERE status='ready' AND updated<?",
      ).run(now, now - 30 * 86400_000);
      sql("DELETE FROM statement_jobs WHERE status='failed' AND updated<?").run(
        now - ttl,
      );
      for (const job of sql(
        "SELECT id,remote,hash FROM statement_jobs WHERE status='pending' ORDER BY updated",
      ).all()) {
        let usage, model;
        try {
          const batch = await (
            await upstream('batches/' + encodeURIComponent(job.remote))
          ).json();
          usage = batch.usage;
          model = batch.model;
          if (
            ['failed', 'expired', 'cancelled'].includes(batch.status) ||
            (batch.status === 'completed' && !batch.output_file_id)
          )
            throw problem(422, failed);
          if (batch.status !== 'completed') continue;
          const res = await upstream(
            'files/' + encodeURIComponent(batch.output_file_id) + '/content',
          );
          let parsed;
          try {
            const line = JSON.parse((await res.text()).trim());
            if (line.custom_id !== job.id) throw Error();
            usage ??= line.response?.body?.usage;
            model ??= line.response?.body?.model;
            if (line.response?.status_code !== 200) throw Error();
            parsed = parseResult(line.response.body, job.hash);
          } catch {
            throw problem(422, failed);
          }
          const saved = sql(
            "UPDATE statement_jobs SET result=?,status='ready',updated=? WHERE id=? AND status='pending'",
          ).run(JSON.stringify(parsed), Date.now(), job.id);
          if (!saved.changes) continue;
        } catch (error) {
          if (error.status !== 422) continue;
          const saved = sql(
            "UPDATE statement_jobs SET status='failed',updated=? WHERE id=? AND status='pending'",
          ).run(Date.now(), job.id);
          if (!saved.changes) continue;
        }
        logTokenUsage('batch', usage, model);
      }
    } finally {
      working = false;
    }
  }
  function access(owner, device, id, ack) {
    if (!id)
      return sql(
        'SELECT id,profile,account,status FROM statement_jobs WHERE owner=? AND device=? ORDER BY updated',
      ).all(owner, device);
    const row = sql(
      'SELECT status,result FROM statement_jobs WHERE id=? AND owner=? AND device=?',
    ).get(id, owner, device);
    if (!row) throw problem(404, 'Задание не найдено.');
    if (!['ready', 'failed'].includes(row.status))
      throw problem(409, 'Batch ещё обрабатывается.');
    if (ack) {
      sql('DELETE FROM statement_jobs WHERE id=?').run(id);
      return { ok: true };
    }
    if (row.status === 'failed') throw problem(422, failed);
    return JSON.parse(row.result);
  }
  return { submit, poll, access };
}
