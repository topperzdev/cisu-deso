const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const htmlPath = path.join(ROOT, 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const plain = x => JSON.parse(JSON.stringify(x));

function extractFn(text, name) {
  const re = new RegExp('(?:^|\\n)( {8})(?:async )?function ' + name + '\\([\\s\\S]*?\\n\\1\\}');
  const m = text.match(re);
  if (!m) throw new Error('função não encontrada: ' + name);
  return m[0].trim();
}

const fnNames = [
  'aplicarPermissoesNaTela', 'carregarPermissoes', 'perfilPodeGerenciarConsultas',
  'permMostrarStatus', 'renderizarListaPermissoes', 'salvarPermissaoUI',
  'alternarPermissaoUI', 'removerPermissaoUI', 'switchTab',
  'builderRenderSalvas', 'guiaRenderSalvas'
];
const src = 'var permissoesUsuario = { consultasBanco: false, papel: \'\', podeGerenciarPermissoes: false, podeGerenciarConsultas: false, carregado: false, erro: \'\' };\n' +
  'var permissoesListaCarregada = false;\n' +
  'var usuarioLogado = null;\n' +
  fnNames.map(n => extractFn(html, n)).join('\n') + '\n';

function makeEl(id, classes) {
  const set = new Set(classes || []);
  const attrs = {};
  const el = {
    id: id || '',
    value: '',
    textContent: '',
    disabled: false,
    parentElement: { scrollWidth: 0, clientWidth: 0, scrollLeft: 0, getBoundingClientRect: () => ({ left: 0, right: 0 }) },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    removeAttribute: k => { delete attrs[k]; },
    getAttribute: k => (k in attrs ? attrs[k] : null),
    getBoundingClientRect: () => ({ left: 0, right: 0 }),
    _innerHTML: '',
    get innerHTML() { return this._innerHTML; },
    set innerHTML(v) { this._innerHTML = String(v); },
    classList: {
      add: function () { for (const c of arguments) set.add(c); },
      remove: function () { for (const c of arguments) set.delete(c); },
      contains: c => set.has(c),
      toggle: function (c, force) {
        const on = force === undefined ? !set.has(c) : !!force;
        if (on) set.add(c); else set.delete(c);
        return on;
      }
    }
  };
  return el;
}

let els = {};
let tabs = [];
function resetDom() {
  els = {};
  tabs = ['form-tab', 'table-tab', 'dash-tab', 'reports-tab', 'permissoes-tab'].map(id => {
    const el = makeEl(id, ['tab-content', 'hidden']);
    els[id] = el;
    return el;
  });
  const pre = {
    'permissoes-tab': ['tab-content', 'hidden'],
    'form-tab': ['tab-content', 'hidden'],
    'appscript_url': [],
    'rep-sub-btn-banco': [],
    'rep-sub-btn-builder': [],
    'rep-sub-banco': ['hidden'],
    'rep-sub-builder': ['hidden'],
    'rep-sub-prontos': [],
    'rep-sub-dmp': ['hidden'],
    'repAvisoPermissao': ['hidden'],
    'repAvisoLeitor': ['hidden'],
    'repAvisoPermissaoDetalhe': ['hidden'],
    'btn-permissoes-tab': ['hidden'],
    'permLista': [],
    'permEmail': [],
    'permObservacao': [],
    'permPapel': [],
    'permSalvarBtn': [],
    'permStatus': ['hidden'],
    'btnGuiaSalvar': [],
    'btnBuilderSave': [],
    'btnSqlSave': [],
    'savedQueriesList': [],
    'guiaSavedList': [],
    'guiaSavedCount': [],
    'guiaStatus': ['hidden'],
    'builderStatus': ['hidden']
  };
  Object.keys(pre).forEach(id => { if (!els[id]) els[id] = makeEl(id, pre[id]); });
}
resetDom();

const documentMock = {
  getElementById: id => els[id] || (els[id] = makeEl(id, [])),
  querySelectorAll: sel => sel === '.tab-content' ? tabs : []
};

let fetchQueue = null;
let fetchImpl = null;
let fetchCalls = 0;
const fetchMock = async function (url) {
  fetchCalls++;
  if (fetchImpl) return fetchImpl(url);
  return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(fetchQueue)) };
};

