import { accessLedger } from './storage.mjs';
import {
  categories,
  currencies,
  amountInput,
  formatAmount,
  parseAmount,
  saveOperation,
  summarize,
  makeId,
  matchStatement,
  saveStatement,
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
  journal: 'Журнал',
  accounts: 'Счета',
  import: 'Импорт выписки',
};
const filter = { from: '', to: '', bank: '', account: '' };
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
    .sort((a, b) => b.date.localeCompare(a.date));
}
function rowsHTML(rows) {
  return (
    rows
      .map(
        (t) =>
          `<button class="line tx" data-edit="${esc(t.id)}"><span><b>${esc(t.description)}</b><small>${esc(t.date)} · ${esc(categories[t.category])} · ${esc(accountLabel(accountById(t.accountId)))}</small></span><strong class="${BigInt(t.cents) > 0n ? 'positive' : ''}">${formatAmount(t.cents, accountById(t.accountId).currency)}</strong></button>`,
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
          ['Изменение', totals.movement],
        ];
        const spending = [...totals.spending].sort((a, b) =>
          a[1] === b[1] ? 0 : a[1] > b[1] ? -1 : 1,
        );
        return `<section class="card"><h2>${c}</h2><div class="grid">${cards.map(([label, value]) => `<div class="metric"><small>${label}</small><strong>${formatAmount(value, c)}</strong></div>`).join('')}</div>${spending.length ? '<h3 class="currency">Расходы по категориям</h3>' + spending.map(([key, value]) => `<div class="line"><span>${esc(categories[key])}</span><b>${formatAmount(value, c)}</b></div><div class="bar"><progress value="${(value * 100n) / totals.expenses}" max="100"></progress></div>`).join('') : ''}</section>`;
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
                  `<div class="line"><span>${esc(a.name)} · ${a.currency}</span><strong>${formatAmount(summarize(state.transactions.filter((t) => t.accountId === a.id)).movement, a.currency)}</strong></div>`,
              )
              .join('') || empty('Добавьте первый счёт в этом банке.')
          }</section>`,
      )
      .join('')
  );
}
function render() {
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
        : `<section class="card"><h2>Операции · ${rows.length}</h2>${rowsHTML(rows)}</section>`;
  } else
    $('#content').innerHTML =
      page === 'accounts' ? accountView() : importView();
}
function openEditor(title, fields, save) {
  $('#dialog-title').textContent = title;
  $('#fields').innerHTML = fields;
  $('#error').textContent = '';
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
        ));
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
        : { id: makeId(), bankId: d.bank, name, currency: d.currency },
    );
  });
}
function operation(t) {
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
    input('date', 'Дата', source?.date || dateToday(), 'date', 'required') +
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
    fields,
    (s, d) => {
      if (t && s.revision !== rev)
        throw Error('Журнал изменился. Откройте операцию заново.');
      saveOperation(s, d, source, dest);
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
  f.kind.onchange = f.account.onchange = f.target.onchange = sync;
  sync();
}
const labels = {
  new: 'Новая операция',
  review: 'Требует проверки',
  duplicate: 'Совпадение в выписке или журнале',
};
function importView() {
  if (!draft) {
    const bankAccounts = state.accounts.filter((a) => a.bankId);
    if (!bankAccounts.length)
      return '<section class="card"><h2>Счёт для выписки</h2><p class="empty">Добавьте банк и счёт, на который записать операции.</p><div class="actions"><button data-page="accounts">Перейти к счетам</button></div></section>';
    return `<form id="upload" class="card"><h2>Банковская выписка</h2><p class="empty">Файл будет отправлен в OpenAI для распознавания. Затем вы сможете проверить каждую строку.</p><div class="controls">${select('account', 'Счёт для импорта', accounts(bankAccounts), importAccount)}<label>Файл выписки<input required name="file" type="file" accept=".pdf,.csv,.tsv,.txt"></label></div><div class="actions"><button class="primary" ${processing ? 'disabled' : ''}>${processing ? 'Распознаём выписку…' : 'Распознать выписку'}</button></div></form>`;
  }
  return `<section class="card"><h2>Проверка операций</h2><p>${esc(accountLabel(accountById(draft.accountId)))} · ${draft.rows.length} строк</p>${draft.warnings.map((w) => `<p class="source">${esc(w)}</p>`).join('')}${draft.rows
    .map(
      (r, i) =>
        `<div class="review" data-row="${i}"><label class="check"><input type="checkbox" name="selected" ${r.selected ? 'checked' : ''}><span class="match-status">${labels[r.status]}</span> · строка ${i + 1}</label>${r.issue ? `<p class="source">${esc(r.issue)}</p>` : ''}<div class="rowform">${input('date', 'Дата', r.date, 'date')}${input('amount', 'Сумма со знаком', r.amount)}${select(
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
    )}<div class="actions"><button class="primary" data-action="confirm">Сохранить выбранные</button><button data-action="cancel">Отменить импорт</button></div></section>`;
}
async function upload(form) {
  if (processing) return;
  const file = form.elements.file.files[0],
    account = accountById(form.elements.account.value);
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
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    state = await accessLedger();
    if (seen(result.fileHash)) throw Error(reused);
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
    !['currency', 'date', 'description', 'amount'].includes(e.target.name)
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
    if (b.dataset.page) {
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
      const submitted = { ...draft, rows: draft.rows.map(row => ({ ...row })) };
      const saved = submitted.rows.filter((r) => r.selected).length;
      state = await accessLedger((s) => {
        if (s.revision !== submitted.revision)
          throw Error(
            'Журнал изменился во время проверки. Отмените импорт и откройте выписку заново.',
          );
        saveStatement(s, accountById(submitted.accountId), submitted);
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
await refresh();
if ('serviceWorker' in navigator)
  navigator.serviceWorker
    .register('/sw.js')
    .catch(() => message('Офлайн-режим недоступен в этом браузере.'));
