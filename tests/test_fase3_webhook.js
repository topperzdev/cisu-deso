'use strict';

const assert = require('assert');
const {
  validarAssinatura,
  extrairEvento,
  EVENTOS_RELEVANTES
} = require('../worker/lib/webhook');
const { criarHandler } = require('../worker/lib/handler');
const { criarSincronizador } = require('../worker/lib/sync');
const {
  criarFakeChatwoot,
  criarFakeStore,
  criarLogger,
  assinarWebhook,
  chamarHandler
} = require('./helpers/worker_fakes');

const REV = '2026-12-23T14:00:00.000Z/2026-12-23T14:05:00.000Z';

function conversaDetalhe(extra) {
  return Object.assign({
    id: 5348,
    status: 'resolved',
    created_at: 1766480000,
    updated_at: '2026-12-23T14:00:00.000Z',
    last_activity_at: '2026-12-23T14:05:00.000Z',
    inbox_id: 12,
    labels: ['cisu'],
    custom_attributes: {
      unidade_operacional: 'ETA BOQUIM',
      data_ocorrencia: '2026-12-23',
      hora_ocorrencia: '08:00',
      data_conclusao: '2026-12-23',
      hora_conclusao: '10:30',
      cancelado: 'Não',
      ocorrencia_programada: 'Não',
      tipo_contato: 'Cliente',
      tipo_ocorrencia: 'Falta de água',
      tipo_servico: 'Vazamento na rede distribuidora',
      percentual_reducao: '10',
      cisu_abertura: 'CISU-1',
      cisu_fechamento: 'CISU-2',
      informacoes_adicionais: 'Obs teste'
    }
  }, extra || {});
}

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

async function grupoAssinatura() {
  const secret = 'segredo-teste';
  const body = '{"event":"conversation_updated","id":5348}';
  const ts = String(1700000000);
  const sig = assinarWebhook(secret, ts, body);
  assert.strictEqual(validarAssinatura({ secret, timestamp: ts, signature: sig, rawBody: Buffer.from(body, 'utf8') }), true);
  assert.strictEqual(validarAssinatura({ secret, timestamp: ts, signature: sig, rawBody: body + ' ' }), false);
  assert.strictEqual(validarAssinatura({ secret: 'outro', timestamp: ts, signature: sig, rawBody: body }), false);
  assert.strictEqual(validarAssinatura({ secret, timestamp: ts, signature: 'sha256=' + '0'.repeat(64), rawBody: body }), false);
  assert.strictEqual(validarAssinatura({ secret, timestamp: ts, signature: 'md5=abc', rawBody: body }), false);
  assert.strictEqual(validarAssinatura({ secret, timestamp: 'abc', signature: sig, rawBody: body }), false);
  assert.strictEqual(validarAssinatura({ secret, timestamp: '', signature: sig, rawBody: body }), false);
  assert.strictEqual(validarAssinatura({ secret: '', timestamp: ts, signature: sig, rawBody: body }), false);
  // Tolerância opcional: fora da janela rejeita; dentro aceita.
  assert.strictEqual(validarAssinatura({
    secret, timestamp: ts, signature: sig, rawBody: body,
    toleranceSeconds: 300, nowSeconds: 1700000000
  }), true);
  assert.strictEqual(validarAssinatura({
    secret, timestamp: ts, signature: sig, rawBody: body,
    toleranceSeconds: 300, nowSeconds: 1700000500
  }), false);
  assert.strictEqual(validarAssinatura({
    secret, timestamp: ts, signature: sig, rawBody: body,
    toleranceSeconds: 0, nowSeconds: 1700500000
  }), true);
}