const postCalls = [];
const listReloadCalls = [];
const switchSubCalls = [];
const confirmCalls = [];
let confirmReturn = true;
const warnLog = [];

const ctx = {
  document: documentMock,
  URL: URL,
  console: console,
  fetch: fetchMock,
  confirm: function (msg) { confirmCalls.push(String(msg)); return confirmReturn; },
  APPSCRIPT_URL_PADRAO: 'https://script.google.com/macros/s/AAA/exec',
  cisuBuscar: function (input, opcoes, transporte) {
    return (transporte || fetchMock)(input, opcoes);
  },
  REP_STATE: { catalogo: null, resultados: {}, subAtual: 'prontos' },
  descreverFalhaDeRede: e => 'rede: ' + (e && e.message ? e.message : String(e)),
  repEsc: s => String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
  permPost: async function (acao, dados) { postCalls.push([acao, plain(dados)]); return { encontrado: true }; },
  carregarListaPermissoes: async function (forcar) { listReloadCalls.push(forcar); },
  switchReportSub: function (nome) { switchSubCalls.push(nome); },
  repIniciar: function () {},
  guiaIniciar: function () {},
  guiaDataBR: s => String(s || ''),
  guiaChip: (a, b) => '[' + a + ':' + b + ']',
  guiaResumoTitulo: () => '',
  guiaChipsSalva: () => '',
  repStatus: (elId, msg, tipo) => warnLog.push([elId, msg, tipo])
};
vm.createContext(ctx);
vm.runInContext(src, ctx);

// ==========================================================
// A. carregarPermissoes
// ==========================================================
function setUser(obj) { ctx.permissoesUsuario = obj; }

