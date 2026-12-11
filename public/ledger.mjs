export const currencies = ['AMD', 'USD', 'EUR'];
export const categories = {
  food: 'Продукты',
  dining: 'Кафе и рестораны',
  transport: 'Транспорт',
  home: 'Дом и коммунальные',
  shopping: 'Покупки',
  health: 'Здоровье',
  entertainment: 'Развлечения',
  fees: 'Комиссии',
  salary: 'Зарплата',
  transfer: 'Перевод между своими счетами',
  other: 'Другое',
};

export function newLedger() {
  return {
    schedules: [],
    banks: [],
    accounts: currencies.map((currency) => ({
      id: 'cash-' + currency,
      bankId: null,
      name: 'Наличные',
      currency,
    })),
    transactions: [],
    imports: [],
  };
}

export function parseAmount(value) {
  const match = String(value)
    .trim()
    .match(/^([+-]?)(\d{1,16})(?:[.,](\d{1,2}))?$/);
  if (!match) return null;
  const cents =
    BigInt(match[2]) * 100n + BigInt((match[3] ?? '').padEnd(2, '0'));
  return match[1] === '-' ? -cents : cents;
}

export function amountInput(value) {
  const cents = BigInt(value);
  const magnitude = cents < 0n ? -cents : cents;
  return (
    (cents < 0n ? '-' : '') +
    magnitude / 100n +
    '.' +
    String(magnitude % 100n).padStart(2, '0')
  );
}

export function formatAmount(value, currency) {
  const [whole, fractional] = amountInput(value).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f');
  return (
    grouped +
    (fractional === '00' ? '' : ',' + fractional) +
    '\u00a0' +
    currency
  );
}

export function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date))
    return false;
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date;
}

export function validateTransaction({
  date,
  time = '',
  amount,
  description,
  category,
}) {
  const cents = parseAmount(amount);
  if (time && !validTime(time)) throw Error('Укажите время в формате ЧЧ:ММ.');
  if (!validDate(date)) throw new Error('Укажите действительную дату.');
  if (!cents) throw new Error('Укажите ненулевую сумму с точностью до сотых.');
  if (!description?.trim() || description.trim().length > 240) {
    throw new Error('Введите описание длиной до 240 символов.');
  }
  if (!Object.hasOwn(categories, category))
    throw new Error('Выберите категорию.');
  return {
    date,
    time: time || '',
    cents: String(cents),
    description: description.trim(),
    category,
  };
}

export function summarize(transactions) {
  let income = 0n;
  let expenses = 0n;
  let movement = 0n,
    incoming = 0n,
    outgoing = 0n;
  const spending = new Map();
  for (const transaction of transactions) {
    const cents = BigInt(transaction.cents);
    movement += cents;
    if (cents > 0n) incoming += cents;
    else outgoing += cents;
    if (transaction.category === 'transfer') continue;
    if (cents > 0n) {
      income += cents;
    } else {
      expenses -= cents;
      spending.set(
        transaction.category,
        (spending.get(transaction.category) ?? 0n) - cents,
      );
    }
  }
  return { income, expenses, movement, spending, incoming, outgoing };
}

export function transactionFingerprint(row) {
  return JSON.stringify([
    row.date,
    ...(row.time ? [row.time] : []),
    row.cents,
    row.description.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' '),
  ]);
}

