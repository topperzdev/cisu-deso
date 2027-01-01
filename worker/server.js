'use strict';

// Servidor HTTP do worker: recebe o webhook do Chatwoot, expõe rotas
// administrativas de sincronização e mantém o agendador interno
// (incremental a cada 5 min e reconciliação completa a cada 15 min).

const http = require('http');
const { carregarConfig, validarConfig } = require('./lib/config');
const { criarHttp } = require('./lib/http');
const { criarChatwoot } = require('./lib/chatwoot');
const { criarStore } = require('./lib/supabase');
const { criarSincronizador } = require('./lib/sync');
const { criarHandler, enviarJson } = require('./lib/handler');

function montarDependencias(env, opcoes) {
  const opt = opcoes || {};
  const logger = opt.logger || console;
  const config = opt.config || carregarConfig(env || process.env);
  if (opt.validar !== false) validarConfig(config);
  const httpClient = opt.http || criarHttp({
    timeoutMs: config.httpTimeoutMs,
    retries: config.httpRetries,
    retryDelayMs: config.httpRetryDelayMs,
    logger: logger,
    fetchImpl: opt.fetchImpl
  });
  const chatwoot = opt.chatwoot || criarChatwoot(config, httpClient);
  const store = opt.store || criarStore(config, httpClient, { logger: logger });
  const sync = opt.sync || criarSincronizador({
    config: config,
    chatwoot: chatwoot,
    store: store,
    logger: logger,
    now: opt.now
  });
  return { config: config, httpClient: httpClient, chatwoot: chatwoot, store: store, sync: sync, logger: logger };
}

function deveReconciliarNoInicio(estado, agoraMs, intervaloMs) {
  if (!estado || !estado.ultima_em) return true;
  const ultima = Date.parse(estado.ultima_em);
  if (!Number.isFinite(ultima) || ultima <= 0) return true;
  const completa = estado.completo === true && estado.status === 'ok';
  if (!completa) return true;
  return agoraMs - ultima >= intervaloMs;
}

