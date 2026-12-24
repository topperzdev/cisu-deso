'use strict';

// Regressão do incidente no Render: o fetch enviava corpo JSON sem
// Content-Type e o PostgREST respondia 400 PGRST102 ("Content-Type not
// acceptable: text/plain"), quebrando gravações e RPCs do worker.

const assert = require('assert');
const { criarHttp } = require('../worker/lib/http');
const { criarStore } = require('../worker/lib/supabase');

function resposta(texto, status) {
  return {
    status: status === undefined ? 200 : status,
    text: async function () { return texto || ''; }
  };
}

function cabecalho(headers, nome) {
  const alvo = String(nome).toLowerCase();
  const chaves = Object.keys(headers || {});
  for (const chave of chaves) {
    if (chave.toLowerCase() === alvo) return headers[chave];
  }
  return undefined;
}

async function grupoEscritaJson() {
  const chamadas = [];
  const fetchImpl = async function (url, init) {
    chamadas.push({ url: url, init: init });
    if (url.indexOf('/rpc/cisu_worker_ultima_mensagem') !== -1) {
      return resposta('900');
    }
    if (url.indexOf('/rpc/cisu_registrar_execucao') !== -1) return resposta('1');
    if (url.indexOf('cisu_padrao_publicacao') !== -1 && init.method === 'GET') {
      return resposta('[{"carga":"carga-teste","concluida_em":"2026-12-23T12:00:00Z","atualizada_em":"2026-12-23T12:00:00Z"}]');
    }
    if (init.method === 'POST' && url.indexOf('cisu_padrao_linhas') !== -1) return resposta('');
    if (init.method === 'DELETE') return resposta('');
    return resposta('');
  };
  const http = criarHttp({ fetchImpl: fetchImpl, retries: 0, sleepImpl: async function () {} });
  const store = criarStore({
    supabaseUrl: 'https://exemplo.supabase.co',
    supabaseKey: 'sb_secret_teste'
  }, http, { logger: { info() {}, warn() {}, error() {} } });

  await store.salvarLinha({
    carga: 'carga-teste', chamado: 5348, dados: { protocolo: '#5348' },
    revisao: 'a/b', cabecalho: null, lido_em: '2026-12-23T15:00:00.000Z'
  });
  await store.gravarEstado('incremental', { cursor: 123 });
  await store.tocarPublicacao('2026-12-23T15:00:00.000Z');
  await store.registrarExecucao('sync_incremental', 'ok', Date.now() - 10, 'ok', {});
  const ultimo = await store.ultimaMensagemId('carga-teste', 5348);
  assert.strictEqual(ultimo, 900);

  const comCorpo = chamadas.filter(function (c) {
    return c.init && c.init.body !== undefined && c.init.body !== null && c.init.body !== '';
  });
  assert.ok(comCorpo.length >= 5, 'esperava chamadas com corpo: ' + comCorpo.length);
  for (const chamada of comCorpo) {
    assert.strictEqual(
      cabecalho(chamada.init.headers, 'Content-Type'), 'application/json',
      'Content-Type JSON ausente em ' + chamada.init.method + ' ' + chamada.url);
    assert.strictEqual(cabecalho(chamada.init.headers, 'Accept'), 'application/json');
    assert.strictEqual(cabecalho(chamada.init.headers, 'apikey'), 'sb_secret_teste');
    // Chaves sb_secret_ não vão como Bearer.
    assert.strictEqual(cabecalho(chamada.init.headers, 'Authorization'), undefined);
    assert.doesNotThrow(function () { JSON.parse(chamada.init.body); });
  }

  const rpcExec = chamadas.filter(function (c) { return c.url.indexOf('/rpc/cisu_registrar_execucao') !== -1; });
  assert.strictEqual(rpcExec.length, 1);
  assert.strictEqual(rpcExec[0].init.method, 'POST');
  const corpoExec = JSON.parse(rpcExec[0].init.body);
  assert.strictEqual(corpoExec.p_tipo, 'sync_incremental');
  assert.strictEqual(corpoExec.p_status, 'ok');
  assert.strictEqual(typeof corpoExec.p_inicio, 'string');
  assert.strictEqual(typeof corpoExec.p_fim, 'string');
  assert.strictEqual(typeof corpoExec.p_duracao_ms, 'number');
  assert.strictEqual(corpoExec.p_mensagem, 'ok');
  assert.deepStrictEqual(corpoExec.p_detalhe, {});

  const rpcUltima = chamadas.filter(function (c) { return c.url.indexOf('/rpc/cisu_worker_ultima_mensagem') !== -1; });
  assert.strictEqual(rpcUltima.length, 1);
  assert.strictEqual(rpcUltima[0].init.method, 'POST');
  assert.deepStrictEqual(JSON.parse(rpcUltima[0].init.body), { p_carga: 'carga-teste', p_conversa: 5348 });

  const estado = chamadas.filter(function (c) { return c.url.indexOf('cisu_worker_estado') !== -1; });
  assert.strictEqual(estado.length, 1);
  assert.strictEqual(estado[0].init.method, 'POST');
  assert.ok(JSON.parse(estado[0].init.body)[0].chave === 'incremental');

  const publicacao = chamadas.filter(function (c) { return c.url.indexOf('cisu_padrao_publicacao') !== -1; });
  assert.strictEqual(publicacao.length, 1);
  assert.strictEqual(publicacao[0].init.method, 'PATCH');
}

