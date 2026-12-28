'use strict';

// Fase 3 (painéis nativos do SGO): snapshot de equipes do Chatwoot
// (tipo='equipe') e atualização básica de contatos durante a sincronização
// de conversas, com cache curto por contato.

const assert = require('assert');
const { criarSincronizador, revisaoDe, contatoIdDe } = require('../worker/lib/sync');
const { criarChatwoot } = require('../worker/lib/chatwoot');
const { criarStore } = require('../worker/lib/supabase');
const {
  criarFakeChatwoot,
  criarFakeStore,
  criarLogger
} = require('./helpers/worker_fakes');

const BASE_ISO = '2026-12-23T12:00:00.000Z';
const BASE = Math.floor(Date.parse(BASE_ISO) / 1000);
const CARGA = 'carga-teste';
const TTL_CONTATO_MS = 600000;
const TTL_EQUIPES_MS = 3600000;

function iso(segundos) {
  return new Date(segundos * 1000).toISOString();
}

// A API real do Chatwoot devolve os timestamps das conversas em epoch
// (segundos) e a equipe apenas em meta.team ({ id, name }).
function resumo(id, atividadeSeg, extra) {
  const ex = extra || {};
  const meta = Object.assign({
    team: { id: 114, name: 'ETA Boquim' }
  }, ex.meta || {});
  return Object.assign({
    id: id,
    updated_at: atividadeSeg - 60,
    last_activity_at: atividadeSeg
  }, ex, { meta: meta });
}

function detalhe(id, atividadeSeg, extra) {
  const ex = extra || {};
  const r = resumo(id, atividadeSeg, ex);
  const atributos = Object.assign({
    unidade_operacional: 'ETA BOQUIM',
    data_ocorrencia: '2026-12-23',
    hora_ocorrencia: '08:00',
    data_conclusao: '2026-12-23',
    hora_conclusao: '09:00',
    cancelado: 'Não'
  }, ex.custom_attributes || {});
  return Object.assign({
    id: id,
    status: 'open',
    created_at: BASE - 3600,
    updated_at: r.updated_at,
    last_activity_at: r.last_activity_at,
    inbox_id: 3
  }, ex, { custom_attributes: atributos, meta: r.meta });
}

function publicacaoBase(extra) {
  return Object.assign({
    carga: CARGA,
    concluida_em: BASE_ISO,
    atualizada_em: BASE_ISO
  }, extra || {});
}

function criarCenario(configExtra) {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const logger = criarLogger();
  const clock = { agora: BASE * 1000 };
  const sync = criarSincronizador({
    config: Object.assign({
      incrementalOverlapSeconds: 120,
      syncBudgetMs: 60000,
      reconcileBudgetMs: 60000,
      maxPaginas: 50,
      maxMessagePages: 20,
      maxHeaderPages: 10
    }, configExtra || {}),
    chatwoot: chatwoot,
    store: store,
    logger: logger,
    now: function () { return clock.agora; }
  });
  return { chatwoot, store, logger, clock, sync };
}

function grupoHelpersContatoId() {
  assert.strictEqual(contatoIdDe({ contact_id: 12 }), 12);
  assert.strictEqual(contatoIdDe({ contact_id: '12' }), 12);
  assert.strictEqual(contatoIdDe({ contact_id: ' 12 ' }), 12);
  assert.strictEqual(contatoIdDe({ meta: { sender: { id: 7 } } }), 7);
  assert.strictEqual(contatoIdDe({ meta: { sender: { id: '7' } } }), 7);
  assert.strictEqual(contatoIdDe({ meta: { contact: { id: 8 } } }), 8);
  assert.strictEqual(contatoIdDe({ meta: { contact: { id: '8' } } }), 8);
  // Precedência: contact_id > meta.sender.id > meta.contact.id.
  assert.strictEqual(contatoIdDe({ contact_id: 3, meta: { sender: { id: 7 } } }), 3);
  assert.strictEqual(contatoIdDe({ meta: { sender: { id: 0 }, contact: { id: 8 } } }), 8);
  assert.strictEqual(contatoIdDe({ contact_id: null, meta: { sender: { id: 'x' }, contact: { id: 8 } } }), 8);
  // Inválidos são ignorados.
  assert.strictEqual(contatoIdDe({ contact_id: 0 }), 0);
  assert.strictEqual(contatoIdDe({ contact_id: -4 }), 0);
  assert.strictEqual(contatoIdDe({ contact_id: 1.5 }), 0);
  assert.strictEqual(contatoIdDe({ contact_id: 'abc' }), 0);
  assert.strictEqual(contatoIdDe({ meta: { sender: {} } }), 0);
  assert.strictEqual(contatoIdDe({ meta: { sender: { id: -1 }, contact: { id: 'x' } } }), 0);
  assert.strictEqual(contatoIdDe({ meta: null }), 0);
  assert.strictEqual(contatoIdDe({}), 0);
  assert.strictEqual(contatoIdDe(null), 0);
}

async function grupoChatwootListarTimes() {
  const chamadas = [];
  const http = {
    requisitar: async function (alvo, req) {
      chamadas.push({ alvo: alvo, req: req });
      return {
        data: {
          payload: [
            { id: 5, name: 'Equipe Campo', description: 'Atendimento externo' },
            { id: '7', name: 'Equipe Textual' },
            { id: 0, name: 'Inválida' },
            { id: -1, name: 'Negativa' },
            { id: 'x', name: 'Sem id numérico' },
            null,
            'texto',
            { name: 'Sem id' }
          ]
        }
      };
    }
  };
  const chatwoot = criarChatwoot({
    chatwootUrl: 'https://chat.exemplo/',
    chatwootAccountId: 42,
    chatwootToken: 'tok-teste'
  }, http);

  const times = await chatwoot.listarTimes();
  assert.strictEqual(chamadas.length, 1);
  assert.strictEqual(chamadas[0].alvo, 'https://chat.exemplo/api/v1/accounts/42/teams');
  assert.strictEqual(chamadas[0].req.method, 'GET');
  assert.strictEqual(chamadas[0].req.headers.api_access_token, 'tok-teste');
  assert.strictEqual(chamadas[0].req.headers['Content-Type'], 'application/json');
  assert.deepStrictEqual(times, [
    { id: 5, name: 'Equipe Campo', description: 'Atendimento externo' },
    { id: 7, name: 'Equipe Textual' }
  ]);

  // Array direto também é aceito.
  http.requisitar = async function () { return [{ id: 9, name: 'Direta' }]; };
  assert.deepStrictEqual(await chatwoot.listarTimes(), [{ id: 9, name: 'Direta' }]);

  // Resposta sem lista vira erro (mesmo contrato de listarConversas).
  http.requisitar = async function () { return {}; };
  await assert.rejects(function () { return chatwoot.listarTimes(); });
}

