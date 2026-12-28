'use strict';

// Testes estáticos da migração dos painéis do SGO sobre o snapshot
// (supabase/migrations/20261228000000_paineis_grafana.sql). Sem dependências
// externas: validam a estrutura, as regras de negócio dos 10 SQLs do Grafana,
// o contrato JSON e os grants/notify da RPC public.cisu_paineis.

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CAMINHO = 'supabase/migrations/20261228000000_paineis_grafana.sql';
const sql = fs.readFileSync(path.join(ROOT, CAMINHO), 'utf8');

function compactar(texto) {
  return texto.replace(/\s+/g, ' ').trim();
}
const compacto = compactar(sql);

function contem(texto, trecho, rotulo) {
  assert.ok(texto.indexOf(trecho) !== -1, (rotulo || 'migração') + ' deveria conter: ' + trecho);
}
function contemCi(texto, trecho, rotulo) {
  assert.ok(texto.toLowerCase().indexOf(String(trecho).toLowerCase()) !== -1,
    (rotulo || 'migração') + ' deveria conter (sem diferenciar caixa): ' + trecho);
}
function naoContem(texto, trecho, rotulo) {
  assert.strictEqual(texto.indexOf(trecho), -1, (rotulo || 'migração') + ' não deveria conter: ' + trecho);
}
function contar(texto, trecho) {
  let n = 0;
  let i = texto.indexOf(trecho);
  while (i !== -1) {
    n++;
    i = texto.indexOf(trecho, i + trecho.length);
  }
  return n;
}
function blocoEntre(texto, inicio, fim, rotulo) {
  const i = texto.indexOf(inicio);
  assert.ok(i !== -1, (rotulo || 'migração') + ': bloco inicial não encontrado: ' + inicio);
  const j = texto.indexOf(fim, i + inicio.length);
  assert.ok(j !== -1, (rotulo || 'migração') + ': bloco final não encontrado: ' + fim);
  return texto.slice(i, j);
}

function grupoTransacaoEAssinatura() {
  // Script idempotente e transacional.
  assert.ok(/^\s*begin\s*;/im.test(sql), 'migração deve abrir transação com begin;');
  assert.ok(/\ncommit\s*;\s*$/i.test(sql), 'migração deve fechar transação com commit;');

  // Assinatura exata esperada pelos consumidores.
  assert.ok(
    /create\s+or\s+replace\s+function\s+public\.cisu_paineis\s*\(\s*p_inicio\s+date\s*,\s*p_fim\s+date\s*\)\s+returns\s+jsonb\s+language\s+plpgsql\s+stable\s+security\s+invoker\s+set\s+search_path\s*=\s*''/i.test(sql),
    'função public.cisu_paineis(date, date) com stable/security invoker/search_path vazio'
  );
  naoContem(sql.toLowerCase(), 'security definer', 'migração');

  // Fontes do snapshot.
  contem(sql, 'public.cisu_chatwoot_objetos', 'migração');
  contem(sql, 'public.cisu_padrao_publicacao', 'migração');
  assert.ok(/from\s+public\.cisu_padrao_publicacao\s+p\s+where\s+p\.id\s*=\s*1/i.test(sql),
    'deve ler a publicação atual (id = 1)');
  assert.ok(/o\.carga\s*=\s*v_pub\.carga/i.test(sql), 'deve filtrar os objetos pela carga publicada');
  assert.ok(/o\.tipo\s*=\s*'conversa'/i.test(sql), 'deve ler os objetos tipo conversa');

  // Tabelas do Postgres do Chatwoot não podem ser referenciadas diretamente.
  naoContem(sql, 'public.conversations', 'migração');
  naoContem(sql, 'public.contacts', 'migração');
  naoContem(sql, 'public.teams', 'migração');
  naoContem(sql, 'public.cco_ocorrencias', 'migração');

  // Validação de período e de publicação ausente com mensagens claras.
  assert.ok(/if\s+p_inicio\s+is\s+null\s+or\s+p_fim\s+is\s+null\s+then\s+raise\s+exception/i.test(sql),
    'validação de período nulo');
  assert.ok(/if\s+p_inicio\s*>\s*p_fim\s+then\s+raise\s+exception/i.test(sql),
    'validação de p_inicio > p_fim');
  assert.ok(/if\s+not\s+found\s+then\s+raise\s+exception/i.test(sql),
    'exceção quando não há publicação');
  contem(sql, 'Período inválido', 'migração');
  contem(sql, 'Publicação do snapshot não encontrada', 'migração');

  // Segurança: revoke de public/anon/authenticated e execute só para service_role.
  assert.ok(/revoke\s+all\s+on\s+function\s+public\.cisu_paineis\s*\(\s*date\s*,\s*date\s*\)\s+from\s+public\s*,\s*anon\s*,\s*authenticated\s*;/i.test(sql),
    'revoke all da função public.cisu_paineis');
  assert.ok(/grant\s+execute\s+on\s+function\s+public\.cisu_paineis\s*\(\s*date\s*,\s*date\s*\)\s+to\s+service_role\s*;/i.test(sql),
    'grant execute da função public.cisu_paineis para service_role');

  // Recarga do schema cache do PostgREST antes do commit.
  const idxNotify = sql.indexOf("notify pgrst, 'reload schema';");
  assert.ok(idxNotify > 0, 'migração deve notificar o PostgREST');
  const idxCommit = sql.lastIndexOf('commit;');
  assert.ok(idxCommit > idxNotify, 'notify pgrst deve ocorrer antes do commit');

  // Tabelas reais só podem ser referenciadas com o schema public; as demais
  // origens em FROM/JOIN são CTEs locais da própria consulta.
  const tabelasProibidas = sql.match(/\b(?:from|join)\s+(?:public\.)?(?:conversations|contacts|teams|cco_ocorrencias)\b/gi) || [];
  assert.strictEqual(tabelasProibidas.length, 0,
    'não deve referenciar tabelas do Chatwoot: ' + tabelasProibidas.join(', '));
  assert.ok(contar(compacto, 'public.cisu_chatwoot_objetos') >= 3,
    'objetos do snapshot devem ser lidos com public.cisu_chatwoot_objetos');
  assert.ok(compacto.indexOf('from public.cisu_padrao_publicacao') !== -1,
    'publicação deve ser lida com public.cisu_padrao_publicacao');
  contem(sql, 'pg_catalog.now()', 'migração');
}

