// Run: node scripts/check-customer-delivery.cjs
// A customer's newest Region / address decides her shipping fee and invoice header.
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
const { applyPricingConfig } = require('../lib/pricingConfig.ts');
const { groupShippingFee, latestContact } = require('../lib/calculations.ts');
applyPricingConfig(JSON.stringify({ shippingFees: { dubai: 30, 'western region': 45 }, shippingFeeDefault: 30 }));
const item = (id, extra = {}) => ({ id, minerName: 'Lu', grams: 1, clientRate: 100, currency: 'AED',
  modeOfPayment: 'COD', locationOfMiner: 'Local', status: 'Pending', ...extra });
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('PASS ' + name); };

ok('newest order Region wins over an older order without one', () => {
  const rows = [item(1, { dateOfLive: '2026-12-01' }), item(2, { dateOfLive: '2026-12-16', regions: 'Western Region' })];
  assert.equal(groupShippingFee(rows), 45);
});
ok('a zone named in the address counts when the Region names none', () => {
  assert.equal(groupShippingFee([item(1, { dateOfLive: '2026-12-01', clientAddress: 'Villa 3, Madinat Zayed, Western Region' })]), 45);
});
ok('the Region beats the address', () => {
  assert.equal(groupShippingFee([item(1, { dateOfLive: '2026-12-01', regions: 'Dubai', clientAddress: 'near Western Region office' })]), 30);
});
ok('invoice header shows the newest address and phone', () => {
  const c = latestContact([item(1, { dateOfLive: '2026-12-01', clientAddress: 'Old' }), item(2, { dateOfLive: '2026-12-16', clientAddress: 'New', clientNumber: '052' }), item(3, { dateOfLive: '2026-12-10' })]);
  assert.deepEqual(c, { address: 'New', phone: '052' });
});
console.log(n + ' checks passed');
