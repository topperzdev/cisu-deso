'use strict';

// Reconciliação de contatos do worker (Fase 3): a listagem incremental de
// conversas ordena por last_activity_at e não enxerga edições de cadastro do
// contato (biografia/description, empresa, atributos personalizados). A
// reconciliação completa compara a listagem de contatos do Chatwoot com o
// snapshot publicado e atualiza somente os contatos novos ou alterados.

const assert = require('assert');
const { criarSincronizador } = require('../worker/lib/sync');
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

function iso(segundos) {
  return new Date(segundos * 1000).toISOString();
}

function resumoConversa(id, atividadeSeg) {
  return {
    id: id,
    updated_at: iso(atividadeSeg - 60),
    last_activity_at: iso(atividadeSeg),
    meta: { team: { id: 114, name: 'ETA Boquim' } }
  };
}

function detalheConversa(id, atividadeSeg) {
  const r = resumoConversa(id, atividadeSeg);
  return {
    id: id,
    status: 'open',
    created_at: BASE - 3600,
    updated_at: r.updated_at,
    last_activity_at: r.last_activity_at,
    inbox_id: 3,
    labels: ['cisu'],
    custom_attributes: {
      unidade_operacional: 'ETA BOQUIM',
      data_ocorrencia: '2026-12-23',
      hora_ocorrencia: '08:00',
      data_conclusao: '2026-12-23',
      hora_conclusao: '09:00',
      cancelado: 'Não'
    },
    meta: r.meta
  };
}

function contatoChatwoot(id, extra) {
  const ex = extra || {};
  const atributos = Object.assign({
    description: 'Biografia ' + id,
    company_name: 'Empresa ' + id
  }, ex.additional_attributes || {});
  const custom = Object.assign({ tipo_contato: 'Operador' }, ex.custom_attributes || {});
  return Object.assign({
    id: id,
    name: 'Contato ' + id,
    email: 'contato' + id + '@deso-se.com.br',
    phone_number: '',
    identifier: null,
    blocked: false,
    availability_status: 'offline',
    thumbnail: ''
  }, ex, { additional_attributes: atributos, custom_attributes: custom });
}

function criarCenario(opcoes) {
  const opt = opcoes || {};
  const chatwoot = criarFakeChatwoot(Object.assign({
    listarContatos: true,
    tamanhoPaginaContatos: 15
  }, opt.chatwoot || {}));
  chatwoot.estado.conversas = [];
  const store = criarFakeStore({
    publicacao: { carga: CARGA, concluida_em: BASE_ISO, atualizada_em: BASE_ISO }
  });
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
    }, opt.config || {}),
    chatwoot: chatwoot,
    store: store,
    logger: logger,
    now: function () { return clock.agora; }
  });
  return { chatwoot, store, logger, clock, sync };
}