function grupoSnapshotEStatus() {
  // Conversa: status string da API mapeado para os status numéricos do Chatwoot.
  assert.ok(/lower\s*\(\s*coalesce\s*\(\s*r\.dados\s*->>\s*'status'\s*,\s*''\s*\)\s*\)\s+when\s+'open'\s+then\s+0\s+when\s+'resolved'\s+then\s+1/i.test(compacto),
    'mapeamento status open/resolved para 0/1');
  contem(sql, 'status_num = 0', 'migração');
  contem(sql, 'status_num = 1', 'migração');
  // Pending/snoozed não podem entrar como abertos/fechados.
  contemCi(sql, 'else -1', 'migração');

  // Contatos e equipes são objetos do snapshot; equipe é LEFT JOIN.
  assert.ok(/left\s+join\s+public\.cisu_chatwoot_objetos\s+ct\s+on\s+ct\.carga\s*=\s*v_pub\.carga\s+and\s+ct\.tipo\s*=\s*'contato'/i.test(compacto),
    'LEFT JOIN do contato (tipo contato)');
  assert.ok(/left\s+join\s+public\.cisu_chatwoot_objetos\s+tm\s+on\s+tm\.carga\s*=\s*v_pub\.carga\s+and\s+tm\.tipo\s*=\s*'equipe'/i.test(compacto),
    'LEFT JOIN da equipe (tipo equipe)');
  contem(sql, "tm.dados ->> 'name'", 'migração');
  contem(compacto, "coalesce(tm.dados ->> 'name', c.dados #>> '{meta,team,name}') as team_name", 'migração');
  contem(sql, "'additional_attributes' ->> 'company_name'", 'migração');

  // Vínculo do contato: meta.sender.id (com fallbacks na mesma precedência do worker).
  contem(sql, "{meta,sender,id}", 'migração');
  contem(sql, "{meta,contact,id}", 'migração');
  contem(sql, "r.dados ->> 'contact_id'", 'migração');

  // Equipe e contato extraídos de conv_limpo com validação de inteiro positivo
  // (até 18 dígitos, rejeitando zero), como o inteiroPositivo do worker.
  const bLimpo = compactar(blocoEntre(sql, 'conv_limpo as (', 'conv_datas as (', 'conv_limpo'));

  // team_id: a API do Chatwoot não expõe team_id no topo; a equipe vem em
  // meta.team. Usa team_id de topo (se válido) e cai para meta.team.id.
  const idxTeamId = bLimpo.indexOf(') as team_id');
  assert.ok(idxTeamId > 0, 'coluna team_id em conv_limpo');
  const bTeamId = bLimpo.slice(bLimpo.lastIndexOf('coalesce(', idxTeamId), idxTeamId);
  const iTeamTopo = bTeamId.indexOf("r.dados ->> 'team_id'");
  const iTeamMeta = bTeamId.indexOf("r.dados #>> '{meta,team,id}'");
  assert.ok(iTeamTopo > 0 && iTeamMeta > iTeamTopo,
    'team_id deve tentar team_id de topo e depois meta.team.id');
  assert.strictEqual(contar(bTeamId, "'^[0-9]{1,18}$'"), 2,
    'team_id de topo e meta.team.id devem ser validados como inteiro de até 18 dígitos');
  assert.strictEqual((bTeamId.match(/nullif\(pg_catalog\.btrim\([^)]*\)::bigint, 0\)::text/g) || []).length, 2,
    'cada candidato de team_id precisa ser > 0');

  // contact_id: contact_id > meta.sender.id > meta.contact.id, cada candidato
  // validado (texto não numérico ou zero cai para o próximo), como contatoIdDe.
  const idxContatoId = bLimpo.indexOf(') as contato_id');
  assert.ok(idxContatoId > 0, 'coluna contato_id em conv_limpo');
  const bContatoId = bLimpo.slice(bLimpo.lastIndexOf('coalesce(', idxContatoId), idxContatoId);
  const iContact = bContatoId.indexOf("r.dados ->> 'contact_id'");
  const iSender = bContatoId.indexOf("r.dados #>> '{meta,sender,id}'");
  const iMetaContato = bContatoId.indexOf("r.dados #>> '{meta,contact,id}'");
  assert.ok(iContact > 0 && iSender > iContact && iMetaContato > iSender,
    'contato_id deve seguir contact_id > meta.sender.id > meta.contact.id');
  assert.strictEqual(contar(bContatoId, "'^[0-9]{1,18}$'"), 3,
    'os 3 candidatos de contato devem ser validados como inteiro de até 18 dígitos');
  assert.strictEqual((bContatoId.match(/nullif\(pg_catalog\.btrim\([^)]*\)::bigint, 0\)::text/g) || []).length, 3,
    'cada candidato de contato precisa ser > 0');
  assert.ok(!/nullif\(pg_catalog\.btrim\(r\.dados ->> 'contact_id'\), ''\)/.test(bLimpo),
    'contact_id não pode aceitar qualquer texto não vazio');

  // tipo_contato: contatos (painéis 02/07) x conversa (painéis DMP).
  contem(sql, "ct.dados -> 'custom_attributes' as ct_ca", 'migração');
  contem(sql, "f.ct_ca ->> 'tipo_contato'", 'migração');
  contem(sql, "r.ca ->> 'tipo_contato' as tipo_contato", 'migração');
  assert.ok(/f\.tipo_contato_norm\s+in\s*\(\s*'operador'\s*,\s*'deso'\s*\)/i.test(sql),
    'DMP usa tipo_contato da conversa normalizado em (operador, deso)');
  assert.ok(/f\.tipo_contato_contato\s+in\s*\(\s*'Operador'\s*,\s*'Cliente'\s*\)/i.test(sql),
    'painel 02 usa tipo_contato do contato (Operador/Cliente)');

  // Fuso explícito.
  assert.ok(contar(sql, "America/Maceio") >= 6, 'America/Maceio deve ser usado explicitamente nas comparações e durações');
  assert.ok(/at\s+time\s+zone\s+'America\/Maceio'/i.test(sql), 'conversão AT TIME ZONE America/Maceio');
  contemCi(sql, "at time zone 'America/Maceio'", 'migração');
  contem(sql, "'fuso', 'America/Maceio'", 'migração');
  assert.ok(/pg_catalog\.now\(\)\s*-\s*\(f\.inicio_ts\s+at\s+time\s+zone\s+'America\/Maceio'\)/i.test(compacto),
    'cálculo de atraso/duração compara now() com timestamp local convertido de America/Maceio');

  // updated_at (instante absoluto da API) é decomposto e validado por regex antes
  // do cast, com offset explícito ou leitura local em America/Maceio.
  assert.ok(/pg_catalog\.regexp_match\s*\(\s*r\.dados\s*->>\s*'updated_at'/i.test(compacto),
    'updated_at deve ser decomposto com regexp_match');
  assert.ok(/at\s+time\s+zone\s+'America\/Maceio'\s*\)/i.test(compacto),
    'updated_at sem fuso interpretado em America/Maceio');
  assert.ok(/when\s+d\.updated_at_match\[3\]\s+is\s+not\s+null\s+then/i.test(compacto),
    'updated_at com fuso usa o offset informado');

  // A API real do Chatwoot manda updated_at como epoch em segundos (número,
  // possivelmente decimal); ISO 8601 segue aceito para versões antigas. Quando
  // updated_at falta ou é inválido, cai para last_activity_at (epoch ou ISO).
  // created_at (painel 10) usa exatamente o mesmo parse.
  contem(bLimpo, "pg_catalog.btrim(r.dados ->> 'updated_at') as updated_at_txt", 'updated_at');
  contem(bLimpo, "pg_catalog.btrim(r.dados ->> 'last_activity_at') as last_activity_at_txt", 'last_activity_at');
  contem(bLimpo, "pg_catalog.btrim(r.dados ->> 'created_at') as created_at_txt", 'created_at');
  assert.ok(/pg_catalog\.regexp_match\s*\(\s*r\.dados\s*->>\s*'last_activity_at'/i.test(compacto),
    'last_activity_at ISO também é decomposto com regexp_match');
  assert.ok(/pg_catalog\.regexp_match\s*\(\s*r\.dados\s*->>\s*'created_at'/i.test(compacto),
    'created_at ISO também é decomposto com regexp_match');
  const bUpdated = compactar(blocoEntre(sql, 'conv_updated as (', 'conv as (', 'conv_updated'));
  contem(bUpdated, "when d.updated_at_txt ~ '^[0-9]+(\\.[0-9]+)?$' then", 'updated_at epoch');
  contem(bUpdated, 'pg_catalog.to_timestamp(d.updated_at_txt::double precision)', 'updated_at epoch');
  contem(bUpdated, "when d.created_at_txt ~ '^[0-9]+(\\.[0-9]+)?$' then", 'created_at epoch');
  contem(bUpdated, 'pg_catalog.to_timestamp(d.created_at_txt::double precision)', 'created_at epoch');
  contem(bUpdated, "when d.last_activity_at_txt ~ '^[0-9]+(\\.[0-9]+)?$' then", 'last_activity_at epoch');
  contem(bUpdated, 'pg_catalog.to_timestamp(d.last_activity_at_txt::double precision)', 'last_activity_at epoch');
  assert.strictEqual(contar(bUpdated, '::numeric between 1 and 99999999999'), 3,
    'epoch numérico deve ter guarda de faixa antes do to_timestamp (updated_at, created_at, last_activity_at)');
  assert.ok(/when\s+d\.updated_at_match\s+is\s+not\s+null/i.test(bUpdated),
    'branch ISO de updated_at preservado');
  assert.ok(/when\s+d\.created_at_match\s+is\s+not\s+null/i.test(bUpdated),
    'branch ISO de created_at');
  assert.ok(/when\s+d\.created_at_match\[3\]\s+is\s+not\s+null\s+then/i.test(bUpdated),
    'created_at com fuso usa o offset informado');
  assert.ok(/when\s+d\.last_activity_at_match\s+is\s+not\s+null/i.test(bUpdated),
    'branch ISO de last_activity_at');
  const bConv = compactar(blocoEntre(sql, 'conv as (', 'conv_full as (', 'conv'));
  contem(bConv, 'coalesce(d.updated_at_parse_ts, d.last_activity_parse_ts) as updated_at_ts', 'updated_at_ts');
  contem(bConv, 'd.created_at_parse_ts as created_at_ts', 'created_at_ts');
  contem(bConv, "(d.created_at_parse_ts at time zone 'America/Maceio')::date as dt_criacao", 'dt_criacao');
  contem(compacto, 'coalesce(f.updated_at_ts, pg_catalog.now())', 'atraso do painel 03');
  contem(bConv, 'from conv_updated d', 'conv');

  // Higienização das datas: remove T.* e exige o formato YYYY-MM-DD.
  assert.ok(compacto.indexOf("regexp_replace(r.ca ->> 'data_ocorrencia', 'T.*$', '')") !== -1, 'higienização de data_ocorrencia (T.*$)');
  assert.ok(compacto.indexOf("regexp_replace(r.ca ->> 'data_conclusao', 'T.*$', '')") !== -1, 'higienização de data_conclusao (T.*$)');
  assert.ok(compacto.indexOf("regexp_replace(r.ca ->> 'data_retorno', 'T.*$', '')") !== -1, 'higienização de data_retorno (T.*$)');
  assert.ok(contar(sql, "'^\\d{4}-\\d{2}-\\d{2}$'") >= 3, 'validação de formato ^\\d{4}-\\d{2}-\\d{2}$');
  contem(sql, 'pg_catalog.to_date(', 'migração');
  contem(sql, 'YYYY-MM-DD', 'migração');
  // Horas inválidas/ausentes caem em 00:00:00 (mesmo ELSE dos SQLs originais).
  contem(sql, "else '00:00:00'::time", 'migração');
  // Duração só quando fim >= início.
  assert.ok(contar(compacto, 'b.fim_ts >= b.inicio_ts') === 3,
    'durações inválidas (fim < início) ficam fora nos três conjuntos DMP (dmp, gerência, criação)');
  // O painel 10 (SQL original do Grafana) filtra por created_at; 04/09/06/08 seguem por data_conclusao.
  assert.strictEqual(contar(sql, 'between p_inicio and p_fim'), 3,
    'período aplica-se a dmp_base (dt_conclusao), criacao_base (dt_criacao) e gerencia_base (dt_conclusao)');
  assert.ok(/f\.dt_conclusao\s+between\s+p_inicio\s+and\s+p_fim/gi.test(sql), 'filtro de período por data_conclusao');
  assert.strictEqual((compacto.match(/f\.dt_conclusao between p_inicio and p_fim/gi) || []).length, 2,
    'dmp_base e gerencia_base continuam filtrando por dt_conclusao');
  assert.ok(/f\.dt_criacao\s+between\s+p_inicio\s+and\s+p_fim/i.test(compacto),
    'criacao_base (painel 10) filtra por data de criação');

  // Base do painel 10: mesmas regras da base DMP, porém com filtro por dt_criacao.
  const bCriacaoBase = compactar(blocoEntre(sql, 'criacao_base as (', 'criacao_duracao as (', 'criacao_base'));
  contem(bCriacaoBase, 'and f.dt_criacao between p_inicio and p_fim', 'criacao_base');
  assert.ok(!/dt_conclusao/i.test(bCriacaoBase), 'criacao_base não pode filtrar por dt_conclusao');
  contem(bCriacaoBase, 'where f.status_num = 1', 'criacao_base');
  contem(bCriacaoBase, "and f.programada_norm not in ('sim', 's', 'true', '1')", 'criacao_base');
  contem(bCriacaoBase, "and f.cancelado_norm not in ('sim', 's', 'true', '1')", 'criacao_base');
  contem(bCriacaoBase, "and f.tipo_contato_norm in ('operador', 'deso')", 'criacao_base');
  contem(bCriacaoBase, "f.tipo_ocorrencia_norm = 'parada'", 'criacao_base');
  contem(bCriacaoBase, 'f.percentual_num > 0', 'criacao_base');
  const bCriacaoDuracao = compactar(blocoEntre(sql, 'criacao_duracao as (', 'criacao_enquadrados as (', 'criacao_duracao'));
  contem(bCriacaoDuracao, 'from criacao_base b', 'criacao_duracao');
  contem(bCriacaoDuracao, "at time zone 'America/Maceio'", 'criacao_duracao');
  contem(bCriacaoDuracao, 'and b.fim_ts >= b.inicio_ts', 'criacao_duracao');
  const bCriacaoEnq = compactar(blocoEntre(sql, 'criacao_enquadrados as (', 'criacao_json as (', 'criacao_enquadrados'));
  contem(bCriacaoEnq, 'from criacao_duracao', 'criacao_enquadrados');
  contem(bCriacaoEnq, 'where duracao_segundos > 14400', 'criacao_enquadrados');
  const bCriacaoJson = compactar(blocoEntre(sql, 'criacao_json as (', 'gerencia_base as (', 'criacao_json'));
  contem(bCriacaoJson, 'from criacao_enquadrados', 'criacao_json lê a base por criação');
  assert.ok(!/from dmp_enquadrados/i.test(bCriacaoJson), 'criacao_json não pode ler dmp_enquadrados (base por conclusão)');
}

function grupoRegrasNegocio() {
  // Limiares de 4h e 6h.
  contem(sql, '> 14400', 'migração');
  contem(sql, '> 21600', 'migração');
  assert.ok(contar(sql, 'duracao_segundos > 14400') >= 2, 'enquadramento > 14400 nos DMP');
  assert.ok(contar(sql, 'duracao_segundos > 21600') >= 3, 'soma QD003 > 21600 nos DMP');
  // Regra dinâmica 3h (programada) e 12h (não programada).
  contem(sql, "interval '3 hours'", 'migração');
  contem(sql, "interval '12 hours'", 'migração');
  assert.ok(contar(sql, "interval '3 hours'") >= 2 && contar(sql, "interval '12 hours'") >= 2,
    'regra 3h/12h deve valer para 01 e 07');

  // Exclusões ILIKE dos DMP (presentes nos painéis 04/09/10 e 06/08).
  const exclusoes = [
    'desabastecimento/instabilidade de energia',
    'furto de cabos',
    'qualidade do manancial',
    'capta%o seca',
    'lavagem de decantador',
    'lavagem de filtro',
    'recupera%o de n%vel'
  ];
  exclusoes.forEach(function (padrao) {
    const trecho = "ilike '%" + padrao + "%'";
    assert.ok(contar(compacto, trecho) >= 2,
      'exclusão ILIKE ' + trecho + ' deve existir na base DMP e na base por gerência');
  });
  assert.ok(contar(sql, 'coalesce(f.tipo_servico, \'\') ilike') === 21,
    'devem existir exatamente as 7 exclusões ILIKE em cada uma das 3 bases DMP (dmp, criação, gerência)');

  // Normalizações de flags e exclusões de tipo_ocorrencia/percentual.
  assert.ok(contar(compacto, "not in ('sim', 's', 'true', '1')") >= 6,
    'regras de não programado / não cancelado');
  assert.ok(/f\.tipo_ocorrencia_norm\s+not\s+in\s*\(\s*'dúvida\/informação'\s*,\s*'duvida\/informacao'\s*,\s*'duvida \/ informacao'\s*,\s*'dúvida \/ informação'\s*\)/i.test(compacto),
    'exclusão das 4 variações de Dúvida/Informação');
  assert.ok(contar(compacto, "f.tipo_ocorrencia_norm = 'parada'") >= 2, 'regra parada OU percentual > 0');
  assert.ok(contar(compacto, 'f.percentual_num > 0') >= 2, 'regra percentual > 0');
  contem(sql, "[^0-9.]", 'migração');
  contem(sql, "percentual_reducao", 'migração');

  // GMEL: 4 serviços, identificação e linha adicional " - GMEL".
  const servicosGmel = [
    'melhoria do sistema - eletromecânica',
    'manutenção preventiva - elétrica/automação',
    'manutenção corretiva - elétrica/automação',
    'manutenção corretiva - eletromecânica'
  ];
  servicosGmel.forEach(function (servico) {
    assert.ok(contar(sql, "'" + servico + "'") >= 2, 'serviço GMEL em eh_gmel e no filtro do painel 06: ' + servico);
  });
  assert.ok(/\)\s+as\s+eh_gmel/i.test(sql), 'flag eh_gmel');
  assert.ok(/f\.eh_gmel\s+or\s+f\.programada_norm\s+not\s+in\s*\(\s*'sim'\s*,\s*'s'\s*,\s*'true'\s*,\s*'1'\s*\)/i.test(compacto),
    'GMEL permite chamados programados no painel 06/08');
  contem(sql, "|| ' - GMEL'", 'migração');
  assert.ok(/where\s+eh_gmel/i.test(sql), 'linhas GMEL adicionais');

  // Mapa de gerências do SQL 06 (mesmas listas de REL_UNIDADES_GERENCIA).
  function unidadesDaGerencia(sigla, esperado) {
    const idxThen = sql.search(new RegExp("then\\s+'" + sigla + "'", 'i'));
    assert.ok(idxThen > 0, 'mapeamento de gerência ausente: ' + sigla);
    const antes = sql.slice(0, idxThen);
    const idxIn = antes.lastIndexOf(' in (');
    assert.ok(idxIn > 0, 'lista de unidades de ' + sigla);
    const bloco = antes.slice(idxIn, idxThen);
    const itens = (bloco.match(/'[^']*'/g) || []).map(function (s) { return s.slice(1, -1); });
    assert.strictEqual(itens.length, esperado, 'quantidade de unidades de ' + sigla);
    return itens;
  }
  const grsu = unidadesDaGerencia('GRSU', 38);
  const grco = unidadesDaGerencia('GRCO', 38);
  const grpm = unidadesDaGerencia('GRPM', 30);
  const grno = unidadesDaGerencia('GRNO', 45);
  ['ETA BOQUIM', 'ETA DIONÍSIO M.', 'UD MARIQUITA- P1', 'UD MARIQUITA - P2', 'UD ZUMBI'].forEach(function (u) {
    assert.ok(grsu.indexOf(u) !== -1, 'GRSU deveria conter ' + u);
  });
  ['ETA AREIA BRANCA', 'UD S. MACHADO - P18', 'UD GINÁSIO/LAGOA CARÃO', 'UD CIPÓ'].forEach(function (u) {
    assert.ok(grco.indexOf(u) !== -1, 'GRCO deveria conter ' + u);
  });
  ['ETA CABRITA', 'UD POÇO 02- 17DE MARÇO', 'UD JAPARATUBA (PRATA)', 'UD TUBARÃO'].forEach(function (u) {
    assert.ok(grpm.indexOf(u) !== -1, 'GRPM deveria conter ' + u);
  });
  ['ETA ALTO SERTÃO (EE1)', 'UD CÁGADOS', 'UD P. MANGUES', 'ETA ALTO STO ANTÔNIO'].forEach(function (u) {
    assert.ok(grno.indexOf(u) !== -1, 'GRNO deveria conter ' + u);
  });
  contem(sql, "else 'OUTRAS REGIONAIS'", 'migração');
  assert.ok(/upper\s*\(\s*pg_catalog\.btrim\s*\(\s*pg_catalog\.regexp_replace\s*\(\s*coalesce\s*\(\s*f\.unidade_operacional\s*,\s*''\s*\)\s*,\s*'\\s\+'\s*,\s*' '\s*,\s*'g'\s*\)\s*\)\s*\)/i.test(compacto),
    'normalização de unidade_operacional (espaços colapsados + upper/trim)');
  ['GRSU', 'GRCO', 'GRPM', 'GRNO'].forEach(function (sigla) {
    assert.ok(sql.indexOf("then '" + sigla + "'") !== -1, 'gerência ' + sigla);
  });
}

function grupoEmExecucao() {
  const blocoFlags = blocoEntre(sql, 'execucao_flags as (', 'execucao_filtrada as (', 'em_execucao');
  // Sufixos do conversation_id (SQL 07): ~C, ~I, ~P, ~N.
  const blocoSufixos = blocoEntre(sql, 'execucao_filtrada as (', 'execucao_base as (', 'em_execucao');
  assert.ok(/then\s+'~C'/i.test(blocoSufixos), "sufixo '~C'");
  assert.ok(/then\s+'~I'/i.test(blocoSufixos), "sufixo '~I'");
  assert.ok(/then\s+'~P'/i.test(blocoSufixos), "sufixo '~P'");
  assert.ok(/then\s+'~N'/i.test(blocoSufixos), "sufixo '~N'");
  contem(blocoSufixos, "'#' || x.id::text ||", 'em_execucao');
  assert.ok(/when\s+x\.abertura_pendente\s+or\s+x\.fechamento_pendente\s+then\s+'~C'/i.test(blocoSufixos),
    '~C para pendência de abertura/fechamento');
  assert.ok(/when\s+x\.origem_normalizada\s*<>\s*''\s+and\s+x\.equipe_normalizada\s*<>\s*''\s+and\s+x\.origem_normalizada\s*=\s*x\.equipe_normalizada\s+then\s+'~I'/i.test(compactar(blocoSufixos)),
    '~I quando origem normalizada = equipe normalizada');
  assert.ok(/when\s+pg_catalog\.lower\s*\(\s*coalesce\s*\(\s*x\.ca\s*->>\s*'ocorrencia_programada'\s*,\s*''\s*\)\s*\)\s+in\s*\(\s*'sim'\s*,\s*'true'\s*,\s*'s'\s*\)\s+then\s+'~P'/i.test(compactar(blocoSufixos)),
    '~P quando programada');
  assert.ok(/when\s+x\.team_id\s+is\s+null\s+then\s+'~N'/i.test(blocoSufixos), '~N quando sem equipe');

  // cisu_alerta: 1 abertura, 2 fechamento, 4 origem=equipe, 3 sem equipe, 0 ok.
  const idxAlerta = blocoSufixos.indexOf('as cisu_alerta');
  assert.ok(idxAlerta > 0, 'coluna cisu_alerta');
  const blocoAlerta = blocoSufixos.slice(0, idxAlerta);
  const idxCase = blocoAlerta.lastIndexOf('case');
  const caseAlerta = blocoAlerta.slice(idxCase);
  assert.ok(/when\s+x\.abertura_pendente\s+then\s+1\s+when\s+x\.fechamento_pendente\s+then\s+2\s+when\s+x\.origem_normalizada\s*<>\s*''\s+and\s+x\.equipe_normalizada\s*<>\s*''\s+and\s+x\.origem_normalizada\s*=\s*x\.equipe_normalizada\s+then\s+4\s+when\s+x\.team_id\s+is\s+null\s+then\s+3\s+else\s+0\s+end/i.test(compactar(caseAlerta)),
    'códigos de cisu_alerta conforme SQL 07');

  // programada_flag 0/1 (lista do SQL 07 sem '1').
  const idxFlag = blocoSufixos.indexOf('as programada_flag');
  assert.ok(idxFlag > 0, 'coluna programada_flag');
  const flagCase = blocoSufixos.slice(0, idxFlag).slice(blocoSufixos.slice(0, idxFlag).lastIndexOf('case'));
  assert.ok(/in\s*\(\s*'sim'\s*,\s*'true'\s*,\s*'s'\s*\)\s+then\s+1\s+else\s+0\s+end/i.test(compactar(flagCase)),
    'programada_flag 0/1 conforme SQL 07');
  assert.ok(/programada_flag\s+asc\s*,\s*inicio_ts\s+desc\s+nulls\s+last\s*,\s*id\s+desc/i.test(compacto),
    'ordenação do painel 07 (datas inválidas por último)');
  assert.strictEqual(
    (compacto.match(/order by (?:e\.)?programada_flag asc, (?:e\.)?inicio_ts desc nulls last, (?:e\.)?id desc/gi) || []).length,
    2,
    'ordenação do painel 07 no SELECT e no jsonb_agg');
  assert.ok(/where\s+x\.status_num\s*=\s*0\s+or\s+x\.fechamento_pendente/i.test(compacto),
    'filtro status aberto ou fechamento pendente');
  contem(compacto, 'pg_catalog.max(e.duracao_segundos) over ()', 'em_execucao');
  contem(compacto, "'maior_duracao_segundos', e.maior_duracao_segundos", 'em_execucao');
  contem(compacto, "'equipe', coalesce(e.team_name, '')", 'em_execucao');
  assert.ok(blocoFlags.indexOf("f.ca ->> 'data_ocorrencia' is not null") !== -1,
    'base do painel 07 exige data_ocorrencia');
  // Responsabilidade no 07 usa contato para Cliente/Operador e serviço para Terceiros/Manancial.
  const blocoExecJson = blocoEntre(sql, 'execucao_json as (', 'select pg_catalog.jsonb_build_object(', 'em_execucao');
  assert.ok(/when\s+e\.tipo_contato_contato\s*=\s*'Cliente'\s+then\s+'Iguá'\s+when\s+e\.tipo_contato_contato\s*=\s*'Operador'\s+then\s+'DESO'/i.test(compactar(blocoExecJson)),
    'responsabilidade do painel 07 usa contacts.custom_attributes');
  assert.ok(/when\s+f\.tipo_contato_contato\s*=\s*'Cliente'\s+then\s+'Iguá'\s+when\s+f\.tipo_contato_contato\s*=\s*'Operador'\s+then\s+'DESO'/i.test(compactar(sql)),
    'responsabilidade do painel 02 usa contacts.custom_attributes');
  contem(compacto, "'Cliente' then 'Iguá'", 'migração');
  contem(compacto, "'Operador' then 'DESO'", 'migração');
  contem(compacto, "else 'Não identificado'", 'migração');
}

function grupoContratoJson() {
  // Chaves de topo e de meta do contrato.
  const topo = ['meta', 'cisu_abertura', 'cisu_fechamento', 'responsabilidade', 'dmp', 'dmp_gerencia',
    'ocorrencias_abertas', 'em_execucao', 'soma_nao_programadas', 'soma_nao_programadas_criacao'];
  topo.forEach(function (chave) {
    assert.ok(sql.indexOf("'" + chave + "'") !== -1, 'chave de topo ausente: ' + chave);
  });
  const metaChaves = ['carga', 'atualizada_em', 'concluida_em', 'inicio', 'fim', 'gerado_em', 'fuso',
    'aproximado', 'listas_truncadas', 'total_conversas'];
  metaChaves.forEach(function (chave) {
    assert.ok(new RegExp("'" + chave + "'\\s*,").test(sql), 'chave de meta ausente: ' + chave);
  });
  assert.ok(/coalesce\s*\(\s*v_pub\.atualizada_em\s*,\s*v_pub\.concluida_em\s*\)/i.test(compacto),
    'meta.atualizada_em deve usar fallback para concluida_em');
  assert.ok(/pg_catalog\.jsonb_build_array\s*\(\s*'ocorrencias_abertas'\s*\)/i.test(compacto), 'meta.aproximado');
  contem(compacto, "'total_conversas', (select pg_catalog.count(*) from conv_raw)", 'meta');

  // Campos de cada objeto do contrato.
  const campos = {
    abertura: ['id', 'chamado', 'ocorrencia_programada', 'unidade_operacional', 'hora_ocorrencia', 'data_ocorrencia', 'atraso_segundos'],
    fechamento: ['id', 'chamado', 'unidade_operacional', 'cisu_abertura', 'hora_ocorrencia', 'data_ocorrencia', 'data_retorno', 'hora_retorno', 'atraso_segundos'],
    responsabilidade: ['responsavel', 'total'],
    dmp: ['qd002', 'qd003_segundos', 'dmp_segundos'],
    dmpGerencia: ['gerencia', 'qd002', 'qd003_segundos', 'dmp_segundos'],
    ocorrencias: ['tipo_ocorrencia', 'total'],
    emExecucao: ['id', 'conversation_id', 'tipo_ocorrencia', 'responsavel', 'tipo_servico', 'unidade_operacional',
      'hora_ocorrencia', 'data_ocorrencia', 'data_retorno', 'hora_retorno', 'duracao_segundos',
      'maior_duracao_segundos', 'programada_flag', 'cisu_alerta', 'equipe'],
    criacao: ['qd002', 'qd003_horas', 'dmp_horas']
  };
  function blocoJsonCte(inicio, fim, rotulo) {
    return blocoEntre(sql, inicio, fim, rotulo);
  }
  const bAbertura = blocoJsonCte('abertura_json as (', 'fechamento_base as (', 'abertura_json');
  const bFechamento = blocoJsonCte('fechamento_json as (', 'responsabilidade as (', 'fechamento_json');
  const bExecucao = blocoJsonCte('execucao_json as (', 'select pg_catalog.jsonb_build_object(', 'execucao_json');
  const bCriacao = blocoJsonCte('criacao_json as (', 'gerencia_base as (', 'criacao_json');
  campos.abertura.forEach(function (c) { assert.ok(bAbertura.indexOf("'" + c + "'") !== -1, 'cisu_abertura.' + c); });
  campos.fechamento.forEach(function (c) { assert.ok(bFechamento.indexOf("'" + c + "'") !== -1, 'cisu_fechamento.' + c); });
  campos.emExecucao.forEach(function (c) { assert.ok(bExecucao.indexOf("'" + c + "'") !== -1, 'em_execucao.' + c); });
  campos.criacao.forEach(function (c) { assert.ok(bCriacao.indexOf("'" + c + "'") !== -1, 'soma_nao_programadas_criacao.' + c); });

  // responsabilidade/dmp/dmp_gerencia/ocorrencias/soma_nao_programadas no JSON final.
  const bFinal = blocoEntre(sql, 'select pg_catalog.jsonb_build_object(', 'into v_out;', 'json final');
  campos.responsabilidade.forEach(function (c) { assert.ok(bFinal.indexOf("'" + c + "'") !== -1, 'responsabilidade.' + c); });
  campos.dmp.forEach(function (c) { assert.ok(bFinal.indexOf("'" + c + "'") !== -1, 'dmp.' + c); });
  campos.dmpGerencia.forEach(function (c) { assert.ok(bFinal.indexOf("'" + c + "'") !== -1, 'dmp_gerencia.' + c); });
  campos.ocorrencias.forEach(function (c) { assert.ok(bFinal.indexOf("'" + c + "'") !== -1, 'ocorrencias_abertas.' + c); });
  assert.ok(/'soma_nao_programadas'\s*,\s*\(select j\.obj from dmp_json j\)/i.test(bFinal),
    'soma_nao_programadas usa o agregado dos não programados');
  assert.ok(/'soma_nao_programadas_criacao'\s*,\s*\(select j\.obj from criacao_json j\)/i.test(bFinal),
    'soma_nao_programadas_criacao usa o agregado em horas');

  // Formatação de datas e listas.
  assert.ok(contar(sql, "'DD/MM/YYYY'") >= 5, 'datas das listas em DD/MM/YYYY');
  assert.ok(/to_char\s*\(\s*f\.dt_ocorrencia\s*,\s*'DD\/MM\/YYYY'\s*\)/i.test(sql), 'data_ocorrencia DD/MM/YYYY');
  assert.ok(/to_char\s*\(\s*f\.dt_retorno\s*,\s*'DD\/MM\/YYYY'\s*\)/i.test(sql), 'data_retorno DD/MM/YYYY');
  contem(compacto, "'#' || f.id::text as chamado", 'chamado com #');
  assert.strictEqual(contar(compacto, "'#' || f.id::text as chamado"), 2, 'chamado com # em cisu_abertura e cisu_fechamento');

  // Ordenações.
  assert.ok(/abertura_base\s+order\s+by\s+id\s+desc\s+limit\s+1000/i.test(compacto), 'ordem id desc em cisu_abertura');
  assert.ok(/fechamento_base\s+order\s+by\s+id\s+desc\s+limit\s+1000/i.test(compacto), 'ordem id desc em cisu_fechamento');
  assert.ok(/order\s+by\s+o\.total\s+desc\s*,\s*o\.tipo_ocorrencia\s+asc/i.test(compacto),
    'ocorrencias_abertas: total desc, tipo asc');
  assert.ok(/order\s+by\s+g\.dmp_segundos\s+desc\s*,\s*g\.gerencia\s+asc/i.test(compacto),
    'dmp_gerencia: dmp_segundos desc');
  assert.ok(/order\s+by\s+case\s+r\.responsavel\s+when\s+'DESO'\s+then\s+1\s+when\s+'Iguá'\s+then\s+2\s+when\s+'Terceiros'\s+then\s+3\s+when\s+'Manancial'\s+then\s+4\s+else\s+5\s+end/i.test(compacto),
    'ordem fixa de responsabilidade');

  // Ocorrências abertas: fallback do tipo e coalesce.
  assert.ok(/coalesce\s*\(\s*nullif\s*\(\s*pg_catalog\.btrim\s*\(\s*f\.tipo_ocorrencia\s*\)\s*,\s*''\s*\)\s*,\s*'Não informado'\s*\)/i.test(sql),
    "ocorrencias_abertas usa coalesce(nullif(trim(tipo),''), 'Não informado')");

  // Durações em segundos inteiros (bigint) para não vazar casas decimais no JSON.
  assert.strictEqual(contar(compacto, '))::bigint as duracao_segundos'), 3,
    'durações dos DMP em segundos inteiros (bigint) nas três bases (dmp, criação, gerência)');
  assert.ok(!/\)\)::numeric as duracao_segundos/.test(compacto),
    'duração não deve ficar numeric com casas decimais');

  // Arredondamentos e divisão por zero.
  assert.ok(/when\s+qd002\s*>\s*0\s+then\s+pg_catalog\.round\s*\(\s*qd003_segundos\s*\/\s*qd002\s*\)::bigint\s+else\s+0::bigint/i.test(compacto),
    'dmp: divisão por zero -> 0 e segundos inteiros');
  assert.ok(/pg_catalog\.round\s*\(\s*coalesce\s*\(\s*pg_catalog\.sum\s*\([\s\S]*?\),\s*0\)\s*::numeric\s*,\s*2\s*\)/i.test(sql),
    'qd003_horas arredondado em 2 casas');
  assert.ok(/\),\s*4\s*\)\s*else\s+0::numeric/i.test(compacto) || /,\s*4\s*\)/i.test(sql),
    'dmp_horas arredondado em 4 casas');

  // Limite de 1000 linhas nas três listas e truncamento declarado em meta.
  assert.strictEqual((sql.match(/limit\s+1000/gi) || []).length, 3, 'limite de 1000 linhas nas 3 listas');
  assert.strictEqual(contar(sql, '> 1000'), 3, 'marcação de truncamento para as 3 listas');
  assert.ok(/array\s*\[[\s\S]*?'cisu_abertura'[\s\S]*?'cisu_fechamento'[\s\S]*?'em_execucao'[\s\S]*?\]::text\[\]/i.test(sql),
    'meta.listas_truncadas deve listar cisu_abertura, cisu_fechamento e em_execucao');
  assert.ok(/pg_catalog\.array_remove\s*\(/i.test(sql), 'remoção dos nulos de listas_truncadas');
  assert.ok(/pg_catalog\.to_jsonb\s*\(/i.test(sql), 'conversão de listas_truncadas para JSON');
  assert.ok(/'listas_truncadas'/i.test(sql), 'meta.listas_truncadas');

  // Total de conversas é da carga publicada e o resultado volta em v_out.
  assert.ok(/\)\s+into\s+v_out\s*;/i.test(sql), 'select final em v_out');
  assert.ok(/return\s+v_out\s*;/i.test(sql), 'retorno de v_out');
}

const grupos = [
  ['transacaoEAssinatura', grupoTransacaoEAssinatura],
  ['snapshotEStatus', grupoSnapshotEStatus],
  ['regrasNegocio', grupoRegrasNegocio],
  ['emExecucao', grupoEmExecucao],
  ['contratoJson', grupoContratoJson]
];

for (const [nome, fn] of grupos) {
  fn();
}
console.log('PAINEIS SQL: ' + grupos.length + ' grupos ALL PASSED');
