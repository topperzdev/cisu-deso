const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const TEST_DIR = __dirname;
const files = fs.readdirSync(TEST_DIR)
  .filter(name => /^test_.*\.js$/.test(name))
  .sort();

let failures = 0;
const started = Date.now();

for (const file of files) {
  const res = spawnSync(process.execPath, [path.join(TEST_DIR, file)], {
    cwd: path.resolve(TEST_DIR, '..'),
    encoding: 'utf8'
  });
  const passed = res.status === 0;
  if (!passed) failures++;
  const out = String(res.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  const err = String(res.stderr || '').trim();
  const summary = out.length ? out[out.length - 1] : (passed ? 'OK' : 'FALHOU');
  console.log(`${passed ? 'PASS' : 'FAIL'} ${file} :: ${summary}`);
  if (!passed) {
    if (err) console.log(err.split(/\r?\n/).slice(0, 12).join('\n'));
    if (out.length) console.log(out.slice(-12).join('\n'));
  }
}

const seconds = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\n${files.length} arquivo(s) de teste, ${failures} falha(s), ${seconds}s`);
process.exit(failures ? 1 : 0);
