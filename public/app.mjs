import {
  accessLedger,
  importDevice,
  profiles,
  createProfile,
  profileId,
  profileStorageKey,
} from './storage.mjs';
import {
  categories,
  currencies,
  amountInput,
  formatAmount,
  parseAmount,
  saveOperation,
  addSchedule,
  nextDate,
  isDue,
  readBackup,
  linkTransfer,
  summarize,
  makeId,
  classifyStatementRows,
  matchStatement,
  saveStatement,
  applyBatch,
  finishBatchReview,
  transactionFingerprint,
} from './ledger.mjs';

const $ = (s) => document.querySelector(s);
const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (ch) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        ch
      ],
  );
const options = (entries, value) =>
  entries
    .map(
      ([v, label]) =>
        `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(label)}</option>`,
    )
    .join('');
const select = (name, label, entries, value) =>
  `<label>${label}<select name="${name}">${options(entries, value)}</select></label>`;
const input = (name, label, value = '', type = 'text', extra = '') =>
  `<label>${label}<input type="${type}" name="${name}" value="${esc(value)}" ${extra}></label>`;
const dateToday = () =>
  new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
const pages = {
  overview: 'Обзор',
  profiles: 'Профили',
  schedules: 'Регулярные операции',
  journal: 'Журнал',
  accounts: 'Счета',
  import: 'Импорт выписки',
};
const filter = { from: '', to: '', bank: '', account: '' };
let profileList = [],
  profileSubmit;
let state,
  page = 'overview',
  draft,
  processing = false,
  importAccount = '',
  editorSave;
const accountById = (id) => state.accounts.find((a) => a.id === id);
const bankName = (a) =>
  state.banks.find((b) => b.id === a.bankId)?.name ?? 'Наличные';
const accountLabel = (a) =>
  [a.bankId && bankName(a), a.name, a.currency].filter(Boolean).join(' · ');
const accounts = (list = state.accounts) =>
  list.map((a) => [a.id, accountLabel(a)]);
const message = (text) => {
  $('#status').textContent = text;
};
const empty = (text) => `<p class="empty">${text}</p>`;
const byBank = (a) => !filter.bank || (a.bankId || 'cash') === filter.bank;
const visibleAccounts = () =>
  state.accounts.filter(
    (a) => byBank(a) && (!filter.account || filter.account === a.id),
  );
