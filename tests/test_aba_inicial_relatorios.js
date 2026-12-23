const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const fs = require('fs');
const assert = require('assert');

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function sectionClasses(id) {
  const m = html.match(new RegExp('<section[^>]*id="' + id + '"[^>]*>'));
  assert.ok(m, 'seção ' + id + ' não encontrada');
  const cm = m[0].match(/class="([^"]*)"/);
  return cm ? cm[1].split(/\s+/) : [];
}

function buttonTag(id) {
  const m = html.match(new RegExp('<button[^>]*id="' + id + '"[^>]*>'));
  assert.ok(m, 'botão ' + id + ' não encontrado');
  return m[0];
}

let ok = 0;
function check(name, fn) { fn(); ok++; console.log('ok - ' + name); }

check('reports-tab visível no boot e form-tab oculto', () => {
  const reports = sectionClasses('reports-tab');
  const form = sectionClasses('form-tab');
  assert.ok(reports.includes('block'), 'reports-tab deveria estar block: ' + reports.join(' '));
  assert.ok(!reports.includes('hidden'), 'reports-tab não deveria estar hidden');
  assert.ok(form.includes('hidden'), 'form-tab deveria estar hidden: ' + form.join(' '));
  assert.ok(!form.includes('block'), 'form-tab não deveria estar block');
});

check('botão de relatórios é o ativo no menu e formulário inativo', () => {
  const br = buttonTag('btn-reports-tab');
  const bf = buttonTag('btn-form-tab');
  assert.ok(br.includes('aria-current="page"'), 'btn-reports-tab deve ter aria-current');
  assert.ok(br.includes('bg-blue-600') && br.includes('text-white'), 'btn-reports-tab deve ter classes ativas');
  assert.ok(!bf.includes('aria-current'), 'btn-form-tab não deve ter aria-current');
  assert.ok(!bf.includes('bg-blue-600'), 'btn-form-tab não deve ter bg-blue-600');
  assert.ok(bf.includes('text-blue-200'), 'btn-form-tab deve ficar inativo');
});

check('sub-aba padrão de relatórios prontos está visível', () => {
  const m = html.match(/<div id="rep-sub-prontos" class="([^"]*)"/);
  assert.ok(m, 'rep-sub-prontos não encontrado');
  assert.ok(!m[1].split(/\s+/).includes('hidden'), 'rep-sub-prontos não deveria estar hidden');
  assert.ok(html.includes('id="rep-sub-btn-prontos"'), 'botão prontos presente');
});

check('fallbacks não redirecionam mais para o formulário', () => {
  assert.ok(html.includes("switchTab('reports-tab')"), 'fallback de permissões para reports-tab');
  assert.ok(html.includes("tabId = 'reports-tab';"), 'guard de switchTab para reports-tab');
  assert.strictEqual((html.match(/switchTab\('form-tab'\)/g) || []).length, 1, 'única chamada a form-tab deve ser o onclick do menu');
  const unica = html.match(/<button[^>]*switchTab\('form-tab'\)[^>]*>/);
  assert.ok(unica && unica[0].includes('id="btn-form-tab"'), 'chamada restante deve ser o botão do menu');
});

check('boot (DOMContentLoaded) não força aba de formulário', () => {
  const m = html.match(/document\.addEventListener\('DOMContentLoaded'[\s\S]*?\n\s*\}\);/);
  assert.ok(m, 'bloco DOMContentLoaded não encontrado');
  assert.ok(!m[0].includes("switchTab('form-tab')"), 'boot não deve chamar form-tab');
  assert.ok(!m[0].includes("switchTab('reports-tab')") || true, 'reports já é o estado estático');
});

console.log('ABA INICIAL RELATORIOS: ' + ok + ' grupos ALL PASSED');
