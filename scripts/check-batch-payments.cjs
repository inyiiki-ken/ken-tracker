const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const Module = require('node:module');
const root = path.resolve(__dirname, '..');
const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
} });
const resolve = Module._resolveFilename;
Module._resolveFilename = function(name, ...args) { return resolve.call(this, name.startsWith('@/') ? path.join(root, name.slice(2)) : name, ...args); };
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText, filename);
const { buildAccounts, creditOverridePrefix } = require('../lib/accountsLedger.ts');
const { calcGroupBalance, calcTotalPaid } = require('../lib/calculations.ts');
const { applyPricingConfig } = require('../lib/pricingConfig.ts');
// Run: node scripts/check-batch-payments.cjs
// Payments recorded on a whole batch (mode 'batch'): no per-item shares.
const { applyBatchPayments, setKnownBatchPayments } = require('../lib/accountsLedger.ts');
const { attachShipmentPayments } = require('../lib/shipmentPayments.ts');
applyPricingConfig(JSON.stringify({ shippingFeeInternational: 450 }));
const item = (id, extra = {}) => ({ id, rowKey: 'k' + id, minerName: 'Mai', customerId: 'M1', grams: 1, clientRate: 100,
  itemDescription: 'Item ' + id, dateOfLive: '2026-11-20', status: 'For International Shipment', currency: 'AED',
  modeOfPayment: 'Bank Transfer AED', freeSf: 'TRUE', ...extra });
const pay = (id, amount, date, keys, extra = {}) => ({ id, mode: 'batch', accountKey: 'customer:M1', customerName: 'Mai', batchKey: 'pending',
  scope: 'shipment', amountAED: amount, date, method: 'Bank transfer', reference: '', createdAt: date + 'T10:00:00Z', createdBy: 'x',
  requestSignature: id, allocations: keys.map(k => ({ rowKey: k, amountAED: 0, description: k })), ...extra });
const acct = (rows, payments) => { const a = buildAccounts(rows, payments); assert.equal(a.length, 1); return a[0]; };
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('PASS ' + name); };

ok('batch payments stay on the batch and list each payment with its date', () => {
  const rows = [item(1), item(2), item(3)];
  const ps = [pay('p1', 100, '2026-11-14', ['k1', 'k2', 'k3']), pay('p2', 150, '2026-11-28', ['k1', 'k2', 'k3'])];
  const b = acct(rows, ps).batches[0];
  assert.equal(b.charges, 300);
  assert.equal(b.paid, 250);
  assert.equal(b.due, 50);
  assert.deepEqual(b.paymentLines.map(l => [l.date, l.amountAED]), [['2026-11-14', 100], ['2026-11-28', 150]]);
});

ok('cancelling an item lowers the total; the payment stays, nothing becomes cancelled credit', () => {
  const rows = [item(1), item(2), item(3, { status: 'Cancelled' })];
  const a = acct(rows, [pay('p1', 300, '2026-11-14', ['k1', 'k2', 'k3'])]);
  assert.equal(a.cancelledCredit, 0);
  assert.equal(a.batches[0].charges, 200);
  assert.equal(a.batches[0].paid, 300);
  assert.equal(a.batches[0].overpaid, 100);
  assert.equal(a.batches[0].creditAdded, 0, 'overpaid is not store credit automatically');
  assert.equal(a.credit, 0);
});

ok('adding an item to the batch raises the total; the payment still counts for the batch', () => {
  const rows = [item(1), item(2), item(4)];
  const b = acct(rows, [pay('p1', 200, '2026-11-14', ['k1', 'k2'])]).batches[0];
  assert.equal(b.charges, 300);
  assert.equal(b.paid, 200);
  assert.equal(b.due, 100);
});

ok('partial shipping: the shipped parcel is paid first, extra stays with items left behind', () => {
  const rows = [item(1, { status: 'Dispatched', shipmentId: 's1', dispatchDate: '2026-12-01T10:00:00Z' }), item(2), item(3)];
  const a = acct(rows, [pay('p1', 250, '2026-11-14', ['k1', 'k2', 'k3'])]);
  const shipped = a.batches.find(b => b.key === 's1'), pending = a.batches.find(b => b.key === 'pending');
  assert.equal(shipped.paid, 100);
  assert.equal(shipped.due, 0);
  assert.equal(pending.paid, 150);
  assert.equal(pending.due, 50);
});

ok('moving overpaid to store credit carries it to the next batch', () => {
  const rows = [item(1, { status: 'Dispatched', shipmentId: 's1', dispatchDate: '2026-12-01T10:00:00Z' }), item(2, { status: 'Reseller' })];
  const ps = [pay('p1', 150, '2026-11-14', ['k1'], { batchKey: 's1' })];
  const before = acct(rows, ps);
  assert.equal(before.batches[0].overpaid, 50);
  assert.equal(before.batches[1].due, 100);
  rows[0].storeCreditOverride = creditOverridePrefix(before.key, 's1') + '50';
  const after = acct(rows, ps);
  assert.equal(after.batches[0].overpaid, 0);
  assert.equal(after.batches[0].creditAdded, 50);
  assert.equal(after.batches[1].due, 50);
});

