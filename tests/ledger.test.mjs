import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newLedger,
  validateTransaction,
  summarize,
  matchStatement,
  saveStatement,
  parseAmount,
  formatAmount,
  saveOperation,
} from '../public/ledger.mjs';

const account = { id: 'card1', currency: 'AMD' };
const row = (date, amount, description, bankRef = '') => ({
  date,
  amount,
  description,
  bankRef,
  currency: 'AMD',
  category: 'food',
});
const coffee = row('2026-12-05', '-800', 'Кафе');
function confirm(state, hash, rows) {
  const status = matchStatement(state.transactions, account, rows);
  saveStatement(state, account, {
    fileHash: hash,
    rows: rows.map((r, i) => ({ ...r, selected: status[i] === 'new' })),
  });
  return status;
}
test('15 ноября–15 декабря и 1–31 декабря: пересечение, пропущенная операция и одинаковые покупки', () => {
  const s = newLedger();
  confirm(s, 'first', [row('2026-11-15', '-25', 'Автобус'), coffee, coffee]);
  const next = [
    coffee,
    coffee,
    coffee,
    row('2026-12-02', '-100', 'Метро'),
    row('2026-12-31', '2000', 'Подарок'),
  ];
  assert.deepEqual(confirm(s, 'second', next), [
    'duplicate',
    'duplicate',
    'new',
    'new',
    'new',
  ]);
  assert.equal(s.transactions.length, 6);
  assert.equal(summarize(s.transactions).movement, -52500n);
  assert.throws(() => confirm(s, 'second', next), /уже сохранён/);
  assert.equal(s.transactions.length, 6);
});
test('ID банка имеет приоритет, счета независимы, похожие строки требуют проверки', () => {
  const s = newLedger();
  confirm(s, '1', [{ ...coffee, bankRef: 'ABC' }, coffee]);
  const changed = { ...coffee, description: 'Другое описание', bankRef: 'ABC' };
  assert.deepEqual(matchStatement(s.transactions, account, [coffee, changed]), [
    'duplicate',
    'duplicate',
  ]);
  assert.deepEqual(
    matchStatement(s.transactions, { ...account, id: 'card2' }, [coffee]),
    ['new'],
  );
  assert.deepEqual(
    matchStatement(s.transactions, account, [
      { ...coffee, description: 'Coffee shop' },
    ]),
    ['review'],
  );
  assert.deepEqual(
    matchStatement(s.transactions, account, [{ ...coffee, currency: 'EUR' }]),
    ['review'],
  );
  const single = s.transactions.slice(0, 1);
  assert.deepEqual(
    matchStatement(single, account, [{ ...coffee, bankRef: 'DEF' }]),
    ['new'],
  );
  assert.deepEqual(matchStatement([], account, [changed, changed]), [
    'new',
    'duplicate',
  ]);
});
test('исправленное описание сохраняет связь с исходной строкой', () => {
  const s = newLedger();
  confirm(s, '1', [coffee]);
  s.transactions[0].description = 'Исправлено';
  assert.deepEqual(
    matchStatement(s.transactions, account, [
      { ...coffee, description: 'КАФЕ' },
    ]),
    ['duplicate'],
  );
  assert.ok(s.transactions[0].sourceKey);
});
test('целые сотые, даты и исключение переводов из доходов и расходов', () => {
  assert.equal(parseAmount('9000000000000000.09'), 900000000000000009n);
  assert.equal(formatAmount(-5n, 'EUR'), '-0,05 EUR');
  assert.throws(() => validateTransaction({ ...coffee, date: '2026-02-30' }));
  assert.throws(() => validateTransaction({ ...coffee, amount: '0.001' }));
  const data = [
    ['0.10', 'salary'],
    ['0.20', 'salary'],
    ['-0.03', 'food'],
    ['-0.15', 'transfer'],
    ['0.15', 'transfer'],
  ].map(([amount, category]) =>
    validateTransaction({ ...coffee, amount, category }),
  );
  const { income, expenses, movement } = summarize(data);
  assert.deepEqual([income, expenses, movement], [30n, 3n, 27n]);
});
test('некорректная выбранная строка отменяет весь импорт', () => {
  const s = newLedger();
  assert.throws(() =>
    saveStatement(s, account, {
      fileHash: 'x',
      rows: [
        { ...coffee, selected: true },
        { ...coffee, currency: 'USD', selected: true },
      ],
    }),
  );
  assert.equal(s.transactions.length + s.imports.length, 0);
});