export function matchStatement(transactions, account, rows) {
  const existing = transactions.filter((t) => t.accountId === account.id);
  const used = new Set();
  const matches = rows.map(() => '');
  const seenRefs = new Set();
  // Reserve explicit IDs first so a row without a reference cannot consume their match.
  rows.forEach((row, i) => {
    if (!row.bankRef || row.currency !== account.currency) return;
    const match = existing.find((t) => t.bankRef === row.bankRef);
    if (match || seenRefs.has(row.bankRef)) matches[i] = 'duplicate';
    if (match) used.add(match.id);
    seenRefs.add(row.bankRef);
  });
  return rows.map((row, i) => {
    if (matches[i]) return matches[i];
    const cents = parseAmount(row.amount);
    if (
      !cents ||
      !validDate(row.date) ||
      !row.description.trim() ||
      row.currency !== account.currency
    )
      return 'review';
    const key = transactionFingerprint({ ...row, cents: String(cents) });
    const eligible = (t) =>
      !(row.bankRef && t.bankRef && t.bankRef !== row.bankRef);
    const exact = existing.find(
      (t) =>
        !used.has(t.id) &&
        eligible(t) &&
        (t.sourceKey === key || transactionFingerprint(t) === key),
    );
    if (exact) {
      used.add(exact.id);
      return 'duplicate';
    }
    const possible = existing.some(
      (t) =>
        !used.has(t.id) &&
        eligible(t) &&
        (!t.time || !row.time || t.time === row.time) &&
        t.date === row.date &&
        t.cents === String(cents),
    );
    return possible || row.issue ? 'review' : 'new';
  });
}

function normalizeName(name) {
  return name.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
}

export function classifyStatementRows(state, rows) {
  const names = new Set((state.ownerNames || []).map(normalizeName));
  return rows.map((row) => {
    if (row.descriptionIncomplete) return { ...row, category: 'other' };
    if (row.category !== 'other') return row;
    if (row.transferParty && names.has(normalizeName(row.transferParty)))
      return { ...row, category: 'transfer' };
    if (row.ownershipUnclear) {
      const question = row.transferParty
        ? 'Проверьте, ваш ли это счёт. Получатель или плательщик: ' +
          row.transferParty
        : 'Проверьте, был ли это перевод между вашими счетами.';
      return { ...row, issue: [row.issue, question].filter(Boolean).join(' ') };
    }
    return row;
  });
}

export function saveStatement(state, account, draft) {
  if (
    state.imports.some(
      (x) => x.accountId === account.id && x.hash === draft.fileHash,
    )
  )
    throw new Error('Этот файл уже сохранён для счёта.');
  appendRows(state, account, draft.rows);
  state.imports.push({ accountId: account.id, hash: draft.fileHash });
}

function appendRows(state, account, rows) {
  const refs = new Set(
    state.transactions
      .filter((t) => t.accountId === account.id && t.bankRef)
      .map((t) => t.bankRef),
  );
  const result = rows
    .filter((r) => r.selected)
    .map((r) => {
      if (r.currency !== account.currency)
        throw new Error('Проверьте валюту каждой выбранной строки.');
      if (r.bankRef && refs.has(r.bankRef))
        throw new Error(
          'Этот банковский ID уже встречается. Снимите выбор с повторной строки.',
        );
      if (r.bankRef) refs.add(r.bankRef);
      const entry = validateTransaction(r);
      return {
        ...entry,
        ...(r.descriptionIncomplete && { descriptionIncomplete: true }),
        id: makeId(),
        accountId: account.id,
        bankRef: r.bankRef,
        sourceKey: r.sourceKey || transactionFingerprint(entry),
      };
    });
  if (!result.length) throw new Error('Выберите хотя бы одну операцию.');
  state.transactions.push(...result);
}

export function applyBatch(state, accountId, result) {
  if (
    state.imports.some(
      (i) => i.hash === result.fileHash && i.accountId === accountId,
    )
  )
    return;
  const account = state.accounts.find((a) => a.id === accountId);
  if (!account) throw Error('Исходный счёт Batch не найден.');
  const rows = classifyStatementRows(state, result.rows);
  const matches = matchStatement(state.transactions, account, rows);
  const ready = [],
    review = [];
  rows.forEach((row, i) => {
    if (matches[i] === 'duplicate') return;
    if (matches[i] === 'review' || result.warnings.length) review.push(row);
    else ready.push({ ...row, selected: true });
  });
  if (ready.length) appendRows(state, account, ready);
  state.imports.push({
    accountId,
    hash: result.fileHash,
    batch: true,
    added: ready.length,
    skipped: result.rows.length - ready.length - review.length,
    review,
    warnings: result.warnings,
  });
}