async function grupoReconciliaBiografiaAlterada() {
  const c = criarCenario();
  const antigo = contatoChatwoot(1672, {
    name: 'JAIRO NASCIMENTO',
    email: 'jairo.nascimento@deso-se.com.br',
    additional_attributes: {
      description: '3513.5',
      company_name: "Múltiplas ETA's e UD's - GRNO"
    },
    custom_attributes: { tipo_contato: 'Operador' }
  });
  const novo = contatoChatwoot(1672, {
    name: 'JAIRO NASCIMENTO',
    email: 'jairo.nascimento@deso-se.com.br',
    additional_attributes: {
      description: 'CNGL - GRNO, Matricula: 3513.5',
      company_name: "Múltiplas ETA's e UD's - GRNO"
    },
    custom_attributes: { tipo_contato: 'Operador' }
  });
  c.chatwoot.definirContato(1672, novo);
  c.chatwoot.definirNotas(1672, [{ id: 900, content: 'Nota do contato' }]);
  c.store.definirObjeto('contato', 1672, antigo);
  c.store.definirObjeto('nota_contato', 5, { id: 5, content: 'Nota antiga' }, 1672);

  const r1 = await c.sync.executarReconciliacao();
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.status, 'ok');
  assert.strictEqual(r1.completo, true);
  assert.strictEqual(r1.erros, 0);
  assert.strictEqual(r1.paginas, 1);
  assert.strictEqual(r1.contatos_paginas, 2);
  assert.strictEqual(r1.contatos_total, 1);
  assert.strictEqual(r1.contatos_novos, 0);
  assert.strictEqual(r1.contatos_atualizados, 1);
  assert.strictEqual(r1.contatos_ignorados, 0);
  assert.strictEqual(r1.contatos_removidos, 0);
  assert.strictEqual(r1.contatos_erros, 0);
  assert.strictEqual(r1.contatos_completo, true);
  assert.ok(r1.mensagem.indexOf('Contatos: 1 verificado(s), 0 novo(s), 1 atualizado(s), 0 removido(s), 0 erro(s).') !== -1,
    'mensagem deve resumir a reconciliação de contatos');

  const salvo = c.store.objeto('contato', 1672);
  assert.ok(salvo, 'contato alterado deve continuar no snapshot');
  assert.strictEqual(salvo.dados.additional_attributes.description, 'CNGL - GRNO, Matricula: 3513.5');
  assert.strictEqual(salvo.dados.additional_attributes.company_name, "Múltiplas ETA's e UD's - GRNO");
  assert.strictEqual(c.chatwoot.estado.chamadas.obterContato, 1);
  assert.strictEqual(c.store.estado.chamadas.salvarContato, 1);
  assert.strictEqual(c.chatwoot.estado.chamadas.listarNotas, 1);
  assert.strictEqual(c.store.estado.chamadas.salvarNotasContato, 1);
  const notas = c.store.notasDe(1672);
  assert.strictEqual(notas.length, 1);
  assert.strictEqual(notas[0].dados.content, 'Nota do contato');
  assert.strictEqual(c.store.estado.tocagens.length, 1, 'contato alterado deve tocar a publicação');

  const estado = await c.store.lerEstado('reconciliacao');
  assert.strictEqual(estado.contatos_total, 1);
  assert.strictEqual(estado.contatos_atualizados, 1);
  assert.strictEqual(estado.contatos_erros, 0);
  assert.strictEqual(estado.contatos_completo, true);
  const execucoes = c.store.execucoesDe('reconciliacao_chatwoot');
  assert.strictEqual(execucoes.length, 1);
  assert.strictEqual(execucoes[0].detalhe.contatos_atualizados, 1);
  assert.strictEqual(execucoes[0].detalhe.contatos_completo, true);

  // O detalhe do contato no Chatwoot pode trazer campos extras e os objetos
  // em ordem diferente da listagem; a assinatura canônica deve ignorar isso.
  const detalheComExtras = {
    contact_inboxes: [{ id: 1, inbox: { id: 3 } }],
    thumbnail: 'https://exemplo/avatar.png',
    availability_status: 'online',
    custom_attributes: { tipo_contato: salvo.dados.custom_attributes.tipo_contato },
    additional_attributes: {
      company_name: salvo.dados.additional_attributes.company_name,
      description: salvo.dados.additional_attributes.description
    },
    blocked: false,
    identifier: null,
    phone_number: '',
    email: salvo.dados.email,
    name: salvo.dados.name,
    id: 1672
  };
  c.store.definirObjeto('contato', 1672, detalheComExtras);
  c.clock.agora += 5 * 60 * 1000;

  const r2 = await c.sync.executarReconciliacao();
  assert.strictEqual(r2.contatos_total, 1);
  assert.strictEqual(r2.contatos_atualizados, 0);
  assert.strictEqual(r2.contatos_novos, 0);
  assert.strictEqual(r2.contatos_ignorados, 1);
  assert.strictEqual(r2.contatos_erros, 0);
  assert.strictEqual(r2.contatos_completo, true);
  assert.strictEqual(c.chatwoot.estado.chamadas.obterContato, 1,
    'contato inalterado não deve ser buscado de novo');
  assert.strictEqual(c.store.estado.chamadas.salvarContato, 1);
  assert.strictEqual(c.store.estado.tocagens.length, 1);
}