async function grupoStoreSalvarTimes() {
  const chamadas = [];
  const http = {
    requisitar: async function (alvo, req) {
      chamadas.push({ alvo: alvo, req: req });
      return '';
    }
  };
  const store = criarStore({
    supabaseUrl: 'https://exemplo.supabase.co',
    supabaseKey: 'sb_secret_teste'
  }, http, { logger: criarLogger() });

  const n = await store.salvarTimes(CARGA, [
    { id: 3, name: 'Equipe A' },
    { id: '4', name: 'Equipe B' },
    { id: 9, name: 'Equipe\u0000Sanitizada' },
    { id: 0, name: 'Inválida' },
    { name: 'Sem id' },
    null
  ]);
  assert.strictEqual(n, 3);
  assert.strictEqual(chamadas.length, 1);
  assert.ok(chamadas[0].alvo.indexOf('cisu_chatwoot_objetos?on_conflict=carga,tipo,id') !== -1);
  assert.strictEqual(chamadas[0].req.method, 'POST');
  assert.strictEqual(chamadas[0].req.headers['Content-Type'], 'application/json');
  assert.ok(chamadas[0].req.headers.Prefer.indexOf('resolution=merge-duplicates') !== -1);
  const corpo = JSON.parse(chamadas[0].req.body);
  assert.deepStrictEqual(corpo, [
    { carga: CARGA, tipo: 'equipe', id: '3', conversa_id: null, dados: { id: 3, name: 'Equipe A' } },
    { carga: CARGA, tipo: 'equipe', id: '4', conversa_id: null, dados: { id: '4', name: 'Equipe B' } },
    { carga: CARGA, tipo: 'equipe', id: '9', conversa_id: null, dados: { id: 9, name: 'EquipeSanitizada' } }
  ]);

  // Sem nenhum item válido, não chama a API e retorna 0.
  const vazio = await store.salvarTimes(CARGA, [{ id: 'x' }, null]);
  assert.strictEqual(vazio, 0);
  assert.strictEqual(chamadas.length, 1);
}

async function grupoIncrementalSalvaEquipes() {
  const { chatwoot, store, sync } = criarCenario();
  chatwoot.estado.times = [
    { id: 5, name: 'Equipe Campo', description: 'Atendimento externo' },
    { id: '7', name: 'Equipe Textual' },
    { id: 0, name: 'Inválida' }
  ];
  chatwoot.estado.conversas = [resumo(1001, BASE + 100)];
  chatwoot.definirDetalhe(1001, detalhe(1001, BASE + 100));

  const res = await sync.executarIncremental();

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.erros, 0);
  assert.strictEqual(res.atualizados, 1);
  assert.strictEqual(chatwoot.estado.chamadas.listarTimes, 1);
  assert.strictEqual(store.estado.chamadas.salvarTimes, 1);

  const equipes = store.objetosDe('equipe');
  assert.strictEqual(equipes.length, 2);
  const eq5 = store.objeto('equipe', 5);
  assert.ok(eq5);
  assert.strictEqual(eq5.carga, CARGA);
  assert.strictEqual(eq5.tipo, 'equipe');
  assert.strictEqual(typeof eq5.id, 'string');
  assert.strictEqual(eq5.id, '5');
  assert.strictEqual(eq5.conversa_id, null);
  assert.strictEqual(eq5.dados.name, 'Equipe Campo');
  assert.strictEqual(eq5.dados.id, 5);

  const eq7 = store.objeto('equipe', 7);
  assert.ok(eq7);
  assert.strictEqual(eq7.tipo, 'equipe');
  assert.strictEqual(typeof eq7.id, 'string');
  assert.strictEqual(eq7.id, '7');
  assert.strictEqual(eq7.conversa_id, null);
  assert.strictEqual(eq7.dados.name, 'Equipe Textual');

  // A carga da conversa continua normal.
  assert.ok(store.linha(1001));
}

async function grupoIncrementalFalhaEquipesNaoQuebra() {
  const { chatwoot, store, logger, sync } = criarCenario();
  chatwoot.estado.erros.listarTimes.add('*');
  chatwoot.estado.times = [{ id: 5, name: 'Equipe Campo' }];
  chatwoot.estado.conversas = [resumo(1101, BASE + 200)];
  chatwoot.definirDetalhe(1101, detalhe(1101, BASE + 200));

  const res = await sync.executarIncremental();

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.erros, 0);
  assert.strictEqual(res.atualizados, 1);
  assert.deepStrictEqual(res.falhas, []);
  assert.ok(store.linha(1101));
  assert.strictEqual(store.objetosDe('equipe').length, 0);
  assert.strictEqual(store.estado.chamadas.salvarTimes, 0);
  assert.strictEqual(chatwoot.estado.chamadas.listarTimes, 1);
  assert.ok(logger.linhas.some(l => l.nivel === 'warn' && l.msg.indexOf('equipes') !== -1),
    'falha em listarTimes deve gerar warn');
  const estado = await store.lerEstado('incremental');
  assert.strictEqual(estado.ultima_execucao.erros, 0);
  assert.strictEqual(estado.ultima_execucao.status, 'ok');

  // Falha ao gravar equipes (salvarTimes) também é apenas warn.
  const c2 = criarCenario();
  c2.chatwoot.estado.times = [{ id: 6, name: 'Equipe Falha' }];
  c2.chatwoot.estado.conversas = [resumo(1102, BASE + 200)];
  c2.chatwoot.definirDetalhe(1102, detalhe(1102, BASE + 200));
  c2.store.salvarTimes = async function () { throw new Error('falha simulada ao salvar equipes'); };

  const res2 = await c2.sync.executarIncremental();
  assert.strictEqual(res2.ok, true);
  assert.strictEqual(res2.status, 'ok');
  assert.strictEqual(res2.erros, 0);
  assert.ok(c2.store.linha(1102));
  assert.strictEqual(c2.store.objetosDe('equipe').length, 0);
  assert.ok(c2.logger.linhas.some(l => l.nivel === 'warn' && l.msg.indexOf('equipes') !== -1),
    'falha em salvarTimes deve gerar warn');
}

