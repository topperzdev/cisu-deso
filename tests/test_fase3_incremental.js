'use strict';

const assert = require('assert');
const {
  criarSincronizador,
  revisaoDe,
  epochSegundos,
  temMarcadorCabecalho
} = require('../worker/lib/sync');
const {
  relRegistro,
  relProjetar,
  relExtrairMensagem,
  PADRAO_COLUNAS_CHATWOOT
} = require('../worker/lib/projection');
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

function resumo(id, atividadeSeg, extra) {
  return Object.assign({
    id: id,
    updated_at: iso(atividadeSeg - 60),
    last_activity_at: iso(atividadeSeg)
  }, extra || {});
}

function detalhe(id, atividadeSeg, extra) {
  const r = resumo(id, atividadeSeg);
  return Object.assign({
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
    }
  }, extra || {});
}

function novoClock() {
  return { agora: BASE * 1000 };
}

function novoSync(chatwoot, store, clock, logger) {
  return criarSincronizador({
    config: {
      incrementalOverlapSeconds: 120,
      syncBudgetMs: 60000,
      reconcileBudgetMs: 60000,
      maxPaginas: 50,
      maxMessagePages: 20,
      maxHeaderPages: 10
    },
    chatwoot: chatwoot,
    store: store,
    logger: logger || criarLogger(),
    now: function () { return clock.agora; }
  });
}

function publicacaoBase(extra) {
  return Object.assign({
    carga: CARGA,
    concluida_em: BASE_ISO,
    atualizada_em: BASE_ISO
  }, extra || {});
}

function grupoHelpers() {
  assert.strictEqual(revisaoDe({ updated_at: 'u', last_activity_at: 'a' }), 'u/a');
  assert.strictEqual(revisaoDe({ updated_at: 'u' }), 'u/');
  assert.strictEqual(revisaoDe(null), '');
  assert.strictEqual(revisaoDe({}), '');

  assert.strictEqual(epochSegundos(BASE_ISO), BASE);
  assert.strictEqual(epochSegundos(BASE), BASE);
  assert.strictEqual(epochSegundos(BASE * 1000), BASE);
  assert.strictEqual(epochSegundos(String(BASE)), BASE);
  assert.strictEqual(epochSegundos(String(BASE * 1000)), BASE);
  assert.strictEqual(epochSegundos(null), 0);
  assert.strictEqual(epochSegundos(''), 0);
  assert.strictEqual(epochSegundos('nao-e-data'), 0);
  assert.strictEqual(epochSegundos(-10), 0);

  assert.strictEqual(temMarcadorCabecalho({ content: '> Titulo: Queda de energia' }), true);
  assert.strictEqual(temMarcadorCabecalho({ content: 'texto\n > Unidade: ETA BOQUIM' }), true);
  assert.strictEqual(temMarcadorCabecalho({ content: 'Mensagem normal' }), false);
  assert.strictEqual(temMarcadorCabecalho(null), false);
}