async function grupoChaveJwt() {
  const chamadas = [];
  const fetchImpl = async function (url, init) {
    chamadas.push({ url: url, init: init });
    return resposta('[{"carga":"carga-teste","concluida_em":"2026-12-23T12:00:00Z","atualizada_em":"2026-12-23T12:00:00Z"}]');
  };
  const http = criarHttp({ fetchImpl: fetchImpl, retries: 0, sleepImpl: async function () {} });
  const store = criarStore({
    supabaseUrl: 'https://exemplo.supabase.co',
    supabaseKey: 'eyJhbGciOiJIUzI1NiJ9.teste.assinatura'
  }, http, { logger: { warn() {} } });
  const pub = await store.obterPublicacao();
  assert.strictEqual(pub.carga, 'carga-teste');
  const get = chamadas[0];
  assert.strictEqual(get.init.method, 'GET');
  assert.strictEqual(cabecalho(get.init.headers, 'Authorization'), 'Bearer eyJhbGciOiJIUzI1NiJ9.teste.assinatura');
  assert.strictEqual(get.init.body, undefined);
}

async function grupoRemoverConversasRpc() {
  const chamadas = [];
  const fetchImpl = async function (url, init) {
    chamadas.push({ url: url, init: init });
    if (url.indexOf('/rpc/cisu_remover_conversas') !== -1) return resposta('2');
    return resposta('');
  };
  const http = criarHttp({ fetchImpl: fetchImpl, retries: 0, sleepImpl: async function () {} });
  const store = criarStore({
    supabaseUrl: 'https://exemplo.supabase.co',
    supabaseKey: 'sb_secret_teste'
  }, http, { logger: { info() {}, warn() {}, error() {} } });

  const r = await store.removerConversas('carga-teste', [10, 20, 10, 'x', 0]);
  assert.deepStrictEqual(r, { removidos: 2 });
  assert.strictEqual(chamadas.length, 1);
  assert.ok(chamadas[0].url.indexOf('/rpc/cisu_remover_conversas') !== -1);
  assert.strictEqual(chamadas[0].init.method, 'POST');
  assert.strictEqual(cabecalho(chamadas[0].init.headers, 'Content-Type'), 'application/json');
  assert.deepStrictEqual(JSON.parse(chamadas[0].init.body), { p_carga: 'carga-teste', p_ids: [10, 20] });

  const vazio = await store.removerConversas('carga-teste', []);
  assert.deepStrictEqual(vazio, { removidos: 0 });
  assert.strictEqual(chamadas.length, 1);
}