function filterRows() {
  const ids = new Set(visibleAccounts().map((a) => a.id));
  return state.transactions
    .filter(
      (t) =>
        ids.has(t.accountId) &&
        (!filter.from || t.date >= filter.from) &&
        (!filter.to || t.date <= filter.to),
    )
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        (b.time || '').localeCompare(a.time || ''),
    );
}
function rowsHTML(rows) {
  return (
    rows
      .map(
        (t) =>
          `<button class="line tx" data-edit="${esc(t.id)}"><span><b>${esc(t.description)}</b><small>${t.descriptionIncomplete ? 'Неполное описание · ' : ''}${esc(t.date)} ${esc(t.time)} · ${esc(categories[t.category])} · ${esc(accountLabel(accountById(t.accountId)))}</small></span><strong class="${BigInt(t.cents) > 0n ? 'positive' : ''}">${formatAmount(t.cents, accountById(t.accountId).currency)}</strong></button>`,
      )
      .join('') || empty('За выбранный период операций пока нет.')
  );
}
function overview(rows) {
  const currencySet = new Set(visibleAccounts().map((a) => a.currency));
  return (
    [...currencySet]
      .map((c) => {
        const totals = summarize(
          rows.filter((t) => accountById(t.accountId).currency === c),
        );
        const cards = [
          ['Доходы', totals.income],
          ['Расходы', totals.expenses],
          ['Поступило', totals.incoming],
          ['Списано', totals.outgoing],
          ['Итого', totals.movement],
        ];
        const spending = [...totals.spending].sort((a, b) =>
          a[1] === b[1] ? 0 : a[1] > b[1] ? -1 : 1,
        );
        return `<section class="card"><h2>${c}</h2><div class="grid">${cards.map(([label, value]) => `<div class="metric"><small>${label}</small><strong>${value > 0n && ['Итого', 'Поступило'].includes(label) ? '+' : ''}${formatAmount(value, c)}</strong></div>`).join('')}</div>${spending.length ? '<h3 class="currency">Расходы по категориям</h3>' + spending.map(([key, value]) => `<div class="line"><span>${esc(categories[key])}</span><b>${formatAmount(value, c)}</b></div><div class="bar"><progress value="${(value * 100n) / totals.expenses}" max="100"></progress></div>`).join('') : ''}</section>`;
      })
      .join('') +
    `<section class="card"><div class="line"><h2>Последние операции</h2><button data-page="journal">Все операции</button></div>${rowsHTML(rows.slice(0, 5))}</section>`
  );
}
function accountView() {
  return (
    `<div class="actions"><button data-action="bank">Добавить банк</button><button data-action="account" ${state.banks.length ? '' : 'disabled'}>Добавить счёт</button></div>` +
    [...state.banks, { id: null, name: 'Наличные' }]
      .map(
        (b) =>
          `<section class="card"><h2>${esc(b.name)}</h2>${
            state.accounts
              .filter((a) => a.bankId === b.id)
              .map(
                (a) =>
                  `<div class="line"><span><button data-opening="${esc(a.id)}">${esc(a.name)} · ${a.currency}</button></span><strong>${formatAmount(BigInt(a.opening || 0) + summarize(state.transactions.filter((t) => t.accountId === a.id)).movement, a.currency)}</strong></div>`,
              )
              .join('') || empty('Добавьте первый счёт в этом банке.')
          }</section>`,
      )
      .join('')
  );
}
function render() {
  $('#active-profile').textContent =
    profileList.find((p) => p.id === profileId)?.name || 'Личный';
  $('#title').textContent = pages[page];
  document
    .querySelectorAll('nav button')
    .forEach((b) =>
      b.setAttribute(
        'aria-current',
        b.dataset.page === page ? 'page' : 'false',
      ),
    );
  $('#filters').innerHTML = '';
  if (page === 'overview' || page === 'journal') {
    $('#filters').innerHTML =
      input('from', 'С', filter.from, 'date') +
      input('to', 'По', filter.to, 'date') +
      select(
        'bank',
        'Банк',
        [
          ['', 'Все банки'],
          ['cash', 'Наличные'],
          ...state.banks.map((b) => [b.id, b.name]),
        ],
        filter.bank,
      ) +
      select(
        'account',
        'Счёт',
        [['', 'Все счета'], ...accounts(state.accounts.filter(byBank))],
        filter.account,
      );
    $('#filters').insertAdjacentHTML(
      'beforeend',
      '<div class="actions"><button data-period="day">Сегодня</button><button data-period="week">Неделя</button><button data-period="month">Месяц</button><button data-period="all">Всё время</button></div>',
    );
    if (filter.from && filter.to && filter.from > filter.to) {
      $('#content').innerHTML = empty(
        'Начало периода должно быть раньше его окончания.',
      );
      return;
    }
    const rows = filterRows();
    $('#content').innerHTML =
      page === 'overview'
        ? overview(rows)
        : `<section class="card"><div class="line"><h2>Операции · ${rows.length}</h2><button data-action="link">Связать перевод</button></div>${rowsHTML(rows)}</section>`;
  } else
    $('#content').innerHTML =
      page === 'accounts'
        ? accountView()
        : page === 'profiles'
          ? profileView()
          : page === 'schedules'
            ? scheduleView()
            : importView();
}
function openEditor(title, fields, save) {
  $('#dialog-title').textContent = title;
  $('#fields').innerHTML = fields;
  $('#error').textContent = '';
  profileSubmit = null;
  editorSave = save;
  $('#dialog').showModal();
}
function namedForm(kind) {
  const isBank = kind === 'bank';
  const fields =
    input('name', 'Название', '', 'text', 'required maxlength="80"') +
    (isBank
      ? ''
      : select(
          'bank',
          'Банк',
          state.banks.map((b) => [b.id, b.name]),
        ) +
        select(
          'currency',
          'Валюта',
          currencies.map((c) => [c, c]),
        ) +
        input('opening', 'Начальный остаток', '0'));
  openEditor(isBank ? 'Новый банк' : 'Новый счёт', fields, (s, d) => {
    const name = d.name.trim();
    if (!name) throw Error('Введите название.');
    const collection = isBank ? s.banks : s.accounts;
    if (
      collection.some(
        (x) =>
          x.name.toLowerCase() === name.toLowerCase() &&
          (isBank || (x.bankId === d.bank && x.currency === d.currency)),
      )
    )
      throw Error('Такое название уже есть.');
    collection.push(
      isBank
        ? { id: makeId(), name }
        : {
            id: makeId(),
            bankId: d.bank,
            name,
            currency: d.currency,
            opening: openingValue(d.opening),
          },
    );
  });
}
function operation(t, rule) {
  const linked =
    t?.pair &&
    state.transactions.find((x) => x.pair === t.pair && x.id !== t.id);
  const source = linked && BigInt(t.cents) > 0n ? linked : t;
  const dest = linked && source === linked ? t : linked;
  const initial = linked
    ? 'pair'
    : t && BigInt(t.cents) > 0n
      ? 'income'
      : 'expense';
  const kinds = linked
    ? [['pair', 'Перевод между счетами']]
    : [
        ['expense', 'Расход'],
        ['income', 'Доход'],
        ...(!t ? [['pair', 'Перевод между счетами']] : []),
      ];
  const fields =
    select('kind', 'Тип операции', kinds, initial) +
    select('account', 'Счёт', accounts(), source?.accountId || filter.account) +
    input(
      'date',
      'Дата',
      rule?.next || source?.date || dateToday(),
      'date',
      'required',
    ) +
    input('time', 'Время', source ? source.time || '' : nowMinute(), 'time') +
    input(
      'amount',
      'Сумма',
      source
        ? amountInput(
            BigInt(source.cents) < 0n ? -BigInt(source.cents) : source.cents,
          )
        : '',
      'text',
      'inputmode="decimal" required',
    ) +
    '<div id="pair-fields">' +
    (dest
      ? input('targetDate', 'Дата зачисления', dest.date, 'date', 'required') +
        input('targetTime', 'Время зачисления', dest.time || '', 'time')
      : '') +
    select('target', 'Куда', accounts(), dest?.accountId) +
    input(
      'received',
      'Зачислено в валюте получателя',
      dest ? amountInput(dest.cents) : '',
      'text',
      'inputmode="decimal"',
    ) +
    '</div>' +
    '<div id="category-field">' +
    select(
      'category',
      'Категория',
      Object.entries(categories),
      source?.category || 'other',
    ) +
    '</div>' +
    input(
      'description',
      'Описание',
      source?.description || '',
      'text',
      'maxlength="240"',
    );
  const rev = state.revision;
  openEditor(
    t ? 'Редактировать операцию' : 'Новая операция',
    fields + (!t && !rule ? scheduleFields() : ''),
    (s, d) => {
      if (t && s.revision !== rev)
        throw Error('Журнал изменился. Откройте операцию заново.');
      if (rule) {
        const current = s.schedules.find((r) => r.id === rule.id);
        if (!current || current.next !== rule.next)
          throw Error('Эта дата уже обработана.');
        saveOperation(s, d);
        current.next = nextDate(current);
      } else if (!t && d.unit) addSchedule(s, d);
      else saveOperation(s, d, source, dest);
    },
  );
  const f = $('#editor').elements;
  function sync() {
    const pair = f.kind.value === 'pair';
    $('#pair-fields').hidden = !pair;
    $('#category-field').hidden = pair;
    f.received.parentElement.hidden =
      f.account.value === f.target.value ||
      accountById(f.account.value).currency ===
        accountById(f.target.value).currency;
  }
  if (!dest)
    f.target.value =
      state.accounts.find((a) => a.id !== f.account.value)?.id ||
      f.account.value;
  if (rule) {
    for (const key of [
      'kind',
      'account',
      'amount',
      'received',
      'time',
      'description',
      'target',
      'category',
    ])
      if (f[key] && rule.form[key] != null) f[key].value = rule.form[key];
  }
  if (f.unit) {
    const toggle = () => {
      $('#repeat-options').hidden = !f.unit.value;
    };
    f.unit.onchange = toggle;
    toggle();
  }
  f.kind.onchange = f.account.onchange = f.target.onchange = sync;
  sync();
}
const labels = {
  new: 'Новая операция',
  review: 'Требует проверки',
  duplicate: 'Совпадение в выписке или журнале',
};
let batchJobs = [];
let syncing = false;
let queueError = '';
const device = await importDevice();
const deviceHeaders = { 'x-import-device': device };

