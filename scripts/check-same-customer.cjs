// Run: node scripts/check-same-customer.cjs
// Same customer under two pages (MAI MAI under 3RD and AMBIE): moving one card finds the other.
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
const { findLeftBehind, customerGroupsBySlot, personKeyOf, slotOf } = require('../lib/sameCustomer.ts');
const row = (id, name, page, status, extra = {}) => ({ id, minerName: name, page, status, dateOfLive: '2026-12-01',
  modeOfPayment: 'Bank Transfer (International)', regions: 'JAPAN', locationOfMiner: 'International', ...extra });
const keyOf = personKeyOf(undefined);
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('PASS ' + name); };

const reseller = [
  row(1, 'MAI MAI', 'AMBIE', 'Reseller'), row(2, 'MAI MAI', 'AMBIE', 'Reseller'),
  row(3, 'MAI MAI', '3RD', 'Reseller'), row(4, 'Mai-Mai ', '3RD', 'Reseller'),
  row(5, 'JANINE', '3RD', 'Reseller'),
];
ok('moving AMBIE card to International finds 3RD items', () => {
  const lb = findLeftBehind(reseller, [reseller[0]], 'For International Shipment', keyOf, [1, 2]);
  assert.equal(lb.length, 1);
  assert.deepEqual(lb[0].items.map(r => r.id).sort(), [3, 4]);
  assert.equal(lb[0].byGroup[0].group, '3RD');
});
ok('nothing when every item is moved', () => {
  assert.equal(findLeftBehind(reseller, reseller.slice(0, 4), 'For International Shipment', keyOf).length, 0);
});
ok('cancelling never asks', () => {
  assert.equal(findLeftBehind(reseller, [reseller[0]], 'Cancelled', keyOf, [1, 2]).length, 0);
});
ok('same box (For Pullout) never asks', () => {
  const intl = reseller.map(r => ({ ...r, status: 'For International Shipment' }));
  assert.equal(findLeftBehind(intl, [intl[0]], 'For Pullout', keyOf, [1, 2]).length, 0);
});
ok('chip counts other pages', () => {
  const g = customerGroupsBySlot(reseller, keyOf).get('reseller').get(keyOf('MAI MAI'));
  assert.equal(g.get('3RD'), 2); assert.equal(g.get('AMBIE'), 2);
});
const shipped = [
  row(10, 'MAI MAI', 'AMBIE', 'Dispatched', { dispatchDate: '2026-12-09' }),
  row(11, 'MAI MAI', '3RD', 'Dispatched', { dispatchDate: '2026-12-09' }),
  row(12, 'MAI MAI', '3RD', 'Dispatched', { dispatchDate: '2026-11-20' }),
];
ok('Dispatched to Delivered finds the same parcel under 3RD, not an older parcel', () => {
  const lb = findLeftBehind(shipped, [shipped[0]], 'Delivered', keyOf);
  assert.deepEqual(lb.flatMap(x => x.items.map(r => r.id)), [11]);
  assert.notEqual(slotOf(shipped[1]), slotOf(shipped[2]));
});
ok('learnt misspelling counts as the same customer', () => {
  const mem = { profiles: new Map(), aliasTo: new Map([['maymay', 'maimai']]) };
  const k = personKeyOf(mem);
  const rows = [row(20, 'MAI MAI', 'AMBIE', 'Reseller'), row(21, 'MAY MAY', '3RD', 'Reseller')];
  assert.equal(findLeftBehind(rows, [rows[0]], 'For International Shipment', k).length, 1);
});
ok('Admin: Pending under AMBIE set to Reseller finds Pending under 3RD', () => {
  const rows = [row(30, 'MAI MAI', 'AMBIE', 'Pending'), row(31, 'MAI MAI', '3RD', 'Pending'), row(32, 'MAI MAI', '3RD', 'Waiting for Downpayment')];
  const lb = findLeftBehind(rows, [rows[0]], 'Reseller', keyOf);
  assert.deepEqual(lb.flatMap(x => x.items.map(r => r.id)), [31]);
});
console.log(`${n} checks passed`);