ok('a payment whose items were all cancelled stays with the unshipped batch', () => {
  const rows = [item(1, { status: 'Cancelled' }), item(2)];
  const a = acct(rows, [pay('p1', 100, '2026-11-14', ['k1'])]);
  assert.equal(a.batches[0].paid, 100);
  assert.equal(a.batches[0].due, 0);
});

ok('deleted batch payments and old shared payments keep their old behaviour', () => {
  const rows = [item(1), item(2)];
  const deleted = pay('p1', 200, '2026-11-14', ['k1', 'k2'], { deletedAt: '2026-12-08' });
  assert.equal(acct(rows, [deleted].filter(p => !p.deletedAt)).batches[0].paid, 0);
  const shared = { ...pay('p2', 200, '2026-11-14', ['k1', 'k2']), mode: undefined,
    allocations: [{ rowKey: 'k1', amountAED: 100, description: '' }, { rowKey: 'k2', amountAED: 100, description: '' }] };
  const attached = attachShipmentPayments(rows, [shared]);
  assert.equal(calcTotalPaid(attached[0]), 100);
  assert.equal(attachShipmentPayments(rows, [pay('p3', 200, '2026-11-14', ['k1', 'k2'])])[0].shipmentPaymentAED, 0);
});

ok('every item gets its part of the batch money, so one-item checks see it paid', () => {
  const rows = [item(1), item(2, { clientRate: 200 }), item(3, { status: 'Cancelled' })];
  const ps = [pay('p1', 250, '2026-11-14', ['k1', 'k2', 'k3'])];
  const out = applyBatchPayments(rows, ps);
  assert.equal(out[0].batchPaymentAED, 100);
  assert.equal(out[1].batchPaymentAED, 150);
  assert.equal(out[2].batchPaymentAED || 0, 0, 'cancelled item gets nothing');
  const full = applyBatchPayments(rows, [pay('p1', 320, '2026-11-14', ['k1', 'k2'])]);
  assert.equal(full[0].batchPaymentAED, 120, 'above the items sits on the first item');
  assert.equal(full[1].batchPaymentAED, 200);
  // Building the account from rows that already carry their parts counts the money once.
  setKnownBatchPayments(ps);
  assert.equal(buildAccounts(out)[0].batches[0].paid, 250);
  setKnownBatchPayments([]);
});

ok('Mai Mai example: 76 credit first, then 4 payments on Ready to ship, one item cancelled', () => {
  const rows = [
    item(1, { status: 'Delivered', shipmentId: 'b1', dispatchDate: '2026-11-04T10:00:00Z', clientRate: 1000 }),
    item(2, { clientRate: 32973, freeSf: 'PROMO:AED:450' }), item(3, { status: 'Cancelled', clientRate: 996 }),
    item(4, { status: 'Reseller', clientRate: 7813 }),
  ];
  rows[0].downpayment = '1000';
  const keys = ['k2', 'k3'];
  const ps = [pay('a', 5666, '2026-11-14', keys), pay('b', 5665, '2026-11-28', keys), pay('c', 11270, '2026-12-05', keys), pay('d', 11268, '2026-12-07', keys)];
  const first = acct(rows, ps);
  rows[0].storeCreditOverride = creditOverridePrefix(first.key, 'b1') + '76';
  const a = acct(rows, ps);
  const ready = a.batches.find(b => b.key === 'pending'), waiting = a.batches.find(b => b.key === 'pending:waiting');
  assert.equal(ready.charges, 33423);
  assert.equal(ready.paid, 33869);
  assert.equal(ready.creditUsed, 76, 'store credit is used first, before the payments');
  assert.equal(ready.overpaid, 522);
  assert.equal(ready.due, 0);
  assert.equal(a.cancelledCredit, 0);
  assert.equal(waiting.creditUsed, 0);
  assert.equal(waiting.due, 7813);
});

ok('statement lines: dated shared and batch payments, undated item payments apart', () => {
  const rows = [item(1, { downpayment: '30' }), item(2), item(3)];
  const shared = { ...pay('s', 100, '2026-10-01', []), mode: undefined, reference: 'GCash ref 123',
    allocations: [{ rowKey: 'k1', amountAED: 50, description: '' }, { rowKey: 'k2', amountAED: 50, description: '' }] };
  const batch = pay('b', 40, '2026-11-02', ['k1', 'k2', 'k3']);
  setKnownBatchPayments([shared, batch]);
  const b = buildAccounts(attachShipmentPayments(rows, [shared]))[0].batches[0];
  assert.deepEqual(b.statementLines.map(l => [l.date, l.amountAED, l.reference]), [['2026-10-01', 100, 'GCash ref 123'], ['2026-11-02', 40, '']]);
  assert.equal(b.itemPaid, 30);
  assert.equal(b.paid, 170);
  setKnownBatchPayments([]);
});