async function grupoReconciliacaoSalvaEquipes() {
  const { chatwoot, store, sync } = criarCenario();
  chatwoot.estado.times = [
    { id: 11, name: 'Equipe Reconciliada' },
    { id: '12', name: 'Equipe Textual' }
  ];
  chatwoot.estado.conversas = [resumo(1201, BASE + 500)];
  store.definirLinha({
    carga: CARGA,
    chamado: 1201,
    dados: { stub: true },
    revisao: revisaoDe(resumo(1201, BASE + 500)),
    cabecalho: null,
    lido_em: iso(BASE - 10)
  });

  const res = await sync.executarReconciliacao();

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.erros, 0);
  assert.strictEqual(res.total, 1);
  assert.strictEqual(res.ignorados, 1);
  assert.strictEqual(chatwoot.estado.chamadas.listarTimes, 1);
  assert.strictEqual(store.estado.chamadas.salvarTimes, 1);

  const eq11 = store.objeto('equipe', 11);
  assert.ok(eq11);
  assert.strictEqual(eq11.id, '11');
  assert.strictEqual(eq11.conversa_id, null);
  assert.strictEqual(eq11.dados.name, 'Equipe Reconciliada');
  const eq12 = store.objeto('equipe', 12);
  assert.ok(eq12);
  assert.strictEqual(eq12.id, '12');
  assert.strictEqual(eq12.dados.name, 'Equipe Textual');
}

async function grupoConversaAtualizaContato() {
  const { chatwoot, store, sync } = criarCenario();
  chatwoot.estado.conversas = [resumo(1301, BASE + 300)];
  chatwoot.definirDetalhe(1301, detalhe(1301, BASE + 300, { meta: { sender: { id: 42, name: 'Maria' } } }));
  chatwoot.definirContato(42, { id: 42, name: 'Maria Silva', phone_number: '+55 79 99999-0000' });

  const res = await sync.executarIncremental();

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.erros, 0);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1);
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);
  const contato = store.objeto('contato', 42);
  assert.ok(contato);
  assert.strictEqual(contato.carga, CARGA);
  assert.strictEqual(contato.tipo, 'contato');
  assert.strictEqual(contato.id, '42');
  assert.strictEqual(contato.conversa_id, null);
  assert.strictEqual(contato.dados.id, 42);
  assert.strictEqual(contato.dados.name, 'Maria Silva');
  assert.strictEqual(chatwoot.estado.chamadas.listarNotas, 0, 'contato básico não busca notas');
  assert.strictEqual(store.notasDe(42).length, 0);

  // contact_id direto no detalhe também atualiza o contato.
  chatwoot.definirDetalhe(1302, detalhe(1302, BASE + 400, { contact_id: '43' }));
  chatwoot.definirContato(43, { id: 43, name: 'João' });
  await sync.sincronizarConversa(1302, { motivo: 'teste' });
  assert.ok(store.linha(1302));
  assert.ok(store.objeto('contato', 43));
  assert.strictEqual(store.objeto('contato', 43).id, '43');
  assert.strictEqual(store.objeto('contato', 43).dados.name, 'João');
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 2);

  // meta.contact.id também é aceito.
  chatwoot.definirDetalhe(1303, detalhe(1303, BASE + 500, { meta: { contact: { id: 44 } } }));
  chatwoot.definirContato(44, { id: 44, name: 'Ana' });
  await sync.sincronizarConversa(1303, { motivo: 'teste' });
  assert.ok(store.objeto('contato', 44));
  assert.strictEqual(store.objeto('contato', 44).dados.name, 'Ana');
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 3);

  // atualizarContato: false desliga a atualização básica do contato.
  chatwoot.definirDetalhe(1304, detalhe(1304, BASE + 600, { contact_id: 45 }));
  chatwoot.definirContato(45, { id: 45, name: 'Não deve buscar' });
  await sync.sincronizarConversa(1304, { motivo: 'teste', atualizarContato: false });
  assert.ok(store.linha(1304));
  assert.strictEqual(store.objeto('contato', 45), null);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 3);
}

async function grupoCacheContatoDuasConversas() {
  const { chatwoot, store, sync } = criarCenario();
  chatwoot.estado.conversas = [
    resumo(1401, BASE + 300),
    resumo(1402, BASE + 250)
  ];
  chatwoot.definirDetalhe(1401, detalhe(1401, BASE + 300, { meta: { sender: { id: 77 } } }));
  chatwoot.definirDetalhe(1402, detalhe(1402, BASE + 250, { meta: { contact: { id: 77 } } }));
  chatwoot.definirContato(77, { id: 77, name: 'Contato Compartilhado' });

  const res = await sync.executarIncremental();

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.atualizados, 2);
  assert.strictEqual(res.erros, 0);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1,
    'duas conversas do mesmo contato na mesma execução devem chamar obterContato uma vez');
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);
  assert.ok(store.linha(1401));
  assert.ok(store.linha(1402));
  assert.strictEqual(store.objeto('contato', 77).dados.name, 'Contato Compartilhado');
}

async function grupoCacheContatoTtl() {
  const { chatwoot, store, clock, sync } = criarCenario();
  chatwoot.definirDetalhe(1501, detalhe(1501, BASE + 100, { meta: { sender: { id: 88 } } }));
  chatwoot.definirContato(88, { id: 88, name: 'Cache TTL' });

  await sync.sincronizarConversa(1501, { motivo: 'teste' });
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1);
  assert.strictEqual(store.objeto('contato', 88).dados.name, 'Cache TTL');

  // Dentro do TTL (10 min): nova revisão da conversa não refaz obterContato.
  clock.agora += TTL_CONTATO_MS - 1000;
  chatwoot.definirDetalhe(1501, detalhe(1501, BASE + 700, { meta: { sender: { id: 88 } } }));
  await sync.sincronizarConversa(1501, { motivo: 'teste' });
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1);
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);

  // Após o TTL: refaz obterContato e salva o contato atualizado.
  clock.agora += 2000;
  chatwoot.definirContato(88, { id: 88, name: 'Cache TTL atualizado' });
  chatwoot.definirDetalhe(1501, detalhe(1501, BASE + 1300, { meta: { sender: { id: 88 } } }));
  await sync.sincronizarConversa(1501, { motivo: 'teste' });
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 2);
  assert.strictEqual(store.estado.chamadas.salvarContato, 2);
  assert.strictEqual(store.objeto('contato', 88).dados.name, 'Cache TTL atualizado');
}