async function grupoReconciliaContatoNovo() {
  const c = criarCenario();
  c.chatwoot.definirContato(2000, contatoChatwoot(2000, {
    additional_attributes: { description: 'Nova bio' }
  }));
  c.chatwoot.definirNotas(2000, [{ id: 77, content: 'Nota nova' }]);

  const r = await c.sync.executarReconciliacao();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(r.contatos_total, 1);
  assert.strictEqual(r.contatos_novos, 1);
  assert.strictEqual(r.contatos_atualizados, 0);
  assert.strictEqual(r.contatos_ignorados, 0);
  assert.strictEqual(r.contatos_erros, 0);
  assert.strictEqual(r.contatos_completo, true);
  assert.strictEqual(c.chatwoot.estado.chamadas.obterContato, 1);
  assert.ok(r.mensagem.indexOf('1 novo(s)') !== -1);
  const salvo = c.store.objeto('contato', 2000);
  assert.ok(salvo, 'contato novo deve ser salvo no snapshot');
  assert.strictEqual(salvo.dados.additional_attributes.description, 'Nova bio');
  assert.strictEqual(c.store.notasDe(2000).length, 1);
  assert.strictEqual(c.store.notasDe(2000)[0].dados.content, 'Nota nova');
  assert.strictEqual(c.store.estado.tocagens.length, 1);
}

async function grupoPaginacaoContatos() {
  const c = criarCenario({ chatwoot: { tamanhoPaginaContatos: 2 } });
  [101, 102, 103, 104, 105].forEach(function (id) {
    c.chatwoot.definirContato(id, contatoChatwoot(id));
  });

  const r1 = await c.sync.executarReconciliacao();
  assert.deepStrictEqual(c.chatwoot.estado.paginasContatosListadas, [1, 2, 3, 4]);
  assert.strictEqual(r1.contatos_paginas, 4);
  assert.strictEqual(r1.contatos_total, 5);
  assert.strictEqual(r1.contatos_novos, 5);
  assert.strictEqual(r1.contatos_erros, 0);
  assert.strictEqual(r1.contatos_completo, true);
  assert.strictEqual(c.store.objetosDe('contato').length, 5);
  assert.strictEqual(c.chatwoot.estado.chamadas.obterContato, 5);

  c.clock.agora += 5 * 60 * 1000;
  const r2 = await c.sync.executarReconciliacao();
  assert.strictEqual(r2.contatos_total, 5);
  assert.strictEqual(r2.contatos_ignorados, 5);
  assert.strictEqual(r2.contatos_novos, 0);
  assert.strictEqual(r2.contatos_atualizados, 0);
  assert.strictEqual(c.chatwoot.estado.chamadas.obterContato, 5,
    'segunda passada não deve buscar contatos inalterados');
}

async function grupoFalhaListarContatosNaoQuebraReconciliacao() {
  const c = criarCenario();
  c.chatwoot.estado.conversas = [resumoConversa(501, BASE + 100)];
  c.chatwoot.definirDetalhe(501, detalheConversa(501, BASE + 100));
  c.chatwoot.definirContato(1672, contatoChatwoot(1672, {
    additional_attributes: { description: 'Bio nova' }
  }));
  c.store.definirObjeto('contato', 1672, contatoChatwoot(1672, {
    additional_attributes: { description: 'Bio antiga' }
  }));
  c.chatwoot.estado.erros.listarContatos.add(1);

  const r = await c.sync.executarReconciliacao();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(r.erros, 0);
  assert.strictEqual(r.atualizados, 1, 'reconciliação de conversas deve continuar');
  assert.strictEqual(r.contatos_total, 0);
  assert.strictEqual(r.contatos_atualizados, 0);
  assert.strictEqual(r.contatos_erros, 1);
  assert.strictEqual(r.contatos_completo, false);
  assert.strictEqual(c.store.objeto('contato', 1672).dados.additional_attributes.description, 'Bio antiga');
  assert.ok(r.mensagem.indexOf('Varredura de contatos incompleta') !== -1);
  assert.ok(c.logger.linhas.some(function (l) {
    return l.nivel === 'warn' && l.msg.indexOf('listar contatos') !== -1;
  }));
}

