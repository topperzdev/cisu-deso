const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const gs = fs.readFileSync(path.join(ROOT, 'ConsultaPadraoSupabase.gs'), 'utf8');
const HOUR = 3600 * 1000;
const isoAgo = ms => new Date(Date.now() - ms).toISOString();

function harness(opts) {
  opts = opts || {};
  const state = {
    store: Object.assign({}, opts.store || {}),
    apiCalls: [],
    reqCalls: [],
    sleeps: [],
    warnings: [],
    savedObjects: [],
    prepared: [],
    headers: [],
    published: null,
    logs: [],
    publishResult: opts.publishResult === undefined ? true : opts.publishResult,
    pubConcluidaEm: opts.pubConcluidaEm !== undefined ? opts.pubConcluidaEm : isoAgo(13 * HOUR),
    publishedCarga: opts.publishedCarga || 'publicada-id',
    newId: opts.newId || 'novo-id',
    cleanupCalls: [],
    cleanupResponses: (opts.cleanupResponses || []).slice(),
    fetchAllCalls: []
  };

  const props = {
    getProperty: k => Object.prototype.hasOwnProperty.call(state.store, k) ? String(state.store[k]) : null,
    setProperty: (k, v) => { state.store[k] = String(v); },
    deleteProperty: k => { delete state.store[k]; }
  };
  const routes = opts.routes || {};

  const sandbox = {
    REL_COLS_PADRAO: [],
    console: { warn: m => state.warnings.push(String(m)), log: () => {} },
    PropertiesService: { getScriptProperties: () => props },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    Utilities: {
      getUuid: () => state.newId,
      sleep: ms => { state.sleeps.push(ms); }
    }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(gs, sandbox);

  sandbox.padraoApi_ = (rota, metodo, corpo) => {
    state.apiCalls.push([rota, metodo, corpo]);
    if (rota.indexOf('cisu_padrao_publicacao') !== -1) {
      if (rota.indexOf('concluida_em') !== -1) {
        return state.pubConcluidaEm ? [{ concluida_em: state.pubConcluidaEm }] : [];
      }
      if (rota.indexOf('select=carga') !== -1) return [{ carga: state.publishedCarga }];
    }
    if (rota.indexOf('rpc/cisu_publicar_padrao') !== -1) {
      if (state.publishResult === true) {
        state.published = corpo && corpo.lote;
        return true;
      }
      return state.publishResult;
    }
    if (rota.indexOf('rpc/cisu_limpar_cargas_antigas') !== -1) {
      state.cleanupCalls.push(corpo);
      if (opts.cleanupError) throw opts.cleanupError;
      if (state.cleanupResponses.length) return state.cleanupResponses.shift();
      return { objetos: 0, linhas: 0, restante: false };
    }
    if (rota.indexOf('cisu_padrao_linhas') !== -1) return null;
    throw new Error('rota Supabase inesperada: ' + rota);
  };
  sandbox.relReq = caminho => {
    state.reqCalls.push(caminho);
    if (Object.prototype.hasOwnProperty.call(routes, caminho)) {
      const r = routes[caminho];
      if (r instanceof Error) throw r;
      if (typeof r === 'function') return { data: r(state) };
      return { data: r };
    }
    throw new Error('HTTP 404 rota Chatwoot inesperada: ' + caminho);
  };
  sandbox.relReqParams = caminho => ({ url: caminho, params: { method: 'get' } });
  sandbox.relFetchAll = pedidos => {
    state.fetchAllCalls.push(pedidos.map(p => p.url));
    return pedidos.map(p => {
      let fonte = (opts.details && Object.prototype.hasOwnProperty.call(opts.details, p.url))
        ? opts.details[p.url] : routes[p.url];
      if (typeof fonte === 'function') fonte = fonte(state);
      if (fonte === undefined || fonte === null) {
        return { getResponseCode: () => 404, getContentText: () => '' };
      }
      if (fonte instanceof Error) {
        return { getResponseCode: () => 500, getContentText: () => fonte.message };
      }
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(fonte) };
    });
  };
  sandbox.relDados = resp => resp && resp.data !== undefined ? resp.data : resp;
  sandbox.execucaoRegistrar_ = (tipo, status, inicio, mensagem, detalhe) => {
    state.logs.push({ tipo, status, inicio, mensagem, detalhe });
  };
  sandbox.padraoSalvarObjetos_ = (carga, tipo, objetos, conversaId) => {
    state.savedObjects.push({ carga, tipo, objetos, conversaId: conversaId === undefined ? null : conversaId });
  };
  sandbox.padraoPrepararPagina_ = (conversas, carga, publicada) => {
    state.prepared.push({ conversas, carga, publicada });
    return conversas.map(c => ({ carga, chamado: c.id, dados: {}, revisao: 'r', cabecalho: null, lido_em: null }));
  };
  sandbox.padraoAtualizarCabecalho_ = (carga, conversaId, msgs) => {
    state.headers.push({ carga, conversaId, msgs });
  };
  sandbox.auditoriaExtrairConversaDetalhe = obj => opts.detalhe ? opts.detalhe(obj) : obj;
  sandbox.sincronizarConsultaPadrao(opts.forcar);
  return state;
}

