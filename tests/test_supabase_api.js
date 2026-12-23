const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const BASE = ROOT + '/';
const gs = fs.readFileSync(BASE + 'ConsultaPadraoSupabase.gs', 'utf8');
const sql = fs.readFileSync(BASE + 'consulta_padrao.sql', 'utf8');
const md = fs.readFileSync(BASE + 'Instalar.md', 'utf8');

function resposta(code, body) {
  return {
    getResponseCode: () => code,
    getContentText: () => body == null ? '' : (typeof body === 'string' ? body : JSON.stringify(body))
  };
}

function apiHarness(fetchImpl) {
  const state = { store: {}, sleeps: [], calls: [], warnings: [] };
  const props = {
    getProperty: k => Object.prototype.hasOwnProperty.call(state.store, k) ? String(state.store[k]) : null,
    setProperty: (k, v) => { state.store[k] = String(v); },
    deleteProperty: k => { delete state.store[k]; }
  };
  state.store.CISU_SUPABASE_URL = 'https://abc.supabase.co';
  state.store.CISU_SUPABASE_SECRET = 'sb_secret_teste';
  const sandbox = {
    REL_COLS_PADRAO: [],
    PropertiesService: { getScriptProperties: () => props },
    Utilities: { sleep: ms => state.sleeps.push(ms) },
    UrlFetchApp: {
      fetch: (url, req) => {
        state.calls.push({ url: url, req: req });
        return fetchImpl(url, req, state);
      }
    },
    console: { warn: m => state.warnings.push(String(m)), log: () => {} }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(gs, sandbox);
  return { sandbox: sandbox, state: state };
}

function helperHarness(handler) {
  const state = { store: {}, calls: [], warnings: [] };
  const props = {
    getProperty: k => Object.prototype.hasOwnProperty.call(state.store, k) ? String(state.store[k]) : null,
    setProperty: (k, v) => { state.store[k] = String(v); },
    deleteProperty: k => { delete state.store[k]; }
  };
  const sandbox = {
    REL_COLS_PADRAO: [],
    PropertiesService: { getScriptProperties: () => props },
    Utilities: { sleep: () => {} },
    console: { warn: m => state.warnings.push(String(m)), log: () => {} },
    relExtrairMensagem: msgs => ({ titulo: 'Obra Teste', resumo: 'Unidade: Aracaju' })
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(gs, sandbox);
  sandbox.padraoApi_ = (rota, metodo, corpo, preferencia) => {
    state.calls.push({ rota: rota, metodo: metodo, corpo: corpo, preferencia: preferencia });
    return handler(rota, metodo, corpo, preferencia, state);
  };
  return { sandbox: sandbox, state: state };
}

let ok = 0;
function check(name, fn) { fn(); ok++; }

check('padraoApi_: repete 500 e devolve o resultado da tentativa seguinte', () => {
  let n = 0;
  const h = apiHarness(() => (n++ === 0 ? resposta(500, '{"message":"boom"}') : resposta(200, [{ ok: true }])));
  const out = h.sandbox.padraoApi_('tabela?x=1');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(out)), [{ ok: true }]);
  assert.strictEqual(h.state.calls.length, 2);
  assert.deepStrictEqual(h.state.sleeps, [1200]);
  assert.ok(h.state.calls[0].url.endsWith('/rest/v1/tabela?x=1'));
  assert.strictEqual(h.state.calls[0].req.headers.apikey, 'sb_secret_teste');
  assert.ok(!h.state.calls[0].req.headers.Authorization, 'secret novo nao leva Authorization');
});

check('padraoApi_: repete 429 duas vezes com backoff e depois devolve 200', () => {
  let n = 0;
  const h = apiHarness(() => {
    n++;
    if (n === 1) return resposta(429, 'Too Many Requests');
    if (n === 2) return resposta(503, 'Service Unavailable');
    return resposta(200, []);
  });
  const out = h.sandbox.padraoApi_('rpc/teste', 'post', { a: 1 });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(out)), []);
  assert.strictEqual(h.state.calls.length, 3);
  assert.deepStrictEqual(h.state.sleeps, [1200, 2400]);
});

check('padraoApi_: HTTP 400 não repete e inclui o corpo no erro', () => {
  const h = apiHarness(() => resposta(400, '{"message":"duplicate key value violates unique constraint"}'));
  let erro = null;
  try { h.sandbox.padraoApi_('tabela', 'post', [{ a: 1 }]); } catch (e) { erro = e; }
  assert.ok(erro);
  assert.strictEqual(erro.httpStatus, 400);
  assert.ok(erro.message.indexOf('HTTP 400') !== -1);
  assert.ok(erro.message.indexOf('duplicate key value violates unique constraint') !== -1);
  assert.strictEqual(h.state.calls.length, 1, 'nao deve repetir erro de dados');
  assert.deepStrictEqual(h.state.sleeps, []);
});