async function grupoIncrementalCursorSkip() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const clock = novoClock();
  const sync = novoSync(chatwoot, store, clock);

  // Listagem em ordem decrescente de atividade. 101 está inalterado, 102 mudou,
  // 103/104 estão antes do limite (cursor - overlap) e não devem ser avaliados.
  chatwoot.estado.conversas = [
    resumo(101, BASE + 600),
    resumo(102, BASE + 300),
    resumo(103, BASE - 500),
    resumo(104, BASE - 1000)
  ];
  store.definirLinha({
    carga: CARGA,
    chamado: 101,
    dados: { stub: true },
    revisao: revisaoDe(resumo(101, BASE + 600)),
    cabecalho: null,
    lido_em: iso(BASE - 30)
  });
  chatwoot.definirDetalhe(102, detalhe(102, BASE + 300));
  chatwoot.definirMensagens(102, [
    { id: 900, content: '> Titulo: Teste incremental\n> Unidade: ETA BOQUIM\n\nResumo do chamado', created_at: BASE - 100 }
  ]);

  const res = await sync.executarIncremental();

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.carga, CARGA);
  assert.strictEqual(res.cursor_anterior, BASE);
  assert.strictEqual(res.cursor, BASE + 600);
  assert.strictEqual(res.limite, BASE - 120);
  assert.strictEqual(res.paginas, 1);
  assert.strictEqual(res.processados, 2);
  assert.strictEqual(res.atualizados, 1);
  assert.strictEqual(res.ignorados, 1);
  assert.strictEqual(res.erros, 0);
  assert.strictEqual(res.completo, true);
  assert.strictEqual(res.motivo, 'limite_cursor');
  assert.deepStrictEqual(res.falhas, []);

  // Só a conversa divergente buscou detalhe; 101 não foi tocado; 103/104 nem
  // chegaram a ser avaliados.
  assert.strictEqual(chatwoot.estado.chamadas.obterConversa, 1);
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, [102]);
  assert.strictEqual(chatwoot.estado.chamadas.listarMensagens, 1);
  assert.deepStrictEqual(chatwoot.estado.mensagensPedidas, [{ id: 102, after: 0, before: 0 }]);
  assert.strictEqual(store.estado.chamadas.salvarLinha, 1);
  assert.deepStrictEqual(store.linha(101).dados, { stub: true });
  assert.strictEqual(store.linha(103), null);
  assert.strictEqual(store.linha(104), null);

  const linha = store.linha(102);
  assert.ok(linha);
  assert.strictEqual(linha.revisao, revisaoDe(detalhe(102, BASE + 300)));
  assert.strictEqual(linha.lido_em, BASE_ISO);
  assert.strictEqual(linha.cabecalho.titulo, 'Teste incremental');
  assert.strictEqual(linha.cabecalho.resumo, 'Resumo do chamado');
  assert.strictEqual(linha.dados.protocolo, '#102');
  assert.strictEqual(linha.dados.status, 'Aberto');
  assert.strictEqual(linha.dados.titulo, 'Teste incremental');
  assert.strictEqual(linha.dados.resumo, 'Resumo do chamado');
  assert.strictEqual(linha.dados.unidade, 'ETA BOQUIM');
  assert.strictEqual(linha.dados.data_inicio, '2026-12-23');
  assert.strictEqual(linha.dados.data_conclusao, '2026-12-23');
  assert.strictEqual(Object.keys(linha.dados).length, 27);

  assert.ok(store.objeto('conversa', 102));
  assert.ok(store.objeto('mensagem', 900));
  assert.strictEqual(Number(store.objeto('mensagem', 900).conversa_id), 102);

  assert.strictEqual(store.estado.tocagens.length, 1);
  assert.strictEqual(store.estado.tocagens[0], BASE_ISO);

  const estado = await store.lerEstado('incremental');
  assert.strictEqual(estado.carga, CARGA);
  assert.strictEqual(estado.cursor, BASE + 600);
  assert.strictEqual(estado.atualizado_em, BASE_ISO);
  assert.strictEqual(estado.ultima_execucao.status, 'ok');
  assert.strictEqual(estado.ultima_execucao.completo, true);
  assert.strictEqual(estado.ultima_execucao.motivo, 'limite_cursor');
  assert.strictEqual(estado.ultima_execucao.processados, 2);
  assert.strictEqual(estado.ultima_execucao.atualizados, 1);
  assert.strictEqual(estado.ultima_execucao.ignorados, 1);
  assert.strictEqual(estado.ultima_execucao.erros, 0);

  const execucoes = store.execucoesDe('sync_incremental');
  assert.strictEqual(execucoes.length, 1);
  assert.strictEqual(execucoes[0].status, 'ok');
  assert.strictEqual(execucoes[0].detalhe.cursor_anterior, BASE);
  assert.strictEqual(execucoes[0].detalhe.cursor, BASE + 600);
  assert.strictEqual(execucoes[0].detalhe.atualizados, 1);
  assert.strictEqual(execucoes[0].detalhe.completo, true);
}

async function grupoCursorSalvoPrevalece() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const clock = novoClock();
  const sync = novoSync(chatwoot, store, clock);
  const cursorSalvo = BASE + 5000;
  await store.gravarEstado('incremental', { carga: CARGA, cursor: cursorSalvo });

  // 111 está dentro da janela de overlap do cursor salvo (cursor - 60 s);
  // 112 está antes do limite (cursor - 120 s). Se o worker ignorasse o estado
  // salvo e usasse a publicação (BASE), 112 também seria avaliada.
  chatwoot.estado.conversas = [
    resumo(111, cursorSalvo - 60),
    resumo(112, cursorSalvo - 1000)
  ];
  chatwoot.definirDetalhe(111, detalhe(111, cursorSalvo - 60));

  const res = await sync.executarIncremental();
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.cursor_anterior, cursorSalvo);
  assert.strictEqual(res.limite, cursorSalvo - 120);
  assert.strictEqual(res.processados, 1);
  assert.strictEqual(res.motivo, 'limite_cursor');
  assert.strictEqual(res.cursor, cursorSalvo);
  assert.strictEqual(res.atualizados, 1);
  assert.strictEqual(res.ignorados, 0);
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, [111]);
  assert.ok(store.linha(111));
  assert.strictEqual(store.linha(112), null);
  assert.strictEqual(store.estado.tocagens.length, 1);
  assert.strictEqual(store.estado.execucoes.length, 1);
  assert.strictEqual((await store.lerEstado('incremental')).cursor, cursorSalvo);
}