async function batchApi(path = '', method = 'GET') {
  const response = await fetch('/api/batches' + path, {
    method,
    headers: deviceHeaders,
    cache: 'no-store',
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Очередь Batch недоступна.');
  return data;
}
function batchView() {
  const jobs = batchJobs.filter((j) => j.profile === profileId);
  const history = state.imports
    .filter((i) => i.batch)
    .slice()
    .reverse();
  const reports = [
    ...history.filter((i) => i.review?.length),
    ...history.filter((i) => !i.review?.length).slice(0, 5),
  ];
  if (!jobs.length && !reports.length && !queueError) return '';
  return (
    '<section class="card" id="batch-list"><h2>Выписки Batch</h2>' +
    (queueError ? '<p>' + esc(queueError) + '</p>' : '') +
    jobs
      .map(
        (j) =>
          '<p>' +
          esc(accountById(j.account)?.name) +
          ' · ' +
          (j.status === 'failed'
            ? 'Ошибка обработки. Можно закрыть задание и отправить файл заново. <button data-dismiss="' +
              esc(j.id) +
              '">Закрыть</button>'
            : j.status === 'ready'
              ? 'Получаем результат…'
              : 'В обработке…') +
          '</p>',
      )
      .join('') +
    reports
      .map(
        (i) =>
          '<p>' +
          esc(accountById(i.accountId)?.name) +
          ' · Добавлено: ' +
          esc(i.added) +
          ' · Совпадений: ' +
          esc(i.skipped) +
          (i.review?.length
            ? ' <button data-review-hash="' +
              esc(i.hash) +
              '" data-review-account="' +
              esc(i.accountId) +
              '">Проверить (' +
              esc(i.review.length) +
              ')</button>'
            : '') +
          '</p>' +
          (i.warnings || []).map((w) => '<p>' + esc(w) + '</p>').join(''),
      )
      .join('') +
    '</section>'
  );
}
async function syncBatches() {
  if (syncing || document.hidden || !navigator.onLine) return;
  syncing = true;
  let changed = false;
  try {
    batchJobs = await batchApi();
    queueError = '';
    for (const job of [...batchJobs]) {
      if (job.status !== 'ready') continue;
      try {
        const result = await batchApi('/' + job.id);
        await accessLedger(
          (s) => applyBatch(s, job.account, result),
          job.profile,
        );
        if (job.profile === profileId) changed = true;
        await batchApi('/' + job.id, 'POST');
        batchJobs = batchJobs.filter((j) => j.id !== job.id);
      } catch (error) {
        queueError = error.message;
      }
    }
  } catch {
    queueError =
      'Не удалось проверить очередь Batch. Повторим при подключении.';
  } finally {
    syncing = false;
  }
  if (changed) state = await accessLedger();
  if (page === 'import' && !draft) {
    const list = $('#batch-status');
    if (list) list.innerHTML = batchView();
  } else if (changed && !draft && !processing && !$('#dialog').open) render();
}

function importView() {
  if (!draft) {
    const bankAccounts = state.accounts.filter((a) => a.bankId);
    if (!bankAccounts.length)
      return '<section class="card"><h2>Счёт для выписки</h2><p class="empty">Добавьте банк и счёт, на который записать операции.</p><div class="actions"><button data-page="accounts">Перейти к счетам</button></div></section>';
    return `<div id="batch-status">${batchView()}</div><form id="upload" class="card"><h2>Банковская выписка</h2><p class="empty">Файл будет отправлен в OpenAI для распознавания. В Standard вы проверите строки сразу. В Batch новые операции добавятся автоматически, спорные останутся на проверку.</p><div class="controls">${select('account', 'Счёт для импорта', accounts(bankAccounts), importAccount)}${select(
      'mode',
      'Обработка',
      [
        ['standard', 'Standard · сразу'],
        ['batch', 'Batch · до 24 часов'],
      ],
      'standard',
    )}<label>Файл выписки<input required name="file" type="file" accept=".pdf,.csv,.tsv,.txt"></label></div><div class="actions"><button class="primary" ${processing ? 'disabled' : ''}>${processing ? 'Распознаём выписку…' : 'Распознать выписку'}</button></div></form>`;
  }
  return `<section class="card"><h2>Проверка операций</h2><p>${esc(accountLabel(accountById(draft.accountId)))} · ${draft.rows.length} строк</p>${draft.warnings.map((w) => `<p class="source">${esc(w)}</p>`).join('')}${draft.rows
    .map(
      (r, i) =>
        `<div class="review" data-row="${i}"><label class="check"><input type="checkbox" name="selected" ${r.selected ? 'checked' : ''}><span class="match-status">${labels[r.status]}</span> · строка ${i + 1}</label>${r.descriptionIncomplete ? '<p class="source">Неполное описание в выписке</p>' : ''}${r.issue ? `<p class="source">${esc(r.issue)}</p>` : ''}<div class="rowform">${input('date', 'Дата', r.date, 'date')}${input('time', 'Время', r.time, 'time')}${input('amount', 'Сумма со знаком', r.amount)}${select(
          'currency',
          'Валюта',
          Array.from(new Set([r.currency, ...currencies])).map((c) => [
            c,
            c || 'Уточните',
          ]),
          r.currency,
        )}${select('category', 'Категория', Object.entries(categories), r.category)}${input('description', 'Описание', r.description)}</div></div>`,
    )
    .join(
      '',
    )}<div class="actions"><button class="primary" data-action="confirm">${draft.batch ? 'Завершить проверку' : 'Сохранить выбранные'}</button><button data-action="cancel">${draft.batch ? 'Проверить позже' : 'Отменить импорт'}</button></div></section>`;
}
async function upload(form) {
  if (processing) return;
  const file = form.elements.file.files[0],
    account = accountById(form.elements.account.value);
  const batch = form.elements.mode.value === 'batch';
  importAccount = account.id;
  processing = true;
  render();
  message('');
  try {
    if (
      file.size > (file.name.toLowerCase().endsWith('.pdf') ? 8388608 : 65536)
    )
      throw Error('Файл слишком большой. Разделите выписку.');
    const reused = 'Этот файл уже сохранён для счёта.';
    const seen = (hash) =>
      state.imports.some((x) => x.accountId === account.id && x.hash === hash);
    if (crypto.subtle) {
      const hash = new Uint8Array(
        await crypto.subtle.digest('SHA-256', await file.arrayBuffer()),
      );
      if (
        seen(Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join(''))
      )
        throw Error(reused);
    }
    const response = await fetch('/api/statement', {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        ...(batch
          ? {
              ...deviceHeaders,
              'x-import-mode': 'batch',
              'x-profile': encodeURIComponent(profileId),
              'x-account': encodeURIComponent(account.id),
            }
          : {}),
        'x-account-currency': account.currency,
        'x-file-name':
          'statement.' +
          file.name
            .split('.')
            .pop()
            .replace(/[^a-z0-9]/gi, ''),
      },
      body: file,
    });
    if (response.status === 401) {
      localStorage.removeItem('tracker-session');
      location.reload();
      return;
    }
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    if (batch) {
      message(
        result.status === 'failed'
          ? 'Предыдущая отправка завершилась ошибкой. Закройте задание и повторите импорт.'
          : 'Выписка в очереди Batch.',
      );
      await syncBatches();
      return;
    }
    state = await accessLedger();
    if (seen(result.fileHash)) throw Error(reused);
    result.rows = classifyStatementRows(state, result.rows);
    const statuses = matchStatement(state.transactions, account, result.rows);
    draft = {
      ...result,
      accountId: account.id,
      revision: state.revision,
      rows: result.rows.map((r, i) => ({
        ...r,
        sourceKey:
          parseAmount(r.amount) && r.date && r.description
            ? transactionFingerprint({
                ...r,
                cents: String(parseAmount(r.amount)),
              })
            : '',
        status: statuses[i],
        selected: statuses[i] === 'new',
      })),
    };
  } finally {
    processing = false;
    render();
  }
}
document.addEventListener('input', (e) => {
  const row = e.target.closest('[data-row]');
  if (row)
    draft.rows[Number(row.dataset.row)][e.target.name] =
      e.target.type === 'checkbox' ? e.target.checked : e.target.value;
});
document.addEventListener('change', (e) => {
  const edited = e.target.closest('[data-row]');
  if (
    !edited ||
    !['currency', 'date', 'time', 'description', 'amount'].includes(
      e.target.name,
    )
  )
    return;
  const statuses = matchStatement(
    state.transactions,
    accountById(draft.accountId),
    draft.rows,
  );
  for (const el of document.querySelectorAll('[data-row]')) {
    const i = Number(el.dataset.row),
      row = draft.rows[i];
    if (statuses[i] === row.status) continue;
    row.status = statuses[i];
    // Changing a value can reveal a duplicate. Leave it for explicit review.
    if (row.status !== 'new') row.selected = false;
    el.querySelector('input[type=checkbox]').checked = row.selected;
    el.querySelector('.match-status').textContent = labels[row.status];
  }
});
$('#filters').addEventListener('change', (e) => {
  filter[e.target.name] = e.target.value;
  if (e.target.name === 'bank') filter.account = '';
  render();
});
document.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b || !state) return;
  try {
    if (b.dataset.dismiss) {
      await batchApi('/' + b.dataset.dismiss, 'POST');
      await syncBatches();
      return;
    }
    if (b.dataset.reviewHash) {
      state = await accessLedger();
      const item = state.imports.find(
        (i) =>
          i.hash === b.dataset.reviewHash &&
          i.accountId === b.dataset.reviewAccount,
      );
      if (!item?.review?.length) {
        render();
        return;
      }
      importAccount = item.accountId;
      const matches = matchStatement(
        state.transactions,
        accountById(item.accountId),
        item.review,
      );
      draft = {
        batch: true,
        fileHash: item.hash,
        accountId: item.accountId,
        warnings: item.warnings,
        revision: state.revision,
        rows: item.review.map((row, i) => ({
          ...row,
          status: matches[i] === 'duplicate' ? 'duplicate' : 'review',
          selected: false,
          sourceKey:
            parseAmount(row.amount) && row.date && row.description
              ? transactionFingerprint({
                  ...row,
                  cents: String(parseAmount(row.amount)),
                })
              : '',
        })),
      };
      render();
      return;
    }
    if (await extraAction(b)) return;
    if (b.dataset.page) {
      if (b.dataset.page === 'profiles') profileList = await profiles();
      page = b.dataset.page;
      message('');
      render();
    }
    if (b.id === 'close') $('#dialog').close();
    if (b.id === 'add' || b.dataset.edit)
      operation(state.transactions.find((t) => t.id === b.dataset.edit));
    if (['bank', 'account'].includes(b.dataset.action))
      namedForm(b.dataset.action);
    if (b.dataset.action === 'cancel') {
      draft = null;
      render();
    }
    if (b.dataset.action === 'confirm') {
      if (b.disabled) return;
      b.disabled = true;
      const submitted = {
        ...draft,
        rows: draft.rows.map((row) => ({ ...row })),
      };
      const saved = submitted.rows.filter((r) => r.selected).length;
      if (
        submitted.batch &&
        saved < submitted.rows.length &&
        !confirm(
          'Завершить проверку? Пропустить строк: ' +
            (submitted.rows.length - saved),
        )
      ) {
        b.disabled = false;
        return;
      }
      state = await accessLedger((s) => {
        if (s.revision !== submitted.revision)
          throw Error(
            'Журнал изменился во время проверки. Отмените импорт и откройте выписку заново.',
          );
        const account = s.accounts.find((a) => a.id === submitted.accountId);
        if (submitted.batch) finishBatchReview(s, account, submitted);
        else saveStatement(s, account, submitted);
      });
      draft = null;
      page = 'journal';
      Object.assign(filter, {
        from: '',
        to: '',
        bank: '',
        account: importAccount,
      });
      render();
      message('Сохранено операций: ' + saved);
    }
  } catch (error) {
    b.disabled = false;
    message(error.message);
  }
});
document.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    if (e.target.id === 'editor') {
      const submit = e.target.querySelector('.primary');
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        const data = Object.fromEntries(new FormData(e.target));
        if (profileSubmit) {
          await profileSubmit(data);
          return;
        }
        const save = editorSave;
        state = await accessLedger((s) => save(s, data));
      } finally {
        submit.disabled = false;
      }
      $('#dialog').close();
      render();
      message('Сохранено.');
    }
    if (e.target.id === 'upload') await upload(e.target);
  } catch (error) {
    if (e.target.id === 'editor') $('#error').textContent = error.message;
    else message(error.message || 'Не удалось обработать выписку.');
  }
});
async function refresh() {
  try {
    state = await accessLedger();
    render();
  } catch {
    message(
      'Не удалось открыть локальное хранилище. Проверьте настройки браузера.',
    );
  }
}
window.addEventListener('focus', () => {
  if (state && !draft && !processing && !$('#dialog').open && page !== 'import')
    refresh();
});
profileList = await profiles();
await refresh();
void syncBatches();
setInterval(syncBatches, 45000);
window.addEventListener('online', syncBatches);
document.addEventListener('visibilitychange', syncBatches);
setInterval(() => {
  if (
    !document.hidden &&
    !draft &&
    !processing &&
    !$('#dialog').open &&
    state?.schedules?.some((r) => isDue(r, localNow())) &&
    ['schedules', 'overview', 'journal', 'accounts'].includes(page)
  )
    refresh();
}, 60000);
if ('serviceWorker' in navigator)
  navigator.serviceWorker
    .register('/sw.js')
    .catch(() => message('Офлайн-режим недоступен в этом браузере.'));

