'use strict';

const assert = require('assert');
const { criarHandler } = require('../worker/lib/handler');
const { carregarConfig } = require('../worker/lib/config');
const { criarFakeStore, criarLogger, chamarHandler } = require('./helpers/worker_fakes');

const AGORA = Date.parse('2026-12-23T15:00:00.000Z');
const AGORA_ISO = '2026-12-23T15:00:00.000Z';
const LIMITE_PADRAO = 900000;

function configBase(extra) {
  return Object.assign({
    webhookSecret: 'segredo-webhook',
    webhookToleranceSeconds: 0,
    adminToken: 'token-admin',
    maxBodyBytes: 1024 * 1024,
    syncBudgetMs: 60000,
    reconcileBudgetMs: 60000
  }, extra || {});
}

function handlerCom(store, extraConfig) {
  const logger = criarLogger();
  const handler = criarHandler({
    config: configBase(extraConfig),
    sync: {},
    store,
    logger,
    now: () => AGORA
  });
  return { handler, logger };
}

function health(handler) {
  return chamarHandler(handler, { method: 'GET', url: '/health' });
}

async function grupoFresco() {
  const store = criarFakeStore();
  const emInc = '2026-12-23T14:55:00.000Z';
  const emRec = '2026-12-23T13:00:00.000Z';
  await store.gravarEstado('incremental', {
    carga: 'carga-teste',
    cursor: 1234,
    atualizado_em: emInc,
    ultima_execucao: { em: emInc, status: 'ok', completo: true, erros: 0 }
  });
  await store.gravarEstado('reconciliacao', {
    ultima_em: emRec,
    atualizado_em: emRec,
    status: 'ok',
    completo: true
  });
  const { handler } = handlerCom(store);
  const res = await health(handler);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.strictEqual(res.headers['cache-control'], 'no-store');
  const j = res.json;
  assert.deepStrictEqual(Object.keys(j), ['ok', 'service', 'agora', 'saudavel', 'status', 'frescor']);
  assert.strictEqual(j.ok, true);
  assert.strictEqual(j.service, 'cisu-worker');
  assert.strictEqual(j.agora, AGORA_ISO);
  assert.strictEqual(j.saudavel, true);
  assert.strictEqual(j.status, 'ok');
  assert.strictEqual(j.frescor.limite_ms, LIMITE_PADRAO);
  assert.deepStrictEqual(j.frescor.incremental, {
    em: emInc,
    idade_ms: 5 * 60 * 1000,
    status: 'ok',
    atrasado: false,
    completo: true
  });
  assert.deepStrictEqual(j.frescor.reconciliacao, {
    em: emRec,
    idade_ms: 2 * 60 * 60 * 1000,
    status: 'ok',
    completo: true
  });

  // Parcial recente ainda conta como saudável (a execução ocorreu).
  await store.gravarEstado('incremental', {
    atualizado_em: emInc,
    ultima_execucao: { em: emInc, status: 'parcial', completo: false }
  });
  const parcial = await health(handler);
  assert.strictEqual(parcial.json.saudavel, true);
  assert.strictEqual(parcial.json.status, 'ok');
  assert.strictEqual(parcial.json.frescor.incremental.status, 'parcial');
  assert.strictEqual(parcial.json.frescor.incremental.completo, false);
  assert.strictEqual(parcial.json.frescor.incremental.atrasado, false);

  // Usa a data mais recente entre ultima_execucao.em e atualizado_em.
  await store.gravarEstado('incremental', {
    atualizado_em: '2026-12-23T14:58:00.000Z',
    ultima_execucao: { em: '2026-12-23T14:00:00.000Z', status: 'ok', completo: true }
  });
  const recente = await health(handler);
  assert.strictEqual(recente.json.frescor.incremental.em, '2026-12-23T14:58:00.000Z');
  assert.strictEqual(recente.json.frescor.incremental.idade_ms, 2 * 60 * 1000);
  assert.strictEqual(recente.json.saudavel, true);

  // Sem ultima_execucao: usa atualizado_em.
  await store.gravarEstado('incremental', { atualizado_em: '2026-12-23T14:59:00.000Z' });
  const legado = await health(handler);
  assert.strictEqual(legado.json.saudavel, true);
  assert.strictEqual(legado.json.status, 'ok');
  assert.strictEqual(legado.json.frescor.incremental.em, '2026-12-23T14:59:00.000Z');
  assert.strictEqual(legado.json.frescor.incremental.idade_ms, 60000);
  assert.strictEqual(legado.json.frescor.incremental.status, null);
  assert.strictEqual(legado.json.frescor.incremental.completo, false);
  assert.strictEqual(legado.json.frescor.incremental.atrasado, false);

  // Sem deps.now: usa Date.now() como fallback.
  const storeReal = criarFakeStore();
  const isoReal = new Date().toISOString();
  await storeReal.gravarEstado('incremental', {
    atualizado_em: isoReal,
    ultima_execucao: { em: isoReal, status: 'ok', completo: true }
  });
  const handlerReal = criarHandler({
    config: configBase(), sync: {}, store: storeReal, logger: criarLogger()
  });
  const real = await health(handlerReal);
  assert.strictEqual(real.status, 200);
  assert.strictEqual(real.json.saudavel, true);
  assert.strictEqual(real.json.status, 'ok');
  assert.ok(Math.abs(Date.parse(real.json.agora) - Date.now()) < 5000);
}