async function grupoParcialOrcamentoNaoAvancaCursor() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const clock = novoClock();
  const sync = novoSync(chatwoot, store, clock);

  chatwoot.estado.conversas = [
    resumo(201, BASE + 900),
    resumo(202, BASE + 800),
    resumo(203, BASE + 700)
  ];
  chatwoot.definirDetalhe(201, detalhe(201, BASE + 900));
  chatwoot.definirDetalhe(202, detalhe(202, BASE + 800));
  chatwoot.definirDetalhe(203, detalhe(203, BASE + 700));
  const original = chatwoot.obterConversa;
  chatwoot.obterConversa = async function (id) {
    clock.agora += 1500;
    return original(id);
  };

  const res = await sync.executarIncremental({ budgetMs: 1000 });

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'parcial');
  assert.strictEqual(res.cursor_anterior, BASE);
  assert.strictEqual(res.cursor, BASE);
  assert.strictEqual(res.completo, false);
  assert.strictEqual(res.motivo, 'orcamento');
  assert.strictEqual(res.processados, 1);
  assert.strictEqual(res.atualizados, 1);
  assert.strictEqual(res.ignorados, 0);
  assert.strictEqual(res.erros, 0);
  assert.strictEqual(res.duracao_ms, 1500);
  assert.ok(res.mensagem.indexOf('parcial') !== -1);
  assert.ok(res.mensagem.indexOf('cursor não avançou') !== -1);

  assert.strictEqual(chatwoot.estado.chamadas.obterConversa, 1);
  assert.ok(store.linha(201));
  assert.strictEqual(store.linha(202), null);
  assert.strictEqual(store.linha(203), null);

  const estado = await store.lerEstado('incremental');
  assert.strictEqual(estado.cursor, BASE);
  assert.strictEqual(estado.ultima_execucao.status, 'parcial');
  assert.strictEqual(estado.ultima_execucao.completo, false);
  assert.strictEqual(estado.ultima_execucao.motivo, 'orcamento');
  assert.strictEqual(store.execucoesDe('sync_incremental')[0].status, 'parcial');

  // A publicação foi marcada como atualizada pelo que já foi sincronizado, mas
  // o cursor continua no ponto anterior para a próxima execução reprocessar.
  assert.strictEqual(store.estado.tocagens.length, 1);
  assert.strictEqual(store.estado.tocagens[0], iso(BASE + 1.5));
}

async function grupoFalhaLimitaCursor() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const clock = novoClock();
  const sync = novoSync(chatwoot, store, clock);

  chatwoot.estado.conversas = [
    resumo(301, BASE + 500),
    resumo(302, BASE + 300),
    resumo(303, BASE + 100)
  ];
  chatwoot.definirDetalhe(301, detalhe(301, BASE + 500));
  chatwoot.definirDetalhe(303, detalhe(303, BASE + 100));
  chatwoot.estado.erros.obterConversa.add(302);

  const res = await sync.executarIncremental();

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'parcial');
  assert.strictEqual(res.completo, true);
  assert.strictEqual(res.atualizados, 2);
  assert.strictEqual(res.erros, 1);
  assert.strictEqual(res.processados, 3);
  assert.strictEqual(res.paginas, 2);
  assert.strictEqual(res.motivo, 'fim_lista');
  // maiorVisto = BASE+500, mas a falha em BASE+300 limita o cursor a
  // BASE+300+overlap(120) = BASE+420.
  assert.strictEqual(res.cursor_anterior, BASE);
  assert.strictEqual(res.cursor, BASE + 420);
  assert.strictEqual(res.falhas.length, 1);
  assert.strictEqual(res.falhas[0].id, 302);

  assert.ok(store.linha(301));
  assert.strictEqual(store.linha(302), null);
  assert.ok(store.linha(303));
  assert.strictEqual(chatwoot.estado.chamadas.obterConversa, 3);

  const estado = await store.lerEstado('incremental');
  assert.strictEqual(estado.cursor, BASE + 420);
  assert.strictEqual(estado.ultima_execucao.status, 'parcial');
  assert.strictEqual(estado.ultima_execucao.erros, 1);
  assert.strictEqual(store.execucoesDe('sync_incremental').length, 1);
  assert.strictEqual(store.estado.tocagens.length, 1);
}

async function grupoFalhaSemTimestampNaoAvancaCursor() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const clock = novoClock();
  const sync = novoSync(chatwoot, store, clock);

  chatwoot.estado.conversas = [
    resumo(306, BASE + 200),
    { id: 305, updated_at: iso(BASE + 10), last_activity_at: null }
  ];
  chatwoot.definirDetalhe(306, detalhe(306, BASE + 200));
  chatwoot.estado.erros.obterConversa.add(305);

  const res = await sync.executarIncremental();

  assert.strictEqual(res.status, 'parcial');
  assert.strictEqual(res.completo, true);
  assert.strictEqual(res.atualizados, 1);
  assert.strictEqual(res.erros, 1);
  assert.strictEqual(res.cursor_anterior, BASE);
  assert.strictEqual(res.cursor, BASE);
  assert.strictEqual((await store.lerEstado('incremental')).cursor, BASE);
}