export function finishBatchReview(state, account, draft) {
  const item = state.imports.find(
    (i) => i.accountId === account.id && i.hash === draft.fileHash && i.batch,
  );
  if (!item?.review?.length) throw Error('Проверка уже завершена.');
  const count = draft.rows.filter((r) => r.selected).length;
  if (count) appendRows(state, account, draft.rows);
  item.added += count;
  item.review = [];
}

export function makeId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

export function saveOperation(s, d, source, dest) {
  const amount = parseAmount(d.amount);
  if (amount === null || amount <= 0n)
    throw Error('Введите положительную сумму.');
  const pair = d.kind === 'pair';
  const category = pair ? 'transfer' : d.category;
  const description = d.description.trim() || categories[category];
  const entry = validateTransaction({
    date: d.date,
    time: d.time,
    amount: amountInput(d.kind === 'income' ? amount : -amount),
    category,
    description,
  });
  const first = {
    ...source,
    ...entry,
    id: source?.id || makeId(),
    accountId: d.account,
  };
  const updates = [first];
  if (pair) {
    if (d.account === d.target) throw Error('Выберите два разных счёта.');
    const same =
      s.accounts.find((a) => a.id === d.account).currency ===
      s.accounts.find((a) => a.id === d.target).currency;
    const received = same ? amount : parseAmount(d.received);
    if (!received || received <= 0n) throw Error('Укажите сумму зачисления.');
    first.pair = source?.pair || makeId();
    updates.push({
      ...dest,
      ...entry,
      date: d.targetDate || d.date,
      time: d.targetTime ?? entry.time,
      description: dest?.description ?? entry.description,
      id: dest?.id || makeId(),
      accountId: d.target,
      cents: String(received),
      pair: first.pair,
    });
  }
  for (const update of updates) {
    const i =
      source || dest ? s.transactions.findIndex((x) => x.id === update.id) : -1;
    if (i < 0) s.transactions.push(update);
    else s.transactions[i] = update;
  }
}

export function validTime(time) {
  return typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
}

export function linkTransfer(state, debitId, creditId) {
  const debit = state.transactions.find((t) => t.id === debitId);
  const credit = state.transactions.find((t) => t.id === creditId);
  if (
    !debit ||
    !credit ||
    debit.pair ||
    credit.pair ||
    BigInt(debit.cents) >= 0n ||
    BigInt(credit.cents) <= 0n ||
    debit.accountId === credit.accountId
  )
    throw Error('Выберите свободные списание и зачисление с разных счетов.');
  const currency = (id) => state.accounts.find((a) => a.id === id).currency;
  if (
    currency(debit.accountId) === currency(credit.accountId) &&
    -BigInt(debit.cents) !== BigInt(credit.cents)
  )
    throw Error('Для одной валюты суммы перевода должны совпадать.');
  debit.pair = credit.pair = makeId();
  debit.category = credit.category = 'transfer';
}

export function nextDate(rule) {
  const date = new Date(rule.next + 'T12:00:00Z');
  const step = rule.step;
  if (rule.unit === 'month') {
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + step + 1, 0);
    date.setUTCDate(
      Math.min(date.getUTCDate(), Number(rule.form.date.slice(-2))),
    );
  } else
    date.setUTCDate(date.getUTCDate() + step * (rule.unit === 'week' ? 7 : 1));
  return date.getUTCFullYear() > 9999 ? null : date.toISOString().slice(0, 10);
}
export function addSchedule(state, form) {
  if (
    !['day', 'week', 'month'].includes(form.unit) ||
    !['auto', 'confirm'].includes(form.mode) ||
    !Number.isInteger(Number(form.step)) ||
    Number(form.step) < 1 ||
    Number(form.step) > 365
  )
    throw Error('Введите интервал от 1 до 365.');
  saveOperation({ ...state, transactions: [] }, form);
  state.schedules.push({
    id: makeId(),
    form,
    unit: form.unit,
    step: Number(form.step),
    mode: form.mode,
    next: form.date,
  });
}
export function isDue(rule, now) {
  return !!rule.next && rule.next + ' ' + (rule.form.time || '00:00') <= now;
}
export function runDue(state, now) {
  let changed = false;
  for (const rule of state.schedules ?? []) {
    while (rule.mode === 'auto' && isDue(rule, now)) {
      saveOperation(state, { ...rule.form, date: rule.next });
      rule.next = nextDate(rule);
      changed = true;
    }
  }
  return changed;
}

