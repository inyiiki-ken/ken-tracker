// Run: node scripts/check-card-money.cjs
// Dispatch card amounts come from the Accounts ledger (total, paid, balance / COD).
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
const { buildAccounts } = require('../lib/accountsLedger.ts');
const item = (id, extra = {}) => ({ id, rowKey: 'k' + id, minerName: 'Mai', customerId: 'M1', grams: 1, clientRate: 100,
  itemDescription: 'Item ' + id, dateOfLive: '2026-11-20', currency: 'AED', modeOfPayment: 'COD (Dubai)', freeSf: 'TRUE',
  status: 'Dispatched', dispatchDate: '2026-12-09', shipmentId: 'S1', ...extra });
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('PASS ' + name); };

ok('COD card shows what the courier collects, same as Accounts', () => {
  const rows = [item(1), item(2, { downpayment: '50' })];
  const m = cardMoneyLookup(rows)(rows);
  const b = buildAccounts(rows)[0].batches[0];
  assert.equal(m.total, b.charges);
  assert.equal(m.total, 200);
  assert.equal(m.paid, 50);
  assert.equal(m.due, 150);
  assert.equal(m.cod, true);
  assert.equal(m.partial, false);
});

ok('fully paid bank transfer card has nothing due', () => {
  const rows = [item(1, { modeOfPayment: 'Bank Transfer AED', amountReceived: '100' })];
  const m = cardMoneyLookup(rows)(rows);
  assert.equal(m.due, 0);
  assert.equal(m.paid, 100);
  assert.equal(m.cod, false);
});

ok('card holding part of a parcel is flagged', () => {
  const rows = [item(1), item(2)];
  const m = cardMoneyLookup(rows)([rows[0]]);
  assert.equal(m.partial, true);
  assert.equal(m.total, 200);
});

ok('cancelled items have no amounts', () => {
  const rows = [item(1, { status: 'Cancelled' })];
  assert.equal(cardMoneyLookup(rows)(rows), null);
});
console.log(`${n} checks passed`);
