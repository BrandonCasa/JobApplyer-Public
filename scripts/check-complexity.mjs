import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import ts from 'typescript-api';
const root = resolve(process.argv.includes('--capture-baseline') ? 'tmp/baseline-src' : '.');
function identify(path, start) {
  const source = readFileSync(resolve(root, path), 'utf8');
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const offset = tree.getPositionOfLineAndCharacter(start.line - 1, start.column - 1);
  let target;
  const visit = (node) => { if (node.pos <= offset && node.end >= offset) { if (ts.isFunctionLike(node)) target = node; ts.forEachChild(node, visit); } };
  visit(tree);
  if (!target) throw new Error(`Cannot identify complexity diagnostic ${path}:${start.line}`);
  if (target.name) return target.name.getText(tree);
  const parent = target.parent;
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) return parent.name.getText(tree);
  if (ts.isCallExpression(parent)) {
    const label = parent.arguments.find(ts.isStringLiteral)?.text;
    if (label) return `${parent.expression.getText(tree)}:${label}`;
  }
  let owner = parent;
  while (owner && !ts.isFunctionDeclaration(owner) && !ts.isMethodDeclaration(owner)) owner = owner.parent;
  return `${owner?.name?.getText(tree) ?? 'module'}:${source.split(/\r?\n/)[start.line - 1].trim()}`;
}
const biome = spawnSync(process.execPath, [resolve('node_modules/@biomejs/biome/bin/biome'), 'lint', '--only=complexity/noExcessiveCognitiveComplexity', '--reporter=json', '--max-diagnostics=none', 'src', 'tests'], { cwd: root, encoding: 'utf8' });
const diagnostics = JSON.parse(biome.stdout).diagnostics;
const measured = {};
for (const entry of diagnostics) {
  if (entry.category !== 'lint/complexity/noExcessiveCognitiveComplexity') throw new Error(entry.message);
  const path = entry.location.path.replaceAll('\\', '/');
  measured[`${path}::${identify(path, entry.location.start)}`] = Number(/complexity of (\d+)/.exec(entry.message)[1]);
}
const ruff = spawnSync('uv', ['run', '--frozen', 'ruff', 'check', '--select', 'C901', '--output-format', 'json', resolve(root, 'scripts')], { encoding: 'utf8' });
for (const entry of JSON.parse(ruff.stdout)) {
  const match = /`([^`]+)` is too complex \((\d+)/.exec(entry.message) ?? /'([^']+)' is too complex \((\d+)/.exec(entry.message);
  if (!match) throw new Error(entry.message);
  measured[`${relative(root, entry.filename).replaceAll('\\', '/')}::${match[1]}`] = Number(match[2]);
}
if (process.argv.includes('--capture-baseline')) {
  writeFileSync('docs/complexity-baseline.json', JSON.stringify({ source: 'code baseline', measured }, null, 2) + '\n');
  console.log('Immutable baseline complexity captured');
} else {
  const baseline = JSON.parse(readFileSync('docs/complexity-baseline.json', 'utf8')).measured;
  const exceptions = existsSync('docs/complexity-exceptions.json') ? JSON.parse(readFileSync('docs/complexity-exceptions.json', 'utf8')) : {};
  const failures = [];
  for (const [key, score] of Object.entries(measured)) {
    const exception = exceptions[key];
    if (exception && (!exception.reason || !exception.owner || !exception.review)) throw new Error(`Incomplete complexity exception: ${key}`);
    const renamed = { 'src/main/transition-service.ts::answerNow': 'src/main/transition-service.ts::answer', 'src/main/transition-service.ts::jobNow': 'src/main/transition-service.ts::job' };
    const allowed = exception?.maximum ?? baseline[renamed[key] ?? key] ?? (key.includes('.py::') ? 10 : 15);
    if (score > allowed) failures.push(`${key}: ${score} > ${allowed}`);
  }
  if (failures.length) throw new Error(failures.join('\n'));
  console.log('Biome 15 / Ruff C901 10 per-function complexity ratchet passed');
}