async function grupoSemExecucao() {
  const store = criarFakeStore();
  const { handler } = handlerCom(store);
  const res = await health(handler);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.json.ok, true);
  assert.strictEqual(res.json.saudavel, false);
  assert.strictEqual(res.json.status, 'sem_execucao');
  assert.strictEqual(res.json.frescor.limite_ms, LIMITE_PADRAO);
  assert.strictEqual(res.json.frescor.incremental, null);
  assert.strictEqual(res.json.frescor.reconciliacao, null);

  // Estado incremental sem data de execução válida.
  await store.gravarEstado('incremental', { carga: 'carga-teste', cursor: 10 });
  const semData = await health(handler);
  assert.strictEqual(semData.status, 200);
  assert.strictEqual(semData.json.ok, true);
  assert.strictEqual(semData.json.saudavel, false);
  assert.strictEqual(semData.json.status, 'sem_execucao');
  assert.strictEqual(semData.json.frescor.incremental.em, null);
  assert.strictEqual(semData.json.frescor.incremental.idade_ms, null);
  assert.strictEqual(semData.json.frescor.incremental.status, null);
  assert.strictEqual(semData.json.frescor.incremental.atrasado, true);
  assert.strictEqual(semData.json.frescor.incremental.completo, false);

  // Datas inválidas (string vazia / texto).
  await store.gravarEstado('incremental', {
    atualizado_em: 'nao-e-data',
    ultima_execucao: { em: '', status: 'ok', completo: true }
  });
  const dataInvalida = await health(handler);
  assert.strictEqual(dataInvalida.json.saudavel, false);
  assert.strictEqual(dataInvalida.json.status, 'sem_execucao');
  assert.strictEqual(dataInvalida.json.frescor.incremental.em, null);
  assert.strictEqual(dataInvalida.json.frescor.incremental.idade_ms, null);
  assert.strictEqual(dataInvalida.json.frescor.incremental.atrasado, true);
}

async function grupoAtrasado() {
  const store = criarFakeStore();
  const velho = new Date(AGORA - LIMITE_PADRAO - 1).toISOString();
  await store.gravarEstado('incremental', {
    atualizado_em: velho,
    ultima_execucao: { em: velho, status: 'ok', completo: true }
  });
  const { handler } = handlerCom(store);
  const res = await health(handler);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.json.ok, true);
  assert.strictEqual(res.json.saudavel, false);
  assert.strictEqual(res.json.status, 'atrasado');
  assert.strictEqual(res.json.frescor.incremental.em, velho);
  assert.strictEqual(res.json.frescor.incremental.idade_ms, LIMITE_PADRAO + 1);
  assert.strictEqual(res.json.frescor.incremental.atrasado, true);
  assert.strictEqual(res.json.frescor.incremental.status, 'ok');

  // Exatamente no limite ainda é saudável (<=).
  const noLimite = new Date(AGORA - LIMITE_PADRAO).toISOString();
  await store.gravarEstado('incremental', { atualizado_em: noLimite });
  const ok = await health(handler);
  assert.strictEqual(ok.json.saudavel, true);
  assert.strictEqual(ok.json.status, 'ok');
  assert.strictEqual(ok.json.frescor.incremental.idade_ms, LIMITE_PADRAO);
  assert.strictEqual(ok.json.frescor.incremental.atrasado, false);

  // Limite configurado menor (override).
  const store2 = criarFakeStore();
  const em = new Date(AGORA - 60001).toISOString();
  await store2.gravarEstado('incremental', {
    atualizado_em: em,
    ultima_execucao: { em: em, status: 'ok', completo: true }
  });
  const { handler: h2 } = handlerCom(store2, { healthMaxIdleMs: 60000 });
  const res2 = await health(h2);
  assert.strictEqual(res2.json.saudavel, false);
  assert.strictEqual(res2.json.status, 'atrasado');
  assert.strictEqual(res2.json.frescor.limite_ms, 60000);
  assert.strictEqual(res2.json.frescor.incremental.idade_ms, 60001);
  assert.strictEqual(res2.json.frescor.incremental.atrasado, true);

  // Data no futuro: idade 0 e fresco.
  const futuro = new Date(AGORA + 5 * 60 * 1000).toISOString();
  await store2.gravarEstado('incremental', {
    atualizado_em: futuro,
    ultima_execucao: { em: futuro, status: 'ok', completo: true }
  });
  const resFuturo = await health(h2);
  assert.strictEqual(resFuturo.json.saudavel, true);
  assert.strictEqual(resFuturo.json.status, 'ok');
  assert.strictEqual(resFuturo.json.frescor.incremental.idade_ms, 0);
  assert.strictEqual(resFuturo.json.frescor.incremental.atrasado, false);
}