test('ручной перевод AMD → USD и правка обеих сторон', async () => {
  const s = newLedger();
  const form = {
    kind: 'pair',
    amount: '4000',
    received: '10.05',
    account: 'cash-AMD',
    target: 'cash-USD',
    date: coffee.date,
    description: 'Обмен',
  };
  saveOperation(s, form);
  assert.deepEqual(
    s.transactions.map((t) => t.cents),
    ['-400000', '1005'],
  );
  assert.equal(s.transactions[0].pair, s.transactions[1].pair);
  assert.equal(summarize(s.transactions).income, 0n);
  assert.equal(summarize(s.transactions).expenses, 0n);
  saveOperation(
    s,
    { ...form, amount: '5000', received: '12' },
    ...s.transactions,
  );
  assert.deepEqual(
    s.transactions.map((t) => t.cents),
    ['-500000', '1200'],
  );
  assert.throws(() => saveOperation(s, { ...form, target: 'cash-AMD' }));
  assert.throws(() => saveOperation(s, { ...form, received: '0' }));
  assert.equal(s.transactions.length, 2);
});

test('время различает покупки, старые строки без времени требуют проверки', () => {
  const s = newLedger();
  confirm(s, 'first', [{ ...coffee, time: '12:05' }]);
  assert.deepEqual(
    matchStatement(s.transactions, account, [
      { ...coffee, time: '13:05' },
      coffee,
      { ...coffee, time: '12:05' },
    ]),
    ['new', 'review', 'duplicate'],
  );
  assert.throws(() => validateTransaction({ ...coffee, time: '24:01' }));
});

test('Batch пересчитывает совпадения, применяет только новые строки и переживает повторную доставку', async () => {
  const { applyBatch, finishBatchReview } =
    await import('../public/ledger.mjs');
  const state = newLedger(),
    account = state.accounts[0];
  const row = {
    date: '2026-12-01',
    time: '',
    currency: 'AMD',
    description: 'Магазин',
    amount: '-350',
    category: 'food',
    bankRef: '',
    issue: '',
  };
  saveStatement(state, account, {
    fileHash: 'older',
    rows: [{ ...row, selected: true }],
  });
  const result = {
    fileHash: 'later',
    warnings: [],
    rows: [
      row,
      { ...row, description: 'Такси', amount: '-500' },
      { ...row, amount: '', issue: 'Не видна сумма' },
    ],
  };
  applyBatch(state, account.id, result);
  applyBatch(state, account.id, result);
  const receipt = state.imports.at(-1);
  assert.equal(state.transactions.length, 2);
  assert.equal(receipt.added, 1);
  assert.equal(receipt.skipped, 1);
  assert.equal(receipt.review.length, 1);
  finishBatchReview(state, account, {
    ...result,
    rows: [{ ...receipt.review[0], amount: '-400', selected: true }],
  });
  assert.equal(state.transactions.length, 3);
  assert.equal(receipt.review.length, 0);
  assert.equal(receipt.added, 2);
  applyBatch(state, account.id, {
    fileHash: 'warning',
    rows: [{ ...row, amount: '-802' }],
    warnings: ['Суммы неразборчивы'],
  });
  assert.equal(state.transactions.length, 3);
  assert.equal(state.imports.at(-1).review.length, 1);
});

test('Имена владельца действуют только в своём профиле; комиссии и обрезанное назначение учитываются отдельно', async () => {
  const { classifyStatementRows, applyBatch } =
    await import('../public/ledger.mjs');
  const s = newLedger(),
    a = s.accounts[0];
  s.ownerNames = ['Անի Կարենի Մանուկյան', 'ANI MANUKYAN'];
  const base = {
    date: '2026-12-01',
    time: '',
    amount: '-20',
    currency: 'AMD',
    category: 'other',
    bankRef: '',
    description: 'Անձնական փոխանցում',
    issue: '',
    ownershipUnclear: true,
  };
  const rows = [
    { ...base, transferParty: ' ani   manukyan ' },
    { ...base, transferParty: s.ownerNames[0] },
    { ...base, transferParty: 'A. MANUKYAN' },
    { ...base, category: 'fees', ownershipUnclear: false, transferParty: null },
    {
      ...base,
      description: 'Փոխկպ. հաշվից վճ/Lin',
      descriptionIncomplete: true,
      transferParty: s.ownerNames[0],
    },
    { ...base, ownershipUnclear: false, transferParty: 'Other Person' },
  ];
  const classified = classifyStatementRows(s, rows);
  assert.deepEqual(
    classified.map((r) => r.category),
    ['transfer', 'transfer', 'other', 'fees', 'other', 'other'],
  );
  assert.ok(classified[2].issue);
  assert.ok(classifyStatementRows(newLedger(), rows)[0].issue);
  assert.equal(classified[4].description, rows[4].description);
  assert.ok(
    classifyStatementRows(s, [{ ...rows[4], issue: 'Дата неразборчива' }])[0]
      .issue,
  );
  applyBatch(s, a.id, { fileHash: 'sample', warnings: [], rows });
  assert.equal(s.transactions.length, 5);
  assert.equal(s.imports[0].review.length, 1);
  assert.equal(s.transactions.filter((t) => t.descriptionIncomplete).length, 1);
});