check('padraoApi_: erro de rede repete e depois conclui', () => {
  let n = 0;
  const h = apiHarness(() => {
    n++;
    if (n <= 2) throw new Error('Address unavailable');
    return resposta(200, [{ id: 1 }]);
  });
  const out = h.sandbox.padraoApi_('tabela');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(out)), [{ id: 1 }]);
  assert.strictEqual(h.state.calls.length, 3);
  assert.deepStrictEqual(h.state.sleeps, [1200, 2400]);
});

check('padraoApi_: erro de rede persistente falha após 3 tentativas', () => {
  const h = apiHarness(() => { throw new Error('Timeout'); });
  let erro = null;
  try { h.sandbox.padraoApi_('tabela'); } catch (e) { erro = e; }
  assert.ok(erro);
  assert.ok(erro.message.indexOf('erro de rede') !== -1);
  assert.ok(erro.message.indexOf('Timeout') !== -1);
  assert.strictEqual(h.state.calls.length, 3);
});

check('padraoApi_: remove \\u0000 e surrogate solto do payload JSON', () => {
  const h = apiHarness(() => resposta(201, ''));
  const out = h.sandbox.padraoApi_('tabela?on_conflict=id', 'post',
    { text: 'a' + String.fromCharCode(0) + 'b\ud800c' }, 'resolution=merge-duplicates');
  assert.strictEqual(out, null);
  const payload = h.state.calls[0].req.payload;
  assert.ok(payload.indexOf('\\u0000') === -1, 'NUL escapado removido');
  assert.ok(payload.toLowerCase().indexOf('\\ud800') === -1, 'surrogate solto removido');
  assert.strictEqual(JSON.parse(payload).text, 'abc');
  assert.strictEqual(h.state.calls[0].req.headers.Prefer, 'resolution=merge-duplicates');
});

check('padraoSalvarObjetos_: deduplica ids e ignora objetos sem id', () => {
  const h = helperHarness(() => null);
  h.sandbox.padraoSalvarObjetos_('carga-1', 'mensagem', [
    { id: 1, txt: 'a' }, { id: 1, txt: 'b' }, { id: 2, txt: 'c' }, { id: '', txt: 'x' }, null
  ], '77');
  assert.strictEqual(h.state.calls.length, 1);
  const call = h.state.calls[0];
  assert.ok(call.rota.indexOf('cisu_chatwoot_objetos?on_conflict=carga,tipo,id') === 0);
  assert.strictEqual(call.preferencia, 'resolution=merge-duplicates,return=minimal');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(call.corpo.map(r => r.id))), ['1', '2']);
  assert.strictEqual(call.corpo[0].dados.txt, 'a');
  assert.strictEqual(call.corpo[0].conversa_id, 77);
  assert.strictEqual(call.corpo[0].tipo, 'mensagem');
});

check('padraoSalvarLinhas_: deduplica chamados no mesmo lote', () => {
  const h = helperHarness(() => null);
  h.sandbox.padraoSalvarLinhas_([
    { carga: 'c', chamado: 5, dados: { a: 1 } },
    { carga: 'c', chamado: 5, dados: { a: 2 } },
    { carga: 'c', chamado: 6, dados: { a: 3 } }
  ]);
  assert.strictEqual(h.state.calls.length, 1);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(h.state.calls[0].corpo.map(r => r.chamado))), [5, 6]);
  assert.strictEqual(h.state.calls[0].corpo[0].dados.a, 1);
});

check('padraoEnviarLotes_: isola registro com erro de dados e salva os demais', () => {
  const salvos = [];
  const h = helperHarness((rota, metodo, corpo) => {
    if (corpo.some(r => r.id === '3')) {
      const e = new Error('Falha no Supabase (HTTP 400: invalid input syntax for type json).');
      e.httpStatus = 400;
      throw e;
    }
    corpo.forEach(r => salvos.push(r.id));
    return null;
  });
  h.sandbox.padraoSalvarObjetos_('c1', 'mensagem', [1, 2, 3, 4].map(id => ({ id: id })), '9');
  assert.deepStrictEqual(salvos, ['1', '2', '4']);
  assert.strictEqual(h.state.calls.length, 5);
  assert.ok(h.state.warnings.some(w => w.indexOf('registro ignorado em objetos (mensagem:3)') !== -1));
  assert.ok(h.state.store.CISU_PADRAO_ULTIMO_ERRO.indexOf('1 de 4 registro(s) ignorado(s) em objetos') !== -1);
});