const progress = o => Object.assign({
  id: 'id-progresso',
  fase: 'conversas',
  pagina: 1,
  fila: null,
  indice: 0,
  antes: null,
  cabecalho: [],
  atualizado_em: new Date().toISOString()
}, o || {});

let ok = 0;
function check(name, fn) { fn(); ok++; }

check('não roda com publicação há menos de 12h', () => {
  const st = harness({ pubConcluidaEm: isoAgo(11 * HOUR + 50 * 60 * 1000) });
  assert.strictEqual(st.reqCalls.length, 0);
  assert.ok(!st.store['CISU_PADRAO_PROGRESSO']);
  assert.ok(!st.store['CISU_PADRAO_OCUPADO']);
});

check('roda com publicação há 12h e conclui conversas, mensagens, contatos, notas e publicação', () => {
  const routes = {
    '/conversations?status=all&page=1': { payload: [{ id: 11, custom_attributes: { cisu_abertura: '1A.2026' }, updated_at: '2026-12-20T10:00:00Z' }] },
    '/conversations/11': { id: 11, custom_attributes: { cisu_abertura: '1A.2026' }, updated_at: '2026-12-20T10:00:00Z', status: 'open' },
    '/conversations/11/messages': { payload: [{ id: 1, content: '> Titulo: Teste\n> Unidade: Aracaju' }] },
    '/conversations?status=all&page=2': { payload: [] },
    '/contacts?page=1': { payload: [{ id: 7, name: 'Ana' }] },
    '/contacts/7/notes': { payload: [{ id: null, content: 'nota' }] },
    '/contacts?page=2': { payload: [] }
  };
  const st = harness({ pubConcluidaEm: isoAgo(12 * HOUR + 60 * 1000), routes, newId: 'carga-nova' });
  assert.strictEqual(st.published, 'carga-nova');
  assert.ok(!st.store['CISU_PADRAO_PROGRESSO']);
  assert.ok(!st.store['CISU_PADRAO_ULTIMO_ERRO']);
  assert.ok(!st.store['CISU_PADRAO_OCUPADO']);
  const tipos = st.savedObjects.map(x => x.tipo);
  assert.deepStrictEqual(tipos, ['conversa', 'mensagem', 'contato', 'nota_contato']);
  const nota = st.savedObjects.find(x => x.tipo === 'nota_contato').objetos[0];
  assert.strictEqual(nota.id, '7:0');
  assert.strictEqual(st.headers.length, 1);
  assert.strictEqual(st.headers[0].conversaId, '11');
  assert.strictEqual(st.headers[0].msgs.length, 1);
  const api = st.apiCalls.map(c => c[0]);
  assert.ok(api.some(r => r.indexOf('cisu_padrao_linhas') === 0));
  assert.ok(api.some(r => r.indexOf('rpc/cisu_publicar_padrao') === 0));
  assert.ok(st.fetchAllCalls.length >= 1);
  assert.strictEqual(st.fetchAllCalls[0][0], '/conversations/11');
  assert.strictEqual(st.cleanupCalls.length, 1);
  assert.ok(st.logs.some(x => x.tipo === 'carga_consulta_padrao' && x.status === 'ok'));
  assert.strictEqual(st.cleanupCalls[0].lote, 'carga-nova');
  assert.strictEqual(st.cleanupCalls[0].limite, 2000);
  assert.ok(!st.store['CISU_PADRAO_LIMPEZA']);
});