function grupoExtrairEvento() {
  assert.deepStrictEqual(EVENTOS_RELEVANTES.slice().sort(), [
    'contact_created', 'contact_updated', 'conversation_created',
    'conversation_status_changed', 'conversation_updated',
    'message_created', 'message_updated'
  ]);

  const conv = extrairEvento({ event: 'conversation_updated', id: 5348 });
  assert.strictEqual(conv.relevante, true);
  assert.strictEqual(conv.tipo, 'conversa');
  assert.strictEqual(conv.conversaId, 5348);
  assert.strictEqual(conv.evento, 'conversation_updated');

  const status = extrairEvento({ event: 'conversation_status_changed', payload: { id: 10, status: 'resolved' } });
  assert.strictEqual(status.relevante, true);
  assert.strictEqual(status.conversaId, 10);

  const msg = extrairEvento({
    event: 'message_created',
    id: 99,
    conversation: { id: 5348, meta: { sender: { id: 7 } } },
    sender: { id: 7 }
  });
  assert.strictEqual(msg.relevante, true);
  assert.strictEqual(msg.tipo, 'mensagem');
  assert.strictEqual(msg.conversaId, 5348);
  assert.strictEqual(msg.contatoId, 7);
  assert.strictEqual(msg.mensagemId, 99);

  const contato = extrairEvento({ event: 'contact_updated', contact: { id: 7 } });
  assert.strictEqual(contato.relevante, true);
  assert.strictEqual(contato.tipo, 'contato');
  assert.strictEqual(contato.contatoId, 7);

  const contatoDireto = extrairEvento({ event: 'contact_created', id: 8 });
  assert.strictEqual(contatoDireto.relevante, true);
  assert.strictEqual(contatoDireto.contatoId, 8);

  const ignorado = extrairEvento({ event: 'conversation_typing_on', id: 1 });
  assert.strictEqual(ignorado.relevante, false);
  assert.strictEqual(ignorado.motivo, 'evento_ignorado');

  const semId = extrairEvento({ event: 'conversation_updated' });
  assert.strictEqual(semId.relevante, false);
  assert.strictEqual(semId.motivo, 'id_ausente');

  const invalido = extrairEvento(null);
  assert.strictEqual(invalido.relevante, false);
}

async function grupoHandlerWebhook() {
  let processados = 0;
  let ultimo = null;
  let falhar = false;
  const sync = {
    async processarEvento(info, payload) {
      processados++;
      ultimo = { info, payload };
      if (falhar) throw new Error('erro simulado');
      return { resultado: { id: info.conversaId, atualizado: true } };
    }
  };
  const store = criarFakeStore();
  const handler = criarHandler({ config: configBase(), sync, store, logger: criarLogger() });

  const health = await chamarHandler(handler, { method: 'GET', url: '/health' });
  assert.strictEqual(health.status, 200);
  assert.strictEqual(health.json.ok, true);
  assert.strictEqual(health.json.service, 'cisu-worker');

  const secret = 'segredo-webhook';
  const ts = '1700000100';
  const body = JSON.stringify({ event: 'conversation_updated', id: 5348, updated_at: '2026-12-23T14:00:00.000Z' });
  const headersValidos = {
    'content-type': 'application/json',
    'x-chatwoot-timestamp': ts,
    'x-chatwoot-signature': assinarWebhook(secret, ts, body)
  };

  const invalida = await chamarHandler(handler, {
    method: 'POST', url: '/webhook/chatwoot',
    headers: Object.assign({}, headersValidos, { 'x-chatwoot-signature': 'sha256=' + 'a'.repeat(64) }),
    body
  });
  assert.strictEqual(invalida.status, 401);
  assert.strictEqual(processados, 0);

  const ignoradoBody = JSON.stringify({ event: 'conversation_typing_on', id: 1 });
  const ignorado = await chamarHandler(handler, {
    method: 'POST', url: '/webhook/chatwoot',
    headers: {
      'content-type': 'application/json',
      'x-chatwoot-timestamp': ts,
      'x-chatwoot-signature': assinarWebhook(secret, ts, ignoradoBody)
    },
    body: ignoradoBody
  });
  assert.strictEqual(ignorado.status, 200);
  assert.strictEqual(ignorado.json.ignorado, true);
  assert.strictEqual(processados, 0);

  const ok = await chamarHandler(handler, {
    method: 'POST', url: '/webhook/chatwoot', headers: headersValidos, body
  });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.json.ok, true);
  assert.strictEqual(processados, 1);
  assert.strictEqual(ultimo.info.tipo, 'conversa');
  assert.strictEqual(ultimo.info.conversaId, 5348);

  const jsonInvalido = 'isto-nao-e-json';
  const bad = await chamarHandler(handler, {
    method: 'POST', url: '/webhook/chatwoot',
    headers: {
      'content-type': 'application/json',
      'x-chatwoot-timestamp': ts,
      'x-chatwoot-signature': assinarWebhook(secret, ts, jsonInvalido)
    },
    body: jsonInvalido
  });
  assert.strictEqual(bad.status, 400);

  falhar = true;
  const erro = await chamarHandler(handler, {
    method: 'POST', url: '/webhook/chatwoot', headers: headersValidos, body
  });
  assert.strictEqual(erro.status, 500);
  assert.strictEqual(erro.json.ok, false);

  const semSecret = criarHandler({ config: configBase({ webhookSecret: '' }), sync, store, logger: criarLogger() });
  const bloqueado = await chamarHandler(semSecret, {
    method: 'POST', url: '/webhook/chatwoot', headers: headersValidos, body
  });
  assert.strictEqual(bloqueado.status, 503);

  const rotaErrada = await chamarHandler(handler, { method: 'GET', url: '/nao-existe' });
  assert.strictEqual(rotaErrada.status, 404);
}