async function grupoErro() {
  const store = criarFakeStore();
  const em = '2026-12-23T14:59:00.000Z';
  await store.gravarEstado('incremental', {
    atualizado_em: em,
    ultima_execucao: { em: em, status: 'erro', completo: false, erros: 3 }
  });
  await store.gravarEstado('reconciliacao', {
    ultima_em: em, atualizado_em: em, status: 'ok', completo: true
  });
  const { handler } = handlerCom(store);
  const res = await health(handler);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.json.ok, true);
  assert.strictEqual(res.json.saudavel, false);
  assert.strictEqual(res.json.status, 'erro');
  assert.strictEqual(res.json.frescor.incremental.em, em);
  assert.strictEqual(res.json.frescor.incremental.idade_ms, 60000);
  assert.strictEqual(res.json.frescor.incremental.status, 'erro');
  assert.strictEqual(res.json.frescor.incremental.atrasado, false);
  assert.strictEqual(res.json.frescor.incremental.completo, false);
  assert.strictEqual(res.json.frescor.reconciliacao.status, 'ok');
  assert.strictEqual(res.json.frescor.reconciliacao.idade_ms, 60000);
}

async function grupoFalhaLeitura() {
  let chamadas = 0;
  const store = {
    async lerEstado(chave) {
      chamadas++;
      if (chave === 'incremental') throw new Error('supabase fora do ar');
      return { ultima_em: '2026-12-23T12:00:00.000Z', status: 'ok', completo: true };
    }
  };
  const { handler, logger } = handlerCom(store);
  const res = await health(handler);
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.json.ok, true);
  assert.strictEqual(res.json.service, 'cisu-worker');
  assert.strictEqual(res.json.agora, AGORA_ISO);
  assert.strictEqual(res.json.saudavel, false);
  assert.strictEqual(res.json.status, 'desconhecido');
  assert.strictEqual(res.json.frescor.limite_ms, LIMITE_PADRAO);
  assert.strictEqual(res.json.frescor.incremental, null);
  assert.strictEqual(res.json.frescor.reconciliacao.em, '2026-12-23T12:00:00.000Z');
  assert.strictEqual(res.json.frescor.reconciliacao.idade_ms, 3 * 60 * 60 * 1000);
  assert.strictEqual(res.json.frescor.reconciliacao.status, 'ok');
  assert.strictEqual(res.json.frescor.reconciliacao.completo, true);
  assert.strictEqual(chamadas, 2);
  assert.ok(logger.linhas.some(l => l.nivel === 'warn' && /incremental/.test(l.msg)));

  // Ambos lançam de forma síncrona: HTTP 200, ok true, desconhecido.
  const storeRuim = {
    lerEstado() { throw new Error('falha sincrona'); }
  };
  const { handler: h2, logger: logger2 } = handlerCom(storeRuim);
  const res2 = await health(h2);
  assert.strictEqual(res2.status, 200);
  assert.strictEqual(res2.json.ok, true);
  assert.strictEqual(res2.json.saudavel, false);
  assert.strictEqual(res2.json.status, 'desconhecido');
  assert.strictEqual(res2.json.frescor.limite_ms, LIMITE_PADRAO);
  assert.strictEqual(res2.json.frescor.incremental, null);
  assert.strictEqual(res2.json.frescor.reconciliacao, null);
  assert.strictEqual(logger2.linhas.filter(l => l.nivel === 'warn').length, 2);

  // Sem store.lerEstado: não há estado, mas não derruba o endpoint.
  const { handler: h3 } = handlerCom({});
  const res3 = await health(h3);
  assert.strictEqual(res3.status, 200);
  assert.strictEqual(res3.json.ok, true);
  assert.strictEqual(res3.json.saudavel, false);
  assert.strictEqual(res3.json.status, 'sem_execucao');
  assert.strictEqual(res3.json.frescor.incremental, null);
  assert.strictEqual(res3.json.frescor.reconciliacao, null);

  // Falha apenas na reconciliação: incremental fresco segue saudável.
  const storeParcial = {
    async lerEstado(chave) {
      if (chave === 'reconciliacao') throw new Error('falha rec');
      return {
        atualizado_em: '2026-12-23T14:59:00.000Z',
        ultima_execucao: { em: '2026-12-23T14:59:00.000Z', status: 'ok', completo: true }
      };
    }
  };
  const { handler: h4 } = handlerCom(storeParcial);
  const res4 = await health(h4);
  assert.strictEqual(res4.status, 200);
  assert.strictEqual(res4.json.ok, true);
  assert.strictEqual(res4.json.saudavel, true);
  assert.strictEqual(res4.json.status, 'ok');
  assert.strictEqual(res4.json.frescor.incremental.idade_ms, 60000);
  assert.strictEqual(res4.json.frescor.reconciliacao, null);

  // Método não permitido continua 405.
  const { handler: h5 } = handlerCom(criarFakeStore());
  const post = await chamarHandler(h5, { method: 'POST', url: '/health' });
  assert.strictEqual(post.status, 405);
}