check('progresso antigo sem atualizado_em é descartado e a carga reinicia da página 1', () => {
  const old = { id: 'antigo', fase: 'conversas', pagina: 5, fila: ['99'], indice: 0, antes: null, cabecalho: [] };
  const routes = {
    '/conversations?status=all&page=1': { payload: [] },
    '/contacts?page=1': { payload: [] }
  };
  const st = harness({
    store: { CISU_PADRAO_PROGRESSO: JSON.stringify(old) },
    pubConcluidaEm: isoAgo(4 * 24 * HOUR),
    routes,
    newId: 'recuperada'
  });
  assert.strictEqual(st.reqCalls[0], '/conversations?status=all&page=1');
  assert.strictEqual(st.published, 'recuperada');
  assert.ok(st.warnings.some(w => w.indexOf('descartado') !== -1));
  assert.ok(!st.store['CISU_PADRAO_PROGRESSO']);
});

check('progresso com batimento parado há mais de 2h é descartado', () => {
  const old = progress({ id: 'parado', pagina: 4, atualizado_em: isoAgo(2 * HOUR + 60 * 1000) });
  const routes = {
    '/conversations?status=all&page=1': { payload: [] },
    '/contacts?page=1': { payload: [] }
  };
  const st = harness({ store: { CISU_PADRAO_PROGRESSO: JSON.stringify(old) }, pubConcluidaEm: isoAgo(3 * 24 * HOUR), routes, newId: 'recomeco' });
  assert.strictEqual(st.reqCalls[0], '/conversations?status=all&page=1');
  assert.strictEqual(st.published, 'recomeco');
});

check('progresso válido é retomado da página salva', () => {
  const p = progress({ id: 'retoma', pagina: 3 });
  const routes = {
    '/conversations?status=all&page=3': { payload: [] },
    '/contacts?page=1': { payload: [] }
  };
  const st = harness({ store: { CISU_PADRAO_PROGRESSO: JSON.stringify(p) }, publishedCarga: 'outra', pubConcluidaEm: isoAgo(4 * 24 * HOUR), routes });
  assert.strictEqual(st.reqCalls[0], '/conversations?status=all&page=3');
  assert.strictEqual(st.published, 'retoma');
});

check('falha em conversa retorna, guarda progresso e tenta de novo depois', () => {
  const p = progress({ id: 'falha1', fila: ['10'], indice: 0 });
  const batimento = p.atualizado_em;
  const routes = { '/conversations/10/messages': new Error('Chatwoot respondeu HTTP 500') };
  const st = harness({ store: { CISU_PADRAO_PROGRESSO: JSON.stringify(p) }, routes });
  const salvo = JSON.parse(st.store['CISU_PADRAO_PROGRESSO']);
  assert.strictEqual(salvo.id, 'falha1');
  assert.strictEqual(salvo.falha.tentativas, 1);
  assert.strictEqual(salvo.falha.chave, 'conversa:10:inicio');
  assert.strictEqual(salvo.atualizado_em, batimento);
  assert.ok(st.store['CISU_PADRAO_ULTIMO_ERRO'].indexOf('HTTP 500') !== -1);
  assert.strictEqual(st.reqCalls.filter(r => r === '/conversations/10/messages').length, 2, 'duas tentativas por execução');
  assert.ok(st.logs.some(x => x.tipo === 'carga_consulta_padrao' && x.status === 'erro' && x.mensagem.indexOf('HTTP 500') !== -1));
  assert.deepStrictEqual(st.sleeps, [1500]);
  assert.strictEqual(st.published, null);
  assert.ok(!st.store['CISU_PADRAO_OCUPADO']);
});

