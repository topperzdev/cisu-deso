'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
function ler(nome) { return fs.readFileSync(path.join(ROOT, nome), 'utf8'); }

const sql = ler('consulta_padrao.sql');
const gsPadrao = ler('ConsultaPadraoSupabase.gs');
const gsCodigo = ler('Codigo.gs');
const html = ler('index.html');
const readme = ler('README.md');
const workerReadme = ler('worker/README.md');
const instalar = ler('Instalar.md');
const migracaoEndurecer = ler('supabase/migrations/20261224000000_endurecer_worker.sql');

function contem(texto, trecho, rotulo) {
  assert.ok(texto.indexOf(trecho) !== -1, (rotulo || 'arquivo') + ' deveria conter: ' + trecho);
}

function naoContem(texto, trecho, rotulo) {
  assert.strictEqual(texto.indexOf(trecho), -1, (rotulo || 'arquivo') + ' não deveria conter: ' + trecho);
}

function grupoSqlPublicacao() {
  // Coluna de frescor criada de forma idempotente e preenchida para a carga atual.
  assert.ok(/alter table public\.cisu_padrao_publicacao\s+add column if not exists atualizada_em timestamptz;/i.test(sql));
  assert.ok(/update public\.cisu_padrao_publicacao\s+set atualizada_em = concluida_em\s+where atualizada_em is null;/i.test(sql));
  assert.ok(/alter table public\.cisu_padrao_publicacao\s+alter column atualizada_em set not null;/i.test(sql));
  // A publicação de uma carga nova zera o frescor para o momento da carga.
  assert.ok(/insert into public\.cisu_padrao_publicacao\s*\(id, carga, concluida_em, atualizada_em\)/i.test(sql));
  assert.ok(/atualizada_em = excluded\.atualizada_em/i.test(sql));
}