async function grupoFalhaContatoNaoAbortaConversa() {
  const { chatwoot, store, logger, sync } = criarCenario();
  chatwoot.estado.conversas = [resumo(1601, BASE + 300)];
  chatwoot.definirDetalhe(1601, detalhe(1601, BASE + 300, { meta: { sender: { id: 91 } } }));
  chatwoot.definirContato(91, { id: 91, name: 'Contato Falho' });
  chatwoot.estado.erros.obterContato.add(91);

  const res = await sync.executarIncremental();

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.erros, 0, 'falha de contato é warn e não conta erro na execução');
  assert.strictEqual(res.atualizados, 1);
  assert.deepStrictEqual(res.falhas, []);
  assert.ok(store.linha(1601), 'linha da conversa deve ser salva mesmo com falha no contato');
  assert.ok(store.objeto('conversa', 1601));
  assert.strictEqual(store.objeto('contato', 91), null);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1);
  assert.strictEqual(store.estado.chamadas.salvarContato, 0);
  assert.ok(logger.linhas.some(l => l.nivel === 'warn' && l.msg.indexOf('contato 91') !== -1),
    'falha em obterContato deve gerar warn');
  const estado = await store.lerEstado('incremental');
  assert.strictEqual(estado.ultima_execucao.erros, 0);
  assert.strictEqual(estado.ultima_execucao.status, 'ok');

  // A falha não grava cache: a próxima conversa do mesmo contato tenta de novo.
  chatwoot.estado.erros.obterContato.delete(91);
  chatwoot.estado.conversas = [resumo(1602, BASE + 400)];
  chatwoot.definirDetalhe(1602, detalhe(1602, BASE + 400, { meta: { sender: { id: 91 } } }));

  const res2 = await sync.executarIncremental();

  assert.strictEqual(res2.status, 'ok');
  assert.strictEqual(res2.erros, 0);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 2);
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);
  assert.ok(store.objeto('contato', 91));
  assert.strictEqual(store.objeto('contato', 91).dados.name, 'Contato Falho');
}

async function grupoContatoEmParaleloDedupe() {
  const { chatwoot, store, sync } = criarCenario();
  chatwoot.definirDetalhe(1701, detalhe(1701, BASE + 100, { meta: { sender: { id: 55 } } }));
  chatwoot.definirDetalhe(1702, detalhe(1702, BASE + 100, { meta: { sender: { id: 55 } } }));
  chatwoot.definirContato(55, { id: 55, name: 'Contato Paralelo' });
  const originalObterContato = chatwoot.obterContato;
  chatwoot.obterContato = async function (id) {
    await new Promise(function (resolve) { setTimeout(resolve, 15); });
    return originalObterContato(id);
  };

  const resultados = await Promise.all([
    sync.sincronizarConversa(1701, { motivo: 'teste' }),
    sync.sincronizarConversa(1702, { motivo: 'teste' })
  ]);

  assert.ok(resultados.every(r => r.atualizado));
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1,
    'buscas simultâneas do mesmo contato devem reutilizar a promise em andamento');
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);
  assert.ok(store.objeto('contato', 55));
  assert.strictEqual(store.objeto('contato', 55).dados.name, 'Contato Paralelo');
}

async function grupoContatoWebhookAtualizaCache() {
  const { chatwoot, store, sync } = criarCenario();
  chatwoot.definirContato(61, { id: 61, name: 'Contato Webhook' });
  chatwoot.definirNotas(61, [{ id: 'n1', content: 'Portão azul' }]);

  const r = await sync.sincronizarContato(61, { tocar: false });

  assert.strictEqual(r.atualizado, true);
  assert.strictEqual(r.notas, 1);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1);
  assert.strictEqual(chatwoot.estado.chamadas.listarNotas, 1);
  assert.ok(store.objeto('contato', 61));
  assert.strictEqual(store.objeto('contato', 61).dados.name, 'Contato Webhook');

  // Conversa do mesmo contato logo depois reaproveita o cache preenchido no webhook.
  chatwoot.definirDetalhe(1801, detalhe(1801, BASE + 100, { meta: { sender: { id: 61 } } }));
  await sync.sincronizarConversa(1801, { motivo: 'teste' });
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1,
    'webhook de contato deve preencher o cache do contato');
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);
  assert.ok(store.linha(1801));
  assert.strictEqual(store.objeto('contato', 61).dados.name, 'Contato Webhook');

  // Webhook que falha não preenche o cache.
  const outro = criarCenario();
  outro.chatwoot.definirContato(62, { id: 62, name: 'Webhook Falho' });
  outro.chatwoot.estado.erros.listarNotas.add(62);
  await assert.rejects(function () { return outro.sync.sincronizarContato(62, { tocar: false }); });
  outro.chatwoot.estado.erros.listarNotas.delete(62);
  outro.chatwoot.definirDetalhe(1802, detalhe(1802, BASE + 100, { meta: { sender: { id: 62 } } }));
  await outro.sync.sincronizarConversa(1802, { motivo: 'teste' });
  assert.strictEqual(outro.chatwoot.estado.chamadas.obterContato, 2,
    'falha no webhook não pode preencher o cache');
  assert.strictEqual(outro.store.estado.chamadas.salvarContato, 1);
  assert.ok(outro.store.objeto('contato', 62));
}

async function grupoFakesAntigosSemMetodos() {
  // Fakes antigos (sem listarTimes/salvarTimes) não podem quebrar a execução.
  const { chatwoot, store, sync } = criarCenario();
  delete chatwoot.listarTimes;
  delete store.salvarTimes;
  chatwoot.estado.conversas = [resumo(1901, BASE + 100)];
  chatwoot.definirDetalhe(1901, detalhe(1901, BASE + 100, { meta: { sender: { id: 99 } } }));
  chatwoot.definirContato(99, { id: 99, name: 'Contato OK' });

  const res = await sync.executarIncremental();

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.erros, 0);
  assert.ok(store.linha(1901));
  assert.strictEqual(store.objeto('contato', 99).dados.name, 'Contato OK');

  // Sem obterContato/salvarContato no fake, a conversa continua sincronizando.
  const c2 = criarCenario();
  delete c2.chatwoot.obterContato;
  delete c2.store.salvarContato;
  c2.chatwoot.definirDetalhe(1902, detalhe(1902, BASE + 100, { meta: { sender: { id: 100 } } }));
  await c2.sync.sincronizarConversa(1902, { motivo: 'teste' });
  assert.ok(c2.store.linha(1902));
  assert.strictEqual(c2.store.objeto('contato', 100), null);
  assert.strictEqual(c2.store.estado.chamadas.salvarContato, 0);
}

