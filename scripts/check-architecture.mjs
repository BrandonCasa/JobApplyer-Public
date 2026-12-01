import { isBuiltin } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, globSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import ts from 'typescript-api';

const root = process.cwd();
const paths = globSync(['src/**/*.ts', 'src/**/*.tsx', 'scripts/**/*.py', 'tests/**/*.ts', 'tests/**/*.tsx']).map((path) => path.replaceAll('\\', '/'));

const baselinePath = 'docs/typing-baseline.json';
function escapeIdentities(path, source) {
  const identities = [];
  const compact = (text) => text.replace(/\s+/g, ' ').trim();
  if (path.endsWith('.py')) {
    for (const line of source.split(/\r?\n/))
      for (const match of line.matchAll(/\bAny\b|\bcast\s*\(|#\s*(?:type:\s*ignore|pyright:\s*ignore)/g)) identities.push(`${match[0]}:${compact(line)}`);
    return identities;
  }
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  for (const match of source.matchAll(/[^\n]*@ts-(?:ignore|nocheck)[^\n]*|[^\n]*biome-ignore[^\n]*(?:any|assert)[^\n]*/g)) identities.push(compact(match[0]));
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) identities.push(`any:${compact(node.parent.getText(tree))}`);
    if (ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node) || (ts.isAsExpression(node) && node.type.getText(tree) !== 'const')) identities.push(compact(node.getText(tree)));
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return identities;
}
function escapes(path, source) { return escapeIdentities(path, source).length; }
if (process.argv.includes('--capture-baseline')) {
  const sourceRef = process.argv[process.argv.indexOf('--capture-baseline') + 1];
  if (!sourceRef) throw new Error('Supply a Git revision after --capture-baseline');
  const counts = {};
  const identities = {};
  for (const path of paths) {
    try { const source = execFileSync('git', ['show', `${sourceRef}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); identities[path] = escapeIdentities(path, source); counts[path] = identities[path].length; }
    catch { /* New files have zero grandfathered typing escapes. */ }
  }
  writeFileSync(baselinePath, JSON.stringify({ source: sourceRef, owner: 'JobApplyer maintainers', removal: 'Retire debt as each owned slice is replaced; no increases permitted', counts, identities }, null, 2) + '\n');
}
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
const violations = [];
const graph = new Map();
export function importViolation(path, dependency) {
  if (/^src\/(shared|renderer)\//.test(path) && (isBuiltin(dependency) || dependency === 'electron' || /(?:^|\/)main(?:\/|$)/.test(dependency))) return 'privileged dependency';
  if (/^src\/main\//.test(path) && /(?:^|\/)renderer(?:\/|$)/.test(dependency)) return 'main-to-renderer import';
  if (/^src\/shared\//.test(path) && /(?:^|\/)renderer(?:\/|$)/.test(dependency)) return 'shared-to-renderer import';
  return null;
}
function dynamicViolation(path, node, tree) {
  if (!ts.isCallExpression(node) || !/^src\/(renderer|shared)\//.test(path)) return null;
  const call = node.expression.getText(tree);
  if (['require', 'eval'].includes(call)) return `prohibited dynamic call: ${call}`;
  if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const dependency = node.arguments[0];
    if (!dependency || !ts.isStringLiteral(dependency) || importViolation(path, dependency.text) || !dependency.text.startsWith('.')) return 'unreviewed dynamic import';
  }
  return null;
}
for (const path of paths) {
  const source = readFileSync(path, 'utf8');
  const count = escapes(path, source);
  const remaining = [...(baseline.identities[path] ?? [])];
  for (const identity of escapeIdentities(path, source)) {
    const index = remaining.indexOf(identity);
    if (index < 0) violations.push(`${path}: untracked typing escape: ${identity.slice(0, 200)}`);
    else remaining.splice(index, 1);
  }
  if (count > (baseline.counts[path] ?? 0)) violations.push(`${path}: typing escapes ${count} exceed baseline ${baseline.counts[path] ?? 0}`);
  if (!path.startsWith('src/') || path.endsWith('.py')) continue;
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const dependencies = [];
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const name = node.moduleSpecifier.text;
      const issue = importViolation(path, name);
      if (issue) violations.push(`${path}: ${issue}: ${name}`);
      if (name.startsWith('.')) {
        const base = resolve(dirname(path), name);
        const target = [base + '.ts', base + '.tsx', resolve(base, 'index.ts')].find(existsSync);
        if (target) dependencies.push(relative(root, target).replaceAll('\\', '/'));
      }
    }
    const dynamic = dynamicViolation(path, node, tree);
    if (dynamic) violations.push(`${path}: ${dynamic}`);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  graph.set(path, dependencies);

}
const visited = new Set();
const walk = (path, chain) => {
  if (chain.includes(path)) { violations.push(`Import cycle: ${[...chain, path].join(' -> ')}`); return; }
  if (visited.has(path)) return;
  visited.add(path);
  for (const target of graph.get(path) ?? []) walk(target, [...chain, path]);
};
for (const path of graph.keys()) walk(path, []);
// Negative controls exercise the same detector, not a separate imitation.
for (const [path, dependency] of [['src/shared/bad.ts', 'node:fs'], ['src/shared/bad.ts', 'fs/promises'], ['src/renderer/bad.ts', '../../main/store'], ['src/main/bad.ts', '../renderer/App']])
  if (!importViolation(path, dependency)) throw new Error('Architecture negative control did not fail');
if (escapes('bad.ts', 'let unsafe: any; const value = unsafe as string;') !== 2) throw new Error('Typing negative control failed');
const invalid = ts.createSourceFile('bad.ts', "const view = lazy(() => import('./View')); eval('unsafe'); require('fs/promises'); import('node:fs');", ts.ScriptTarget.Latest, true);
let dynamicFailures = 0;
const inspectInvalid = (node) => { if (dynamicViolation('src/renderer/bad.ts', node, invalid)) dynamicFailures++; ts.forEachChild(node, inspectInvalid); };
inspectInvalid(invalid);
if (dynamicFailures !== 3) throw new Error('Dynamic boundary negative control failed');
if (escapeIdentities('bad.ts', 'value as string')[0] === escapeIdentities('bad.ts', 'other as string')[0]) throw new Error('Escape identity replacement negative control failed');
if (violations.length) throw new Error(violations.join('\n'));
console.log('Import direction, cycles, privileged boundaries, typing baseline and negative controls passed');