export function readBackup(file) {
  const fail = () => {
    throw Error('Файл содержит неполные или несовместимые данные профиля.');
  };
  if (
    file?.format !== 'finance-tracker' ||
    file.version !== 1 ||
    typeof file.name !== 'string'
  )
    fail();
  const s = file.ledger;
  if (
    s?.ownerNames !== undefined &&
    (!Array.isArray(s.ownerNames) ||
      s.ownerNames.length > 20 ||
      !s.ownerNames.every(
        (n) => typeof n === 'string' && n.trim().length > 0 && n.length <= 180,
      ))
  )
    fail();

  const integer = (v) => typeof v === 'string' && /^-?\d{1,18}$/.test(v);
  const text = (v) => typeof v === 'string' && v.length > 0;
  for (const key of ['banks', 'accounts', 'transactions', 'schedules']) {
    if (!Array.isArray(s?.[key])) fail();
    const ids = new Set();
    for (const x of s[key]) {
      if (!x || !text(x.id) || ids.has(x.id)) fail();
      ids.add(x.id);
    }
  }
  const account = (id) => s.accounts.some((a) => a.id === id);
  if (!s.accounts.length || s.banks.some((b) => !text(b.name))) fail();
  for (const a of s.accounts) {
    if (
      !text(a.name) ||
      !currencies.includes(a.currency) ||
      !integer(a.opening ?? '0') ||
      (a.bankId !== null && !s.banks.some((b) => b.id === a.bankId))
    )
      fail();
  }
  const pairs = new Map();
  for (const t of s.transactions) {
    if (!integer(t.cents) || !account(t.accountId)) fail();
    validateTransaction({ ...t, amount: amountInput(t.cents) });
    if (t.pair) {
      if (!text(t.pair)) fail();
      if (!pairs.has(t.pair)) pairs.set(t.pair, []);
      pairs.get(t.pair).push(t);
    }
  }
  for (const entries of pairs.values()) {
    if (
      entries.length !== 2 ||
      entries[0].accountId === entries[1].accountId ||
      BigInt(entries[0].cents) * BigInt(entries[1].cents) >= 0n ||
      entries.some((t) => t.category !== 'transfer')
    )
      fail();
  }
  if (
    !Array.isArray(s.imports) ||
    s.imports.some((i) => !i || !account(i.accountId) || !text(i.hash))
  )
    fail();
  for (const receipt of s.imports.filter((i) => i.batch)) {
    if (
      !Number.isSafeInteger(receipt.added) ||
      receipt.added < 0 ||
      !Number.isSafeInteger(receipt.skipped) ||
      receipt.skipped < 0 ||
      !Array.isArray(receipt.warnings) ||
      !receipt.warnings.every((w) => typeof w === 'string') ||
      !Array.isArray(receipt.review) ||
      receipt.review.length > 1000 ||
      !receipt.review.every(
        (row) =>
          row &&
          [
            'bankRef',
            'issue',
            'time',
            'date',
            'amount',
            'category',
            'description',
            'currency',
          ].every((k) => typeof row[k] === 'string'),
      )
    )
      fail();
  }
  for (const r of s.schedules) {
    if (
      (r.next !== null && !validDate(r.next)) ||
      !r.form ||
      !account(r.form.account) ||
      !['income', 'expense', 'pair'].includes(r.form.kind) ||
      (r.form.kind === 'pair' && !account(r.form.target)) ||
      !Number.isInteger(r.step)
    )
      fail();
    addSchedule(
      { ...s, schedules: [] },
      { ...r.form, unit: r.unit, step: r.step, mode: r.mode },
    );
  }
  return { ...s, revision: 0 };
}