async function grupoBackfillContatoSkipIncremental() {
  const { chatwoot, store, logger, clock, sync } = criarCenario();
  const conv = resumo(2001, BASE + 300, {
    meta: {
      team: { id: 5, name: 'Equipe Campo' },
      sender: { id: 201, name: 'Contato Incremental' }
    }
  });
  chatwoot.estado.conversas = [conv];
  store.definirLinha({
    carga: CARGA,
    chamado: 2001,
    dados: { stub: true },
    revisao: revisaoDe(conv),
    cabecalho: null,
    lido_em: iso(BASE - 10)
  });
  chatwoot.definirContato(201, { id: 201, name: 'Contato Incremental' });
  chatwoot.estado.erros.obterContato.add(201);

  // Skip por revisão igual: tenta o contato; falha é só warn e não conta erro.
  const r1 = await sync.executarIncremental();
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.status, 'ok');
  assert.strictEqual(r1.erros, 0);
  assert.strictEqual(r1.ignorados, 1);
  assert.strictEqual(r1.atualizados, 0);
  assert.deepStrictEqual(r1.falhas, []);
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, [], 'skip por revisão igual não abre a conversa');
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1);
  assert.strictEqual(store.estado.chamadas.salvarContato, 0);
  assert.strictEqual(store.objeto('contato', 201), null);
  assert.ok(logger.linhas.some(l => l.nivel === 'warn' && l.msg.indexOf('contato 201') !== -1),
    'falha no backfill do contato deve gerar warn');

  // Falha não entra no cache: o próximo skip por revisão igual tenta de novo.
  chatwoot.estado.erros.obterContato.delete(201);
  const r2 = await sync.executarIncremental();
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.status, 'ok');
  assert.strictEqual(r2.erros, 0);
  assert.strictEqual(r2.ignorados, 1);
  assert.strictEqual(r2.atualizados, 0);
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, []);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 2);
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);
  assert.strictEqual(store.objeto('contato', 201).dados.name, 'Contato Incremental');

  // Dentro do TTL de 10 min, o skip reaproveita o cache e não chama obterContato.
  const r3 = await sync.executarIncremental();
  assert.strictEqual(r3.ok, true);
  assert.strictEqual(r3.erros, 0);
  assert.strictEqual(r3.ignorados, 1);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 2);
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);

  // Expirando o TTL, o skip volta a atualizar o contato básico.
  clock.agora += TTL_CONTATO_MS + 1;
  chatwoot.definirContato(201, { id: 201, name: 'Contato Incremental Atualizado' });
  const r4 = await sync.executarIncremental();
  assert.strictEqual(r4.ok, true);
  assert.strictEqual(r4.erros, 0);
  assert.strictEqual(r4.ignorados, 1);
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, []);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 3);
  assert.strictEqual(store.estado.chamadas.salvarContato, 2);
  assert.strictEqual(store.objeto('contato', 201).dados.name, 'Contato Incremental Atualizado');
}

async function grupoBackfillContatoSkipReconciliacao() {
  const { chatwoot, store, clock, sync } = criarCenario();
  const c1 = resumo(2101, BASE + 200, {
    meta: {
      team: { id: 5, name: 'Equipe Campo' },
      sender: { id: 211, name: 'Contato Reconciliado' }
    }
  });
  const c2 = resumo(2102, BASE + 150, {
    meta: {
      team: { id: 5, name: 'Equipe Campo' },
      sender: { id: 211, name: 'Contato Reconciliado' }
    }
  });
  chatwoot.estado.conversas = [c1, c2];
  [c1, c2].forEach(function (conv, indice) {
    store.definirLinha({
      carga: CARGA,
      chamado: conv.id,
      dados: { stub: true },
      revisao: revisaoDe(conv),
      cabecalho: null,
      lido_em: iso(BASE - 10 - indice)
    });
  });
  chatwoot.definirContato(211, { id: 211, name: 'Contato Reconciliado' });

  // Duas conversas ignoradas do mesmo contato: uma única busca no ciclo.
  const r1 = await sync.executarReconciliacao();
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.status, 'ok');
  assert.strictEqual(r1.erros, 0);
  assert.strictEqual(r1.total, 2);
  assert.strictEqual(r1.ignorados, 2);
  assert.strictEqual(r1.atualizados, 0);
  assert.strictEqual(r1.removidos, 0);
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, [], 'skip por revisão igual não abre a conversa');
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1,
    'conversas ignoradas do mesmo contato devem usar cache/dedupe');
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);
  assert.strictEqual(store.objeto('contato', 211).dados.name, 'Contato Reconciliado');

  // Novo ciclo dentro do TTL: o contato já está no snapshot e no cache.
  const r2 = await sync.executarReconciliacao();
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.erros, 0);
  assert.strictEqual(r2.ignorados, 2);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1);
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);

  // Após o TTL, o contato já existe no snapshot da carga: a reconciliação
  // não volta a buscá-lo no Chatwoot (só contatos ausentes são buscados).
  clock.agora += TTL_CONTATO_MS + 1;
  chatwoot.definirContato(211, { id: 211, name: 'Contato Reconciliado Novo' });
  const r3 = await sync.executarReconciliacao();
  assert.strictEqual(r3.ok, true);
  assert.strictEqual(r3.erros, 0);
  assert.strictEqual(r3.ignorados, 2);
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, []);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1);
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);
  assert.strictEqual(store.objeto('contato', 211).dados.name, 'Contato Reconciliado');
}