async function grupoHandlerAdmin() {
  const store = criarFakeStore();
  await store.gravarEstado('incremental', { cursor: 1234 });
  const calls = { inc: 0, rec: 0, budget: 0 };
  const sync = {
    async executarIncremental(opts) {
      calls.inc++;
      calls.budget = opts.budgetMs;
      return { ok: true, status: 'ok', mensagem: 'ok' };
    },
    async executarReconciliacao() {
      calls.rec++;
      return { ok: true, status: 'ok' };
    }
  };
  const handler = criarHandler({ config: configBase(), sync, store, logger: criarLogger() });

  const semAuth = await chamarHandler(handler, { method: 'POST', url: '/sync/incremental', body: {} });
  assert.strictEqual(semAuth.status, 401);
  const authErrada = await chamarHandler(handler, {
    method: 'POST', url: '/sync/incremental', headers: { authorization: 'Bearer errado' }, body: {}
  });
  assert.strictEqual(authErrada.status, 401);

  const inc = await chamarHandler(handler, {
    method: 'POST', url: '/sync/incremental',
    headers: { authorization: 'Bearer token-admin' }, body: { budgetMs: 1234 }
  });
  assert.strictEqual(inc.status, 200);
  assert.strictEqual(calls.inc, 1);
  assert.strictEqual(calls.budget, 1234);

  const rec = await chamarHandler(handler, {
    method: 'POST', url: '/sync/reconcile', headers: { 'x-worker-token': 'token-admin' }, body: ''
  });
  assert.strictEqual(rec.status, 200);
  assert.strictEqual(calls.rec, 1);

  const budgetInvalido = await chamarHandler(handler, {
    method: 'POST', url: '/sync/incremental',
    headers: { authorization: 'Bearer token-admin' }, body: { budgetMs: -5 }
  });
  assert.strictEqual(budgetInvalido.status, 400);

  const status = await chamarHandler(handler, {
    method: 'GET', url: '/status', headers: { authorization: 'Bearer token-admin' }
  });
  assert.strictEqual(status.status, 200);
  assert.strictEqual(status.json.ok, true);
  assert.strictEqual(status.json.publicacao.carga, 'carga-teste');
  assert.strictEqual(status.json.estado.incremental.cursor, 1234);

  const semToken = criarHandler({ config: configBase({ adminToken: '' }), sync, store, logger: criarLogger() });
  const bloqueado = await chamarHandler(semToken, {
    method: 'POST', url: '/sync/incremental', headers: { authorization: 'Bearer token-admin' }, body: {}
  });
  assert.strictEqual(bloqueado.status, 503);
}