async function grupoFalhaNotasAindaAtualizaContato() {
  const c = criarCenario();
  c.chatwoot.definirContato(1672, contatoChatwoot(1672, {
    additional_attributes: { description: 'Bio nova' }
  }));
  c.store.definirObjeto('contato', 1672, contatoChatwoot(1672, {
    additional_attributes: { description: 'Bio antiga' }
  }));
  c.chatwoot.estado.erros.listarNotas.add(1672);

  const r = await c.sync.executarReconciliacao();
  assert.strictEqual(r.contatos_atualizados, 1);
  assert.strictEqual(r.contatos_erros, 0);
  assert.strictEqual(r.contatos_completo, true);
  assert.strictEqual(c.store.objeto('contato', 1672).dados.additional_attributes.description, 'Bio nova');
  assert.strictEqual(c.store.estado.chamadas.salvarNotasContato, 0);
  assert.ok(c.logger.linhas.some(function (l) {
    return l.nivel === 'warn' && l.msg.indexOf('notas do contato 1672') !== -1;
  }));
}

async function grupoRemoveContatoAusenteSemRemoverExistente() {
  const c = criarCenario();
  c.chatwoot.definirContato(100, contatoChatwoot(100));
  c.store.definirObjeto('contato', 100, contatoChatwoot(100));
  c.store.definirObjeto('contato', 999, contatoChatwoot(999));
  c.store.definirObjeto('nota_contato', 10, { id: 10, content: 'nota órfã' }, 999);
  c.store.definirObjeto('nota_contato', 11, { id: 11, content: 'nota do 100' }, 100);

  const r = await c.sync.executarReconciliacao();
  assert.strictEqual(r.contatos_total, 1);
  assert.strictEqual(r.contatos_ignorados, 1);
  assert.strictEqual(r.contatos_removidos, 1);
  assert.strictEqual(r.contatos_erros, 0);
  assert.strictEqual(r.contatos_completo, true);
  assert.deepStrictEqual(c.store.estado.contatosRemovidos, [999]);
  assert.strictEqual(c.store.objeto('contato', 999), null);
  assert.strictEqual(c.store.notasDe(999).length, 0);
  assert.strictEqual(c.store.objeto('contato', 100).dados.id, 100);
  assert.strictEqual(c.store.notasDe(100).length, 1, 'notas de contatos existentes não são afetadas');

  // Contato fora da listagem (mudança de página durante a varredura) mas que
  // ainda existe no Chatwoot: revalida e atualiza, sem remover.
  const c2 = criarCenario();
  c2.chatwoot.definirContato(888, contatoChatwoot(888, {
    additional_attributes: { description: 'Bio nova' }
  }));
  c2.chatwoot.definirContato(101, contatoChatwoot(101));
  c2.store.definirObjeto('contato', 888, contatoChatwoot(888, {
    additional_attributes: { description: 'Bio velha' }
  }));
  c2.store.definirObjeto('contato', 101, contatoChatwoot(101));
  const listarOriginal = c2.chatwoot.listarContatos;
  c2.chatwoot.listarContatos = async function (pagina) {
    const lista = await listarOriginal(pagina);
    return lista.filter(function (x) { return x.id !== 888; });
  };

  const r2 = await c2.sync.executarReconciliacao();
  assert.strictEqual(r2.contatos_removidos, 0);
  assert.strictEqual(r2.contatos_atualizados, 1);
  assert.strictEqual(r2.contatos_erros, 0);
  assert.strictEqual(r2.contatos_completo, true);
  assert.deepStrictEqual(c2.store.estado.contatosRemovidos, []);
  assert.strictEqual(c2.store.estado.chamadas.removerContatos, 0);
  assert.strictEqual(c2.store.objeto('contato', 888).dados.additional_attributes.description, 'Bio nova');
}