async function grupoReconciliacaoCompleta() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const clock = novoClock();
  const sync = novoSync(chatwoot, store, clock);

  chatwoot.estado.conversas = [
    resumo(401, BASE + 1000),
    resumo(402, BASE + 900),
    resumo(404, BASE + 800)
  ];
  chatwoot.definirDetalhe(402, detalhe(402, BASE + 900));
  chatwoot.definirDetalhe(404, detalhe(404, BASE + 800));
  chatwoot.definirMensagens(402, [
    { id: 910, content: '> Titulo: Reconciliado\n> Unidade: ETA BOQUIM\n\nResumo reconciliado', created_at: BASE - 100 }
  ]);

  store.definirLinha({
    carga: CARGA, chamado: 401, dados: { stub: true },
    revisao: revisaoDe(resumo(401, BASE + 1000)),
    cabecalho: null, lido_em: iso(BASE - 10)
  });
  store.definirLinha({
    carga: CARGA, chamado: 402, dados: { stub: true },
    revisao: 'revisao-antiga/velha',
    cabecalho: null, lido_em: iso(BASE - 10)
  });
  // 403 existe no Supabase mas sumiu do Chatwoot: deve ser removida somente
  // porque a varredura terminou completa e sem erros.
  store.definirLinha({
    carga: CARGA, chamado: 403, dados: { stub: true },
    revisao: 'revisao-antiga/velha',
    cabecalho: null, lido_em: iso(BASE - 10)
  });
  store.definirObjeto('conversa', 403, { id: 403 }, 403);
  store.definirObjeto('mensagem', 555, { id: 555, content: 'mensagem antiga' }, 403);

  const res = await sync.executarReconciliacao();

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.completo, true);
  assert.strictEqual(res.motivo, 'fim_lista');
  assert.strictEqual(res.total, 3);
  assert.strictEqual(res.processados, 3);
  assert.strictEqual(res.atualizados, 2);
  assert.strictEqual(res.ignorados, 1);
  assert.strictEqual(res.erros, 0);
  assert.strictEqual(res.removidos, 1);
  assert.strictEqual(res.paginas, 2);

  // 402 e 404 buscaram detalhe na varredura; 403 foi revalidada no Chatwoot
  // (404) antes de ser removida.
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, [402, 404, 403]);
  assert.strictEqual(store.estado.chamadas.salvarLinha, 2);
  assert.deepStrictEqual(store.linha(401).dados, { stub: true });
  assert.strictEqual(store.linha(402).dados.protocolo, '#402');
  assert.strictEqual(store.linha(402).dados.titulo, 'Reconciliado');
  assert.strictEqual(store.linha(402).dados.resumo, 'Resumo reconciliado');
  assert.deepStrictEqual(store.linha(402).cabecalho, { titulo: 'Reconciliado', resumo: 'Resumo reconciliado' });
  assert.strictEqual(store.linha(404).dados.protocolo, '#404');

  assert.strictEqual(store.linha(403), null);
  assert.strictEqual(store.objeto('conversa', 403), null);
  assert.strictEqual(store.objeto('mensagem', 555), null);
  assert.deepStrictEqual(store.estado.removidos, [403]);

  const estado = await store.lerEstado('reconciliacao');
  assert.strictEqual(estado.ultima_em, BASE_ISO);
  assert.strictEqual(estado.carga, CARGA);
  assert.strictEqual(estado.total, 3);
  assert.strictEqual(estado.atualizados, 2);
  assert.strictEqual(estado.ignorados, 1);
  assert.strictEqual(estado.removidos, 1);
  assert.strictEqual(estado.erros, 0);
  assert.strictEqual(estado.completo, true);
  assert.strictEqual(estado.status, 'ok');
  assert.strictEqual(estado.motivo, 'fim_lista');

  assert.strictEqual(store.estado.tocagens.length, 1);
  assert.strictEqual(store.estado.tocagens[0], BASE_ISO);

  const execucoes = store.execucoesDe('reconciliacao_chatwoot');
  assert.strictEqual(execucoes.length, 1);
  assert.strictEqual(execucoes[0].status, 'ok');
  assert.strictEqual(execucoes[0].detalhe.removidos, 1);
  assert.strictEqual(execucoes[0].detalhe.completo, true);
}

async function grupoReconciliacaoParcialNaoRemove() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const clock = novoClock();
  const sync = novoSync(chatwoot, store, clock);

  chatwoot.estado.conversas = [resumo(501, BASE + 100)];
  chatwoot.definirDetalhe(501, detalhe(501, BASE + 100));
  store.definirLinha({
    carga: CARGA, chamado: 501, dados: { stub: true },
    revisao: 'velha/velha', cabecalho: null, lido_em: iso(BASE - 10)
  });
  // Órfã no Supabase (não está na listagem do Chatwoot).
  store.definirLinha({
    carga: CARGA, chamado: 999, dados: { stub: true },
    revisao: 'velha/velha', cabecalho: null, lido_em: iso(BASE - 10)
  });
  const original = chatwoot.obterConversa;
  chatwoot.obterConversa = async function (id) {
    clock.agora += 100000;
    return original(id);
  };

  const res = await sync.executarReconciliacao({ budgetMs: 1000 });

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'parcial');
  assert.strictEqual(res.completo, false);
  assert.strictEqual(res.motivo, 'orcamento');
  assert.strictEqual(res.total, 1);
  assert.strictEqual(res.atualizados, 1);
  assert.strictEqual(res.removidos, 0);
  assert.strictEqual(res.paginas, 1);
  assert.ok(store.linha(501));
  assert.ok(store.linha(999), 'reconciliação parcial não pode remover conversas ausentes');
  assert.strictEqual(store.linha(999).revisao, 'velha/velha');
  assert.deepStrictEqual(store.estado.removidos, []);

  const estado = await store.lerEstado('reconciliacao');
  assert.strictEqual(estado.status, 'parcial');
  assert.strictEqual(estado.completo, false);
  assert.strictEqual(estado.removidos, 0);
  assert.strictEqual(estado.motivo, 'orcamento');

  const execucoes = store.execucoesDe('reconciliacao_chatwoot');
  assert.strictEqual(execucoes.length, 1);
  assert.strictEqual(execucoes[0].status, 'parcial');
  assert.strictEqual(execucoes[0].detalhe.completo, false);
  assert.ok(execucoes[0].mensagem.indexOf('parcial') !== -1);
}