async function grupoWebhookConversa() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore();
  const logger = criarLogger();
  const agora = '2026-12-23T15:00:00.000Z';
  const sync = criarSincronizador({
    config: { incrementalOverlapSeconds: 120, syncBudgetMs: 60000, reconcileBudgetMs: 60000 },
    chatwoot, store, logger, now: () => Date.parse(agora)
  });

  chatwoot.definirDetalhe(5348, conversaDetalhe());
  chatwoot.definirMensagens(5348, [
    { id: 10, content: '> Titulo: Queda de energia\n> Unidade: ETA BOQUIM\n\nSem energia na estação', created_at: 1766480000 },
    { id: 11, content: 'Equipe acionada', created_at: 1766480600 }
  ]);
  const payload = {
    event: 'conversation_updated',
    id: 5348,
    status: 'resolved',
    updated_at: '2026-12-23T14:00:00.000Z',
    last_activity_at: '2026-12-23T14:05:00.000Z',
    custom_attributes: { data_ocorrencia: '2026-12-23', hora_conclusao: '13:59', unidade_operacional: 'ETA BOQUIM' }
  };
  const info = extrairEvento(payload);
  assert.strictEqual(info.relevante, true);
  assert.strictEqual(info.tipo, 'conversa');

  const primeira = await sync.processarEvento(info, payload);
  assert.strictEqual(primeira.resultado.atualizado, true);
  assert.strictEqual(primeira.resultado.ignorado, false);
  assert.strictEqual(chatwoot.estado.chamadas.obterConversa, 1);

  const salva = store.objeto('conversa', 5348);
  assert.ok(salva);
  assert.strictEqual(salva.dados.custom_attributes.hora_conclusao, '10:30');
  assert.strictEqual(salva.dados.status, 'resolved');

  const linha = store.linha(5348);
  assert.ok(linha);
  assert.strictEqual(linha.carga, 'carga-teste');
  assert.strictEqual(linha.chamado, 5348);
  assert.strictEqual(linha.revisao, REV);
  assert.strictEqual(linha.lido_em, agora);
  assert.strictEqual(linha.dados.status, 'Resolvido');
  assert.strictEqual(linha.dados.protocolo, '#5348');
  assert.strictEqual(linha.dados.unidade, 'ETA BOQUIM');
  assert.strictEqual(linha.dados.gerencia, 'GRSU');
  assert.strictEqual(linha.dados.coordenacao, 'CNLA');
  assert.strictEqual(linha.dados.data_inicio, '2026-12-23');
  assert.strictEqual(linha.dados.data_conclusao, '2026-12-23');
  assert.strictEqual(linha.dados.hora_inicio, '08:00');
  assert.strictEqual(linha.dados.hora_conclusao, '10:30');
  assert.strictEqual(linha.dados.titulo, 'Queda de energia');
  assert.strictEqual(linha.dados.resumo, 'Sem energia na estação');
  assert.strictEqual(Object.keys(linha.dados).length, 27);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(linha.dados, 'pe_afetado'), false);
  assert.deepStrictEqual(linha.cabecalho, { titulo: 'Queda de energia', resumo: 'Sem energia na estação' });

  const mensagens = store.objetosDe('mensagem').map(o => o.id).sort();
  assert.deepStrictEqual(mensagens, ['10', '11']);
  assert.strictEqual(store.estado.tocagens.length, 1);
  assert.strictEqual(store.estado.tocagens[0], agora);

  const estadoWebhook = await store.lerEstado('webhook');
  assert.strictEqual(estadoWebhook.ok, true);
  assert.strictEqual(estadoWebhook.evento, 'conversation_updated');
  assert.strictEqual(estadoWebhook.conversa_id, 5348);
  assert.strictEqual(estadoWebhook.resultado.atualizado, true);

  // Mesmo evento de novo: revisão igual pula sem buscar detalhe/mensagens.
  const segunda = await sync.processarEvento(info, payload);
  assert.strictEqual(segunda.resultado.atualizado, false);
  assert.strictEqual(segunda.resultado.ignorado, true);
  assert.strictEqual(chatwoot.estado.chamadas.obterConversa, 1);
  assert.strictEqual(store.estado.tocagens.length, 1);
  assert.strictEqual(store.estado.chamadas.salvarLinha, 1);
}

