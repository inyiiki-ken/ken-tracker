// Run: node scripts/check-server-imports.cjs
// A server file that calls a function from a "use client" file fails only in the
// real app ("... is not a function"). This finds such imports before a release.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(f, 'utf8');
const isClient = f => /^\s*["']use client["']/.test(read(f));
const find = (name, from) => {
  const base = name.startsWith('@/') ? path.join(root, name.slice(2)) : name.startsWith('.') ? path.resolve(path.dirname(from), name) : '';
  return base && ['.ts', '.tsx', '/index.ts'].map(e => base + e).find(f => fs.existsSync(f));
};
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const files = [...walk(path.join(root, 'lib/google-sheets')), ...walk(path.join(root, 'app/card')), ...walk(path.join(root, 'app/api'))].filter(f => /\.tsx?$/.test(f) && !isClient(f));
const bad = [];
for (const file of files) {
  const src = read(file);
  for (const s of ts.createSourceFile(file, src, ts.ScriptTarget.Latest).statements) {
    if (!ts.isImportDeclaration(s) || !s.importClause || s.importClause.isTypeOnly) continue;
    const target = find(s.moduleSpecifier.text, file);
    if (!target || !isClient(target)) continue;
    const names = [s.importClause.name, ...(s.importClause.namedBindings?.elements ?? []).filter(e => !e.isTypeOnly).map(e => e.name)].filter(Boolean).map(n => n.text);
    // Types imported without "type" are fine; values start with a small letter or are ALL_CAPS. Components (.tsx) may be rendered.
    const values = names.filter(n => /^[a-z]|^[A-Z0-9_]+$/.test(n));
    if (values.length) bad.push(`${path.relative(root, file)} uses ${values.join(', ')} from ${path.relative(root, target)} ("use client")`);
  }
}
if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
console.log(`Server imports: ok (${files.length} files)`);