async function grupoReconciliacaoErroListagemNaoRemove() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const sync = novoSync(chatwoot, store, novoClock());

  // A listagem falha já na primeira página: nada é removido e o estado fica erro.
  chatwoot.estado.erros.listarConversas.add('*');
  store.definirLinha({
    carga: CARGA, chamado: 777, dados: { stub: true },
    revisao: 'velha/velha', cabecalho: null, lido_em: iso(BASE - 10)
  });

  const res = await sync.executarReconciliacao();

  assert.strictEqual(res.ok, false);
  assert.strictEqual(res.status, 'erro');
  assert.strictEqual(res.completo, false);
  assert.strictEqual(res.motivo, 'erro_listagem');
  assert.strictEqual(res.removidos, 0);
  assert.strictEqual(res.erros, 1);
  assert.ok(store.linha(777));
  assert.deepStrictEqual(store.estado.removidos, []);
  assert.strictEqual((await store.lerEstado('reconciliacao')).status, 'erro');
  assert.strictEqual(store.execucoesDe('reconciliacao_chatwoot')[0].status, 'erro');
}

async function grupoReconciliacaoNaoRemoveConversaQueExiste() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const clock = novoClock();
  const logger = criarLogger();
  const sync = novoSync(chatwoot, store, clock, logger);

  // 601 aparece na listagem e está sem mudanças (revisão igual).
  chatwoot.estado.conversas = [resumo(601, BASE + 100)];
  store.definirLinha({
    carga: CARGA, chamado: 601, dados: { stub: true },
    revisao: revisaoDe(resumo(601, BASE + 100)),
    cabecalho: null, lido_em: iso(BASE - 10)
  });

  // 602 está salva no Supabase, mas não apareceu nesta listagem (só saiu da
  // página durante a varredura). Continua existindo no Chatwoot.
  chatwoot.definirDetalhe(602, detalhe(602, BASE - 100));
  store.definirLinha({
    carga: CARGA, chamado: 602, dados: { stub: true },
    revisao: 'antiga/velha', cabecalho: null, lido_em: iso(BASE - 10)
  });
  store.definirObjeto('conversa', 602, { id: 602 }, 602);
  store.definirObjeto('mensagem', 557, { id: 557, content: 'mensagem' }, 602);

  const res = await sync.executarReconciliacao();

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.completo, true);
  assert.strictEqual(res.total, 1);
  assert.strictEqual(res.ignorados, 1);
  assert.strictEqual(res.erros, 0);
  assert.strictEqual(res.removidos, 0);
  assert.deepStrictEqual(res.falhas, []);
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, [602]);
  assert.ok(store.linha(602), 'conversa existente no Chatwoot não pode ser removida');
  assert.strictEqual(store.linha(602).revisao, 'antiga/velha');
  assert.ok(store.objeto('conversa', 602));
  assert.ok(store.objeto('mensagem', 557));
  assert.deepStrictEqual(store.estado.removidos, []);
  assert.ok(logger.linhas.some(l => l.nivel === 'warn' && l.msg.indexOf('602') !== -1),
    'deve registrar aviso da conversa mantida');

  const estado = await store.lerEstado('reconciliacao');
  assert.strictEqual(estado.status, 'ok');
  assert.strictEqual(estado.completo, true);
  assert.strictEqual(estado.erros, 0);
  assert.strictEqual(estado.removidos, 0);
}

async function grupoReconciliacaoErroRevalidacaoNaoRemove() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const clock = novoClock();
  const sync = novoSync(chatwoot, store, clock);

  chatwoot.estado.conversas = [resumo(701, BASE + 100)];
  store.definirLinha({
    carga: CARGA, chamado: 701, dados: { stub: true },
    revisao: revisaoDe(resumo(701, BASE + 100)),
    cabecalho: null, lido_em: iso(BASE - 10)
  });
  // 702 não existe mais no Chatwoot (404 => poderia ser removida).
  store.definirLinha({
    carga: CARGA, chamado: 702, dados: { stub: true },
    revisao: 'velha/velha', cabecalho: null, lido_em: iso(BASE - 10)
  });
  // 703 falha com erro genérico (não-404) na revalidação: impede qualquer remoção.
  store.definirLinha({
    carga: CARGA, chamado: 703, dados: { stub: true },
    revisao: 'velha/velha', cabecalho: null, lido_em: iso(BASE - 10)
  });
  chatwoot.estado.erros.obterConversa.add(703);

  const res = await sync.executarReconciliacao();

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'parcial');
  assert.strictEqual(res.completo, false);
  assert.strictEqual(res.ignorados, 1);
  assert.strictEqual(res.erros, 1);
  assert.strictEqual(res.removidos, 0);
  assert.strictEqual(res.falhas.length, 1);
  assert.strictEqual(res.falhas[0].id, 703);
  assert.ok(/simulada/.test(res.falhas[0].mensagem));
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, [702, 703]);
  assert.ok(store.linha(702), '404 confirmado não pode ser removido se houve erro na revalidação');
  assert.ok(store.linha(703));
  assert.deepStrictEqual(store.estado.removidos, []);
  assert.ok(res.mensagem.indexOf('parcial') !== -1);

  const estado = await store.lerEstado('reconciliacao');
  assert.strictEqual(estado.status, 'parcial');
  assert.strictEqual(estado.completo, false);
  assert.strictEqual(estado.erros, 1);
  assert.strictEqual(estado.removidos, 0);
  assert.ok(store.execucoesDe('reconciliacao_chatwoot')[0].mensagem.indexOf('parcial') !== -1);
}