async function grupoBackfillContatoSkipConversa() {
  const { chatwoot, store, logger, sync } = criarCenario();

  // Skip 1: resumo com a mesma revisão da linha ignora sem abrir a conversa,
  // mas atualiza o contato básico usando o próprio resumo.
  const r1 = resumo(2201, BASE + 100, {
    meta: {
      team: { id: 5, name: 'Equipe Campo' },
      sender: { id: 221, name: 'Contato Skip 1' }
    }
  });
  chatwoot.definirDetalhe(2201, detalhe(2201, BASE + 100, { meta: { sender: { id: 221, name: 'Contato Skip 1' } } }));
  chatwoot.definirContato(221, { id: 221, name: 'Contato Skip 1' });
  store.definirLinha({
    carga: CARGA,
    chamado: 2201,
    dados: { stub: true },
    revisao: revisaoDe(r1),
    cabecalho: null,
    lido_em: iso(BASE - 10)
  });
  store.definirObjeto('conversa', 2201, detalhe(2201, BASE + 100), 2201);

  const res1 = await sync.sincronizarConversa(2201, { motivo: 'teste', resumo: r1 });
  assert.strictEqual(res1.ignorado, true);
  assert.strictEqual(res1.atualizado, false);
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, []);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1);
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);
  assert.strictEqual(store.objeto('contato', 221).dados.name, 'Contato Skip 1');

  // Repetição dentro do TTL: cache evita nova chamada.
  const res1b = await sync.sincronizarConversa(2201, { motivo: 'teste', resumo: r1 });
  assert.strictEqual(res1b.ignorado, true);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1);
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);

  // Skip 2: sem resumo, busca o detalhe e reconhece a revisão igual; o
  // contato vem do detalhe.
  const det2 = detalhe(2202, BASE + 200, { meta: { sender: { id: 222, name: 'Contato Skip 2' } } });
  chatwoot.definirDetalhe(2202, det2);
  chatwoot.definirContato(222, { id: 222, name: 'Contato Skip 2' });
  store.definirLinha({
    carga: CARGA,
    chamado: 2202,
    dados: { stub: true },
    revisao: revisaoDe(det2),
    cabecalho: null,
    lido_em: iso(BASE - 10)
  });
  store.definirObjeto('conversa', 2202, det2, 2202);

  const res2 = await sync.sincronizarConversa(2202, { motivo: 'teste' });
  assert.strictEqual(res2.ignorado, true);
  assert.strictEqual(res2.atualizado, false);
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, [2202]);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 2);
  assert.strictEqual(store.estado.chamadas.salvarContato, 2);
  assert.strictEqual(store.objeto('contato', 222).dados.name, 'Contato Skip 2');

  // Falha de contato no skip não rejeita nem conta erro; como não entra no
  // cache, o próximo skip tenta de novo.
  const r3 = resumo(2203, BASE + 300, {
    meta: {
      team: { id: 5, name: 'Equipe Campo' },
      sender: { id: 223, name: 'Contato Falho' }
    }
  });
  chatwoot.definirContato(223, { id: 223, name: 'Contato Falho' });
  chatwoot.estado.erros.obterContato.add(223);
  store.definirLinha({
    carga: CARGA,
    chamado: 2203,
    dados: { stub: true },
    revisao: revisaoDe(r3),
    cabecalho: null,
    lido_em: iso(BASE - 10)
  });
  store.definirObjeto('conversa', 2203, detalhe(2203, BASE + 300), 2203);

  const res3 = await sync.sincronizarConversa(2203, { motivo: 'teste', resumo: r3 });
  assert.strictEqual(res3.ignorado, true);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 3);
  assert.strictEqual(store.estado.chamadas.salvarContato, 2);
  assert.strictEqual(store.objeto('contato', 223), null);
  assert.ok(logger.linhas.some(l => l.nivel === 'warn' && l.msg.indexOf('contato 223') !== -1),
    'falha de contato no skip deve gerar warn');

  chatwoot.estado.erros.obterContato.delete(223);
  const res3b = await sync.sincronizarConversa(2203, { motivo: 'teste', resumo: r3 });
  assert.strictEqual(res3b.ignorado, true);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 4);
  assert.strictEqual(store.estado.chamadas.salvarContato, 3);
  assert.strictEqual(store.objeto('contato', 223).dados.name, 'Contato Falho');

  // atualizarContato: false também desliga o backfill nos skips.
  const r4 = resumo(2204, BASE + 400, {
    meta: {
      team: { id: 5, name: 'Equipe Campo' },
      sender: { id: 224, name: 'Não deve buscar' }
    }
  });
  chatwoot.definirContato(224, { id: 224, name: 'Não deve buscar' });
  store.definirLinha({
    carga: CARGA,
    chamado: 2204,
    dados: { stub: true },
    revisao: revisaoDe(r4),
    cabecalho: null,
    lido_em: iso(BASE - 10)
  });
  store.definirObjeto('conversa', 2204, detalhe(2204, BASE + 400), 2204);

  const res4 = await sync.sincronizarConversa(2204, {
    motivo: 'teste',
    resumo: r4,
    atualizarContato: false
  });
  assert.strictEqual(res4.ignorado, true);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 4);
  assert.strictEqual(store.objeto('contato', 224), null);
}

async function grupoReconciliacaoContatosSnapshot() {
  const { chatwoot, store, sync } = criarCenario();
  // Contatos 301 e 302 já existem no snapshot; 303 ainda não.
  store.definirObjeto('contato', 301, { id: 301, name: 'Existente A' });
  store.definirObjeto('contato', 302, { id: 302, name: 'Existente B' });
  chatwoot.definirContato(301, { id: 301, name: 'Existente A' });
  chatwoot.definirContato(302, { id: 302, name: 'Existente B' });
  chatwoot.definirContato(303, { id: 303, name: 'Ausente C' });

  const c0 = resumo(3100, BASE + 500);
  const c1 = resumo(3101, BASE + 400, {
    meta: { team: { id: 5, name: 'Equipe Campo' }, sender: { id: 301, name: 'Existente A' } }
  });
  const c2 = resumo(3102, BASE + 300, {
    meta: { team: { id: 5, name: 'Equipe Campo' }, sender: { id: 302, name: 'Existente B' } }
  });
  const c3 = resumo(3103, BASE + 200, {
    meta: { team: { id: 5, name: 'Equipe Campo' }, sender: { id: 303, name: 'Ausente C' } }
  });
  const c4 = resumo(3104, BASE + 100, {
    meta: { team: { id: 5, name: 'Equipe Campo' }, sender: { id: 303, name: 'Ausente C' } }
  });
  const conversas = [c0, c1, c2, c3, c4];
  chatwoot.estado.conversas = conversas;
  conversas.forEach(function (conv, indice) {
    store.definirLinha({
      carga: CARGA,
      chamado: conv.id,
      dados: { stub: true },
      revisao: revisaoDe(conv),
      cabecalho: null,
      lido_em: iso(BASE - 10 - indice)
    });
  });

  const r1 = await sync.executarReconciliacao();
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.status, 'ok');
  assert.strictEqual(r1.erros, 0);
  assert.strictEqual(r1.total, 5);
  assert.strictEqual(r1.ignorados, 5);
  assert.strictEqual(r1.atualizados, 0);
  assert.deepStrictEqual(r1.falhas, []);
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, [], 'skip por revisão igual não abre a conversa');
  assert.strictEqual(store.estado.chamadas.listarContatoIds, 1,
    'listarContatoIds deve ser chamado uma vez por reconciliação');
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1,
    'apenas o contato ausente do snapshot deve ser buscado no Chatwoot');
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);
  assert.strictEqual(store.objeto('contato', 303).dados.name, 'Ausente C');
  assert.strictEqual(store.objeto('contato', 301).dados.name, 'Existente A');
  assert.strictEqual(store.objeto('contato', 302).dados.name, 'Existente B');

  // Novo ciclo: todos os contatos já estão no snapshot; nenhum GET /contacts.
  const r2 = await sync.executarReconciliacao();
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.status, 'ok');
  assert.strictEqual(r2.erros, 0);
  assert.strictEqual(r2.ignorados, 5);
  assert.strictEqual(store.estado.chamadas.listarContatoIds, 2);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1);
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);
}