async function grupoErroRevalidacaoImpedeRemocao() {
  const c = criarCenario();
  c.chatwoot.definirContato(100, contatoChatwoot(100));
  c.store.definirObjeto('contato', 100, contatoChatwoot(100));
  c.store.definirObjeto('contato', 777, contatoChatwoot(777));
  c.chatwoot.estado.erros.obterContato.add(777);

  const r = await c.sync.executarReconciliacao();
  assert.strictEqual(r.contatos_erros, 1);
  assert.strictEqual(r.contatos_removidos, 0);
  assert.strictEqual(r.contatos_completo, false);
  assert.strictEqual(c.store.estado.chamadas.removerContatos, 0);
  assert.ok(c.store.objeto('contato', 777), 'erro na revalidação não pode remover contato');
  assert.deepStrictEqual(c.store.estado.contatosRemovidos, []);
  assert.ok(c.logger.linhas.some(function (l) {
    return l.nivel === 'warn' && l.msg.indexOf('revalidar contato ausente 777') !== -1;
  }));
}

async function grupoFalhaSnapshotContatosIgnoraPassada() {
  const c = criarCenario();
  c.chatwoot.definirContato(100, contatoChatwoot(100));
  c.store.listarContatos = async function () { throw new Error('falha ao ler contatos'); };

  const r = await c.sync.executarReconciliacao();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(r.contatos_total, 0);
  assert.strictEqual(r.contatos_erros, 1);
  assert.strictEqual(r.contatos_completo, false);
  assert.strictEqual(c.chatwoot.estado.chamadas.obterContato, 0);
  assert.ok(c.logger.linhas.some(function (l) {
    return l.nivel === 'warn' && l.msg.indexOf('contatos do snapshot') !== -1;
  }));
}

async function grupoFakeSemListarContatosMantemComportamento() {
  const c = criarCenario({ chatwoot: { listarContatos: false } });
  assert.strictEqual(typeof c.chatwoot.listarContatos, 'undefined');
  c.chatwoot.definirContato(100, contatoChatwoot(100));
  c.store.definirObjeto('contato', 100, contatoChatwoot(100));

  const r = await c.sync.executarReconciliacao();
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(r.contatos_total, 0);
  assert.strictEqual(r.contatos_completo, false);
  assert.strictEqual(c.store.estado.chamadas.listarContatos, 0);
  assert.strictEqual(c.store.estado.tocagens.length, 0);
}

async function grupoChatwootListarContatosHttp() {
  const chamadas = [];
  const http = {
    requisitar: async function (alvo, req) {
      chamadas.push({ alvo: alvo, req: req });
      return { data: { payload: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }] } };
    }
  };
  const chatwoot = criarChatwoot({
    chatwootUrl: 'https://chat.exemplo/',
    chatwootAccountId: 42,
    chatwootToken: 'tok-teste'
  }, http);

  const lista = await chatwoot.listarContatos(3);
  assert.deepStrictEqual(lista, [{ id: 1, name: 'A' }, { id: 2, name: 'B' }]);
  assert.strictEqual(chamadas.length, 1);
  assert.strictEqual(chamadas[0].alvo, 'https://chat.exemplo/api/v1/accounts/42/contacts?page=3');
  assert.strictEqual(chamadas[0].req.method, 'GET');
  assert.strictEqual(chamadas[0].req.headers.api_access_token, 'tok-teste');
  assert.strictEqual(chamadas[0].req.headers['Content-Type'], 'application/json');

  await chatwoot.listarContatos('x');
  assert.strictEqual(chamadas[1].alvo, 'https://chat.exemplo/api/v1/accounts/42/contacts?page=1');

  http.requisitar = async function () { return {}; };
  await assert.rejects(function () { return chatwoot.listarContatos(1); });
}