check('falha persistente na 3ª tentativa pula a conversa e segue a carga', () => {
  const p = progress({ id: 'pula', fila: ['10'], indice: 0, pagina: 1, falha: { chave: 'conversa:10:inicio', tentativas: 2 } });
  const routes = {
    '/conversations/10/messages': new Error('Chatwoot respondeu HTTP 500'),
    '/conversations?status=all&page=2': { payload: [] },
    '/contacts?page=1': { payload: [] }
  };
  const st = harness({ store: { CISU_PADRAO_PROGRESSO: JSON.stringify(p) }, routes });
  assert.strictEqual(st.published, 'pula');
  assert.ok(st.warnings.some(w => w.indexOf('item pulado') !== -1));
  assert.ok(!st.store['CISU_PADRAO_PROGRESSO']);
});

check('paginação de mensagens sem avanço finaliza a conversa em vez de travar', () => {
  const msgs = [];
  for (let i = 0; i < 20; i++) msgs.push({ id: 100 + i, content: 'mensagem ' + i });
  const p = progress({ id: 'pag', fila: ['10'], indice: 0, pagina: 1, antes: '100' });
  const routes = {
    '/conversations/10/messages?before=100': { payload: msgs },
    '/conversations?status=all&page=2': { payload: [] },
    '/contacts?page=1': { payload: [] }
  };
  const st = harness({ store: { CISU_PADRAO_PROGRESSO: JSON.stringify(p) }, routes });
  assert.strictEqual(st.headers.length, 1);
  assert.strictEqual(st.published, 'pag');
  assert.ok(st.warnings.some(w => w.indexOf('não avançou') !== -1));
  assert.ok(!st.store['CISU_PADRAO_PROGRESSO']);
});

check('chamado com ID inválido é ignorado sem travar a página', () => {
  const routes = {
    '/conversations?status=all&page=1': { payload: [{ id: 0 }, { id: -3 }] },
    '/conversations?status=all&page=2': { payload: [] },
    '/contacts?page=1': { payload: [] }
  };
  const st = harness({ pubConcluidaEm: isoAgo(13 * HOUR), routes, newId: 'ignora' });
  assert.strictEqual(st.published, 'ignora');
  assert.ok(!st.savedObjects.some(x => x.tipo === 'conversa'));
  assert.ok(st.warnings.some(w => w.indexOf('chamado ignorado') !== -1));
  assert.ok(!st.store['CISU_PADRAO_PROGRESSO']);
});

check('detalhe individual atualizado sobrescreve custom_attributes antigo do resumo (#5348)', () => {
  const routes = {
    '/conversations?status=all&page=1': {
      payload: [{ id: 5348, custom_attributes: { hora_conclusao: '13:59', data_conclusao: '2026-12-05' }, status: 'open' }]
    },
    '/conversations/5348/messages': { payload: [] },
    '/conversations?status=all&page=2': { payload: [] },
    '/contacts?page=1': { payload: [] }
  };
  const details = {
    '/conversations/5348': {
      id: 5348,
      custom_attributes: { hora_conclusao: '16:10', data_conclusao: '2026-12-05' },
      status: 'resolved'
    }
  };
  const st = harness({ pubConcluidaEm: isoAgo(13 * HOUR), routes, details, newId: 'auditoria' });
  assert.strictEqual(st.published, 'auditoria');
  const conversa = st.savedObjects.find(x => x.tipo === 'conversa').objetos[0];
  assert.strictEqual(conversa.custom_attributes.hora_conclusao, '16:10');
  assert.strictEqual(conversa.status, 'resolved');
  assert.strictEqual(st.prepared[0].conversas[0].custom_attributes.hora_conclusao, '16:10');
  assert.ok(!st.warnings.some(w => w.indexOf('indisponível') !== -1));
});

