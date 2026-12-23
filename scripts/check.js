const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const TEXT_EXTS = new Set(['.gs', '.js', '.sql', '.md', '.html', '.css', '.json', '.yml', '.yaml', '.txt']);
const errors = [];
let textCount = 0;
let syntaxCount = 0;

function fail(file, message) {
  errors.push(`${path.relative(ROOT, file).replace(/\\/g, '/')}: ${message}`);
}

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name));
      continue;
    }
    if (!entry.isFile()) continue;
    const file = path.join(dir, entry.name);
    if (!TEXT_EXTS.has(path.extname(entry.name).toLowerCase())) continue;
    checkText(file);
  }
}

function checkText(file) {
  textCount++;
  const raw = fs.readFileSync(file);
  if (raw.length >= 3 && raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF) {
    fail(file, 'BOM UTF-8 encontrado');
  }
  if (raw.includes(0x0D)) {
    fail(file, 'quebra de linha CR/CRLF encontrada (use LF)');
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch (e) {
    fail(file, 'conteudo nao e UTF-8 valido');
    return;
  }
  if (text.includes('\uFFFD')) fail(file, 'caractere U+FFFD encontrado');
  const ext = path.extname(file).toLowerCase();
  if (ext === '.gs' || ext === '.js') {
    checkJsSyntax(file, text);
  } else if (ext === '.json') {
    try { JSON.parse(text); } catch (e) { fail(file, 'JSON invalido: ' + e.message); }
  } else if (ext === '.html') {
    checkInlineScripts(file, text);
  }
}

function checkJsSyntax(file, text) {
  syntaxCount++;
  const tmp = path.join(os.tmpdir(), 'cisu-check-' + process.pid + '-' + syntaxCount + '.js');
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    const res = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' });
    if (res.status !== 0) {
      const msg = String(res.stderr || res.stdout || 'erro de sintaxe').trim().split(/\r?\n/).slice(0, 6).join(' | ');
      fail(file, 'node --check falhou: ' + msg);
    }
  } finally {
    try { fs.unlinkSync(tmp); } catch (e) { /* ignora */ }
  }
}

function checkInlineScripts(file, text) {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  let index = 0;
  while ((m = re.exec(text)) !== null) {
    if (/\bsrc\s*=/i.test(m[1])) continue;
    const code = m[2].trim();
    if (!code) continue;
    index++;
    checkJsSyntax(file, code);
  }
}

walk(ROOT);
if (errors.length) {
  console.error(`CHECK falhou com ${errors.length} problema(s):`);
  for (const err of errors) console.error(' - ' + err);
  process.exit(1);
}
console.log(`CHECK OK: ${textCount} arquivos de texto (UTF-8 sem BOM, LF, sem U+FFFD), ${syntaxCount} blocos JS validados com node --check.`);
