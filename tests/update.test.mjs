import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newLedger,
  saveOperation,
  linkTransfer,
  summarize,
  addSchedule,
  runDue,
  readBackup,
} from '../public/ledger.mjs';

const form = {
  kind: 'expense',
  date: '2028-01-31',
  time: '08:45',
  amount: '10',
  account: 'cash-AMD',
  description: 'Кофе',
  category: 'food',
  unit: 'month',
  mode: 'auto',
  step: 1,
};
test('ежемесячная операция: високосный февраль, возврат на 31-е, повторное открытие', () => {
  const s = newLedger();
  addSchedule(s, form);
  assert.ok(runDue(s, '2028-03-31 08:44'));
  assert.deepEqual(
    s.transactions.map((t) => t.date),
    ['2028-01-31', '2028-02-29'],
  );
  assert.ok(runDue(s, '2028-03-31 08:45'));
  assert.equal(runDue(s, '2028-03-31 09:00'), false);
  assert.equal(s.schedules[0].next, '2028-04-30');
});
test('двухнедельный перевод, подтверждение и восстановление графика', () => {
  const s = newLedger();
  const rule = {
    ...form,
    kind: 'pair',
    target: 'cash-USD',
    received: '0.05',
    unit: 'week',
    step: 2,
  };
  addSchedule(s, rule);
  addSchedule(s, { ...form, mode: 'confirm' });
  runDue(s, '2028-02-14 08:45');
  assert.equal(s.transactions.length, 4);
  const copy = readBackup(
    JSON.parse(
      JSON.stringify({
        format: 'finance-tracker',
        version: 1,
        name: 'Тест',
        ledger: s,
      }),
    ),
  );
  assert.equal(runDue(copy, '2028-02-14 08:45'), false);
  assert.deepEqual(copy.transactions, s.transactions);
  assert.equal(copy.schedules[1].next, '2028-01-31');
  copy.accounts.pop();
  copy.accounts.pop();
  assert.throws(() =>
    readBackup({
      format: 'finance-tracker',
      version: 1,
      name: 'Ошибка',
      ledger: copy,
    }),
  );
});
test('связь уже записанных сторон перевода сохраняет время каждой и движение по счетам', () => {
  const s = newLedger();
  saveOperation(s, form);
  saveOperation(s, {
    ...form,
    kind: 'income',
    time: '10:00',
    date: '2028-02-01',
    account: 'cash-USD',
    amount: '0.03',
  });
  const [a, b] = s.transactions;
  linkTransfer(s, a.id, b.id);
  assert.deepEqual(
    [a.time, b.time, b.date, a.pair === b.pair],
    ['08:45', '10:00', '2028-02-01', true],
  );
  assert.equal(s.transactions.length, 2);
  assert.throws(() => linkTransfer(s, a.id, b.id));
  const sums = summarize([a]);
  assert.equal(sums.expenses, 0n);
  assert.equal(sums.outgoing, -1000n);
  assert.equal(BigInt('2500') + sums.movement, 1500n);
});