check('se o detalhe em lote falhar, o fallback por padraoDadosReq_ ainda busca a versão atualizada', () => {
  const routes = {
    '/conversations?status=all&page=1': {
      payload: [{ id: 5348, custom_attributes: { hora_conclusao: '13:59' } }]
    },
    '/conversations/5348': {
      payload: { id: 5348, custom_attributes: { hora_conclusao: '16:10' }, status: 'resolved' }
    },
    '/conversations/5348/messages': { payload: [] },
    '/conversations?status=all&page=2': { payload: [] },
    '/contacts?page=1': { payload: [] }
  };
  const st = harness({
    pubConcluidaEm: isoAgo(13 * HOUR),
    routes,
    details: { '/conversations/5348': null },
    newId: 'fallback-detalhe',
    detalhe: obj => (obj && obj.payload ? obj.payload : obj)
  });
  assert.strictEqual(st.published, 'fallback-detalhe');
  const conversa = st.savedObjects.find(x => x.tipo === 'conversa').objetos[0];
  assert.strictEqual(conversa.custom_attributes.hora_conclusao, '16:10');
  assert.ok(st.reqCalls.indexOf('/conversations/5348') !== -1);
});

check('detalhe indisponível usa o resumo da listagem e registra aviso, sem travar', () => {
  const routes = {
    '/conversations?status=all&page=1': {
      payload: [{ id: 12, custom_attributes: { hora_conclusao: '13:59' } }]
    },
    '/conversations/12/messages': { payload: [] },
    '/conversations?status=all&page=2': { payload: [] },
    '/contacts?page=1': { payload: [] }
  };
  const st = harness({ pubConcluidaEm: isoAgo(13 * HOUR), routes, newId: 'sem-detalhe' });
  assert.strictEqual(st.published, 'sem-detalhe');
  const conversa = st.savedObjects.find(x => x.tipo === 'conversa').objetos[0];
  assert.strictEqual(conversa.custom_attributes.hora_conclusao, '13:59');
  assert.ok(st.warnings.some(w => w.indexOf('detalhe do chamado 12 indisponível; usando o resumo da listagem') !== -1));
  assert.ok(!st.store['CISU_PADRAO_PROGRESSO']);
});

check('forcar=true ignora a janela de 12h e descarta progresso antigo', () => {
  const antigo = progress({ id: 'antigo-forcado', pagina: 9, fila: ['99'] });
  const routes = {
    '/conversations?status=all&page=1': { payload: [] },
    '/contacts?page=1': { payload: [] }
  };
  const st = harness({
    store: { CISU_PADRAO_PROGRESSO: JSON.stringify(antigo) },
    pubConcluidaEm: isoAgo(60 * 60 * 1000),
    routes,
    newId: 'forcada',
    forcar: true
  });
  assert.strictEqual(st.reqCalls[0], '/conversations?status=all&page=1');
  assert.strictEqual(st.published, 'forcada');
  assert.ok(!st.store['CISU_PADRAO_PROGRESSO']);
});