async function grupoCursorResetaQuandoCargaMuda() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const clock = novoClock();
  const sync = novoSync(chatwoot, store, clock);

  const cursorAntigo = BASE + 5000;
  await store.gravarEstado('incremental', { carga: 'carga-anterior', cursor: cursorAntigo });

  // Com o cursor antigo (limite BASE+4880), 121 ficaria abaixo do limite.
  // Como a carga publicada mudou, o cursor reinicia em BASE.
  chatwoot.estado.conversas = [
    resumo(121, BASE + 300),
    resumo(120, BASE - 500)
  ];
  chatwoot.definirDetalhe(121, detalhe(121, BASE + 300));

  const res = await sync.executarIncremental();

  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.carga, CARGA);
  assert.strictEqual(res.cursor_anterior, BASE);
  assert.strictEqual(res.limite, BASE - 120);
  assert.strictEqual(res.processados, 1);
  assert.strictEqual(res.atualizados, 1);
  assert.strictEqual(res.cursor, BASE + 300);
  assert.strictEqual(res.motivo, 'limite_cursor');
  assert.deepStrictEqual(chatwoot.estado.conversasPedidas, [121]);
  assert.ok(store.linha(121));
  assert.strictEqual(store.linha(120), null);

  const estado = await store.lerEstado('incremental');
  assert.strictEqual(estado.carga, CARGA);
  assert.strictEqual(estado.cursor, BASE + 300);

  // Estado legado sem o campo carga também não reaproveita o cursor.
  const chatwoot2 = criarFakeChatwoot();
  const store2 = criarFakeStore({ publicacao: publicacaoBase() });
  const sync2 = novoSync(chatwoot2, store2, novoClock());
  await store2.gravarEstado('incremental', { cursor: cursorAntigo });
  chatwoot2.estado.conversas = [resumo(122, BASE + 200)];
  chatwoot2.definirDetalhe(122, detalhe(122, BASE + 200));

  const res2 = await sync2.executarIncremental();
  assert.strictEqual(res2.cursor_anterior, BASE);
  assert.strictEqual(res2.atualizados, 1);
  assert.strictEqual((await store2.lerEstado('incremental')).carga, CARGA);
}

async function grupoNovasMensagensPaginaDe20() {
  const chatwoot = criarFakeChatwoot({ limiteAfter: 20 });
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const clock = novoClock();
  const sync = novoSync(chatwoot, store, clock);

  chatwoot.estado.conversas = [resumo(801, BASE + 100)];
  chatwoot.definirDetalhe(801, detalhe(801, BASE + 100));
  const mensagens = [];
  for (let i = 1; i <= 47; i++) {
    mensagens.push({ id: 5000 + i, content: 'mensagem nova ' + i, created_at: BASE + i });
  }
  chatwoot.definirMensagens(801, mensagens);
  store.definirLinha({
    carga: CARGA, chamado: 801, dados: { stub: true },
    revisao: 'antiga/velha', cabecalho: { titulo: 'Antigo', resumo: 'Resumo antigo' },
    lido_em: iso(BASE - 10)
  });
  store.definirObjeto('mensagem', 5000, { id: 5000, content: 'mensagem antiga' }, 801);

  const res = await sync.executarIncremental();

  assert.strictEqual(res.status, 'ok');
  assert.strictEqual(res.atualizados, 1);
  assert.strictEqual(res.erros, 0);
  assert.strictEqual(store.linha(801).revisao, revisaoDe(detalhe(801, BASE + 100)));
  assert.deepStrictEqual(chatwoot.estado.mensagensPedidas, [
    { id: 801, after: 5000, before: 0 },
    { id: 801, after: 5020, before: 0 },
    { id: 801, after: 5040, before: 0 }
  ]);
  const salvas = store.objetosDe('mensagem').filter(o => Number(o.conversa_id) === 801);
  assert.strictEqual(salvas.length, 48);
  for (let i = 1; i <= 47; i++) {
    assert.ok(store.objeto('mensagem', 5000 + i), 'mensagem ' + (5000 + i) + ' deveria ter sido salva');
  }
}

async function grupoIncrementalCoalescido() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const clock = novoClock();
  const sync = novoSync(chatwoot, store, clock);

  const originalListar = chatwoot.listarConversas;
  let liberar;
  const bloqueio = new Promise(function (resolve) { liberar = resolve; });
  let chegouListagem;
  const listagemIniciada = new Promise(function (resolve) { chegouListagem = resolve; });
  let bloquear = true;
  let tentativas = 0;
  chatwoot.listarConversas = async function (pagina) {
    tentativas++;
    if (bloquear) {
      bloquear = false;
      chegouListagem();
      await bloqueio;
    }
    return originalListar(pagina);
  };

  const p1 = sync.executarIncremental();
  const p2 = sync.executarIncremental();
  assert.strictEqual(p2, p1, 'chamada concorrente deve reutilizar a mesma execução');
  await listagemIniciada;
  assert.strictEqual(tentativas, 1);
  liberar();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.strictEqual(r1, r2);
  assert.strictEqual(r1.status, 'ok');
  assert.strictEqual(r1.completo, true);
  assert.strictEqual(chatwoot.estado.chamadas.listarConversas, 1, 'listagem não pode ser duplicada');
  assert.strictEqual((await store.lerEstado('incremental')).carga, CARGA);

  // Após concluir, o estado é limpo e uma nova chamada executa normalmente.
  const r3 = await sync.executarIncremental();
  assert.notStrictEqual(r3, r1);
  assert.strictEqual(r3.status, 'ok');
  assert.strictEqual(chatwoot.estado.chamadas.listarConversas, 2);
}