ok('a shared payment changed to whole batch ignores its old shares', () => {
  const rows = [item(1), item(2), item(3, { status: 'Cancelled' })];
  const converted = { ...pay('c', 300, '2026-10-01', []), allocations: ['k1', 'k2', 'k3'].map(k => ({ rowKey: k, amountAED: 100, description: k })) };
  const a = acct(attachShipmentPayments(rows, [converted]), [converted]);
  assert.equal(a.cancelledCredit, 0);
  assert.equal(a.batches[0].paid, 300);
  assert.equal(a.batches[0].overpaid, 100);
});

// Rosilly Tanate, 2 Jan 2027: 20 items under two customer IDs, joined by name only
// while one item was "Reseller". Moving it to For International Shipment split her
// in two, each half with the full payments and its own AED 450 shipping.
const rosilly = status => [
  ...Array.from({ length: 19 }, (_, i) => item(i + 1, { minerName: 'ROSILLY TANATE', customerId: 'R1', freeSf: '', locationOfMiner: 'International', clientRate: i ? 1000 : 4972 })),
  item(20, { minerName: 'ROSILLY TANATE', customerId: 'R2', freeSf: '', locationOfMiner: 'International', clientRate: 199, status }),
];
const rosillyPaid = [['2026-10-01', 2575], ['2026-10-07', 5099.64], ['2026-10-08', 2046], ['2026-11-15', 5100.63], ['2026-12-18', 5142.73], ['2026-12-31', 3559.25]]
  .map(([d, amt], i) => pay('r' + i, amt, d, Array.from({ length: 20 }, (_, k) => 'k' + (k + 1)), { accountKey: 'reseller:ROSILLY TANATE' }));

ok('moving the last Reseller item keeps one account: payments and shipping count once', () => {
  const b = acct(rosilly('For International Shipment'), rosillyPaid).batches;
  assert.equal(b.length, 1);
  assert.equal(b[0].records.length, 20);
  assert.equal(b[0].shipping, 450);
  assert.equal(b[0].charges, 23621);
  assert.equal(b[0].paid, 23523.25);
  assert.equal(b[0].due, 97.75);
  assert.equal(b[0].overpaid, 0);
  const rows = applyBatchPayments(rosilly('For International Shipment'), rosillyPaid);
  assert.equal(Math.round(rows.reduce((t, r) => t + (r.batchPaymentAED || 0), 0) * 100), 2352325);
  assert.equal(acct(rosilly('Reseller'), rosillyPaid).records.length, 20);
});

ok('an older shared payment also keeps its items in one account', () => {
  setKnownBatchPayments([{ ...rosillyPaid[0], mode: undefined }]);
  assert.equal(buildAccounts(rosilly('For International Shipment'), []).length, 1);
  setKnownBatchPayments([]);
});

ok('a payment whose items now sit under two different names counts on one account only', () => {
  const a = buildAccounts([item(1), item(2), item(3, { minerName: 'Ana', customerId: 'A1' })], [pay('p1', 250, '2026-11-14', ['k1', 'k2', 'k3'], { accountKey: 'reseller:OLD' })]);
  assert.equal(a.length, 2);
  assert.deepEqual(a.map(x => x.paid), [250, 0]);
});

ok('namesakes without a common payment stay separate; joined accounts keep hand-set credit', () => {
  const two = [item(1), item(2), item(3, { customerId: 'M2', status: 'Dispatched', shipmentId: 's1', dispatchDate: '2026-12-01T10:00:00Z', storeCreditOverride: creditOverridePrefix('customer:M2', 's1') + '40' })];
  assert.equal(buildAccounts(two, [pay('p1', 50, '2026-11-14', ['k1', 'k2'])]).length, 2);
  const a = acct(two, [pay('p1', 250, '2026-11-14', ['k1', 'k2', 'k3'])]);
  assert.equal(a.key, 'customer:M1');
  assert.equal(a.batches.find(b => b.key === 's1').creditOverride, 40);
});

ok('a payment whose items were deleted stays with the joined account', () => {
  const a = acct([item(1), item(2), item(3, { customerId: 'M2' })], [pay('p1', 50, '2026-11-14', ['k1', 'k3']), pay('p2', 30, '2026-11-15', ['gone'], { accountKey: 'customer:M2' })]);
  assert.equal(a.paid, 80);
});

console.log(n + ' batch payment checks passed.');
