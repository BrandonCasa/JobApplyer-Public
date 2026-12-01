import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const baseline = process.argv[2] ?? execFileSync('git', ['rev-list', '--max-parents=0', 'HEAD'], { encoding: 'utf8' }).trim();
const list = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim().split(/\r?\n/);
const count = (source) => source.split(/\r?\n/).length - (source.endsWith('\n') ? 1 : 0);
function measure(paths, read) {
  const production = paths.filter((path) => /^(src\/.*\.tsx?|scripts\/.*\.py)$/.test(path) && !/(?:^|\/)test[^/]*\.py$|\.test\.|generated/.test(path));
  const tooling = paths.filter((path) => /^scripts\/.*\.(?:mjs|sh)$/.test(path));
  const schema = paths.filter((path) => /protocol\.schema\.json$/.test(path));
  return { production: production.reduce((sum, path) => sum + count(read(path)), 0), productionFiles: production.length, tooling: tooling.reduce((sum, path) => sum + count(read(path)), 0), generatedSchema: schema.reduce((sum, path) => sum + count(read(path)), 0) };
}
const before = measure(list(['ls-tree', '-r', '--name-only', baseline]), (path) => execFileSync('git', ['show', `${baseline}:${path}`], { encoding: 'utf8' }));
const after = measure(list(['ls-files', '--cached', '--others', '--exclude-standard']), (path) => readFileSync(path, 'utf8'));
console.log(JSON.stringify({ baseline, method: 'Physical lines including blank and comments; src TS/TSX plus scripts Python; exclude tests/generated. MJS/shell support and generated wire schema separately reconciled.', before, after, delta: after.production - before.production }, null, 2));