function nowMinute() {
  return new Date().toTimeString().slice(0, 5);
}
function localNow() {
  return dateToday() + ' ' + nowMinute();
}
function openingValue(value) {
  const cents = parseAmount(value);
  if (cents === null)
    throw Error('Введите начальный остаток с точностью до сотых.');
  return String(cents);
}
function scheduleFields() {
  return (
    select('unit', 'Повторение', [
      ['', 'Однократно'],
      ['day', 'По дням'],
      ['week', 'По неделям'],
      ['month', 'По месяцам'],
    ]) +
    '<div id="repeat-options">' +
    input(
      'step',
      'Интервал (от даты первой операции)',
      '1',
      'number',
      'min="1" max="365"',
    ) +
    select('mode', 'При наступлении даты', [
      ['auto', 'Записать автоматически'],
      ['confirm', 'Запросить подтверждение'],
    ]) +
    '</div>'
  );
}
function scheduleView() {
  const units = { day: 'дн.', week: 'нед.', month: 'мес.' };
  return (
    '<section class="card"><div class="line"><h2>Расписание</h2><button data-action="schedule">Добавить</button></div>' +
    (state.schedules
      .map(
        (r) =>
          `<div class="line"><span><b>${esc(r.form.description || categories[r.form.category])}</b><br>${esc(r.form.amount)} ${esc(accountById(r.form.account).currency)} · каждые ${r.step} ${units[r.unit]}<br><small>Следующая дата · ${esc(r.next)} ${esc(r.form.time)} · ${r.mode === 'auto' ? 'автоматически' : 'с подтверждением'}</small></span><div>${r.mode === 'confirm' && isDue(r, localNow()) ? '<button data-approve="' + esc(r.id) + '">Проверить</button>' : ''}<button data-stop="${esc(r.id)}">Остановить</button></div></div>`,
      )
      .join('') || empty('Регулярных операций пока нет.')) +
    '</section>'
  );
}
function profileView() {
  return (
    '<section class="card"><h2>Профили на устройстве</h2>' +
    profileList
      .map(
        (p) =>
          `<div class="line"><strong>${esc(p.name)}</strong>${p.id === profileId ? 'Текущий профиль' : '<button data-profile="' + esc(p.id) + '">Открыть</button>'}</div>`,
      )
      .join('') +
    '<div class="actions"><button data-action="profile">Новый профиль</button><button data-action="backup">Скачать копию текущего профиля</button></div><button data-action="owner-names">Мои имена в выписках</button><label>Восстановить из копии<input id="restore-file" type="file" accept=".json,application/json"></label></section><section class="card"><h2>Вход в аккаунт</h2><div class="actions"><button data-signout="logout">Выйти</button><button data-signout="logout-all">Выйти на всех устройствах</button></div></section>'
  );
}
function switchProfile(id) {
  localStorage.setItem(profileStorageKey, id);
  location.assign('/?profile=' + encodeURIComponent(id));
}
function newProfileDialog(name = '', restored) {
  openEditor(
    restored ? 'Восстановить в новый профиль' : 'Новый профиль',
    (restored
      ? `<p>Счетов: ${restored.accounts.length} · операций: ${restored.transactions.length} · расписаний: ${restored.schedules.length}</p>`
      : '') +
      input('name', 'Имя профиля', name, 'text', 'maxlength="80" required'),
    null,
  );
  profileSubmit = async (data) =>
    switchProfile(await createProfile(data.name, restored));
}
document.addEventListener('change', async (e) => {
  if (e.target.id !== 'restore-file') return;
  try {
    const file = e.target.files[0];
    if (!file) return;
    const backup = JSON.parse(await file.text());
    const restored = readBackup(backup);
    newProfileDialog(backup.name.slice(0, 70) + ' (копия)', restored);
  } catch (error) {
    message(error.message);
  }
  e.target.value = '';
});
function linkDialog() {
  const available = state.transactions.filter((t) => !t.pair);
  const choices = (sign) =>
    available
      .filter((t) => BigInt(t.cents) * sign > 0n)
      .map((t) => {
        const a = accountById(t.accountId);
        return [
          t.id,
          [t.date, t.time, accountLabel(a), amountInput(t.cents), t.description]
            .filter(Boolean)
            .join(' · '),
        ];
      });
  const debit = choices(-1n),
    credit = choices(1n);
  if (!debit.length || !credit.length)
    throw Error('Для связи нужны списание и зачисление.');
  openEditor(
    'Связать две операции',
    select('debit', 'Списание', debit) + select('credit', 'Зачисление', credit),
    (s, d) => linkTransfer(s, d.debit, d.credit),
  );
}
async function extraAction(b) {
  const action = b.dataset.action;
  if (b.dataset.period) {
    const period = b.dataset.period;
    const start = new Date(dateToday() + 'T12:00:00Z');
    if (period === 'week')
      start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
    if (period === 'month') start.setUTCDate(1);
    filter.from = period === 'all' ? '' : start.toISOString().slice(0, 10);
    filter.to = period === 'all' ? '' : dateToday();
    render();
  } else if (b.dataset.profile) switchProfile(b.dataset.profile);
  else if (action === 'owner-names') {
    openEditor(
      'Мои имена в выписках',
      '<label>Имя владельца в каждом написании, по одному на строку<textarea name="names" rows="5" maxlength="3620">' +
        esc((state.ownerNames || []).join('\n')) +
        '</textarea></label><p>Для текущего профиля. При точном совпадении получателя или плательщика личный перевод получит категорию «Перевод между своими счетами».</p>',
      (s, d) => {
        const names = [
          ...new Set(
            d.names
              .split(/\r?\n/)
              .map((n) => n.trim())
              .filter(Boolean),
          ),
        ];
        if (names.length > 20 || names.some((n) => n.length > 180))
          throw Error('Не более 20 имён, до 180 символов каждое.');
        s.ownerNames = names;
      },
    );
  } else if (action === 'profile') newProfileDialog();
  else if (action === 'link') linkDialog();
  else if (action === 'schedule') {
    operation();
    const unit = $('#editor').elements.unit;
    unit.value = 'month';
    unit.onchange();
  } else if (action === 'backup') {
    const ledger = await accessLedger();
    const name = profileList.find((p) => p.id === profileId).name;
    const blob = new Blob(
      [JSON.stringify({ format: 'finance-tracker', version: 1, name, ledger })],
      { type: 'application/json' },
    );
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    anchor.download = 'finance-tracker-' + name + '-' + dateToday() + '.json';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 10000);
  } else if (b.dataset.opening) {
    const a = accountById(b.dataset.opening);
    openEditor(
      'Начальный остаток · ' + accountLabel(a),
      input('opening', 'Сумма', amountInput(a.opening || 0)),
      (s, d) => {
        s.accounts.find((x) => x.id === a.id).opening = openingValue(d.opening);
      },
    );
  } else if (b.dataset.approve)
    operation(
      null,
      state.schedules.find((r) => r.id === b.dataset.approve),
    );
  else if (b.dataset.stop) {
    if (confirm('Остановить будущие повторения?')) {
      state = await accessLedger((s) => {
        s.schedules = s.schedules.filter((r) => r.id !== b.dataset.stop);
      });
      render();
    }
  } else return false;
  return true;
}
