const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const files = fs.readdirSync(__dirname).filter((name) => /^test-.*\.cjs$/.test(name)).sort();
let failures = 0;
for (const name of files) {
  const result = spawnSync(process.execPath, ['--require', path.join(__dirname, 'helpers/register-mini-program.cjs'), path.join(__dirname, name)], { cwd: root, encoding: 'utf8', timeout: 30000 });
  if (result.status !== 0) { failures++; process.stderr.write('FAIL ' + name + '\n' + (result.stdout || '') + (result.stderr || '') + (result.error ? result.error.message + '\n' : '')); }
  else process.stdout.write('PASS ' + name + '\n');
}
console.log(`${files.length - failures}/${files.length} checks passed`);
process.exitCode = failures ? 1 : 0;