(async () => {
  // A1: Leitor
  resetDom();
  fetchCalls = 0;
  fetchImpl = null;
  fetchQueue = { encontrado: true, email: 'leitor@deso-se.com.br', papel: 'leitor', consultas_banco: true, pode_gerenciar_permissoes: false, pode_gerenciar_consultas: false };
  els['permissoes-tab'].classList.remove('hidden');
  els['permLista'].innerHTML = 'antigo';
  ctx.REP_STATE.catalogo = null;
  ctx.permissoesListaCarregada = true;
  await ctx.carregarPermissoes();
  assert.deepStrictEqual(plain(ctx.permissoesUsuario), {
    consultasBanco: true, papel: 'leitor', podeGerenciarPermissoes: false, podeGerenciarConsultas: false, carregado: true, erro: ''
  });
  assert.strictEqual(fetchCalls, 1);
  assert.strictEqual(els['btn-permissoes-tab'].classList.contains('hidden'), true, 'leitor não vê aba de permissões');
  assert.strictEqual(els['rep-sub-btn-banco'].classList.contains('hidden'), false, 'leitor acessa consultas do banco');
  assert.strictEqual(els['rep-sub-btn-builder'].classList.contains('hidden'), false, 'leitor acessa consulta avançada');
  assert.strictEqual(els['repAvisoPermissao'].classList.contains('hidden'), true);
  assert.strictEqual(els['repAvisoLeitor'].classList.contains('hidden'), false, 'aviso de Leitor visível');
  assert.strictEqual(els['btnGuiaSalvar'].classList.contains('hidden'), true, 'Leitor não vê Salvar consulta guiada');
  assert.strictEqual(els['btnBuilderSave'].classList.contains('hidden'), true, 'Leitor não vê Salvar consulta');
  assert.strictEqual(els['btnSqlSave'].classList.contains('hidden'), true, 'Leitor não vê Salvar SQL');
  assert.strictEqual(els['permissoes-tab'].classList.contains('hidden'), true, 'aba permissões fechada para Leitor');
  assert.strictEqual(els['reports-tab'].classList.contains('hidden'), false, 'voltou para reports-tab');
  assert.strictEqual(els['form-tab'].classList.contains('hidden'), true, 'form-tab permanece oculto');
  assert.strictEqual(els['permLista'].innerHTML, '', 'lista de permissões limpa');
  assert.strictEqual(ctx.permissoesListaCarregada, false);

  // A2: Editor
  resetDom();
  fetchCalls = 0;
  fetchQueue = { encontrado: true, email: 'editor@deso-se.com.br', papel: 'editor', consultas_banco: true, pode_gerenciar_permissoes: true, pode_gerenciar_consultas: true };
  els['permissoes-tab'].classList.remove('hidden');
  ctx.REP_STATE.catalogo = null;
  await ctx.carregarPermissoes();
  assert.strictEqual(ctx.permissoesUsuario.papel, 'editor');
  assert.strictEqual(ctx.permissoesUsuario.podeGerenciarPermissoes, true);
  assert.strictEqual(ctx.permissoesUsuario.podeGerenciarConsultas, true);
  assert.strictEqual(els['btn-permissoes-tab'].classList.contains('hidden'), false, 'editor vê aba de permissões');
  assert.strictEqual(els['repAvisoLeitor'].classList.contains('hidden'), true);
  assert.strictEqual(els['btnGuiaSalvar'].classList.contains('hidden'), false);
  assert.strictEqual(els['btnBuilderSave'].classList.contains('hidden'), false);
  assert.strictEqual(els['btnSqlSave'].classList.contains('hidden'), false);
  assert.strictEqual(els['permissoes-tab'].classList.contains('hidden'), false, 'editor permanece na aba');
  assert.strictEqual(els['repAvisoPermissao'].classList.contains('hidden'), true);

  // A3: sem acesso
  resetDom();
  fetchCalls = 0;
  switchSubCalls.length = 0;
  fetchQueue = { encontrado: true, email: 'sem@deso-se.com.br', papel: 'nenhum', consultas_banco: false, pode_gerenciar_permissoes: false, pode_gerenciar_consultas: false };
  els['rep-sub-banco'].classList.remove('hidden');
  ctx.REP_STATE.catalogo = null;
  await ctx.carregarPermissoes();
  assert.deepStrictEqual(plain(ctx.permissoesUsuario), {
    consultasBanco: false, papel: 'nenhum', podeGerenciarPermissoes: false, podeGerenciarConsultas: false, carregado: true, erro: ''
  });
  assert.strictEqual(els['btn-permissoes-tab'].classList.contains('hidden'), true);
  assert.strictEqual(els['rep-sub-btn-banco'].classList.contains('hidden'), true);
  assert.strictEqual(els['rep-sub-btn-builder'].classList.contains('hidden'), true);
  assert.strictEqual(els['repAvisoPermissao'].classList.contains('hidden'), false);
  assert.strictEqual(els['repAvisoLeitor'].classList.contains('hidden'), true);
  assert.strictEqual(els['btnGuiaSalvar'].classList.contains('hidden'), false);
  assert.deepStrictEqual(switchSubCalls, ['prontos'], 'força aba de relatórios prontos');

  // A4: backend legado (só consultas_banco)
  resetDom();
  fetchCalls = 0;
  fetchImpl = null;
  fetchQueue = { encontrado: true, email: 'legado@deso-se.com.br', consultas_banco: true };
  els['permissoes-tab'].classList.remove('hidden');
  ctx.REP_STATE.catalogo = null;
  await ctx.carregarPermissoes();
  assert.strictEqual(ctx.permissoesUsuario.papel, 'editor');
  assert.strictEqual(ctx.permissoesUsuario.podeGerenciarPermissoes, true);
  assert.strictEqual(ctx.permissoesUsuario.podeGerenciarConsultas, true);
  assert.strictEqual(els['btn-permissoes-tab'].classList.contains('hidden'), false);
  assert.strictEqual(els['btnGuiaSalvar'].classList.contains('hidden'), false);
  assert.strictEqual(els['repAvisoLeitor'].classList.contains('hidden'), true);

  fetchQueue = { encontrado: true, email: 'legado2@deso-se.com.br', consultas_banco: false };
  await ctx.carregarPermissoes();
  assert.strictEqual(ctx.permissoesUsuario.papel, 'nenhum');
  assert.strictEqual(ctx.permissoesUsuario.podeGerenciarPermissoes, false);
  assert.strictEqual(ctx.permissoesUsuario.podeGerenciarConsultas, false);

  // A5: resposta encontrado:false
  resetDom();
  fetchImpl = null;
  fetchQueue = { encontrado: false, erro: 'Não autorizado: token expirado' };
  await ctx.carregarPermissoes();
  assert.strictEqual(ctx.permissoesUsuario.consultasBanco, false);
  assert.strictEqual(ctx.permissoesUsuario.podeGerenciarPermissoes, false);
  assert.strictEqual(ctx.permissoesUsuario.erro, 'Não autorizado: token expirado');
  assert.strictEqual(els['repAvisoPermissao'].classList.contains('hidden'), false);
  assert.ok(els['repAvisoPermissaoDetalhe'].textContent.includes('Motivo: Não autorizado: token expirado'));

  // A6: falha de rede
  resetDom();
  fetchImpl = async () => { throw new Error('Failed to fetch'); };
  await ctx.carregarPermissoes();
  assert.strictEqual(ctx.permissoesUsuario.carregado, true);
  assert.strictEqual(ctx.permissoesUsuario.consultasBanco, false);
  assert.ok(ctx.permissoesUsuario.erro.includes('rede: Failed to fetch'));
  fetchImpl = null;

  // ==========================================================
  // B. renderizarListaPermissoes
  // ==========================================================
  resetDom();
  ctx.renderizarListaPermissoes([], '');
  assert.ok(els['permLista'].innerHTML.includes('Nenhuma permissão cadastrada ainda'));
  ctx.renderizarListaPermissoes([
    { email: 'dono@deso-se.com.br', papel: 'proprietario', permitido: true, proprietario: true, observacao: 'Proprietário da implantação' },
    { email: 'ed@deso-se.com.br', papel: 'editor', permitido: true, proprietario: false },
    { email: 'le@deso-se.com.br', papel: 'leitor', permitido: true, proprietario: false },
    { email: 'none@deso-se.com.br', papel: 'nenhum', permitido: false, proprietario: false },
    { email: 'legado@deso-se.com.br', permitido: true, proprietario: false }
  ], 'dono@deso-se.com.br');
  const listaHtml = els['permLista'].innerHTML;
  const count = (needle) => listaHtml.split(needle).length - 1;
  assert.strictEqual(count('>PROPRIETÁRIO<'), 1, 'badge proprietário');
  assert.strictEqual(count('>EDITOR<'), 2, 'badges editor (explícito + legado)');
  assert.strictEqual(count('>LEITOR<'), 2, 'badge leitor (leitor + papel nenhum exibido como Leitor)');
  assert.strictEqual(count('>SEM ACESSO<'), 0, 'sem selo SEM ACESSO no front');
  assert.ok(!listaHtml.includes('SEM ACESSO'), 'texto SEM ACESSO nao aparece');
  assert.ok(!listaHtml.includes('>LIBERADO<') && !listaHtml.includes('>BLOQUEADO<'), 'badges antigos não aparecem');
  assert.strictEqual(count('Sempre com acesso'), 1);
  assert.ok(!listaHtml.includes('data-email="dono@deso-se.com.br"'), 'proprietário sem botões');
  assert.ok(!listaHtml.includes('alternarPermissaoUI(this.dataset.email, true)'), 'sem chamada antiga booleana');
  assert.ok(listaHtml.includes('data-email="ed@deso-se.com.br" data-papel="leitor"'));
  assert.ok(listaHtml.includes('Tornar Leitor'));
  assert.ok(listaHtml.includes('data-email="le@deso-se.com.br" data-papel="editor"'));
  assert.ok(listaHtml.includes('data-email="none@deso-se.com.br" data-papel="editor"'));
  assert.ok(listaHtml.includes('data-email="legado@deso-se.com.br" data-papel="leitor"'));
  assert.strictEqual(count('Tornar Editor'), 2);
  assert.strictEqual(count('Tornar Leitor'), 2);
  assert.strictEqual(count('removerPermissaoUI(this.dataset.email)'), 4, 'remover nos não-proprietários');
  assert.ok(listaHtml.includes('alternarPermissaoUI(this.dataset.email, this.dataset.papel)'));

  // ==========================================================
  // C. salvarPermissaoUI / alternarPermissaoUI / removerPermissaoUI
  // ==========================================================
  resetDom();
  postCalls.length = 0; listReloadCalls.length = 0;
  fetchImpl = null;
  fetchQueue = { encontrado: true, email: 'editor@deso-se.com.br', papel: 'editor', consultas_banco: true, pode_gerenciar_permissoes: true, pode_gerenciar_consultas: true };
  els['permEmail'].value = 'novo@deso-se.com.br';
  els['permObservacao'].value = 'analista';
  els['permPapel'].value = 'EDITOR';
  let prevented = false;
  await ctx.salvarPermissaoUI({ preventDefault: () => { prevented = true; } });
  assert.strictEqual(prevented, true);
  assert.deepStrictEqual(postCalls[0], ['permissoes_salvar', { email: 'novo@deso-se.com.br', papel: 'editor', observacao: 'analista' }]);
  assert.ok(els['permStatus'].textContent.includes('Editor'));
  assert.strictEqual(els['permEmail'].value, '');
  assert.strictEqual(els['permObservacao'].value, '');
  assert.strictEqual(els['permSalvarBtn'].disabled, false);
  assert.strictEqual(els['permSalvarBtn'].textContent, 'Salvar');
  assert.deepStrictEqual(listReloadCalls, [true]);
  assert.strictEqual(els['permStatus'].classList.contains('hidden'), false);

  postCalls.length = 0; listReloadCalls.length = 0;
  els['permEmail'].value = 'leitor@deso-se.com.br';
  els['permObservacao'].value = '';
  els['permPapel'].value = 'LEITOR';
  await ctx.salvarPermissaoUI({ preventDefault: () => {} });
  assert.deepStrictEqual(postCalls[0], ['permissoes_salvar', { email: 'leitor@deso-se.com.br', papel: 'leitor', observacao: '' }]);
  assert.ok(els['permStatus'].textContent.includes('Leitor'));

  postCalls.length = 0;
  els['permEmail'].value = '';
  await ctx.salvarPermissaoUI({ preventDefault: () => {} });
  assert.strictEqual(postCalls.length, 0, 'sem email não envia');
  assert.ok(els['permStatus'].textContent.includes('Informe o e-mail'));

  // alternarPermissaoUI
  postCalls.length = 0; listReloadCalls.length = 0; confirmCalls.length = 0;
  ctx.usuarioLogado = { email: 'ed@deso-se.com.br' };
  confirmReturn = false;
  await ctx.alternarPermissaoUI('ed@deso-se.com.br', 'leitor');
  assert.strictEqual(postCalls.length, 0, 'cancelou confirmação');
  assert.ok(confirmCalls[0].includes('próprio acesso para Leitor'));
  confirmReturn = true;
  await ctx.alternarPermissaoUI('ed@deso-se.com.br', 'leitor');
  assert.deepStrictEqual(postCalls[0], ['permissoes_salvar', { email: 'ed@deso-se.com.br', papel: 'leitor' }]);
  assert.ok(els['permStatus'].textContent.includes('Leitor'));
  assert.deepStrictEqual(listReloadCalls, [true]);

  postCalls.length = 0; confirmCalls.length = 0;
  await ctx.alternarPermissaoUI('outro@deso-se.com.br', 'editor');
  assert.strictEqual(confirmCalls.length, 0, 'outro usuário não pede confirmação');
  assert.deepStrictEqual(postCalls[0], ['permissoes_salvar', { email: 'outro@deso-se.com.br', papel: 'editor' }]);
  assert.ok(els['permStatus'].textContent.includes('Editor'));
  postCalls.length = 0;
  await ctx.alternarPermissaoUI('outro@deso-se.com.br', 'invalido');
  assert.strictEqual(postCalls[0][1].papel, 'leitor', 'valor inválido cai em leitor');

  // removerPermissaoUI
  postCalls.length = 0; confirmCalls.length = 0; listReloadCalls.length = 0;
  confirmReturn = false;
  ctx.usuarioLogado = { email: 'ed@deso-se.com.br' };
  await ctx.removerPermissaoUI('outro@deso-se.com.br');
  assert.strictEqual(postCalls.length, 0);
  assert.ok(confirmCalls[0].includes('Remover o acesso de outro@deso-se.com.br'));
  confirmReturn = true;
  confirmCalls.length = 0;
  await ctx.removerPermissaoUI('ed@deso-se.com.br');
  assert.ok(confirmCalls[0].includes('próprio acesso a relatórios e consultas'));
  assert.deepStrictEqual(postCalls[0], ['permissoes_excluir', { email: 'ed@deso-se.com.br' }]);
  assert.ok(els['permStatus'].textContent.includes('removido'));
  assert.deepStrictEqual(listReloadCalls, [true]);
  postCalls.length = 0;
  await ctx.removerPermissaoUI('outro@deso-se.com.br');
  assert.deepStrictEqual(postCalls[0], ['permissoes_excluir', { email: 'outro@deso-se.com.br' }]);

  // ==========================================================
  // D. switchTab guarda da aba de permissões
  // ==========================================================
  resetDom();
  listReloadCalls.length = 0;
  ctx.permissoesUsuario = { consultasBanco: true, papel: 'leitor', podeGerenciarPermissoes: false, podeGerenciarConsultas: false, carregado: true, erro: '' };
  ctx.switchTab('permissoes-tab');
  assert.strictEqual(els['permissoes-tab'].classList.contains('hidden'), true);
  assert.strictEqual(els['reports-tab'].classList.contains('hidden'), false);
  assert.strictEqual(els['form-tab'].classList.contains('hidden'), true);
  assert.strictEqual(listReloadCalls.length, 0, 'leitor não dispara carga da lista de permissões');
  ctx.switchTab('reports-tab');
  assert.strictEqual(els['reports-tab'].classList.contains('hidden'), false);

  resetDom();
  listReloadCalls.length = 0;
  ctx.permissoesUsuario = { consultasBanco: true, papel: 'editor', podeGerenciarPermissoes: true, podeGerenciarConsultas: true, carregado: true, erro: '' };
  ctx.switchTab('permissoes-tab');
  assert.strictEqual(els['permissoes-tab'].classList.contains('hidden'), false);
  assert.deepStrictEqual(listReloadCalls, [undefined], 'editor carrega a lista de permissões');

  // ==========================================================
  // E. perfilPodeGerenciarConsultas / listas salvas read-only
  // ==========================================================
  ctx.permissoesUsuario = { carregado: false };
  assert.strictEqual(ctx.perfilPodeGerenciarConsultas(), true, 'antes de carregar não bloqueia UI');
  ctx.permissoesUsuario = { carregado: true, podeGerenciarConsultas: false };
  assert.strictEqual(ctx.perfilPodeGerenciarConsultas(), false);
  ctx.permissoesUsuario = { carregado: true, podeGerenciarConsultas: true };
  assert.strictEqual(ctx.perfilPodeGerenciarConsultas(), true);

  resetDom();
  ctx.REP_STATE.catalogo = {
    consultas_salvas: [{
      id: 'c1', nome: 'Consulta 1', descricao: 'desc', atualizado_em: '2026-01-31',
      definicao: { tipo: 'visual', data_inicio: '2026-01-01', data_fim: '2026-01-31' }
    }]
  };
  ctx.permissoesUsuario = { consultasBanco: true, papel: 'leitor', podeGerenciarPermissoes: false, podeGerenciarConsultas: false, carregado: true, erro: '' };
  ctx.builderRenderSalvas();
  ctx.guiaRenderSalvas();
  let bHtml = els['savedQueriesList'].innerHTML;
  let gHtml = els['guiaSavedList'].innerHTML;
  assert.ok(bHtml.includes("repExecutarSalva('c1')"));
  assert.ok(!bHtml.includes('builderEditar(') && !bHtml.includes('builderExcluir('), 'Leitor não vê Carregar/Excluir no builder');
  assert.ok(gHtml.includes("guiaRodarSalva('c1')"));
  assert.ok(!gHtml.includes('guiaEditar(') && !gHtml.includes('guiaExcluir('), 'Leitor não vê Editar/Excluir na consulta guiada');
  assert.ok(gHtml.includes('▶ Rodar'));

  // re-render automático via aplicarPermissoesNaTela (editor)
  resetDom();
  ctx.permissoesUsuario = { consultasBanco: true, papel: 'editor', podeGerenciarPermissoes: true, podeGerenciarConsultas: true, carregado: true, erro: '' };
  ctx.aplicarPermissoesNaTela();
  bHtml = els['savedQueriesList'].innerHTML;
  gHtml = els['guiaSavedList'].innerHTML;
  assert.ok(bHtml.includes("builderEditar('c1')") && bHtml.includes("builderExcluir('c1')"), 'editor vê ações completas no builder');
  assert.ok(gHtml.includes("guiaEditar('c1')") && gHtml.includes("guiaExcluir('c1')"), 'editor vê ações completas na consulta guiada');
  assert.ok(els['repAvisoLeitor'].classList.contains('hidden'));

  // de volta a leitor via aplicarPermissoesNaTela: some ações de escrita
  ctx.permissoesUsuario = { consultasBanco: true, papel: 'leitor', podeGerenciarPermissoes: false, podeGerenciarConsultas: false, carregado: true, erro: '' };
  ctx.aplicarPermissoesNaTela();
  bHtml = els['savedQueriesList'].innerHTML;
  gHtml = els['guiaSavedList'].innerHTML;
  assert.ok(!bHtml.includes('builderExcluir(') && !gHtml.includes('guiaExcluir('));
  assert.strictEqual(els['repAvisoLeitor'].classList.contains('hidden'), false);

  // ==========================================================
  // F. guardas de escrita presentes nas funções
  // ==========================================================
  for (const [fn, statusId] of [['builderSalvar', 'builderStatus'], ['builderSqlSalvar', 'builderStatus'], ['guiaSalvar', 'guiaStatus'], ['builderExcluir', 'builderStatus'], ['guiaExcluir', 'guiaStatus']]) {
    const fsrc = extractFn(html, fn);
    const guard = "if (!perfilPodeGerenciarConsultas()) { repStatus('" + statusId + "', 'Seu perfil de Leitor permite apenas consultar e exportar relatórios, sem salvar ou excluir consultas.', 'aviso'); return; }";
    assert.ok(fsrc.includes(guard), fn + ' deve ter guarda de Leitor');
  }

  // HTML da aba de permissões
  assert.ok(html.includes('for="permPapel"'));
  assert.ok(html.includes('<select id="permPapel"'));
  assert.ok(html.includes('<option value="LEITOR">Leitor</option>'));
  assert.ok(html.includes('<option value="EDITOR">Editor</option>'));
  assert.ok(!html.includes('id="permPermitir"'), 'select antigo removido');
  assert.ok(html.includes('Pessoas e tipos de acesso'));
  assert.ok(html.includes('id="repAvisoLeitor"'));
  assert.ok(!html.includes('id="permPermitir"'));
  assert.strictEqual((html.match(/id="repPapel"/g) || []).length, 0);

  console.log('FRONTEND PERFIS: ALL PASSED');
})().catch(err => { console.error('FALHOU:', err); process.exit(1); });