check('instalarSincronizacaoConsultaPadrao recria gatilho e força a carga; forcarSincronizacaoConsultaPadrao existe', () => {
  const sandbox = {
    REL_COLS_PADRAO: [],
    console: { warn: () => {}, log: () => {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => null, setProperty: () => {}, deleteProperty: () => {} }) }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(gs, sandbox);
  let syncArgs = [];
  let criado = null;
  let apagados = 0;
  sandbox.padraoSituacao_ = () => ({ ok: true });
  sandbox.relConfig_ = () => ({ API_TOKEN: 'token' });
  sandbox.sincronizarConsultaPadrao = arg => { syncArgs.push(arg); };
  sandbox.ScriptApp = {
    getProjectTriggers: () => [
      { getHandlerFunction: () => 'sincronizarConsultaPadrao' },
      { getHandlerFunction: () => 'outro' }
    ],
    deleteTrigger: () => { apagados++; },
    newTrigger: handler => ({
      handler: handler,
      timeBased: function () { return this; },
      everyMinutes: function (n) { this.minutos = n; return this; },
      create: function () { criado = this; return {}; }
    })
  };
  sandbox.instalarSincronizacaoConsultaPadrao();
  assert.strictEqual(apagados, 1);
  assert.strictEqual(criado.handler, 'sincronizarConsultaPadrao');
  assert.strictEqual(criado.minutos, 5);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(syncArgs)), [true]);
  syncArgs = [];
  sandbox.forcarSincronizacaoConsultaPadrao();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(syncArgs)), [true]);
});

check('falha ao publicar mantém progresso e é tentada de novo', () => {
  const p = progress({ id: 'pub', fase: 'contatos', pagina: 1, fila: null, indice: 0 });
  const routes = { '/contacts?page=1': { payload: [] } };
  const st = harness({ store: { CISU_PADRAO_PROGRESSO: JSON.stringify(p) }, routes, publishResult: false });
  const salvo = JSON.parse(st.store['CISU_PADRAO_PROGRESSO']);
  assert.strictEqual(salvo.id, 'pub');
  assert.strictEqual(salvo.falha.chave, 'contatos:pagina:1');
  assert.strictEqual(salvo.falha.tentativas, 1);
  assert.strictEqual(st.published, null);
  assert.ok(!st.store['CISU_PADRAO_OCUPADO']);
});

check('limpeza pendente roda em lotes até restante=false e não inicia carga dentro da janela', () => {
  const st = harness({
    store: { CISU_PADRAO_LIMPEZA: 'lote-publicado' },
    pubConcluidaEm: isoAgo(2 * HOUR),
    cleanupResponses: [
      { objetos: 2000, linhas: 0, restante: true },
      { objetos: 10, linhas: 0, restante: false }
    ]
  });
  assert.strictEqual(st.cleanupCalls.length, 2);
  assert.deepStrictEqual(st.cleanupCalls.map(c => c.lote), ['lote-publicado', 'lote-publicado']);
  assert.ok(!st.store['CISU_PADRAO_LIMPEZA']);
  assert.strictEqual(st.reqCalls.length, 0);
  assert.ok(!st.store['CISU_PADRAO_PROGRESSO']);
});

check('falha na limpeza registra erro, não bloqueia e não repete a cada gatilho', () => {
  const erro = new Error('Falha no Supabase (HTTP 403: permission denied).');
  erro.httpStatus = 403;
  const st = harness({
    store: { CISU_PADRAO_LIMPEZA: 'lote-publicado' },
    pubConcluidaEm: isoAgo(2 * HOUR),
    cleanupError: erro
  });
  assert.strictEqual(st.cleanupCalls.length, 1);
  assert.ok(!st.store['CISU_PADRAO_LIMPEZA']);
  assert.ok(st.store['CISU_PADRAO_ULTIMO_ERRO'].indexOf('limpeza das cargas antigas') !== -1);
  assert.ok(st.store['CISU_PADRAO_ULTIMO_ERRO'].indexOf('HTTP 403') !== -1);
  assert.ok(!st.store['CISU_PADRAO_OCUPADO']);
});

console.log('SYNC CONSULTA PADRÃO (12h + recuperação + limpeza + detalhe individual): ' + ok + ' grupos ALL PASSED');
