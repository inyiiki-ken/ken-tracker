// Run: node scripts/check-suki-card.cjs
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
const S = require('../lib/suki.ts');
const { qrMatrix } = require('../lib/qr.ts');

const cfg = S.parseSukiConfig(JSON.stringify({ start: '2027-01-01', rewards: [{ n: 3, text: 'Gift' }], mc: { '18K': 25, SP: 30, EF: 35 } }));
const row = (id, grams, extra = {}) => ({ id, minerName: 'Ana Cruz', customerId: 'CUST-1', category: 'Gold Normal', tog: '18K', itemDescription: '18K RING',
  grams, status: 'Picked Up', dateOfLive: '2027-01-05', deliveredDate: '2027-01-05T10:00:00', ...extra });
const card = (extra = {}) => ({ key: 'CUST-1', name: 'Ana Cruz', phone: '', createdAt: '', createdBy: '', fixes: [], given: [], removed: [], log: [], ...extra });
const state = (records, { cards = [], reseller = false, due = () => 0, config = cfg } = {}) =>
  S.buildSuki({ records, cfg: config, cards, isReseller: () => reseller, dueOf: due }).get('CUST-1');
const count = (...a) => state(...a).count;

// 5 g = 1 stamp, same day added together, the rest is not saved for another day.
assert.equal(count([row(1, 4.99)]), 0);
assert.equal(count([row(1, 5)]), 1);
assert.equal(count([row(1, 3), row(2, 2)]), 1);
assert.equal(count([row(1, 4), row(2, 4, { deliveredDate: '2027-01-06T10:00:00' })]), 0);
assert.equal(count([row(1, 12)]), 2);
assert.equal(count([row(1, 80)]), 10);
// Only pick ups marked Picked Up and walk-ins, from the start date, fully paid.
assert.equal(count([row(1, 10, { status: 'For Pick Up' })]), 0);
assert.equal(count([row(1, 10, { status: 'Delivered' })]), 0);
assert.equal(count([row(1, 10, { status: 'Delivered', modeOfSale: 'In-Store' })]), 2);
assert.equal(count([row(1, 10, { deliveredDate: '2026-12-31T10:00:00', dateOfLive: '2026-12-31' })]), 0);
assert.equal(count([row(1, 10)], { due: () => 100 }), 0);
assert.equal(count([row(1, 10)], { config: S.parseSukiConfig('') }), 0);
// No silver, no bars, per piece only with its weight, nothing for resellers.
assert.equal(count([row(1, 10, { category: 'Silver Normal', tog: 'S-925', itemDescription: 'SILVER RING' })]), 0);
assert.equal(count([row(1, 10, { itemDescription: 'GOLD BAR 10G' })]), 0);
assert.equal(count([row(1, 10)], { reseller: true }), 0);
// Fixes by hand, a removed reseller rate starts again from 0, a full card stays full.
assert.equal(count([row(1, 10)], { cards: [card({ fixes: [{ at: '2027-01-06T00:00:00Z', day: '2027-01-06', by: 'x', n: -1, why: 'y' }] })] }), 1);
const removed = [{ id: 'CR-0001', at: '2027-01-05T12:00:00Z', day: '2027-01-05', by: 'x', why: 'y' }];
assert.equal(count([row(1, 50), row(2, 5, { deliveredDate: '2027-01-07T10:00:00' })], { cards: [card({ removed })] }), 1);
assert.equal(count([], { cards: [card({ unlock: { id: 'CR-0001', day: '2027-01-05', by: 'x' } })] }), 10);
// A card kept under the name still belongs to the customer once she has an ID.
assert.equal(state([row(1, 5)], { cards: [card({ key: 'anacruz', phone: '0501112222' })] }).phone, '0501112222');
// Reseller price: that day's gold rate + making charge.
assert.equal(S.sukiRate({ category: 'Gold Normal' }, ['', 400, 0], cfg), 425);
assert.equal(S.sukiRate({ category: 'Gold Normal' }, ['', 0, 0], cfg), 0);
// Merging keeps the first link and never reuses the other reseller ID.
const m = S.mergeCards(card({ links: ['a'], unlock: { id: 'CR-0001', day: 'd', by: 'x' } }), card({ links: ['b'], phone: '050', unlock: { id: 'CR-0002', day: 'd', by: 'x' } }));
assert.deepEqual([m.links, m.unlock.id, m.phone, S.nextSukiId([m], 'CR')], [['a', 'b'], 'CR-0001', '050', 'CR-0003']);
assert.equal(S.waNumber('050 123 4567'), '971501234567');
assert.equal(S.waNumber('+63 917 123 4567'), '639171234567');
assert.equal(S.waNumber('12'), '');
// QR: the size for the text, finder squares in three corners.
const qr = qrMatrix('https://ken-tracker-olive.vercel.app/card/crown-ab12/AbCdEfGh12345678');
assert.equal(qr.length, 37);
for (const [x, y] of [[0, 0], [30, 0], [0, 30]]) assert.ok(qr[y][x] && qr[y + 3][x + 3] && !qr[y + 1][x + 1]);
// Gold rates: each carat its own, several a day, saved sales never repriced.
const mc = { ...cfg, mc: { '18K': 25, SP: 30, EF: 35, '24K': 8 } };
const g = ['14:00', 380, 430];
assert.deepEqual([{ category: 'Gold Normal', tog: '18K' }, { category: 'Special Price' }, { category: 'Special Price EF', tog: '18K' }, { category: 'Gold Bar', tog: '24K' },
  { category: 'Gold Normal', tog: '24K' }, { category: 'Gold Normal', tog: '22K' }, { category: 'Per PC', tog: '18K' }].map(i => S.sukiRate(i, g, mc)), [405, 410, 415, 438, 438, 0, 0]);
assert.equal(S.sukiRate({ category: 'Gold Bar', tog: '24K' }, g, cfg), 0);
assert.equal(S.sukiRate({ category: 'Gold Bar', tog: '24K' }, ['', 380, 0], mc), 0);
const Rt = require('../lib/ratesStore.ts');
const day = '2027-01-05';
Rt.saveRatesForDate(day, { ...Rt.DEFAULT_RATES, goldRate: 370 });
assert.deepEqual(Rt.goldTimesFor(day), []);
Rt.lockRatesForDate(day);
assert.deepEqual(Rt.goldTimesFor(day), [['', 370, 0]]);
Rt.setGoldTimes(day, [['09:00', 375, 420], ['14:05', 380, 430]]);
assert.equal(Rt.getRatesForDate(day).goldRate, 380);
Rt.saveRatesForDate(day, Rt.getRatesForDate(day)); // what Add Client does
assert.equal(Rt.goldTimesFor(day).length, 2);
Rt.addGoldRate(day, 380, 430);
assert.equal(Rt.goldTimesFor(day).length, 2);
assert.equal(Rt.clock12('14:05') + Rt.clock12('00:30'), '2:05 PM12:30 AM');

console.log('Suki card rules: ok');
