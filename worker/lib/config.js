'use strict';

// Configuração do worker da Fase 3. Todas as variáveis vêm do ambiente
// (process.env no servidor, .env carregado pelo provedor de deploy). Nenhum
// segredo é gravado em log ou devolvido pelas rotas HTTP.

function textoEnv(env, nomes) {
  for (const nome of nomes) {
    const valor = env && env[nome];
    if (valor !== undefined && valor !== null && String(valor).trim() !== '') {
      return String(valor).trim();
    }
  }
  return '';
}

function numeroEnv(env, nome, padrao, opcoes) {
  const cfg = opcoes || {};
  const bruto = env && env[nome];
  if (bruto === undefined || bruto === null || String(bruto).trim() === '') return padrao;
  const n = Number(bruto);
  if (!Number.isFinite(n)) return padrao;
  let valor = Math.floor(n);
  if (cfg.min !== undefined && valor < cfg.min) valor = cfg.min;
  if (cfg.max !== undefined && valor > cfg.max) valor = cfg.max;
  return valor;
}

function booleanoEnv(env, nome, padrao) {
  const bruto = env && env[nome];
  if (bruto === undefined || bruto === null || String(bruto).trim() === '') return padrao;
  return !/^(0|false|nao|não|off|no)$/i.test(String(bruto).trim());
}

function semBarraFinal(valor) {
  return String(valor || '').trim().replace(/\/+$/, '');
}

function carregarConfig(env) {
  const origem = env || process.env || {};
  return {
    chatwootUrl: semBarraFinal(textoEnv(origem, ['CHATWOOT_URL'])),
    chatwootAccountId: textoEnv(origem, ['CHATWOOT_ACCOUNT_ID']),
    chatwootToken: textoEnv(origem, ['CHATWOOT_API_TOKEN', 'CHATWOOT_TOKEN']),
    supabaseUrl: semBarraFinal(textoEnv(origem, ['SUPABASE_URL', 'CISU_SUPABASE_URL'])),
    supabaseKey: textoEnv(origem, ['SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SECRET', 'CISU_SUPABASE_SECRET']),
    webhookSecret: textoEnv(origem, ['CHATWOOT_WEBHOOK_SECRET']),
    webhookToleranceSeconds: numeroEnv(origem, 'CHATWOOT_WEBHOOK_TOLERANCE_SECONDS', 0, { min: 0, max: 86400 }),
    adminToken: textoEnv(origem, ['WORKER_ADMIN_TOKEN']),
    host: textoEnv(origem, ['HOST']) || '0.0.0.0',
    port: numeroEnv(origem, 'PORT', 8787, { min: 1, max: 65535 }),
    syncBudgetMs: numeroEnv(origem, 'SYNC_BUDGET_MS', 45000, { min: 1000, max: 900000 }),
    reconcileBudgetMs: numeroEnv(origem, 'RECONCILE_BUDGET_MS', 900000, { min: 1000, max: 1800000 }),
    concurrency: numeroEnv(origem, 'SYNC_CONCURRENCY', 4, { min: 1, max: 8 }),
    incrementalIntervalMs: numeroEnv(origem, 'SYNC_INCREMENTAL_INTERVAL_MS', 5 * 60 * 1000, { min: 1000, max: 24 * 3600 * 1000 }),
    reconcileIntervalMs: numeroEnv(origem, 'SYNC_RECONCILE_INTERVAL_MS', 12 * 3600 * 1000, { min: 60000, max: 7 * 24 * 3600 * 1000 }),
    incrementalOverlapSeconds: numeroEnv(origem, 'INCREMENTAL_OVERLAP_SECONDS', 120, { min: 0, max: 7 * 24 * 3600 }),
    healthMaxIdleMs: numeroEnv(origem, 'HEALTH_MAX_IDLE_MS', 900000, { min: 60000, max: 86400000 }),
    httpTimeoutMs: numeroEnv(origem, 'HTTP_TIMEOUT_MS', 15000, { min: 500, max: 120000 }),
    httpRetries: numeroEnv(origem, 'HTTP_RETRIES', 2, { min: 0, max: 6 }),
    httpRetryDelayMs: numeroEnv(origem, 'HTTP_RETRY_DELAY_MS', 500, { min: 0, max: 10000 }),
    maxPaginas: numeroEnv(origem, 'MAX_PAGINAS', 5000, { min: 1, max: 200000 }),
    maxMessagePages: numeroEnv(origem, 'MAX_MESSAGE_PAGES', 500, { min: 1, max: 5000 }),
    maxHeaderPages: numeroEnv(origem, 'MAX_HEADER_PAGES', 50, { min: 1, max: 500 }),
    maxBodyBytes: numeroEnv(origem, 'MAX_BODY_BYTES', 1024 * 1024, { min: 1024, max: 8 * 1024 * 1024 }),
    startupDelayMs: numeroEnv(origem, 'WORKER_START_DELAY_MS', 3000, { min: 0, max: 120000 }),
    scheduler: booleanoEnv(origem, 'WORKER_SCHEDULER', true),
    logLevel: (textoEnv(origem, ['LOG_LEVEL']) || 'info').toLowerCase()
  };
}

function validarConfig(config, opcoes) {
  const cfg = config || {};
  const opt = opcoes || {};
  const erros = [];
  if (!cfg.chatwootUrl || !/^https?:\/\/[^/\s]+/i.test(cfg.chatwootUrl)) {
    erros.push('CHATWOOT_URL ausente ou inválida (ex.: https://chatwoot.exemplo.com.br).');
  }
  if (!cfg.chatwootAccountId || !/^\d+$/.test(String(cfg.chatwootAccountId))) {
    erros.push('CHATWOOT_ACCOUNT_ID ausente ou inválido.');
  }
  if (!cfg.chatwootToken) {
    erros.push('CHATWOOT_API_TOKEN ausente.');
  }
  if (!cfg.supabaseUrl || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(cfg.supabaseUrl)) {
    erros.push('SUPABASE_URL ausente ou inválida (use https://<projeto>.supabase.co).');
  }
  if (!cfg.supabaseKey) {
    erros.push('SUPABASE_SERVICE_ROLE_KEY ausente.');
  }
  if (opt.exigirWebhook && !cfg.webhookSecret) {
    erros.push('CHATWOOT_WEBHOOK_SECRET ausente (necessário para validar o webhook).');
  }
  if (opt.exigirAdmin && !cfg.adminToken) {
    erros.push('WORKER_ADMIN_TOKEN ausente (necessário para as rotas administrativas).');
  }
  if (erros.length) {
    const erro = new Error('Configuração inválida: ' + erros.join(' '));
    erro.codigo = 'CONFIG_INVALIDA';
    erro.erros = erros;
    throw erro;
  }
  return cfg;
}

module.exports = { carregarConfig, validarConfig };