async function grupoRemoverConversasFallback() {
  const cenarios = [
    { nome: '404', status: 404, corpo: '{"message":"not found"}' },
    { nome: '400', status: 400, corpo: '{"code":"PGRST202","message":"Could not find the function public.cisu_remover_conversas(p_carga, p_ids) in the schema cache"}' }
  ];
  for (const cenario of cenarios) {
    const chamadas = [];
    const logs = [];
    const fetchImpl = async function (url, init) {
      chamadas.push({ url: url, init: init });
      if (url.indexOf('/rpc/cisu_remover_conversas') !== -1) return resposta(cenario.corpo, cenario.status);
      return resposta('');
    };
    const http = criarHttp({ fetchImpl: fetchImpl, retries: 0, sleepImpl: async function () {} });
    const store = criarStore({
      supabaseUrl: 'https://exemplo.supabase.co',
      supabaseKey: 'sb_secret_teste'
    }, http, { logger: { info() {}, warn: function (m) { logs.push(String(m)); }, error() {} } });

    const r = await store.removerConversas('carga-teste', [10, 20, 10]);
    assert.deepStrictEqual(r, { removidos: 2 }, cenario.nome);
    assert.strictEqual(chamadas.length, 4, cenario.nome + ': 1 RPC + 3 DELETEs');
    assert.ok(chamadas[0].url.indexOf('/rpc/cisu_remover_conversas') !== -1);
    assert.strictEqual(chamadas[0].init.method, 'POST');
    assert.deepStrictEqual(JSON.parse(chamadas[0].init.body), { p_carga: 'carga-teste', p_ids: [10, 20] });
    const deletes = chamadas.slice(1);
    assert.ok(deletes.every(function (c) { return c.init.method === 'DELETE'; }));
    assert.ok(deletes[0].url.indexOf('cisu_padrao_linhas') !== -1);
    assert.ok(deletes[0].url.indexOf('chamado=in.(10,20)') !== -1);
    assert.ok(deletes[1].url.indexOf('cisu_chatwoot_objetos') !== -1);
    assert.ok(deletes[1].url.indexOf('tipo=eq.conversa') !== -1);
    assert.ok(deletes[1].url.indexOf('id=in.(10,20)') !== -1);
    assert.ok(deletes[2].url.indexOf('tipo=eq.mensagem') !== -1);
    assert.ok(deletes[2].url.indexOf('conversa_id=in.(10,20)') !== -1);
    assert.ok(logs.some(function (m) { return m.indexOf('cisu_remover_conversas') !== -1; }));
  }
}

async function grupoRemoverConversasErroNaoFallback() {
  const chamadas = [];
  const fetchImpl = async function (url, init) {
    chamadas.push({ url: url, init: init });
    if (url.indexOf('/rpc/cisu_remover_conversas') !== -1) return resposta('{"message":"falha interna"}', 500);
    return resposta('');
  };
  const http = criarHttp({ fetchImpl: fetchImpl, retries: 0, sleepImpl: async function () {} });
  const store = criarStore({
    supabaseUrl: 'https://exemplo.supabase.co',
    supabaseKey: 'sb_secret_teste'
  }, http, { logger: { info() {}, warn() {}, error() {} } });

  await assert.rejects(function () { return store.removerConversas('carga-teste', [10]); }, function (err) {
    return Number(err && err.status) === 500;
  });
  assert.strictEqual(chamadas.length, 1, 'erro 5xx da RPC não deve cair no fallback de DELETEs');
}

(async function main() {
  await grupoEscritaJson();
  await grupoChaveJwt();
  await grupoRemoverConversasRpc();
  await grupoRemoverConversasFallback();
  await grupoRemoverConversasErroNaoFallback();
  console.log('FASE 3 STORE HTTP: 5 grupos ALL PASSED');
})().catch(function (err) {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
