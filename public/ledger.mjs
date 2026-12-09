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

export function validateTransaction({ date, amount, description, category }) {
  const cents = parseAmount(amount);
  if (!validDate(date)) throw new Error('Укажите действительную дату.');
  if (!cents) throw new Error('Укажите ненулевую сумму с точностью до сотых.');
  if (!description?.trim() || description.trim().length > 240) {
    throw new Error('Введите описание длиной до 240 символов.');
  }
  if (!Object.hasOwn(categories, category))
    throw new Error('Выберите категорию.');
  return {
    date,
    cents: String(cents),
    description: description.trim(),
    category,
  };
}

export function summarize(transactions) {
  let income = 0n;
  let expenses = 0n;
  let movement = 0n;
  const spending = new Map();
  for (const transaction of transactions) {
    const cents = BigInt(transaction.cents);
    movement += cents;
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
  return { income, expenses, movement, spending };
}

export function transactionFingerprint(row) {
  return JSON.stringify([
    row.date,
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
        t.date === row.date &&
        t.cents === String(cents),
    );
    return possible || row.issue ? 'review' : 'new';
  });
}

export function saveStatement(state, account, draft) {
  if (
    state.imports.some(
      (x) => x.accountId === account.id && x.hash === draft.fileHash,
    )
  )
    throw new Error('Этот файл уже сохранён для счёта.');
  const refs = new Set(
    state.transactions
      .filter((t) => t.accountId === account.id && t.bankRef)
      .map((t) => t.bankRef),
  );
  const result = draft.rows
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
        id: makeId(),
        accountId: account.id,
        bankRef: r.bankRef,
        sourceKey: r.sourceKey || transactionFingerprint(entry),
      };
    });
  if (!result.length) throw new Error('Выберите хотя бы одну операцию.');
  state.transactions.push(...result);
  state.imports.push({ accountId: account.id, hash: draft.fileHash });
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
      id: dest?.id || makeId(),
      accountId: d.target,
      cents: String(received),
      pair: first.pair,
    });
  }
  for (const update of updates) {
    const i = s.transactions.findIndex((x) => x.id === update.id);
    if (i < 0) s.transactions.push(update);
    else s.transactions[i] = update;
  }
}