function grupoConfig() {
  const padrao = carregarConfig({});
  assert.strictEqual(padrao.healthMaxIdleMs, 900000);

  const override = carregarConfig({ HEALTH_MAX_IDLE_MS: '1200000' });
  assert.strictEqual(override.healthMaxIdleMs, 1200000);

  const minimo = carregarConfig({ HEALTH_MAX_IDLE_MS: '1000' });
  assert.strictEqual(minimo.healthMaxIdleMs, 60000);
  const minExato = carregarConfig({ HEALTH_MAX_IDLE_MS: '60000' });
  assert.strictEqual(minExato.healthMaxIdleMs, 60000);

  const maximo = carregarConfig({ HEALTH_MAX_IDLE_MS: '999999999' });
  assert.strictEqual(maximo.healthMaxIdleMs, 86400000);
  const maxExato = carregarConfig({ HEALTH_MAX_IDLE_MS: '86400000' });
  assert.strictEqual(maxExato.healthMaxIdleMs, 86400000);

  assert.strictEqual(carregarConfig({ HEALTH_MAX_IDLE_MS: 'abc' }).healthMaxIdleMs, 900000);
  assert.strictEqual(carregarConfig({ HEALTH_MAX_IDLE_MS: '' }).healthMaxIdleMs, 900000);
  assert.strictEqual(carregarConfig({ HEALTH_MAX_IDLE_MS: '   ' }).healthMaxIdleMs, 900000);
  assert.strictEqual(carregarConfig({ HEALTH_MAX_IDLE_MS: '900000.9' }).healthMaxIdleMs, 900000);
  assert.strictEqual(carregarConfig({ HEALTH_MAX_IDLE_MS: '-10' }).healthMaxIdleMs, 60000);
  assert.strictEqual(carregarConfig({ HEALTH_MAX_IDLE_MS: '120000' }).healthMaxIdleMs, 120000);
}

(async function main() {
  const grupos = [
    ['fresco', grupoFresco],
    ['semExecucao', grupoSemExecucao],
    ['atrasado', grupoAtrasado],
    ['erro', grupoErro],
    ['falhaLeitura', grupoFalhaLeitura],
    ['config', grupoConfig]
  ];
  for (const [nome, fn] of grupos) {
    await fn();
  }
  console.log('FASE 3 HEALTH: ' + grupos.length + ' grupos ALL PASSED');
})().catch(err => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