async function iniciarServidor(env, opcoes) {
  const opt = opcoes || {};
  const deps = montarDependencias(env, opt);
  const config = deps.config;
  const logger = deps.logger;
  const handler = criarHandler({ config: config, sync: deps.sync, store: deps.store, logger: logger });

  const server = http.createServer(function (req, res) {
    Promise.resolve(handler(req, res)).catch(function (err) {
      try { logger.error('[cisu-worker] erro não tratado: ' + (err && err.stack ? err.stack : String(err))); } catch (e) { /* ignora */ }
      enviarJson(res, 500, { ok: false, erro: 'Erro interno do worker.' });
    });
  });

  const timers = [];
  let parado = false;
  let incrementalRodando = false;
  let reconciliacaoRodando = false;

  async function rodarIncremental(origem) {
    if (parado || incrementalRodando) return null;
    incrementalRodando = true;
    try {
      const r = await deps.sync.executarIncremental({ budgetMs: config.syncBudgetMs });
      try {
        logger.info('[cisu-worker] incremental (' + origem + '): ' + (r && r.mensagem ? r.mensagem : (r && r.status) || 'ok'));
      } catch (e) { /* ignora */ }
      return r;
    } catch (err) {
      try { logger.error('[cisu-worker] incremental (' + origem + ') falhou: ' + (err && err.message ? err.message : String(err))); } catch (e) { /* ignora */ }
      return null;
    } finally {
      incrementalRodando = false;
    }
  }

  async function rodarReconciliacao(origem) {
    if (parado || reconciliacaoRodando) return null;
    reconciliacaoRodando = true;
    try {
      const r = await deps.sync.executarReconciliacao({ budgetMs: config.reconcileBudgetMs });
      try {
        logger.info('[cisu-worker] reconciliação (' + origem + '): ' + (r && r.mensagem ? r.mensagem : (r && r.status) || 'ok'));
      } catch (e) { /* ignora */ }
      return r;
    } catch (err) {
      try { logger.error('[cisu-worker] reconciliação (' + origem + ') falhou: ' + (err && err.message ? err.message : String(err))); } catch (e) { /* ignora */ }
      return null;
    } finally {
      reconciliacaoRodando = false;
    }
  }

  if (config.scheduler && opt.scheduler !== false) {
    timers.push(setTimeout(function () { rodarIncremental('inicio'); }, config.startupDelayMs));
    timers.push(setInterval(function () { rodarIncremental('agenda'); }, config.incrementalIntervalMs));
    timers.push(setInterval(function () { rodarReconciliacao('agenda'); }, config.reconcileIntervalMs));
    timers.push(setTimeout(async function () {
      if (parado) return;
      let deveRodar = true;
      try {
        const estado = await deps.store.lerEstado('reconciliacao');
        deveRodar = deveReconciliarNoInicio(estado, Date.now(), config.reconcileIntervalMs);
      } catch (err) {
        try { logger.warn('[cisu-worker] não foi possível ler o estado da reconciliação; ela será executada: ' + (err && err.message ? err.message : String(err))); } catch (e) { /* ignora */ }
      }
      if (deveRodar) await rodarReconciliacao('inicio');
    }, config.startupDelayMs + 1500));
  }

  let endereco;
  try {
    endereco = await new Promise(function (resolve, reject) {
      function aoFalhar(err) {
        server.removeListener('listening', aoOuvir);
        reject(err);
      }
      function aoOuvir() {
        server.removeListener('error', aoFalhar);
        resolve(server.address());
      }
      server.once('error', aoFalhar);
      server.once('listening', aoOuvir);
      server.listen(config.port, config.host);
    });
  } catch (err) {
    timers.forEach(function (t) { clearTimeout(t); clearInterval(t); });
    throw err;
  }

  const porta = endereco && typeof endereco === 'object' ? endereco.port : config.port;
  const hostExibicao = config.host === '0.0.0.0' ? '127.0.0.1' : config.host;
  const url = 'http://' + hostExibicao + ':' + porta;

  try {
    logger.info('[cisu-worker] ouvindo em ' + url + ' (incremental ' + Math.round(config.incrementalIntervalMs / 1000) + 's, reconciliação ' + Math.round(config.reconcileIntervalMs / 1000) + 's)');
    if (!config.webhookSecret) logger.warn('[cisu-worker] CHATWOOT_WEBHOOK_SECRET ausente: o webhook responderá 503.');
    if (!config.adminToken) logger.warn('[cisu-worker] WORKER_ADMIN_TOKEN ausente: as rotas administrativas responderão 503.');
  } catch (e) { /* ignora */ }

  async function parar() {
    parado = true;
    timers.forEach(function (t) { clearTimeout(t); clearInterval(t); });
    await new Promise(function (resolve) {
      if (!server.listening) { resolve(); return; }
      let resolvido = false;
      function fim() { if (resolvido) return; resolvido = true; resolve(); }
      server.close(function () { fim(); });
      const t = setTimeout(fim, 5000);
      if (t && typeof t.unref === 'function') t.unref();
    });
  }

  return {
    server: server,
    deps: deps,
    config: config,
    timers: timers,
    url: url,
    port: porta,
    rodarIncremental: rodarIncremental,
    rodarReconciliacao: rodarReconciliacao,
    parar: parar
  };
}

if (require.main === module) {
  (async function () {
    try {
      const instancia = await iniciarServidor(process.env);
      let fechando = false;
      async function encerrar(sinal) {
        if (fechando) return;
        fechando = true;
        try { instancia.deps.logger.info('[cisu-worker] encerrando (' + (sinal || 'sinal') + ').'); } catch (e) { /* ignora */ }
        try { await instancia.parar(); } catch (e) { /* ignora */ }
        process.exit(0);
      }
      process.on('SIGINT', function () { encerrar('SIGINT'); });
      process.on('SIGTERM', function () { encerrar('SIGTERM'); });
    } catch (err) {
      try { console.error('[cisu-worker] falha ao iniciar: ' + (err && err.message ? err.message : String(err))); } catch (e) { /* ignora */ }
      process.exit(1);
    }
  })();
}

module.exports = {
  montarDependencias: montarDependencias,
  iniciarServidor: iniciarServidor,
  deveReconciliarNoInicio: deveReconciliarNoInicio
};