check('padraoEnviarLotes_: se todos falharem por dados, lança o erro original', () => {
  const h = helperHarness(() => {
    const e = new Error('Falha no Supabase (HTTP 422: bad json).');
    e.httpStatus = 422;
    throw e;
  });
  let erro = null;
  try { h.sandbox.padraoSalvarLinhas_([{ carga: 'c', chamado: 1, dados: {} }]); } catch (e) { erro = e; }
  assert.ok(erro);
  assert.strictEqual(erro.httpStatus, 422);
  assert.strictEqual(h.state.calls.length, 1);
  assert.ok(h.state.store.CISU_PADRAO_ULTIMO_ERRO.indexOf('1 de 1 registro(s) ignorado(s)') !== -1);
});

check('padraoEnviarLotes_: erro 500 não divide o lote e sobe para a sincronização', () => {
  const h = helperHarness(() => {
    const e = new Error('Falha no Supabase (HTTP 500: internal).');
    e.httpStatus = 500;
    throw e;
  });
  let erro = null;
  try { h.sandbox.padraoSalvarObjetos_('c', 'contato', [{ id: 1 }, { id: 2 }], null); } catch (e) { erro = e; }
  assert.ok(erro);
  assert.strictEqual(erro.httpStatus, 500);
  assert.strictEqual(h.state.calls.length, 1);
});

check('padraoAtualizarCabecalho_: grava título/resumo na linha existente', () => {
  const h = helperHarness((rota, metodo, corpo) => {
    if (rota.indexOf('select=carga,chamado,dados,revisao') !== -1) {
      return [{ carga: 'carga-x', chamado: 42, dados: { data_inicio: '2026-01-01' }, revisao: 'r1' }];
    }
    return null;
  });
  h.sandbox.padraoAtualizarCabecalho_('carga-x', 42, [{ content: '> Titulo: Obra Teste' }]);
  assert.strictEqual(h.state.calls.length, 2);
  assert.ok(h.state.calls[0].rota.indexOf('carga=eq.carga-x&chamado=eq.42') !== -1);
  const upsert = h.state.calls[1];
  assert.ok(upsert.rota.indexOf('cisu_padrao_linhas?on_conflict=carga,chamado') === 0);
  assert.strictEqual(upsert.corpo[0].cabecalho.titulo, 'Obra Teste');
  assert.strictEqual(upsert.corpo[0].cabecalho.resumo, 'Unidade: Aracaju');
  assert.strictEqual(upsert.corpo[0].dados.titulo, 'Obra Teste');
});

check('padraoAtualizarCabecalho_: erro de dados no upsert é ignorado sem travar a conversa', () => {
  const h = helperHarness((rota, metodo, corpo) => {
    if (rota.indexOf('select=carga,chamado,dados,revisao') !== -1) {
      return [{ carga: 'carga-x', chamado: 42, dados: {}, revisao: 'r1' }];
    }
    const e = new Error('Falha no Supabase (HTTP 400: invalid byte sequence).');
    e.httpStatus = 400;
    throw e;
  });
  h.sandbox.padraoAtualizarCabecalho_('carga-x', 42, [{ content: '> Titulo: Obra Teste' }]);
  assert.ok(h.state.warnings.some(w => w.indexOf('cabeçalho do chamado 42 ignorado') !== -1));
  assert.ok(h.state.store.CISU_PADRAO_ULTIMO_ERRO.indexOf('HTTP 400') !== -1);
});

check('SQL: publicação não apaga mais cargas; limpeza em lotes e grants presentes', () => {
  const inicio = sql.indexOf('create or replace function public.cisu_publicar_padrao');
  const fim = sql.indexOf('-- Remove em lotes');
  assert.ok(inicio !== -1 && fim > inicio);
  const pub = sql.slice(inicio, fim).toLowerCase();
  assert.ok(pub.indexOf('delete from') === -1, 'publicação rápida sem DELETE');
  assert.ok(pub.indexOf('insert into public.cisu_padrao_publicacao') !== -1);
  assert.ok(sql.indexOf('create or replace function public.cisu_limpar_cargas_antigas(lote uuid, limite integer default 2000)') !== -1);
  assert.ok(sql.indexOf("'restante'") !== -1);
  assert.ok(sql.indexOf("'carga_nao_publicada'") !== -1);
  const grants = sql.slice(sql.indexOf('revoke all on function public.cisu_publicar_padrao'));
  assert.ok(grants.indexOf('public.cisu_limpar_cargas_antigas(uuid, integer)') !== -1);
  assert.ok((grants.match(/cisu_limpar_cargas_antigas/g) || []).length >= 2, 'revoke e grant da limpeza');
});

check('Instalar.md: documenta limpeza em lotes e erro detalhado', () => {
  assert.ok(md.indexOf('cisu_limpar_cargas_antigas') !== -1);
  assert.ok(md.indexOf('12 horas') !== -1);
  assert.ok(md.indexOf('CISU_PADRAO_ULTIMO_ERRO') !== -1);
  assert.ok(md.indexOf('lotes') !== -1);
});

console.log('SUPABASE API / LOTES / SQL: ' + ok + ' grupos ALL PASSED');