async function grupoReconciliacaoFalhaListarContatos() {
  const { chatwoot, store, logger, sync } = criarCenario();
  const c1 = resumo(3201, BASE + 200, {
    meta: { team: { id: 5, name: 'Equipe Campo' }, sender: { id: 311, name: 'Contato 311' } }
  });
  const c2 = resumo(3202, BASE + 100, {
    meta: { team: { id: 5, name: 'Equipe Campo' }, sender: { id: 312, name: 'Contato 312' } }
  });
  chatwoot.estado.conversas = [c1, c2];
  [c1, c2].forEach(function (conv, indice) {
    store.definirLinha({
      carga: CARGA,
      chamado: conv.id,
      dados: { stub: true },
      revisao: revisaoDe(conv),
      cabecalho: null,
      lido_em: iso(BASE - 10 - indice)
    });
  });
  chatwoot.definirContato(311, { id: 311, name: 'Contato 311' });
  chatwoot.definirContato(312, { id: 312, name: 'Contato 312' });

  let tentativasListagem = 0;
  store.listarContatoIds = async function () {
    tentativasListagem++;
    throw new Error('falha simulada ao listar contatos');
  };

  const res = await sync.executarReconciliacao();
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.erros, 0);
  assert.strictEqual(res.total, 2);
  assert.strictEqual(res.ignorados, 2);
  assert.strictEqual(res.atualizados, 0);
  assert.deepStrictEqual(res.falhas, []);
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, []);
  assert.strictEqual(tentativasListagem, 1, 'falha na listagem não deve ser repetida na mesma execução');
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 0,
    'falha em listarContatoIds não pode disparar backfill de contatos');
  assert.strictEqual(store.estado.chamadas.salvarContato, 0);
  assert.strictEqual(store.objeto('contato', 311), null);
  assert.strictEqual(store.objeto('contato', 312), null);
  assert.ok(logger.linhas.some(l => l.nivel === 'warn' && l.msg.indexOf('contatos') !== -1),
    'falha em listarContatoIds deve gerar warn');
}

async function grupoReconciliacaoStoreSemListarContatos() {
  const { chatwoot, store, sync } = criarCenario();
  delete store.listarContatoIds;

  const c1 = resumo(3301, BASE + 200, {
    meta: { team: { id: 5, name: 'Equipe Campo' }, sender: { id: 321, name: 'Contato Legado' } }
  });
  const c2 = resumo(3302, BASE + 100, {
    meta: { team: { id: 5, name: 'Equipe Campo' }, sender: { id: 321, name: 'Contato Legado' } }
  });
  chatwoot.estado.conversas = [c1, c2];
  [c1, c2].forEach(function (conv, indice) {
    store.definirLinha({
      carga: CARGA,
      chamado: conv.id,
      dados: { stub: true },
      revisao: revisaoDe(conv),
      cabecalho: null,
      lido_em: iso(BASE - 10 - indice)
    });
  });
  chatwoot.definirContato(321, { id: 321, name: 'Contato Legado' });

  // Store antigo sem listarContatoIds mantém o backfill nos skips.
  const res = await sync.executarReconciliacao();
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.erros, 0);
  assert.strictEqual(res.total, 2);
  assert.strictEqual(res.ignorados, 2);
  assert.strictEqual(res.atualizados, 0);
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, []);
  assert.strictEqual(chatwoot.estado.chamadas.obterContato, 1,
    'store sem listarContatoIds deve manter o backfill com cache/dedupe');
  assert.strictEqual(store.estado.chamadas.salvarContato, 1);
  assert.strictEqual(store.objeto('contato', 321).dados.name, 'Contato Legado');
}

async function grupoCacheEquipesTtl() {
  const { chatwoot, store, clock, sync } = criarCenario();
  chatwoot.estado.times = [{ id: 5, name: 'Equipe Campo' }];
  chatwoot.estado.conversas = [resumo(2301, BASE + 100)];
  chatwoot.definirDetalhe(2301, detalhe(2301, BASE + 100));

  const r1 = await sync.executarIncremental();
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.status, 'ok');
  assert.strictEqual(r1.atualizados, 1);
  assert.strictEqual(chatwoot.estado.chamadas.listarTimes, 1);
  assert.strictEqual(store.estado.chamadas.salvarTimes, 1);
  assert.strictEqual(store.objeto('equipe', 5).dados.name, 'Equipe Campo');

  // Dentro do TTL (1h): incremental e reconciliação não repetem GET /teams.
  clock.agora += TTL_EQUIPES_MS - 1;
  const r2 = await sync.executarIncremental();
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.erros, 0);
  assert.strictEqual(chatwoot.estado.chamadas.listarTimes, 1);
  assert.strictEqual(store.estado.chamadas.salvarTimes, 1);

  const r3 = await sync.executarReconciliacao();
  assert.strictEqual(r3.ok, true);
  assert.strictEqual(r3.erros, 0);
  assert.strictEqual(chatwoot.estado.chamadas.listarTimes, 1);
  assert.strictEqual(store.estado.chamadas.salvarTimes, 1);

  // Exatamente no limite do TTL o cache expira e o GET /teams é refeito.
  clock.agora += 1;
  chatwoot.estado.times = [
    { id: 5, name: 'Equipe Campo' },
    { id: 7, name: 'Equipe Nova' }
  ];
  const r4 = await sync.executarIncremental();
  assert.strictEqual(r4.ok, true);
  assert.strictEqual(chatwoot.estado.chamadas.listarTimes, 2);
  assert.strictEqual(store.estado.chamadas.salvarTimes, 2);
  assert.strictEqual(store.objeto('equipe', 7).dados.name, 'Equipe Nova');

  // O cache é por carga: uma carga nova busca as equipes mesmo dentro do TTL.
  store.estado.publicacao.carga = 'carga-nova';
  const r5 = await sync.executarIncremental();
  assert.strictEqual(r5.ok, true);
  assert.strictEqual(r5.carga, 'carga-nova');
  assert.strictEqual(chatwoot.estado.chamadas.listarTimes, 3);
  assert.strictEqual(store.estado.chamadas.salvarTimes, 3);
}

async function grupoCacheEquipesTtlConfiguravel() {
  const { chatwoot, store, clock, sync } = criarCenario({ teamsCacheTtlMs: 120000 });
  chatwoot.estado.times = [{ id: 5, name: 'Equipe Campo' }];
  chatwoot.estado.conversas = [resumo(2501, BASE + 100)];
  chatwoot.definirDetalhe(2501, detalhe(2501, BASE + 100));

  const r1 = await sync.executarIncremental();
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(chatwoot.estado.chamadas.listarTimes, 1);

  clock.agora += 119999;
  const r2 = await sync.executarIncremental();
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(chatwoot.estado.chamadas.listarTimes, 1);

  clock.agora += 1;
  const r3 = await sync.executarIncremental();
  assert.strictEqual(r3.ok, true);
  assert.strictEqual(chatwoot.estado.chamadas.listarTimes, 2);
  assert.strictEqual(store.estado.chamadas.salvarTimes, 2);
}