async function grupoReconciliacaoCoalescida() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const sync = novoSync(chatwoot, store, novoClock());

  const originalListar = chatwoot.listarConversas;
  let liberar;
  const bloqueio = new Promise(function (resolve) { liberar = resolve; });
  let chegouListagem;
  const listagemIniciada = new Promise(function (resolve) { chegouListagem = resolve; });
  let bloquear = true;
  let tentativas = 0;
  chatwoot.listarConversas = async function (pagina) {
    tentativas++;
    if (bloquear) {
      bloquear = false;
      chegouListagem();
      await bloqueio;
    }
    return originalListar(pagina);
  };

  const p1 = sync.executarReconciliacao();
  const p2 = sync.executarReconciliacao();
  assert.strictEqual(p2, p1, 'reconciliação concorrente deve reutilizar a mesma execução');
  await listagemIniciada;
  assert.strictEqual(tentativas, 1);
  liberar();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.strictEqual(r1, r2);
  assert.strictEqual(r1.status, 'ok');
  assert.strictEqual(chatwoot.estado.chamadas.listarConversas, 1);
  assert.strictEqual(store.execucoesDe('reconciliacao_chatwoot').length, 1);

  const r3 = await sync.executarReconciliacao();
  assert.notStrictEqual(r3, r1);
  assert.strictEqual(chatwoot.estado.chamadas.listarConversas, 2);
}

async function grupoSincronizacaoSerializadaPorConversa() {
  const chatwoot = criarFakeChatwoot();
  const store = criarFakeStore({ publicacao: publicacaoBase() });
  const sync = novoSync(chatwoot, store, novoClock());

  chatwoot.definirDetalhe(951, detalhe(951, BASE + 100));
  chatwoot.definirMensagens(951, [
    { id: 1, content: '> Titulo: Concorrente\n> Unidade: ETA BOQUIM\n\nResumo', created_at: BASE - 100 }
  ]);

  const originalObter = chatwoot.obterConversa;
  let ativos = 0;
  let maxAtivos = 0;
  let total = 0;
  chatwoot.obterConversa = async function (id) {
    total++;
    ativos++;
    if (ativos > maxAtivos) maxAtivos = ativos;
    try {
      await new Promise(function (resolve) { setImmediate(resolve); });
      return await originalObter(id);
    } finally {
      ativos--;
    }
  };

  const resultados = await Promise.all([
    sync.sincronizarConversa(951, { motivo: 'teste' }),
    sync.sincronizarConversa(951, { motivo: 'teste' })
  ]);

  assert.strictEqual(maxAtivos, 1, 'sincronizações da mesma conversa não podem rodar em paralelo');
  assert.strictEqual(total, 2);
  assert.strictEqual(resultados[0].atualizado, true);
  assert.strictEqual(resultados[1].ignorado, true);
  assert.strictEqual(store.estado.chamadas.salvarConversa, 1);
  assert.strictEqual(store.estado.chamadas.salvarLinha, 1);
  assert.ok(store.linha(951));

  // Fila limpa após o término: uma terceira chamada não fica presa.
  const terceira = await sync.sincronizarConversa(951, { motivo: 'teste' });
  assert.strictEqual(terceira.ignorado, true);
  assert.strictEqual(total, 3);
  assert.strictEqual(maxAtivos, 1);
}