function grupoSqlWorker() {
  assert.ok(/create table if not exists public\.cisu_worker_estado\s*\(/i.test(sql));
  const bloco = sql.slice(sql.indexOf('create table if not exists public.cisu_worker_estado'));
  assert.ok(/chave text primary key/i.test(bloco));
  assert.ok(/valor jsonb/i.test(bloco));
  assert.ok(/atualizado_em timestamptz/i.test(bloco));
  assert.ok(/alter table public\.cisu_worker_estado enable row level security;/i.test(sql));
  assert.ok(/revoke all on public\.cisu_worker_estado from public, anon, authenticated;/i.test(sql));
  assert.ok(/grant select, insert, update, delete on public\.cisu_worker_estado to service_role;/i.test(sql));
  // A tabela de estado não pode ficar exposta para anon/authenticated.
  const revokeIdx = sql.indexOf('revoke all on public.cisu_worker_estado');
  const grantIdx = sql.indexOf('grant select, insert, update, delete on public.cisu_worker_estado');
  assert.ok(revokeIdx > 0 && grantIdx > revokeIdx);
  naoContem(sql, 'grant all on public.cisu_worker_estado', 'consulta_padrao.sql');
}

function grupoSqlRpc() {
  assert.ok(/create or replace function public\.cisu_worker_ultima_mensagem\s*\(\s*p_carga uuid,\s*p_conversa bigint\s*\)\s*returns bigint\s+language sql\s+stable\s+security invoker\s+set search_path = ''/i.test(sql));
  const rpc = sql.slice(sql.indexOf('create or replace function public.cisu_worker_ultima_mensagem'));
  assert.ok(/o\.tipo = 'mensagem'/i.test(rpc));
  assert.ok(/o\.conversa_id = p_conversa/i.test(rpc));
  assert.ok(/o\.id ~ '\^\[0-9\]\{1,18\}\$'/i.test(rpc));

  const consultar = sql.slice(sql.indexOf('create or replace function public.cisu_consultar_padrao'));
  assert.ok(/'atualizado_em',\s*coalesce\(p\.atualizada_em,\s*p\.concluida_em\)/i.test(consultar));
  assert.ok(/'carga_concluida_em',\s*p\.concluida_em/i.test(consultar));
  assert.ok(/revoke all on function public\.cisu_publicar_padrao\(uuid\), public\.cisu_consultar_padrao\(date,date\), public\.cisu_limpar_cargas_antigas\(uuid, integer\), public\.cisu_registrar_execucao\(text, text, timestamptz, timestamptz, integer, text, jsonb\), public\.cisu_worker_ultima_mensagem\(uuid, bigint\), public\.cisu_remover_conversas\(uuid, bigint\[\]\) from public, anon, authenticated;/i.test(sql));
  assert.ok(/grant execute on function public\.cisu_publicar_padrao\(uuid\), public\.cisu_consultar_padrao\(date,date\), public\.cisu_limpar_cargas_antigas\(uuid, integer\), public\.cisu_registrar_execucao\(text, text, timestamptz, timestamptz, integer, text, jsonb\), public\.cisu_worker_ultima_mensagem\(uuid, bigint\), public\.cisu_remover_conversas\(uuid, bigint\[\]\) to service_role;/i.test(sql));
  // O script continua transacional.
  assert.ok(/\nbegin;\n/i.test(sql));
  assert.ok(/\ncommit;\s*$/i.test(sql) || /\ncommit;\n/i.test(sql));
}

function verificarEndurecimento(texto, rotulo) {
  // Índice parcial funcional da última mensagem (mesmo regex de 18 dígitos).
  assert.ok(/create index if not exists cisu_chatwoot_objetos_msg_ultima\s+on public\.cisu_chatwoot_objetos \(carga, conversa_id, \(\(case when id ~ '\^\[0-9\]\{1,18\}\$' then id::bigint end\)\)\)\s+where tipo = 'mensagem';/i.test(texto), rotulo + ': índice cisu_chatwoot_objetos_msg_ultima');
  // Função da última mensagem com regex limitado para não estourar bigint.
  assert.ok(/create or replace function public\.cisu_worker_ultima_mensagem\(p_carga uuid, p_conversa bigint\)\s+returns bigint language sql stable security invoker set search_path = ''/i.test(texto), rotulo + ': função cisu_worker_ultima_mensagem');
  const ultima = texto.slice(texto.indexOf('create or replace function public.cisu_worker_ultima_mensagem'));
  assert.ok(/select max\(case when o\.id ~ '\^\[0-9\]\{1,18\}\$' then o\.id::bigint end\)/i.test(ultima), rotulo + ': corpo da cisu_worker_ultima_mensagem');
  assert.ok(/o\.carga = p_carga and o\.tipo = 'mensagem' and o\.conversa_id = p_conversa;/i.test(ultima), rotulo + ': filtro da cisu_worker_ultima_mensagem');
  // Índices da poda do histórico de execuções.
  assert.ok(/create index if not exists cisu_execucoes_criado_id\s+on public\.cisu_execucoes \(criado_em desc, id desc\);/i.test(texto), rotulo + ': índice cisu_execucoes_criado_id');
  assert.ok(/create index if not exists cisu_execucoes_tipo_criado_id\s+on public\.cisu_execucoes \(tipo, criado_em desc, id desc\);/i.test(texto), rotulo + ': índice cisu_execucoes_tipo_criado_id');
  // Sequence do histórico sem acesso de public/anon/authenticated.
  assert.ok(/revoke all on sequence public\.cisu_execucoes_id_seq from public, anon, authenticated;/i.test(texto), rotulo + ': revoke da sequence');
  assert.ok(/grant usage, select on sequence public\.cisu_execucoes_id_seq to service_role;/i.test(texto), rotulo + ': grant da sequence para service_role');
  // atualizada_em obrigatória.
  assert.ok(/alter table public\.cisu_padrao_publicacao\s+alter column atualizada_em set not null;/i.test(texto), rotulo + ': atualizada_em not null');
  // RPC transacional de remoção de conversas.
  assert.ok(/create or replace function public\.cisu_remover_conversas\(p_carga uuid, p_ids bigint\[\]\)\s+returns integer language plpgsql security invoker set search_path = ''/i.test(texto), rotulo + ': função cisu_remover_conversas');
  const remover = texto.slice(texto.indexOf('create or replace function public.cisu_remover_conversas'));
  assert.ok(/if p_ids is null or coalesce\(array_length\(p_ids, 1\), 0\) = 0 then\s+return 0;/i.test(remover), rotulo + ': retorno 0 para p_ids vazio/nulo');
  assert.ok(/delete from public\.cisu_padrao_linhas\s+where carga = p_carga and chamado = any\(p_ids\);/i.test(remover), rotulo + ': delete das linhas da consulta');
  assert.ok(/tipo = 'conversa' and id in \(select x::text from unnest\(p_ids\) x\)/i.test(remover), rotulo + ': delete da conversa');
  assert.ok(/tipo = 'mensagem' and conversa_id = any\(p_ids\)/i.test(remover), rotulo + ': delete das mensagens');
  assert.ok(/get diagnostics v_linhas = row_count;/i.test(remover), rotulo + ': row_count das linhas');
  assert.ok(/get diagnostics v_objetos = row_count;/i.test(remover), rotulo + ': row_count dos objetos');
  assert.ok(/return v_linhas \+ v_objetos;/i.test(remover), rotulo + ': retorno do total removido');
  assert.ok(/security invoker set search_path = ''/i.test(remover), rotulo + ': search_path vazio');
  // Checagens de integridade criadas por bloco DO, sem validar dados antigos.
  assert.ok(/do \$\$/.test(texto), rotulo + ': bloco DO');
  assert.ok(/from pg_catalog\.pg_constraint/i.test(texto), rotulo + ': consulta a pg_constraint');
  assert.ok(/conname = 'cisu_padrao_linhas_chamado_positivo'/.test(texto), rotulo + ': checagem de conname da linha');
  assert.ok(/add constraint cisu_padrao_linhas_chamado_positivo check \(chamado > 0\) not valid;/i.test(texto), rotulo + ': check chamado > 0 not valid');
  assert.ok(/conname = 'cisu_chatwoot_objetos_conversa_positiva'/.test(texto), rotulo + ': checagem de conname do objeto');
  assert.ok(/add constraint cisu_chatwoot_objetos_conversa_positiva check \(conversa_id is null or conversa_id > 0\) not valid;/i.test(texto), rotulo + ': check conversa_id not valid');
}

function grupoSqlEndurecimento() {
  verificarEndurecimento(sql, 'consulta_padrao.sql');
  // As funções novas entram nas linhas finais de revoke/grant execute.
  assert.ok(/public\.cisu_remover_conversas\(uuid, bigint\[\]\) from public, anon, authenticated;/i.test(sql));
  assert.ok(/public\.cisu_remover_conversas\(uuid, bigint\[\]\) to service_role;/i.test(sql));
  assert.ok(/revoke all on function public\.cisu_publicar_padrao\(uuid\)[\s\S]*?public\.cisu_remover_conversas\(uuid, bigint\[\]\) from public, anon, authenticated;/i.test(sql));
  assert.ok(/grant execute on function public\.cisu_publicar_padrao\(uuid\)[\s\S]*?public\.cisu_remover_conversas\(uuid, bigint\[\]\) to service_role;/i.test(sql));
  // Reexecução idempotente: sem create index/table/function sem proteção.
  const indices = sql.match(/create index(?! if not exists)/gi) || [];
  assert.strictEqual(indices.length, 0, 'consulta_padrao.sql: todo create index deve usar if not exists');
  // O índice antigo de execuções foi substituído pelo de (tipo, criado_em, id).
  assert.ok(/drop index if exists public\.cisu_execucoes_tipo_criado;/i.test(sql));
}

function grupoMigracaoEndurecerWorker() {
  verificarEndurecimento(migracaoEndurecer, 'migração endurecer_worker');
  // Revoke/grant explícitos das funções tocadas pela migração.
  assert.ok(/revoke all on function public\.cisu_worker_ultima_mensagem\(uuid, bigint\) from public, anon, authenticated;/i.test(migracaoEndurecer));
  assert.ok(/grant execute on function public\.cisu_worker_ultima_mensagem\(uuid, bigint\) to service_role;/i.test(migracaoEndurecer));
  assert.ok(/revoke all on function public\.cisu_remover_conversas\(uuid, bigint\[\]\) from public, anon, authenticated;/i.test(migracaoEndurecer));
  assert.ok(/grant execute on function public\.cisu_remover_conversas\(uuid, bigint\[\]\) to service_role;/i.test(migracaoEndurecer));
  // A migração incremental é transacional e idempotente.
  assert.ok(/\nbegin;\n/i.test(migracaoEndurecer), 'migração deve abrir transação com begin;');
  assert.ok(/\ncommit;\s*$/i.test(migracaoEndurecer), 'migração deve fechar transação com commit;');
  assert.ok(/add column if not exists atualizada_em timestamptz;/i.test(migracaoEndurecer));
  assert.ok(/update public\.cisu_padrao_publicacao set atualizada_em = concluida_em where atualizada_em is null;/i.test(migracaoEndurecer));
  const indices = migracaoEndurecer.match(/create index(?! if not exists)/gi) || [];
  assert.strictEqual(indices.length, 0, 'migração: todo create index deve usar if not exists');
  assert.ok(/drop index if exists public\.cisu_execucoes_tipo_criado;/i.test(migracaoEndurecer));
}

function grupoAppsScript() {
  contem(gsPadrao, 'function desinstalarSincronizacaoConsultaPadrao()', 'ConsultaPadraoSupabase.gs');
  const desinst = gsPadrao.slice(gsPadrao.indexOf('function desinstalarSincronizacaoConsultaPadrao'));
  assert.ok(/ScriptApp\.getProjectTriggers\(\)/.test(desinst));
  assert.ok(/sincronizarConsultaPadrao/.test(desinst));
  assert.ok(/\.deleteTrigger\(/.test(desinst));

  // Situação/relatório com fallback caso a coluna ainda não exista no banco.
  contem(gsPadrao, 'select=concluida_em,atualizada_em', 'ConsultaPadraoSupabase.gs');
  const situacao = gsPadrao.slice(gsPadrao.indexOf('function padraoSituacao_'));
  assert.ok(/httpStatus\s*===\s*400|status\s*===\s*400|400/.test(situacao));
  assert.ok(/select=concluida_em/.test(situacao));
  contem(gsPadrao, 'atualizado_em: pub.atualizada_em || pub.concluida_em || null', 'ConsultaPadraoSupabase.gs');
  contem(gsPadrao, 'carga_concluida_em: pub.concluida_em || null', 'ConsultaPadraoSupabase.gs');
  contem(gsPadrao, "'Dados atualizados em: ' + atualizacao + ' (Sergipe)'", 'ConsultaPadraoSupabase.gs');
  contem(gsPadrao, "' · Última carga completa: '", 'ConsultaPadraoSupabase.gs');
  // A carga forçada manual continua existindo.
  contem(gsPadrao, 'function forcarSincronizacaoConsultaPadrao()', 'ConsultaPadraoSupabase.gs');
  contem(gsPadrao, 'function instalarSincronizacaoConsultaPadrao()', 'ConsultaPadraoSupabase.gs');
}

function grupoSaudeCodigo() {
  contem(gsCodigo, 'cisu_padrao_publicacao?id=eq.1&select=carga,concluida_em,atualizada_em', 'Codigo.gs');
  contem(gsCodigo, 'cisu_worker_estado?select=chave,valor,atualizado_em&order=chave.asc', 'Codigo.gs');
  const saude = gsCodigo.slice(gsCodigo.indexOf('function execucaoSaude_'));
  assert.ok(/saida\.worker\s*=\s*\{\}/.test(saude));
  assert.ok(/saida\.publicacao\.atualizada_em\s*=\s*saida\.publicacao\.concluida_em/.test(saude));
  assert.ok(/saida\.worker\[/.test(saude));
  // Fallback 400 quando a coluna/tabela nova ainda não existe.
  assert.ok(/400/.test(saude));
}

function grupoIndex() {
  contem(html, 'Dados atualizados em', 'index.html');
  contem(html, 'Worker em tempo real', 'index.html');
  contem(html, 'Aguardando a primeira atualização.', 'index.html');
  contem(html, 'Última carga completa', 'index.html');
  contem(html, 'pub.atualizada_em || pub.concluida_em', 'index.html');
  const saude = html.slice(html.indexOf('function carregarSaudeAutomacoes'));
  assert.ok(saude.indexOf('Worker em tempo real') !== -1);
  assert.ok(saude.indexOf('worker.incremental') !== -1);
  assert.ok(saude.indexOf('worker.reconciliacao') !== -1);
  assert.ok(saude.indexOf('worker.webhook') !== -1);
  const carga = html.slice(html.indexOf('function repMostrarCargaPadrao'));
  assert.ok(carga.indexOf("'Dados atualizados em: '") !== -1);
  assert.ok(carga.indexOf('(Sergipe)') !== -1);
}

function grupoDocs() {
  contem(readme, 'worker/README.md', 'README.md');
  contem(readme, 'Worker em tempo real (Fase 3)', 'README.md');
  contem(readme, 'desinstalarSincronizacaoConsultaPadrao', 'README.md');
  contem(readme, 'Dados atualizados em', 'README.md');

  contem(workerReadme, 'CHATWOOT_URL', 'worker/README.md');
  contem(workerReadme, 'CHATWOOT_ACCOUNT_ID', 'worker/README.md');
  contem(workerReadme, 'CHATWOOT_API_TOKEN', 'worker/README.md');
  contem(workerReadme, 'SUPABASE_URL', 'worker/README.md');
  contem(workerReadme, 'SUPABASE_SERVICE_ROLE_KEY', 'worker/README.md');
  contem(workerReadme, 'CHATWOOT_WEBHOOK_SECRET', 'worker/README.md');
  contem(workerReadme, 'WORKER_ADMIN_TOKEN', 'worker/README.md');
  contem(workerReadme, 'WORKER_SCHEDULER', 'worker/README.md');
  contem(workerReadme, '/health', 'worker/README.md');
  contem(workerReadme, '/status', 'worker/README.md');
  contem(workerReadme, '/webhook/chatwoot', 'worker/README.md');
  contem(workerReadme, '/sync/incremental', 'worker/README.md');
  contem(workerReadme, '/sync/reconcile', 'worker/README.md');
  contem(workerReadme, 'desinstalarSincronizacaoConsultaPadrao', 'worker/README.md');

  contem(instalar, 'Worker em tempo real (Fase 3)', 'Instalar.md');
  contem(instalar, 'desinstalarSincronizacaoConsultaPadrao', 'Instalar.md');
  contem(instalar, 'atualizada_em', 'Instalar.md');
  contem(instalar, 'cisu_worker_estado', 'Instalar.md');
  contem(instalar, 'modelo antigo', 'Instalar.md');
}

function grupoConfig() {
  const { carregarConfig, validarConfig } = require('../worker/lib/config');
  const env = {
    CHATWOOT_URL: 'https://chat.exemplo.com.br/',
    CHATWOOT_ACCOUNT_ID: '3',
    CHATWOOT_API_TOKEN: 'cw-token',
    SUPABASE_URL: 'https://projeto-teste.supabase.co/',
    SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_chave',
    CHATWOOT_WEBHOOK_SECRET: 'segredo',
    WORKER_ADMIN_TOKEN: 'admin',
    PORT: '9000',
    SYNC_BUDGET_MS: '30000',
    INCREMENTAL_OVERLAP_SECONDS: '60',
    WORKER_SCHEDULER: '0'
  };
  const cfg = carregarConfig(env);
  assert.strictEqual(cfg.chatwootUrl, 'https://chat.exemplo.com.br');
  assert.strictEqual(cfg.chatwootAccountId, '3');
  assert.strictEqual(cfg.chatwootToken, 'cw-token');
  assert.strictEqual(cfg.supabaseUrl, 'https://projeto-teste.supabase.co');
  assert.strictEqual(cfg.supabaseKey, 'sb_secret_chave');
  assert.strictEqual(cfg.webhookSecret, 'segredo');
  assert.strictEqual(cfg.adminToken, 'admin');
  assert.strictEqual(cfg.port, 9000);
  assert.strictEqual(cfg.syncBudgetMs, 30000);
  assert.strictEqual(cfg.incrementalOverlapSeconds, 60);
  assert.strictEqual(cfg.scheduler, false);
  assert.strictEqual(cfg.reconcileBudgetMs, 900000);
  assert.strictEqual(cfg.concurrency, 4);
  assert.doesNotThrow(() => validarConfig(cfg, { exigirWebhook: true, exigirAdmin: true }));

  // Aliases usados no Apps Script continuam aceitos.
  const aliases = carregarConfig({
    CHATWOOT_URL: 'https://chat.exemplo.com.br',
    CHATWOOT_ACCOUNT_ID: '1',
    CHATWOOT_TOKEN: 't',
    CISU_SUPABASE_URL: 'https://outro.supabase.co',
    CISU_SUPABASE_SECRET: 's'
  });
  assert.strictEqual(aliases.chatwootToken, 't');
  assert.strictEqual(aliases.supabaseUrl, 'https://outro.supabase.co');
  assert.strictEqual(aliases.supabaseKey, 's');
  assert.strictEqual(aliases.port, 8787);
  assert.strictEqual(aliases.scheduler, true);
  assert.strictEqual(aliases.webhookToleranceSeconds, 0);

  assert.throws(() => validarConfig(carregarConfig({}), { exigirWebhook: true, exigirAdmin: true }), err => {
    assert.strictEqual(err.codigo, 'CONFIG_INVALIDA');
    assert.ok(Array.isArray(err.erros) && err.erros.length >= 5);
    return true;
  });
  assert.throws(() => validarConfig(Object.assign({}, cfg, { supabaseUrl: 'http://nao-e-supabase' })), /SUPABASE_URL/);
  assert.throws(() => validarConfig(Object.assign({}, cfg, { webhookSecret: '' }), { exigirWebhook: true }), /CHATWOOT_WEBHOOK_SECRET/);
  assert.throws(() => validarConfig(Object.assign({}, cfg, { adminToken: '' }), { exigirAdmin: true }), /WORKER_ADMIN_TOKEN/);
}

(async function main() {
  const grupos = [
    ['sqlPublicacao', grupoSqlPublicacao],
    ['sqlWorker', grupoSqlWorker],
    ['sqlRpc', grupoSqlRpc],
    ['sqlEndurecimento', grupoSqlEndurecimento],
    ['migracaoEndurecerWorker', grupoMigracaoEndurecerWorker],
    ['appsScript', grupoAppsScript],
    ['saudeCodigo', grupoSaudeCodigo],
    ['index', grupoIndex],
    ['docs', grupoDocs],
    ['config', grupoConfig]
  ];
  for (const [nome, fn] of grupos) {
    await fn();
  }
  console.log('FASE 3 SQL/DOCS: ' + grupos.length + ' grupos ALL PASSED');
})().catch(err => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
