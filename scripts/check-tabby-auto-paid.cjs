// Run: node scripts/check-tabby-auto-paid.cjs
// Tabby orders count as paid once approved (For COD, Dispatched…), except shipping (SF stays as balance).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const Module = require('node:module');
const root = path.resolve(__dirname, '..');
const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key),
} });
const resolve = Module._resolveFilename;
Module._resolveFilename = function(name, ...args) { return resolve.call(this, name.startsWith('@/') ? path.join(root, name.slice(2)) : name, ...args); };
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText, filename);
const { cardMoneyLookup } = require('../lib/cardMoney.ts');
const { buildAccounts, applyBatchPayments } = require('../lib/accountsLedger.ts');
const { calcTotalPaid } = require('../lib/calculations.ts');
const item = (id, extra = {}) => ({ id, rowKey: 'k' + id, minerName: 'Lia', customerId: 'L1', grams: 1, clientRate: 100,
  itemDescription: 'Item ' + id, dateOfLive: '2026-11-20', currency: 'AED', modeOfPayment: 'Tabby', tabbyIncluded: 'Yes',
  regions: 'Dubai', locationOfMiner: 'Local', status: 'Dispatched', dispatchDate: '2026-12-09', shipmentId: 'S1', ...extra });
const batchOf = rows => buildAccounts(rows)[0].batches[0];
const pay = (id, amountAED, method, rowKeys) => ({ id, accountKey: 'x', customerName: 'Lia', batchKey: 'S1', scope: 'shipment', amountAED, date: '2026-12-09',
  method, reference: '', createdAt: '2026-12-09T10:00:00Z', createdBy: 't', requestSignature: '', mode: 'batch',
  allocations: rowKeys.map(k => ({ rowKey: k, amountAED: 0, description: '' })) });
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('PASS ' + name); };

ok('dispatched Tabby items are paid, shipping stays as balance', () => {
  const rows = [item(1), item(2)];
  const b = batchOf(rows);
  assert.ok(b.shipping > 0);
  assert.equal(b.tabbyAuto, 200);
  assert.equal(b.paid, 200);
  assert.equal(b.due, b.shipping);
  const line = b.statementLines.find(l => l.method === 'Tabby (auto)');
  assert.equal(line.amountAED, 200);
  assert.equal(line.date, '2026-12-09');
  const m = cardMoneyLookup(rows)(rows);
  assert.equal(m.tabby, 200);
  assert.equal(m.due, b.shipping);
});

ok('still Pending for Tabby: nothing is counted', () => {
  const rows = [item(1, { status: 'Pending for Tabby', dispatchDate: '', shipmentId: '' }), item(2, { modeOfPayment: 'COD (Dubai)' })];
  const pending = buildAccounts(rows)[0].batches.find(b => b.pending);
  assert.equal(pending.tabbyAuto, 0);
  assert.equal(pending.paid, 0);
});

ok('approved and set to For COD: items paid, card says SF to collect', () => {
  const rows = [item(1, { status: 'For COD', dispatchDate: '', shipmentId: '' })];
  const b = batchOf(rows);
  assert.equal(b.tabbyAuto, 100);
  assert.equal(b.due, b.shipping);
  const m = cardMoneyLookup(rows)(rows);
  assert.equal(m.sfOnly, true);
});

ok('delivered Tabby items stay paid', () => {
  assert.equal(batchOf([item(1, { status: 'Delivered' })]).tabbyAuto, 100);
});

ok('cancelled Tabby item is not counted', () => {
  const b = batchOf([item(1), item(2, { status: 'Cancelled' })]);
  assert.equal(b.tabbyAuto, 100);
});

ok('only the Tabby items are covered, a COD item stays to collect', () => {
  const rows = [item(1), item(2, { modeOfPayment: 'COD (Dubai)' })];
  const b = batchOf(rows);
  assert.equal(b.tabbyAuto, 100);
  assert.equal(b.due, 100 + b.shipping);
});

ok('a downpayment already on the item is not counted twice', () => {
  const b = batchOf([item(1, { downpayment: '40' })]);
  assert.equal(b.tabbyAuto, 60);
  assert.equal(b.paid, 100);
});

ok('a Tabby payment staff entered on the batch is not counted twice', () => {
  const rows = [item(1), item(2)];
  const b = buildAccounts(rows, [pay('p1', 200, 'Tabby', ['k1', 'k2'])])[0].batches[0];
  assert.equal(b.tabbyAuto, 0);
  assert.equal(b.paid, 200);
  assert.equal(b.due, b.shipping);
  assert.equal(b.overpaid, 0);
});

ok('a bank payment for the shipping fee clears the balance', () => {
  const rows = [item(1)];
  const ship = batchOf(rows).shipping;
  const b = buildAccounts(rows, [pay('p2', ship, 'Bank Transfer', ['k1'])])[0].batches[0];
  assert.equal(b.due, 0);
  assert.equal(b.overpaid, 0);
});

ok('other screens see the Tabby items as paid', () => {
  const out = applyBatchPayments([item(1), item(2)], []);
  assert.equal(calcTotalPaid(out[0]), 100);
  assert.equal(calcTotalPaid(out[1]), 100);
  const back = applyBatchPayments([{ ...out[0], status: 'Pending for Tabby', dispatchDate: '', shipmentId: '' }], []);
  assert.equal(calcTotalPaid(back[0]), 0);
});
console.log(`${n} checks passed`);