async function grupoProjecaoParidade() {
  assert.strictEqual(PADRAO_COLUNAS_CHATWOOT.length, 27);
  assert.strictEqual(PADRAO_COLUNAS_CHATWOOT.some(function (c) { return c.campo === 'pe_afetado'; }), false);

  const mensagens = [
    { id: 2, content: '> Titulo: Queda de energia\n> Unidade: ETA BOQUIM\n\nSem energia na estação' }
  ];
  const info = relExtrairMensagem(mensagens);
  assert.strictEqual(info.titulo, 'Queda de energia');
  assert.strictEqual(info.resumo, 'Sem energia na estação');

  const conv = {
    id: 5348,
    status: 'resolved',
    created_at: 1766480000,
    inbox_id: 12,
    labels: ['cisu', 'energia'],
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
      percentual_reducao: '10,5',
      cisu_abertura: 'CISU-1',
      cisu_fechamento: 'CISU-2',
      informacoes_adicionais: 'Obs teste'
    }
  };
  const registro = relRegistro(conv, info);
  assert.strictEqual(registro.protocolo, '#5348');
  assert.strictEqual(registro.status, 'Resolvido');
  assert.strictEqual(registro.cancelado, 'Não');
  assert.strictEqual(registro.programada, 'Não');
  assert.strictEqual(registro.tipo_contato, 'Cliente');
  assert.strictEqual(registro.tipo_ocorrencia, 'Falta de água');
  assert.strictEqual(registro.tipo_servico, 'Vazamento na rede distribuidora');
  assert.strictEqual(registro.percentual_reducao, '10.5');
  assert.strictEqual(registro.percentual_num, 10.5);
  assert.strictEqual(registro.percentual_vazio, false);
  assert.strictEqual(registro.titulo, 'Queda de energia');
  assert.strictEqual(registro.resumo, 'Sem energia na estação');
  assert.strictEqual(registro.gerencia, 'GRSU');
  assert.strictEqual(registro.coordenacao, 'CNLA');
  assert.strictEqual(registro.unidade, 'ETA BOQUIM');
  assert.strictEqual(registro.data_inicio, '2026-12-23');
  assert.strictEqual(registro.data_conclusao, '2026-12-23');
  assert.strictEqual(registro.hora_inicio, '08:00');
  assert.strictEqual(registro.hora_conclusao, '10:30');
  assert.strictEqual(registro.duracao_seg, 2.5 * 3600);
  assert.strictEqual(registro.duracao, '02:30:00');
  assert.strictEqual(registro.responsabilidade, 'Iguá');
  assert.strictEqual(registro.cisu_abertura, 'CISU-1');
  assert.strictEqual(registro.cisu_fechamento, 'CISU-2');
  assert.strictEqual(registro.informacoes_adicionais, 'Obs teste');
  assert.strictEqual(registro.criado_em.length > 0, true);
  assert.strictEqual(registro.criado_ts, 1766480000);
  assert.strictEqual(registro.labels, 'cisu, energia');
  assert.strictEqual(registro.inbox_id, 12);

  const projetado = relProjetar([registro], PADRAO_COLUNAS_CHATWOOT)[0];
  assert.strictEqual(Object.keys(projetado).length, 27);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(projetado, 'pe_afetado'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(projetado, 'id'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(projetado, 'status_api'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(projetado, 'duracao_seg'), false);
  assert.strictEqual(projetado.protocolo, '#5348');
  assert.strictEqual(projetado.status, 'Resolvido');
  assert.strictEqual(projetado.titulo, 'Queda de energia');
  assert.strictEqual(projetado.resumo, 'Sem energia na estação');
  assert.strictEqual(projetado.gerencia, 'GRSU');
  assert.strictEqual(projetado.coordenacao, 'CNLA');
  assert.strictEqual(projetado.unidade, 'ETA BOQUIM');
  assert.strictEqual(projetado.data_inicio, '2026-12-23');
  assert.strictEqual(projetado.hora_conclusao, '10:30');
  assert.strictEqual(projetado.duracao, '02:30:00');
  assert.strictEqual(projetado.criado_em, registro.criado_em);
  assert.strictEqual(projetado.informacoes_adicionais, 'Obs teste');

  // Sem datas de conclusão o worker grava dados vazio (mesma regra do porte).
  assert.strictEqual(registro.data_inicio && registro.data_conclusao ? true : false, true);
  const semConclusao = Object.assign({}, conv, {
    custom_attributes: Object.assign({}, conv.custom_attributes, { data_conclusao: '', hora_conclusao: '' })
  });
  const regSem = relRegistro(semConclusao, info);
  assert.strictEqual(regSem.data_conclusao, '');
  assert.ok(regSem.data_inicio);
}

(async function main() {
  const grupos = [
    ['helpers', grupoHelpers],
    ['incrementalCursorSkip', grupoIncrementalCursorSkip],
    ['cursorSalvoPrevalece', grupoCursorSalvoPrevalece],
    ['parcialOrcamentoNaoAvancaCursor', grupoParcialOrcamentoNaoAvancaCursor],
    ['falhaLimitaCursor', grupoFalhaLimitaCursor],
    ['falhaSemTimestampNaoAvancaCursor', grupoFalhaSemTimestampNaoAvancaCursor],
    ['reconciliacaoCompleta', grupoReconciliacaoCompleta],
    ['reconciliacaoParcialNaoRemove', grupoReconciliacaoParcialNaoRemove],
    ['reconciliacaoErroListagemNaoRemove', grupoReconciliacaoErroListagemNaoRemove],
    ['reconciliacaoNaoRemoveConversaQueExiste', grupoReconciliacaoNaoRemoveConversaQueExiste],
    ['reconciliacaoErroRevalidacaoNaoRemove', grupoReconciliacaoErroRevalidacaoNaoRemove],
    ['cursorResetaQuandoCargaMuda', grupoCursorResetaQuandoCargaMuda],
    ['novasMensagensPaginaDe20', grupoNovasMensagensPaginaDe20],
    ['incrementalCoalescido', grupoIncrementalCoalescido],
    ['reconciliacaoCoalescida', grupoReconciliacaoCoalescida],
    ['sincronizacaoSerializadaPorConversa', grupoSincronizacaoSerializadaPorConversa],
    ['projecaoParidade', grupoProjecaoParidade]
  ];
  for (const [nome, fn] of grupos) {
    await fn();
  }
  console.log('FASE 3 INCREMENTAL: ' + grupos.length + ' grupos ALL PASSED');
})().catch(err => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