async function grupoCacheEquipesFalhaNaoEnvenena() {
  // Falha em listarTimes não entra no cache: a próxima execução tenta de novo.
  const c1 = criarCenario();
  c1.chatwoot.estado.times = [{ id: 5, name: 'Equipe Campo' }];
  c1.chatwoot.estado.conversas = [resumo(2401, BASE + 100)];
  c1.chatwoot.definirDetalhe(2401, detalhe(2401, BASE + 100));
  c1.chatwoot.estado.erros.listarTimes.add('*');

  const r1 = await c1.sync.executarIncremental();
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.status, 'ok');
  assert.strictEqual(r1.erros, 0);
  assert.deepStrictEqual(r1.falhas, []);
  assert.strictEqual(c1.chatwoot.estado.chamadas.listarTimes, 1);
  assert.strictEqual(c1.store.estado.chamadas.salvarTimes, 0);
  assert.strictEqual(c1.store.objetosDe('equipe').length, 0);
  assert.ok(c1.logger.linhas.some(l => l.nivel === 'warn' && l.msg.indexOf('equipes') !== -1),
    'falha em listarTimes deve gerar warn');

  // Mesmo dentro do TTL, falha não envenena: tenta de novo e agora salva.
  c1.chatwoot.estado.erros.listarTimes.delete('*');
  const r2 = await c1.sync.executarIncremental();
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.status, 'ok');
  assert.strictEqual(r2.erros, 0);
  assert.strictEqual(c1.chatwoot.estado.chamadas.listarTimes, 2);
  assert.strictEqual(c1.store.estado.chamadas.salvarTimes, 1);
  assert.strictEqual(c1.store.objeto('equipe', 5).dados.name, 'Equipe Campo');

  // Depois do sucesso, o cache passa a valer.
  const r3 = await c1.sync.executarIncremental();
  assert.strictEqual(r3.ok, true);
  assert.strictEqual(c1.chatwoot.estado.chamadas.listarTimes, 2);
  assert.strictEqual(c1.store.estado.chamadas.salvarTimes, 1);

  // Falha em salvarTimes também não envenena o cache.
  const c2 = criarCenario();
  c2.chatwoot.estado.times = [{ id: 6, name: 'Equipe Persistida' }];
  c2.chatwoot.estado.conversas = [resumo(2402, BASE + 100)];
  c2.chatwoot.definirDetalhe(2402, detalhe(2402, BASE + 100));
  const salvarOriginal = c2.store.salvarTimes;
  let tentativasSalvar = 0;
  let falharSalvar = true;
  c2.store.salvarTimes = async function (carga, times) {
    tentativasSalvar++;
    if (falharSalvar) throw new Error('falha simulada ao salvar equipes');
    return salvarOriginal(carga, times);
  };

  const s1 = await c2.sync.executarIncremental();
  assert.strictEqual(s1.ok, true);
  assert.strictEqual(s1.status, 'ok');
  assert.strictEqual(s1.erros, 0);
  assert.strictEqual(tentativasSalvar, 1);
  assert.strictEqual(c2.chatwoot.estado.chamadas.listarTimes, 1);
  assert.strictEqual(c2.store.objetosDe('equipe').length, 0);
  assert.ok(c2.logger.linhas.some(l => l.nivel === 'warn' && l.msg.indexOf('equipes') !== -1),
    'falha em salvarTimes deve gerar warn');

  falharSalvar = false;
  const s2 = await c2.sync.executarIncremental();
  assert.strictEqual(s2.ok, true);
  assert.strictEqual(s2.status, 'ok');
  assert.strictEqual(s2.erros, 0);
  assert.strictEqual(tentativasSalvar, 2);
  assert.strictEqual(c2.chatwoot.estado.chamadas.listarTimes, 2);
  assert.strictEqual(c2.store.objeto('equipe', 6).dados.name, 'Equipe Persistida');

  const s3 = await c2.sync.executarIncremental();
  assert.strictEqual(s3.ok, true);
  assert.strictEqual(tentativasSalvar, 2);
  assert.strictEqual(c2.chatwoot.estado.chamadas.listarTimes, 2);
}

(async function main() {
  const grupos = [
    ['helpersContatoId', grupoHelpersContatoId],
    ['chatwootListarTimes', grupoChatwootListarTimes],
    ['storeSalvarTimes', grupoStoreSalvarTimes],
    ['incrementalSalvaEquipes', grupoIncrementalSalvaEquipes],
    ['incrementalFalhaEquipesNaoQuebra', grupoIncrementalFalhaEquipesNaoQuebra],
    ['reconciliacaoSalvaEquipes', grupoReconciliacaoSalvaEquipes],
    ['conversaAtualizaContato', grupoConversaAtualizaContato],
    ['cacheContatoDuasConversas', grupoCacheContatoDuasConversas],
    ['cacheContatoTtl', grupoCacheContatoTtl],
    ['falhaContatoNaoAbortaConversa', grupoFalhaContatoNaoAbortaConversa],
    ['contatoEmParaleloDedupe', grupoContatoEmParaleloDedupe],
    ['contatoWebhookAtualizaCache', grupoContatoWebhookAtualizaCache],
    ['fakesAntigosSemMetodos', grupoFakesAntigosSemMetodos],
    ['backfillContatoSkipIncremental', grupoBackfillContatoSkipIncremental],
    ['backfillContatoSkipReconciliacao', grupoBackfillContatoSkipReconciliacao],
    ['backfillContatoSkipConversa', grupoBackfillContatoSkipConversa],
    ['reconciliacaoContatosSnapshot', grupoReconciliacaoContatosSnapshot],
    ['reconciliacaoFalhaListarContatos', grupoReconciliacaoFalhaListarContatos],
    ['reconciliacaoStoreSemListarContatos', grupoReconciliacaoStoreSemListarContatos],
    ['cacheEquipesTtl', grupoCacheEquipesTtl],
    ['cacheEquipesTtlConfiguravel', grupoCacheEquipesTtlConfiguravel],
    ['cacheEquipesFalhaNaoEnvenena', grupoCacheEquipesFalhaNaoEnvenena]
  ];
  for (const [nome, fn] of grupos) {
    await fn();
  }
  console.log('PAINEIS WORKER: ' + grupos.length + ' grupos ALL PASSED');
})().catch(err => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