async function grupoStoreContatosHttp() {
  const chamadas = [];
  let respostas = [];
  const http = {
    requisitar: async function (alvo, req) {
      chamadas.push({ alvo: alvo, req: req });
      return respostas.length ? respostas.shift() : '';
    }
  };
  const store = criarStore({
    supabaseUrl: 'https://exemplo.supabase.co',
    supabaseKey: 'sb_secret_teste'
  }, http, { logger: criarLogger() });

  // listarContatos: resposta do PostgREST é um array direto.
  respostas = [[
    { id: '10', dados: { id: 10, name: 'A' } },
    { id: 2, dados: { id: 2, name: 'B' } }
  ]];
  const mapa = await store.listarContatos(CARGA);
  assert.ok(mapa instanceof Map);
  assert.strictEqual(mapa.size, 2);
  assert.strictEqual(mapa.get('10').name, 'A');
  assert.strictEqual(mapa.get('2').name, 'B');
  assert.strictEqual(chamadas.length, 1);
  assert.ok(chamadas[0].alvo.indexOf('cisu_chatwoot_objetos?carga=eq.carga-teste&tipo=eq.contato&select=id,dados&order=id.asc&limit=1000&offset=0') !== -1);
  assert.strictEqual(chamadas[0].req.method, 'GET');

  respostas = [];
  const r = await store.removerContatos(CARGA, [999, '999', 1000, 0, 'x']);
  assert.deepStrictEqual(r, { removidos: 2 });
  assert.strictEqual(chamadas.length, 3);
  assert.ok(chamadas[1].alvo.indexOf('cisu_chatwoot_objetos?carga=eq.carga-teste&tipo=eq.contato&id=in.(999,1000)') !== -1);
  assert.strictEqual(chamadas[1].req.method, 'DELETE');
  assert.ok(chamadas[2].alvo.indexOf('cisu_chatwoot_objetos?carga=eq.carga-teste&tipo=eq.nota_contato&conversa_id=in.(999,1000)') !== -1);
  assert.strictEqual(chamadas[2].req.method, 'DELETE');

  // Paginação: 1000 itens na primeira página busca a próxima.
  const paginaCheia = [];
  for (let i = 1; i <= 1000; i++) paginaCheia.push({ id: String(i), dados: {} });
  respostas = [paginaCheia, [{ id: '1001', dados: { id: 1001 } }]];
  chamadas.length = 0;
  const mapa2 = await store.listarContatos(CARGA);
  assert.strictEqual(mapa2.size, 1001);
  assert.strictEqual(chamadas.length, 2);
  assert.ok(chamadas[1].alvo.indexOf('offset=1000') !== -1);
}

(async function main() {
  const grupos = [
    ['reconciliaBiografiaAlterada', grupoReconciliaBiografiaAlterada],
    ['reconciliaContatoNovo', grupoReconciliaContatoNovo],
    ['paginacaoContatos', grupoPaginacaoContatos],
    ['falhaListarContatosNaoQuebraReconciliacao', grupoFalhaListarContatosNaoQuebraReconciliacao],
    ['falhaNotasAindaAtualizaContato', grupoFalhaNotasAindaAtualizaContato],
    ['removeContatoAusenteSemRemoverExistente', grupoRemoveContatoAusenteSemRemoverExistente],
    ['erroRevalidacaoImpedeRemocao', grupoErroRevalidacaoImpedeRemocao],
    ['falhaSnapshotContatosIgnoraPassada', grupoFalhaSnapshotContatosIgnoraPassada],
    ['fakeSemListarContatosMantemComportamento', grupoFakeSemListarContatosMantemComportamento],
    ['chatwootListarContatosHttp', grupoChatwootListarContatosHttp],
    ['storeContatosHttp', grupoStoreContatosHttp]
  ];
  for (const [nome, fn] of grupos) {
    await fn();
  }
  console.log('PAINEIS CONTATOS WORKER: ' + grupos.length + ' grupos ALL PASSED');
})().catch(err => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