async function grupoMessageUpdated() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore();
  const sync = criarSincronizador({
    config: { syncBudgetMs: 60000, reconcileBudgetMs: 60000 },
    chatwoot, store, logger: criarLogger(),
    now: () => Date.parse('2026-12-23T15:10:00.000Z')
  });
  const detalhe = conversaDetalhe();
  chatwoot.definirDetalhe(5348, detalhe);
  chatwoot.definirMensagens(5348, [{ id: 100, content: 'Outra mensagem' }]);
  store.definirObjeto('conversa', 5348, detalhe, 5348);
  store.definirObjeto('mensagem', 50, { id: 50, content: '> Titulo: Antigo\n\nResumo antigo' }, 5348);
  store.definirObjeto('mensagem', 100, { id: 100, content: 'Outra mensagem' }, 5348);
  store.definirLinha({
    carga: 'carga-teste', chamado: 5348,
    dados: { titulo: 'Antigo', resumo: 'Resumo antigo' },
    revisao: REV, cabecalho: { titulo: 'Antigo', resumo: 'Resumo antigo' },
    lido_em: '2026-12-23T14:30:00.000Z'
  });

  const payloadMsg = {
    event: 'message_updated',
    id: 50,
    content: '> Titulo: Atualizado\n> Unidade: ETA BOQUIM\n\nResumo atualizado',
    sender: { id: 7 },
    conversation: {
      id: 5348,
      updated_at: '2026-12-23T14:00:00.000Z',
      last_activity_at: '2026-12-23T14:05:00.000Z'
    }
  };
  const info = extrairEvento(payloadMsg);
  assert.strictEqual(info.relevante, true);
  assert.strictEqual(info.tipo, 'mensagem');
  assert.strictEqual(info.mensagemId, 50);
  assert.strictEqual(info.conversaId, 5348);

  const res = await sync.processarEvento(info, payloadMsg);
  assert.strictEqual(res.resultado.atualizado, true);
  assert.strictEqual(chatwoot.estado.chamadas.obterConversa, 1);
  assert.strictEqual(store.objeto('mensagem', 50).dados.content,
    '> Titulo: Atualizado\n> Unidade: ETA BOQUIM\n\nResumo atualizado');
  const linha = store.linha(5348);
  assert.strictEqual(linha.cabecalho.titulo, 'Atualizado');
  assert.strictEqual(linha.cabecalho.resumo, 'Resumo atualizado');
  assert.strictEqual(linha.dados.titulo, 'Atualizado');
  assert.strictEqual(linha.dados.resumo, 'Resumo atualizado');
  const pedidos = chatwoot.estado.mensagensPedidas.map(p => p.after);
  assert.ok(pedidos.indexOf(100) !== -1, 'deve buscar mensagens novas com after=100');
}

async function grupoContatoNotas() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore();
  const sync = criarSincronizador({
    config: { syncBudgetMs: 60000, reconcileBudgetMs: 60000 },
    chatwoot, store, logger: criarLogger(),
    now: () => Date.parse('2026-12-23T15:20:00.000Z')
  });
  chatwoot.definirContato(7, { id: 7, name: 'Maria', phone_number: '+55 79 9999-0000', identifier: 'maria@exemplo.com' });
  chatwoot.definirNotas(7, [
    { id: 'n1', content: 'Portão azul' },
    { id: 'n2', content: 'Ligar antes de ir' }
  ]);
  store.definirObjeto('nota_contato', 'antiga', { id: 'antiga', content: 'Nota antiga' }, 7);

  const payload = { event: 'contact_updated', id: 7 };
  const info = extrairEvento(payload);
  assert.strictEqual(info.tipo, 'contato');
  const res = await sync.processarEvento(info, payload);
  assert.strictEqual(res.resultado.atualizado, true);
  assert.strictEqual(res.resultado.notas, 2);

  const contato = store.objeto('contato', 7);
  assert.ok(contato);
  assert.strictEqual(contato.conversa_id, null);
  assert.strictEqual(contato.dados.name, 'Maria');
  assert.strictEqual(store.objeto('nota_contato', 'antiga'), null);
  const notas = store.notasDe(7);
  assert.strictEqual(notas.length, 2);
  assert.deepStrictEqual(notas.map(n => n.dados.id).sort(), ['n1', 'n2']);
  assert.ok(notas.every(n => Number(n.conversa_id) === 7));
  assert.strictEqual(store.estado.tocagens.length, 1);
  const estadoWebhook = await store.lerEstado('webhook');
  assert.strictEqual(estadoWebhook.ok, true);
  assert.strictEqual(estadoWebhook.contato_id, 7);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1);
  assert.strictEqual(chatwoot.estado.chamadas.listarNotas, 1);
}

(async function main() {
  const grupos = [
    ['assinatura', grupoAssinatura],
    ['extrairEvento', grupoExtrairEvento],
    ['handlerWebhook', grupoHandlerWebhook],
    ['handlerAdmin', grupoHandlerAdmin],
    ['webhookConversa', grupoWebhookConversa],
    ['messageUpdated', grupoMessageUpdated],
    ['contatoNotas', grupoContatoNotas]
  ];
  for (const [nome, fn] of grupos) {
    await fn();
  }
  console.log('FASE 3 WEBHOOK: ' + grupos.length + ' grupos ALL PASSED');
})().catch(err => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
