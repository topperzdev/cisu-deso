-- Painéis do SGO sobre o snapshot do Supabase (substitui os 10 SQLs do Grafana).
-- Recria em uma única RPC (public.cisu_paineis) os cálculos das abas:
--   01 cisu_abertura, 02 responsabilidade, 03 cisu_fechamento, 04/08 dmp,
--   05 ocorrencias_abertas, 06/08 dmp_gerencia, 07 em_execucao,
--   09 soma_nao_programadas e 10 soma_nao_programadas_criacao.
-- Fonte: public.cisu_chatwoot_objetos (conversa/contato/equipe) da carga
-- publicada em public.cisu_padrao_publicacao (id = 1).
-- Script idempotente: pode ser reaplicado com segurança no SQL Editor.
begin;

create or replace function public.cisu_paineis(p_inicio date, p_fim date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_pub public.cisu_padrao_publicacao%rowtype;
  v_out jsonb;
begin
  if p_inicio is null or p_fim is null then
    raise exception 'Período inválido: informe a data inicial e a data final (p_inicio e p_fim).';
  end if;
  if p_inicio > p_fim then
    raise exception 'Período inválido: a data inicial (%) deve ser menor ou igual à data final (%).', p_inicio, p_fim;
  end if;

  select p.* into v_pub
  from public.cisu_padrao_publicacao p
  where p.id = 1;
  if not found then
    raise exception 'Publicação do snapshot não encontrada: aguarde a primeira sincronização do worker antes de consultar os painéis.';
  end if;

  with
  -- Conversas da carga publicada. O id do snapshot é text; só entram ids
  -- numéricos (os mesmos que o worker grava) para manter o bigint original.
  conv_raw as (
    select
      o.id::bigint as id,
      o.dados,
      case
        when pg_catalog.jsonb_typeof(o.dados -> 'custom_attributes') = 'object'
          then o.dados -> 'custom_attributes'
        else '{}'::jsonb
      end as ca
    from public.cisu_chatwoot_objetos o
    where o.carga = v_pub.carga
      and o.tipo = 'conversa'
      and o.id ~ '^[0-9]{1,18}$'
  ),
  -- Extração dos atributos e higienização das datas (remove 'T...' e exige
  -- formato YYYY-MM-DD; a validade real da data é conferida no CTE seguinte).
  conv_limpo as (
    select
      r.id,
      r.dados,
      r.ca,
      -- Postgres do Chatwoot: status 0 = open / 1 = resolved (demais ficam de fora).
      case pg_catalog.lower(coalesce(r.dados ->> 'status', ''))
        when 'open' then 0
        when 'resolved' then 1
        else -1
      end as status_num,
      r.ca ->> 'ocorrencia_programada' as ocorrencia_programada,
      r.ca ->> 'unidade_operacional' as unidade_operacional,
      r.ca ->> 'hora_ocorrencia' as hora_ocorrencia,
      r.ca ->> 'hora_retorno' as hora_retorno,
      r.ca ->> 'hora_conclusao' as hora_conclusao,
      r.ca ->> 'data_retorno' as data_retorno_txt,
      r.ca ->> 'cisu_abertura' as cisu_abertura,
      r.ca ->> 'cisu_fechamento' as cisu_fechamento,
      r.ca ->> 'tipo_ocorrencia' as tipo_ocorrencia,
      r.ca ->> 'tipo_servico' as tipo_servico,
      r.ca ->> 'tipo_contato' as tipo_contato,
      r.ca ->> 'cancelado' as cancelado,
      r.ca ->> 'percentual_reducao' as percentual_reducao,
      -- updated_at: a API atual do Chatwoot envia epoch em segundos (número,
      -- possivelmente decimal); versões antigas enviavam ISO 8601. Guardamos o
      -- texto bruto e o decomposto ISO por regexp_match para o parse no CTE
      -- conv_updated; last_activity_at é o fallback quando updated_at falta ou
      -- não é interpretável.
      -- Decomposição ISO: [1] = data YYYY-MM-DD, [2] = hora HH:MM:SS, [3] = fuso (ou NULL).
      pg_catalog.btrim(r.dados ->> 'updated_at') as updated_at_txt,
      pg_catalog.btrim(r.dados ->> 'last_activity_at') as last_activity_at_txt,
      pg_catalog.regexp_match(
        r.dados ->> 'updated_at',
        '^([12][0-9]{3}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01]))[T ]((?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9])(?:\.[0-9]+)?([Zz]|[+-](?:0[0-9]|1[0-5]):?[0-5][0-9])?$'
      ) as updated_at_match,
      pg_catalog.regexp_match(
        r.dados ->> 'last_activity_at',
        '^([12][0-9]{3}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01]))[T ]((?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9])(?:\.[0-9]+)?([Zz]|[+-](?:0[0-9]|1[0-5]):?[0-5][0-9])?$'
      ) as last_activity_at_match,
      -- created_at: usado pelo painel 10 (SQL original filtra created_at via
      -- $__timeFilter). A API atual envia epoch em segundos; versões antigas
      -- enviam ISO 8601. Mesmo parse de updated_at no CTE conv_updated.
      pg_catalog.btrim(r.dados ->> 'created_at') as created_at_txt,
      pg_catalog.regexp_match(
        r.dados ->> 'created_at',
        '^([12][0-9]{3}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01]))[T ]((?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9])(?:\.[0-9]+)?([Zz]|[+-](?:0[0-9]|1[0-5]):?[0-5][0-9])?$'
      ) as created_at_match,
      -- Equipe do chamado: a API do Chatwoot não expõe team_id no topo; a
      -- equipe vem em meta.team ({id,name,...}). Usa team_id de topo se for um
      -- inteiro positivo e cai para meta.team.id (mesma validação do worker,
      -- inteiroPositivo). O id fica canônico (bigint::text) para casar com o
      -- snapshot de equipes.
      coalesce(
        case
          when pg_catalog.btrim(r.dados ->> 'team_id') ~ '^[0-9]{1,18}$'
            then nullif(pg_catalog.btrim(r.dados ->> 'team_id')::bigint, 0)::text
        end,
        case
          when pg_catalog.btrim(r.dados #>> '{meta,team,id}') ~ '^[0-9]{1,18}$'
            then nullif(pg_catalog.btrim(r.dados #>> '{meta,team,id}')::bigint, 0)::text
        end
      ) as team_id,
      -- Contato do chamado: mesma precedência do worker (contatoIdDe):
      -- contact_id > meta.sender.id > meta.contact.id. No detalhe da API
      -- Chatwoot o contato aparece em meta.sender.id. Cada candidato só vale
      -- se for inteiro positivo (até 18 dígitos); inválido/zero cai para o
      -- próximo, como no worker.
      coalesce(
        case
          when pg_catalog.btrim(r.dados ->> 'contact_id') ~ '^[0-9]{1,18}$'
            then nullif(pg_catalog.btrim(r.dados ->> 'contact_id')::bigint, 0)::text
        end,
        case
          when pg_catalog.btrim(r.dados #>> '{meta,sender,id}') ~ '^[0-9]{1,18}$'
            then nullif(pg_catalog.btrim(r.dados #>> '{meta,sender,id}')::bigint, 0)::text
        end,
        case
          when pg_catalog.btrim(r.dados #>> '{meta,contact,id}') ~ '^[0-9]{1,18}$'
            then nullif(pg_catalog.btrim(r.dados #>> '{meta,contact,id}')::bigint, 0)::text
        end
      ) as contato_id,
      pg_catalog.regexp_replace(r.ca ->> 'data_ocorrencia', 'T.*$', '') as data_ocorrencia_limpa,
      pg_catalog.regexp_replace(r.ca ->> 'data_conclusao', 'T.*$', '') as data_conclusao_limpa,
      pg_catalog.regexp_replace(r.ca ->> 'data_retorno', 'T.*$', '') as data_retorno_limpa
    from conv_raw r
  ),
  -- Datas válidas (YYYY-MM-DD real, sem rollover de 30/02 etc.) e horas
  -- válidas (00:00:00 a 23:59:59). Datas inválidas viram NULL; horas ausentes
  -- ou inválidas viram 00:00:00, igual ao ELSE '00:00:00' dos SQLs originais.
  conv_datas as (
    select
      l.*,
      case
        when l.data_ocorrencia_limpa ~ '^\d{4}-\d{2}-\d{2}$' then
          case
            when l.data_ocorrencia_limpa ~ '^[12][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' then
              case
                when pg_catalog.to_char(pg_catalog.to_date(l.data_ocorrencia_limpa, 'YYYY-MM-DD'), 'YYYY-MM-DD') = l.data_ocorrencia_limpa
                  then pg_catalog.to_date(l.data_ocorrencia_limpa, 'YYYY-MM-DD')
              end
          end
      end as dt_ocorrencia,
      case
        when l.data_conclusao_limpa ~ '^\d{4}-\d{2}-\d{2}$' then
          case
            when l.data_conclusao_limpa ~ '^[12][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' then
              case
                when pg_catalog.to_char(pg_catalog.to_date(l.data_conclusao_limpa, 'YYYY-MM-DD'), 'YYYY-MM-DD') = l.data_conclusao_limpa
                  then pg_catalog.to_date(l.data_conclusao_limpa, 'YYYY-MM-DD')
              end
          end
      end as dt_conclusao,
      case
        when l.data_retorno_limpa ~ '^\d{4}-\d{2}-\d{2}$' then
          case
            when l.data_retorno_limpa ~ '^[12][0-9]{3}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' then
              case
                when pg_catalog.to_char(pg_catalog.to_date(l.data_retorno_limpa, 'YYYY-MM-DD'), 'YYYY-MM-DD') = l.data_retorno_limpa
                  then pg_catalog.to_date(l.data_retorno_limpa, 'YYYY-MM-DD')
              end
          end
      end as dt_retorno,
      case
        when l.hora_ocorrencia ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$' then
          (pg_catalog.lpad(pg_catalog.split_part(l.hora_ocorrencia, ':', 1), 2, '0') || ':' ||
           pg_catalog.split_part(l.hora_ocorrencia, ':', 2) || ':' ||
           coalesce(nullif(pg_catalog.split_part(l.hora_ocorrencia, ':', 3), ''), '00'))::time
        else '00:00:00'::time
      end as hora_ocorrencia_t,
      case
        when l.hora_conclusao ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?$' then
          (pg_catalog.lpad(pg_catalog.split_part(l.hora_conclusao, ':', 1), 2, '0') || ':' ||
           pg_catalog.split_part(l.hora_conclusao, ':', 2) || ':' ||
           coalesce(nullif(pg_catalog.split_part(l.hora_conclusao, ':', 3), ''), '00'))::time
        else '00:00:00'::time
      end as hora_conclusao_t
    from conv_limpo l
  ),
  -- Instante absoluto do updated_at: a API atual do Chatwoot manda epoch em
  -- segundos (número, possivelmente decimal); versões antigas mandavam ISO
  -- 8601. Sem fuso no ISO, interpreta em America/Maceio. Se updated_at faltar
  -- ou não for interpretável, cai para last_activity_at (epoch ou ISO). Ambos
  -- inválidos deixam o instante NULL (o atraso cai para 0). O limite numérico
  -- evita erro de to_timestamp em valores fora do alcance de timestamptz.
  conv_updated as (
    select
      d.*,
      case
        when d.updated_at_txt ~ '^[0-9]+(\.[0-9]+)?$' then
          case
            when d.updated_at_txt::numeric between 1 and 99999999999
              then pg_catalog.to_timestamp(d.updated_at_txt::double precision)
          end
        when d.updated_at_match is not null
         and pg_catalog.to_char(
               pg_catalog.to_date(d.updated_at_match[1], 'YYYY-MM-DD'),
               'YYYY-MM-DD'
             ) = d.updated_at_match[1]
        then
          case
            when d.updated_at_match[3] is not null then
              (
                d.updated_at_match[1] || ' ' || d.updated_at_match[2] || ' ' ||
                case
                  when d.updated_at_match[3] in ('Z', 'z') then '+00:00'
                  else pg_catalog.regexp_replace(
                    d.updated_at_match[3], '^([+-][0-9]{2}):?([0-9]{2})$', '\1:\2'
                  )
                end
              )::timestamptz
            else
              ((d.updated_at_match[1] || ' ' || d.updated_at_match[2])::timestamp
               at time zone 'America/Maceio')
          end
      end as updated_at_parse_ts,
      case
        when d.created_at_txt ~ '^[0-9]+(\.[0-9]+)?$' then
          case
            when d.created_at_txt::numeric between 1 and 99999999999
              then pg_catalog.to_timestamp(d.created_at_txt::double precision)
          end
        when d.created_at_match is not null
         and pg_catalog.to_char(
               pg_catalog.to_date(d.created_at_match[1], 'YYYY-MM-DD'),
               'YYYY-MM-DD'
             ) = d.created_at_match[1]
        then
          case
            when d.created_at_match[3] is not null then
              (
                d.created_at_match[1] || ' ' || d.created_at_match[2] || ' ' ||
                case
                  when d.created_at_match[3] in ('Z', 'z') then '+00:00'
                  else pg_catalog.regexp_replace(
                    d.created_at_match[3], '^([+-][0-9]{2}):?([0-9]{2})$', '\1:\2'
                  )
                end
              )::timestamptz
            else
              ((d.created_at_match[1] || ' ' || d.created_at_match[2])::timestamp
               at time zone 'America/Maceio')
          end
      end as created_at_parse_ts,
      case
        when d.last_activity_at_txt ~ '^[0-9]+(\.[0-9]+)?$' then
          case
            when d.last_activity_at_txt::numeric between 1 and 99999999999
              then pg_catalog.to_timestamp(d.last_activity_at_txt::double precision)
          end
        when d.last_activity_at_match is not null
         and pg_catalog.to_char(
               pg_catalog.to_date(d.last_activity_at_match[1], 'YYYY-MM-DD'),
               'YYYY-MM-DD'
             ) = d.last_activity_at_match[1]
        then
          case
            when d.last_activity_at_match[3] is not null then
              (
                d.last_activity_at_match[1] || ' ' || d.last_activity_at_match[2] || ' ' ||
                case
                  when d.last_activity_at_match[3] in ('Z', 'z') then '+00:00'
                  else pg_catalog.regexp_replace(
                    d.last_activity_at_match[3], '^([+-][0-9]{2}):?([0-9]{2})$', '\1:\2'
                  )
                end
              )::timestamptz
            else
              ((d.last_activity_at_match[1] || ' ' || d.last_activity_at_match[2])::timestamp
               at time zone 'America/Maceio')
          end
      end as last_activity_parse_ts
    from conv_datas d
  ),
  -- Valores normalizados e timestamps locais (America/Maceio) de ocorrência e conclusão.
  conv as (
    select
      d.id,
      d.dados,
      d.ca,
      d.status_num,
      d.ocorrencia_programada,
      d.unidade_operacional,
      d.hora_ocorrencia,
      d.hora_retorno,
      d.hora_conclusao,
      d.data_retorno_txt,
      d.data_ocorrencia_limpa,
      d.data_conclusao_limpa,
      d.cisu_abertura,
      d.cisu_fechamento,
      d.tipo_ocorrencia,
      d.tipo_servico,
      d.tipo_contato,
      d.cancelado,
      d.percentual_reducao,
      d.team_id,
      d.contato_id,
      d.dt_ocorrencia,
      d.dt_conclusao,
      d.dt_retorno,
      d.created_at_parse_ts as created_at_ts,
      (d.created_at_parse_ts at time zone 'America/Maceio')::date as dt_criacao,
      (d.dt_ocorrencia + d.hora_ocorrencia_t) as inicio_ts,
      (d.dt_conclusao + d.hora_conclusao_t) as fim_ts,
      pg_catalog.lower(pg_catalog.btrim(coalesce(d.ocorrencia_programada, ''))) as programada_norm,
      pg_catalog.lower(pg_catalog.btrim(coalesce(d.cancelado, ''))) as cancelado_norm,
      pg_catalog.lower(pg_catalog.btrim(coalesce(d.tipo_ocorrencia, ''))) as tipo_ocorrencia_norm,
      pg_catalog.lower(pg_catalog.btrim(coalesce(d.tipo_servico, ''))) as tipo_servico_norm,
      pg_catalog.lower(pg_catalog.btrim(coalesce(d.tipo_contato, ''))) as tipo_contato_norm,
      pg_catalog.regexp_replace(d.percentual_reducao, '[^0-9.]', '', 'g') as percentual_limpo,
      -- updated_at da API (epoch em segundos ou ISO 8601) já validado em
      -- conv_updated, com fallback para last_activity_at; ambos inválidos
      -- deixam updated_at_ts NULL (o atraso cai para 0).
      coalesce(d.updated_at_parse_ts, d.last_activity_parse_ts) as updated_at_ts
    from conv_updated d
  ),
  -- Contato (tipo 'contato') e equipe (tipo 'equipe') são LEFT JOIN pelo id
  -- textual do snapshot. Contatos/equipes ausentes não eliminam a conversa.
  conv_full as (
    select
      c.*,
      ct.id as contato_match_id,
      ct.dados -> 'custom_attributes' as ct_ca,
      ct.dados -> 'additional_attributes' ->> 'company_name' as empresa_origem,
      -- Nome da equipe: snapshot de equipes (quando sincronizado) ou, sem ele,
      -- o próprio meta.team do detalhe da conversa.
      coalesce(tm.dados ->> 'name', c.dados #>> '{meta,team,name}') as team_name
    from conv c
    left join public.cisu_chatwoot_objetos ct
      on ct.carga = v_pub.carga
     and ct.tipo = 'contato'
     and ct.id = c.contato_id
    left join public.cisu_chatwoot_objetos tm
      on tm.carga = v_pub.carga
     and tm.tipo = 'equipe'
     and tm.id = c.team_id
  ),
  -- Regras derivadas: tipo_contato dos painéis 02/07 vem de
  -- contacts.custom_attributes (ct_ca), enquanto 04/06/08/09/10 usam
  -- conversations.custom_attributes (tipo_contato_norm), como nos SQLs originais.
  conv_final as (
    select
      f.*,
      f.ct_ca ->> 'tipo_contato' as tipo_contato_contato,
      case
        when f.percentual_limpo ~ '^([0-9]+(\.[0-9]+)?|\.[0-9]+)$'
          then f.percentual_limpo::numeric
        else 0::numeric
      end as percentual_num,
      (f.tipo_contato_norm in ('operador', 'deso')
       and f.tipo_servico_norm in (
         'melhoria do sistema - eletromecânica',
         'manutenção preventiva - elétrica/automação',
         'manutenção corretiva - elétrica/automação',
         'manutenção corretiva - eletromecânica'
       )) as eh_gmel,
      pg_catalog.lower(pg_catalog.btrim(
        pg_catalog.regexp_replace(
          pg_catalog.lower(pg_catalog.translate(
            coalesce(f.empresa_origem, ''), 'áàãâéêíóôõúüç', 'aaaaeeiooouuc'
          )),
          '[^a-z0-9]+', '_', 'g'
        ),
        '_'
      )) as origem_normalizada,
      pg_catalog.lower(pg_catalog.btrim(
        pg_catalog.regexp_replace(
          pg_catalog.lower(pg_catalog.translate(
            coalesce(f.team_name, ''), 'áàãâéêíóôõúüç', 'aaaaeeiooouuc'
          )),
          '[^a-z0-9]+', '_', 'g'
        ),
        '_'
      )) as equipe_normalizada
    from conv_full f
  ),

  -- ===== 01: CISU de Abertura pendente (estado atual, sem filtro de período) =====
  -- Abertos, com data_ocorrencia, sem cisu_abertura, exceto Dúvida/Informação;
  -- programada >= 3h e não programada >= 12h desde o início da ocorrência.
  abertura_base as (
    select
      f.id,
      '#' || f.id::text as chamado,
      f.ocorrencia_programada,
      f.unidade_operacional,
      f.hora_ocorrencia,
      pg_catalog.to_char(f.dt_ocorrencia, 'DD/MM/YYYY') as data_ocorrencia,
      greatest(
        coalesce(extract(epoch from (pg_catalog.now() - (f.inicio_ts at time zone 'America/Maceio')))::bigint, 0),
        0
      ) as atraso_segundos
    from conv_final f
    where f.status_num = 0
      and f.ca ->> 'data_ocorrencia' is not null
      and (f.cisu_abertura is null or pg_catalog.btrim(f.cisu_abertura) = '')
      and (f.tipo_ocorrencia is null or pg_catalog.lower(pg_catalog.btrim(f.tipo_ocorrencia)) <> 'dúvida/informação')
      and (
        (f.programada_norm in ('sim', 's', 'true', '1')
         and (pg_catalog.now() - (f.inicio_ts at time zone 'America/Maceio')) >= interval '3 hours')
        or
        (f.programada_norm not in ('sim', 's', 'true', '1')
         and (pg_catalog.now() - (f.inicio_ts at time zone 'America/Maceio')) >= interval '12 hours')
      )
  ),
  abertura_sel as (
    select * from abertura_base order by id desc limit 1000
  ),
  abertura_json as (
    select
      coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', a.id,
        'chamado', a.chamado,
        'ocorrencia_programada', a.ocorrencia_programada,
        'unidade_operacional', a.unidade_operacional,
        'hora_ocorrencia', a.hora_ocorrencia,
        'data_ocorrencia', a.data_ocorrencia,
        'atraso_segundos', a.atraso_segundos
      ) order by a.id desc), '[]'::jsonb) as lista,
      (select pg_catalog.count(*) from abertura_base) as total
    from abertura_sel a
  ),

  -- ===== 03: CISU de Fechamento pendente (estado atual, sem filtro de período) =====
  -- Resolvidos com cisu_abertura preenchida e cisu_fechamento vazio;
  -- atraso desde o updated_at da conversa (instante absoluto da API).
  fechamento_base as (
    select
      f.id,
      '#' || f.id::text as chamado,
      f.unidade_operacional,
      f.cisu_abertura,
      f.hora_ocorrencia,
      pg_catalog.to_char(f.dt_ocorrencia, 'DD/MM/YYYY') as data_ocorrencia,
      pg_catalog.to_char(f.dt_retorno, 'DD/MM/YYYY') as data_retorno,
      f.hora_retorno,
      greatest(
        coalesce(extract(epoch from (pg_catalog.now() - coalesce(f.updated_at_ts, pg_catalog.now())))::bigint, 0),
        0
      ) as atraso_segundos
    from conv_final f
    where f.status_num = 1
      and f.cisu_abertura is not null
      and pg_catalog.btrim(f.cisu_abertura) <> ''
      and (f.cisu_fechamento is null or pg_catalog.btrim(f.cisu_fechamento) = '')
  ),
  fechamento_sel as (
    select * from fechamento_base order by id desc limit 1000
  ),
  fechamento_json as (
    select
      coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', a.id,
        'chamado', a.chamado,
        'unidade_operacional', a.unidade_operacional,
        'cisu_abertura', a.cisu_abertura,
        'hora_ocorrencia', a.hora_ocorrencia,
        'data_ocorrencia', a.data_ocorrencia,
        'data_retorno', a.data_retorno,
        'hora_retorno', a.hora_retorno,
        'atraso_segundos', a.atraso_segundos
      ) order by a.id desc), '[]'::jsonb) as lista,
      (select pg_catalog.count(*) from fechamento_base) as total
    from fechamento_sel a
  ),

  -- ===== 02: Responsabilidade (estado atual; INNER JOIN com contato) =====
  -- tipo_contato vem de contacts.custom_attributes (ct_ca), como no SQL 02.
  responsabilidade as (
    select
      case
        when f.tipo_servico_norm in (
          'desabastecimento/instabilidade de energia elétrica (concessionária)',
          'furto de cabos e equipamentos'
        ) then 'Terceiros'
        when f.tipo_servico_norm in (
          'captação seca ou com baixo nível (manancial)',
          'qualidade do manancial'
        ) then 'Manancial'
        when f.tipo_contato_contato = 'Cliente' then 'Iguá'
        when f.tipo_contato_contato = 'Operador' then 'DESO'
        else 'Não identificado'
      end as responsavel,
      pg_catalog.count(*) as total
    from conv_final f
    where f.status_num = 0
      and f.ca ->> 'data_ocorrencia' is not null
      and f.contato_match_id is not null
      and (
        f.tipo_contato_contato in ('Operador', 'Cliente')
        or f.tipo_servico_norm in (
          'desabastecimento/instabilidade de energia elétrica (concessionária)',
          'furto de cabos e equipamentos',
          'captação seca ou com baixo nível (manancial)',
          'qualidade do manancial'
        )
      )
    group by 1
  ),

  -- ===== 05: Ocorrências abertas (aproximado: cco_ocorrencias não existe) =====
  -- Agrupa as conversas abertas do snapshot por tipo_ocorrencia.
  ocorrencias_abertas as (
    select
      coalesce(nullif(pg_catalog.btrim(f.tipo_ocorrencia), ''), 'Não informado') as tipo_ocorrencia,
      pg_catalog.count(*) as total
    from conv_final f
    where f.status_num = 0
    group by 1
  ),

  -- ===== 04/06/08/09: base DMP não programada (filtro pelo período em data_conclusao) =====
  -- Os painéis 04/09 (e o ranking por gerência 06/08) filtram por data_conclusao
  -- higienizada; o painel 10 usa created_at, como no SQL original do Grafana.
  dmp_base as (
    select
      f.id,
      f.inicio_ts,
      f.fim_ts
    from conv_final f
    where f.status_num = 1
      and f.dt_conclusao between p_inicio and p_fim
      and f.programada_norm not in ('sim', 's', 'true', '1')
      and f.cancelado_norm not in ('sim', 's', 'true', '1')
      and f.tipo_contato_norm in ('operador', 'deso')
      and f.tipo_ocorrencia_norm not in (
        'dúvida/informação', 'duvida/informacao', 'duvida / informacao', 'dúvida / informação'
      )
      and (
        f.tipo_ocorrencia_norm = 'parada'
        or f.percentual_num > 0
      )
      and not (
        coalesce(f.tipo_servico, '') ilike '%desabastecimento/instabilidade de energia%'
        or coalesce(f.tipo_servico, '') ilike '%furto de cabos%'
        or coalesce(f.tipo_servico, '') ilike '%qualidade do manancial%'
        or coalesce(f.tipo_servico, '') ilike '%capta%o seca%'
        or coalesce(f.tipo_servico, '') ilike '%lavagem de decantador%'
        or coalesce(f.tipo_servico, '') ilike '%lavagem de filtro%'
        or coalesce(f.tipo_servico, '') ilike '%recupera%o de n%vel%'
      )
  ),
  dmp_duracao as (
    select
      extract(epoch from (
        (b.fim_ts at time zone 'America/Maceio') - (b.inicio_ts at time zone 'America/Maceio')
      ))::bigint as duracao_segundos
    from dmp_base b
    where b.inicio_ts is not null
      and b.fim_ts is not null
      and b.fim_ts >= b.inicio_ts
  ),
  dmp_enquadrados as (
    select duracao_segundos
    from dmp_duracao
    where duracao_segundos > 14400
  ),
  dmp_agregado as (
    select
      pg_catalog.count(*) as qd002,
      coalesce(pg_catalog.sum(
        case when duracao_segundos > 21600 then duracao_segundos else 0 end
      ), 0) as qd003_segundos
    from dmp_enquadrados
  ),
  dmp_json as (
    select pg_catalog.jsonb_build_object(
      'qd002', qd002,
      'qd003_segundos', qd003_segundos,
      'dmp_segundos', case
        when qd002 > 0 then pg_catalog.round(qd003_segundos / qd002)::bigint
        else 0::bigint
      end
    ) as obj
    from dmp_agregado
  ),
  -- ===== 10: quantidade/soma de não programadas >4h, base por data de criação =====
  -- Reproduz o SQL 10 original do Grafana, que filtra $__timeFilter(c.created_at)
  -- (aqui created_at convertido para America/Maceio), com as mesmas regras
  -- de negócio da base DMP (04/09).
  criacao_base as (
    select
      f.id,
      f.inicio_ts,
      f.fim_ts
    from conv_final f
    where f.status_num = 1
      and f.dt_criacao between p_inicio and p_fim
      and f.programada_norm not in ('sim', 's', 'true', '1')
      and f.cancelado_norm not in ('sim', 's', 'true', '1')
      and f.tipo_contato_norm in ('operador', 'deso')
      and f.tipo_ocorrencia_norm not in (
        'dúvida/informação', 'duvida/informacao', 'duvida / informacao', 'dúvida / informação'
      )
      and (
        f.tipo_ocorrencia_norm = 'parada'
        or f.percentual_num > 0
      )
      and not (
        coalesce(f.tipo_servico, '') ilike '%desabastecimento/instabilidade de energia%'
        or coalesce(f.tipo_servico, '') ilike '%furto de cabos%'
        or coalesce(f.tipo_servico, '') ilike '%qualidade do manancial%'
        or coalesce(f.tipo_servico, '') ilike '%capta%o seca%'
        or coalesce(f.tipo_servico, '') ilike '%lavagem de decantador%'
        or coalesce(f.tipo_servico, '') ilike '%lavagem de filtro%'
        or coalesce(f.tipo_servico, '') ilike '%recupera%o de n%vel%'
      )
  ),
  criacao_duracao as (
    select
      extract(epoch from (
        (b.fim_ts at time zone 'America/Maceio') - (b.inicio_ts at time zone 'America/Maceio')
      ))::bigint as duracao_segundos
    from criacao_base b
    where b.inicio_ts is not null
      and b.fim_ts is not null
      and b.fim_ts >= b.inicio_ts
  ),
  criacao_enquadrados as (
    select duracao_segundos
    from criacao_duracao
    where duracao_segundos > 14400
  ),
  criacao_json as (
    select pg_catalog.jsonb_build_object(
      'qd002', pg_catalog.count(*),
      'qd003_horas', pg_catalog.round(coalesce(pg_catalog.sum(
        case when duracao_segundos > 21600 then duracao_segundos / 3600.0 else 0 end
      ), 0)::numeric, 2),
      'dmp_horas', case
        when pg_catalog.count(*) > 0 then pg_catalog.round(
          (coalesce(pg_catalog.sum(
            case when duracao_segundos > 21600 then duracao_segundos / 3600.0 else 0 end
          ), 0)::numeric / pg_catalog.count(*)), 4
        )
        else 0::numeric
      end
    ) as obj
    from criacao_enquadrados
  ),

  -- ===== 06/08: DMP por gerência (mapa de unidades do SQL 06) + GMEL =====
  -- GMEL entra mesmo programada e independente de parada/percentual, mas
  -- continua aparecendo também na regional de origem e na linha " - GMEL".
  gerencia_base as (
    select
      f.id,
      f.inicio_ts,
      f.fim_ts,
      f.eh_gmel,
      case
        when pg_catalog.upper(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(f.unidade_operacional, ''), '\s+', ' ', 'g'))) in (
          'ETA BOQUIM', 'ETA DIONÍSIO M.', 'ETA PEDRINHAS', 'ETA PIAUIT. I', 'ETA PIAUIT. II',
          'UD BRASÍLIA', 'UD ESTANCINHA', 'UD JENIPAPO', 'UD MARIQUITA- P1', 'UD MARIQUITA- P2',
          'UD MARIQUITA - P1', 'UD MARIQUITA - P2', 'UD QUIRINO', 'UD PASTOR', 'UD SALGADO',
          'UD URUBU GRANDE', 'UD MANGUE GRANDE', 'ETA ÁGUA BRANCA', 'ETA ARAUÁ', 'ETA CRASTO',
          'ETA CRISTINÁPOLIS', 'UD CASA CAIADA', 'UD CONVENTO', 'UD POÇOS', 'UD PONTAL',
          'UD SANTA LUZIA', 'UD TABULEIRO', 'UD TERRA CAÍDA', 'ETA UMBAÚBA', 'UD INDIAROBA',
          'ETA JABIBERI', 'ETA TOBIAS BARRETO', 'UD AMARGOSA', 'UD JUREMINHA', 'UD POÇO VERDE',
          'UD RAINHA ANJOS', 'UD RIO REAL', 'UD ZUMBI'
        ) then 'GRSU'
        when pg_catalog.upper(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(f.unidade_operacional, ''), '\s+', ' ', 'g'))) in (
          'ETA AREIA BRANCA', 'ETA CAJAÍBA', 'ETA MALHADOR', 'ETA RIBEIRA', 'UD ADIQUE',
          'UD ALECRIM', 'UD CANDEIAS', 'UD MB4', 'UD MOITA BONITA', 'UD PEDRINHAS - A. BRANCA',
          'UD RIBEIRÓPOLIS P12', 'UD RIBEIRÓPOLIS P14', 'UD RIBEIRÓPOLIS', 'UD S. MACHADO - P18',
          'UD S. MACHADO - P9', 'UD MULUNGU', 'UD RIB18', 'UD RIB19', 'ETA N. S. DORES',
          'ETA SIRIRI', 'UD BORDA MATA - DORES', 'UD STA ROSA LIMA', 'UD C. GRANDE P1',
          'UD C. GRANDE P2', 'UD DIVINA PASTORA', 'UD MATA DO CIPÓ', 'UD GINÁSIO/LAGOA CARÃO',
          'UD LAGOA TAMBORINS', 'UD FONTE PADRES', 'ETA RIACHUELO', 'UD BALNEÁRIO - ROSÁRIO',
          'UD GENERAL MAYNARD', 'UD LAR10', 'UD LARANJEIRAS', 'UD MARUIM', 'UD PASTORA',
          'UD ROSÁRIO', 'UD CIPÓ'
        ) then 'GRCO'
        when pg_catalog.upper(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(f.unidade_operacional, ''), '\s+', ' ', 'g'))) in (
          'ETA CABRITA', 'ETA IBURA 1', 'ETA IBURA 2', 'ETA JATOBÁ', 'ETA JOÃO EDNALDO R0',
          'ETA O. TEIXEIRA/SIRI', 'ETA POXIM', 'UD OITEIROS', 'UD POÇO 02- 17DE MARÇO',
          'UD POÇO 05- 17DE MARÇO', 'ETA ABAÍS', 'ETA CAUEIRA', 'ETA ITAPORANGA', 'ETA SACO',
          'ETA SAPÉ', 'UD DOM HELDER', 'UD LUIZA MAHIN', 'UD PE JOSIMO/DARCY RIBEIRO',
          'ETA LAGOA REDONDA', 'ETA PIRAMBU', 'ETA STO AMARO BROTAS', 'UD AGUILHADAS',
          'UD ALAGAMAR', 'UD BADAJÓS', 'UD FORGES', 'UD MUNDO NOVO', 'UD JAPARATUBA (PRATA)',
          'UD SIBALDI', 'UD TUBARÃO', 'UD CAMARÁ'
        ) then 'GRPM'
        when pg_catalog.upper(pg_catalog.btrim(pg_catalog.regexp_replace(coalesce(f.unidade_operacional, ''), '\s+', ' ', 'g'))) in (
          'ETA ALTO SERTÃO (EE1)', 'UD ILHA DO OURO', 'ETA ASS. CAJUEIRO', 'ETA BONSUCESSO',
          'ETA BRANDÃO/ESCURIAL', 'ETA CAJUEIRO', 'ETA CANINDÉ SF', 'ETA CURRALINHO 1 (VELHA)',
          'ETA CURRALINHO 2 (NOVA)', 'ETA GARARU', 'ETA GENIPATUBA/CABACEIRO', 'ETA JACARÉ-CURITUBA',
          'ETA LAGOA PRIMEIRA', 'ETA NITERÓI/MUCAMBO', 'ETA SEMIÁRIDO (EE1A)', 'ETA BORDA MATA - CANHOBA',
          'ETA SERTANEJA (A200)', 'ETA PROPRIÁ', 'ETA SANTA CRUZ', 'ETA MALHADA DOS BOIS',
          'UD CÁGADOS', 'UD CURRALINHO', 'UD MURIBECA', 'UD POÇO DOS BOIS', 'UD SÃO FRANCISCO',
          'UD TATU', 'UD SANTANA SF', 'UD POXIM', 'UD P. MANGUES', 'UD PACATUBA',
          'UD EST. DO RAPOUSO', 'UD ESPINHEIRO', 'UD ÁGUA VERMELHA', 'ETA SERRÃO/JENIPAPO',
          'ETA SAÚDE', 'ETA SARAMEM', 'ETA PINDOBA', 'ETA NEÓPOLIS', 'ETA JAPOATÃ',
          'UD LADEIRINHAS - P1', 'UD LADEIRINHAS - P2', 'ETA ILHA DAS FLORES', 'ETA BREJO GRANDE',
          'ETA BREJÃO DOS NEGROS', 'ETA ALTO STO ANTÔNIO'
        ) then 'GRNO'
        else 'OUTRAS REGIONAIS'
      end as gerencia
    from conv_final f
    where f.status_num = 1
      and f.dt_conclusao between p_inicio and p_fim
      and (f.eh_gmel or f.programada_norm not in ('sim', 's', 'true', '1'))
      and f.cancelado_norm not in ('sim', 's', 'true', '1')
      and f.tipo_contato_norm in ('operador', 'deso')
      and f.tipo_ocorrencia_norm not in (
        'dúvida/informação', 'duvida/informacao', 'duvida / informacao', 'dúvida / informação'
      )
      and (
        f.tipo_servico_norm in (
          'melhoria do sistema - eletromecânica',
          'manutenção preventiva - elétrica/automação',
          'manutenção corretiva - elétrica/automação',
          'manutenção corretiva - eletromecânica'
        )
        or f.tipo_ocorrencia_norm = 'parada'
        or f.percentual_num > 0
      )
      and not (
        coalesce(f.tipo_servico, '') ilike '%desabastecimento/instabilidade de energia%'
        or coalesce(f.tipo_servico, '') ilike '%furto de cabos%'
        or coalesce(f.tipo_servico, '') ilike '%qualidade do manancial%'
        or coalesce(f.tipo_servico, '') ilike '%capta%o seca%'
        or coalesce(f.tipo_servico, '') ilike '%lavagem de decantador%'
        or coalesce(f.tipo_servico, '') ilike '%lavagem de filtro%'
        or coalesce(f.tipo_servico, '') ilike '%recupera%o de n%vel%'
      )
  ),
  gerencia_duracao as (
    select
      b.gerencia,
      b.eh_gmel,
      extract(epoch from (
        (b.fim_ts at time zone 'America/Maceio') - (b.inicio_ts at time zone 'America/Maceio')
      ))::bigint as duracao_segundos
    from gerencia_base b
    where b.inicio_ts is not null
      and b.fim_ts is not null
      and b.fim_ts >= b.inicio_ts
  ),
  gerencia_enquadrados as (
    select gerencia, eh_gmel, duracao_segundos
    from gerencia_duracao
    where duracao_segundos > 14400
  ),
  gerencia_linhas as (
    select gerencia as gerencia_exibicao, duracao_segundos
    from gerencia_enquadrados
    union all
    select gerencia || ' - GMEL' as gerencia_exibicao, duracao_segundos
    from gerencia_enquadrados
    where eh_gmel
  ),
  dmp_gerencia as (
    select
      gerencia_exibicao as gerencia,
      pg_catalog.count(*) as qd002,
      coalesce(pg_catalog.sum(
        case when duracao_segundos > 21600 then duracao_segundos else 0 end
      ), 0) as qd003_segundos,
      case
        when pg_catalog.count(*) > 0 then pg_catalog.round(
          coalesce(pg_catalog.sum(
            case when duracao_segundos > 21600 then duracao_segundos else 0 end
          ), 0) / pg_catalog.count(*)
        )::bigint
        else 0::bigint
      end as dmp_segundos
    from gerencia_linhas
    group by gerencia_exibicao
  ),

  -- ===== 07: Ocorrências em execução (estado atual) =====
  -- base: conversas com data_ocorrencia; contato e equipe são LEFT JOIN.
  execucao_flags as (
    select
      f.id,
      f.ca,
      f.status_num,
      f.team_id,
      f.team_name,
      f.tipo_contato_contato,
      f.tipo_servico_norm,
      f.origem_normalizada,
      f.equipe_normalizada,
      f.inicio_ts,
      f.dt_ocorrencia,
      f.dt_retorno,
      coalesce((
        f.status_num = 0
        and (f.cisu_abertura is null or pg_catalog.btrim(f.cisu_abertura) = '')
        and (f.tipo_ocorrencia is null or pg_catalog.lower(pg_catalog.btrim(f.tipo_ocorrencia)) <> 'dúvida/informação')
        and (
          (f.programada_norm in ('sim', 's', 'true', '1')
           and (pg_catalog.now() - (f.inicio_ts at time zone 'America/Maceio')) >= interval '3 hours')
          or
          (f.programada_norm not in ('sim', 's', 'true', '1')
           and (pg_catalog.now() - (f.inicio_ts at time zone 'America/Maceio')) >= interval '12 hours')
        )
      ), false) as abertura_pendente,
      coalesce((
        f.status_num = 1
        and f.cisu_abertura is not null
        and pg_catalog.btrim(f.cisu_abertura) <> ''
        and (f.cisu_fechamento is null or pg_catalog.btrim(f.cisu_fechamento) = '')
      ), false) as fechamento_pendente,
      greatest(
        coalesce(extract(epoch from (pg_catalog.now() - (f.inicio_ts at time zone 'America/Maceio')))::bigint, 0),
        0
      ) as duracao_segundos
    from conv_final f
    where f.ca ->> 'data_ocorrencia' is not null
  ),
  -- Sufixos do conversation_id e códigos de cisu_alerta conforme SQL 07:
  -- ~C (pendência CISU), ~I (origem = equipe), ~P (programada), ~N (sem equipe);
  -- alerta: 1 abertura, 2 fechamento, 4 origem=equipe, 3 sem equipe, 0 ok.
  execucao_filtrada as (
    select
      x.*,
      '#' || x.id::text ||
      case
        when x.abertura_pendente or x.fechamento_pendente then '~C'
        when x.origem_normalizada <> ''
         and x.equipe_normalizada <> ''
         and x.origem_normalizada = x.equipe_normalizada then '~I'
        when pg_catalog.lower(coalesce(x.ca ->> 'ocorrencia_programada', '')) in ('sim', 'true', 's') then '~P'
        when x.team_id is null then '~N'
        else ''
      end as conversation_id,
      case
        when pg_catalog.lower(coalesce(x.ca ->> 'ocorrencia_programada', '')) in ('sim', 'true', 's') then 1
        else 0
      end as programada_flag,
      case
        when x.abertura_pendente then 1
        when x.fechamento_pendente then 2
        when x.origem_normalizada <> ''
         and x.equipe_normalizada <> ''
         and x.origem_normalizada = x.equipe_normalizada then 4
        when x.team_id is null then 3
        else 0
      end as cisu_alerta
    from execucao_flags x
    where x.status_num = 0 or x.fechamento_pendente
  ),
  execucao_base as (
    select
      e.*,
      pg_catalog.max(e.duracao_segundos) over () as maior_duracao_segundos
    from execucao_filtrada e
  ),
  execucao_sel as (
    select *
    from execucao_base
    order by programada_flag asc, inicio_ts desc nulls last, id desc
    limit 1000
  ),
  execucao_json as (
    select
      coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', e.id,
        'conversation_id', e.conversation_id,
        'tipo_ocorrencia', coalesce(e.ca ->> 'tipo_ocorrencia', ''),
        'responsavel', case
          when e.tipo_servico_norm in (
            'desabastecimento/instabilidade de energia elétrica (concessionária)',
            'furto de cabos e equipamentos'
          ) then 'Terceiros'
          when e.tipo_servico_norm in (
            'captação seca ou com baixo nível (manancial)',
            'qualidade do manancial'
          ) then 'Manancial'
          when e.tipo_contato_contato = 'Cliente' then 'Iguá'
          when e.tipo_contato_contato = 'Operador' then 'DESO'
          else 'Não identificado'
        end,
        'tipo_servico', coalesce(e.ca ->> 'tipo_servico', ''),
        'unidade_operacional', coalesce(e.ca ->> 'unidade_operacional', ''),
        'hora_ocorrencia', coalesce(e.ca ->> 'hora_ocorrencia', ''),
        'data_ocorrencia', coalesce(pg_catalog.to_char(e.dt_ocorrencia, 'DD/MM/YYYY'), ''),
        'data_retorno', coalesce(pg_catalog.to_char(e.dt_retorno, 'DD/MM/YYYY'), ''),
        'hora_retorno', coalesce(e.ca ->> 'hora_retorno', ''),
        'duracao_segundos', e.duracao_segundos,
        'maior_duracao_segundos', e.maior_duracao_segundos,
        'programada_flag', e.programada_flag,
        'cisu_alerta', e.cisu_alerta,
        'equipe', coalesce(e.team_name, '')
      ) order by e.programada_flag asc, e.inicio_ts desc nulls last, e.id desc), '[]'::jsonb) as lista,
      (select pg_catalog.count(*) from execucao_filtrada) as total
    from execucao_sel e
  )
  select pg_catalog.jsonb_build_object(
    'meta', pg_catalog.jsonb_build_object(
      'carga', v_pub.carga,
      'atualizada_em', coalesce(v_pub.atualizada_em, v_pub.concluida_em),
      'concluida_em', v_pub.concluida_em,
      'inicio', p_inicio,
      'fim', p_fim,
      'gerado_em', pg_catalog.now(),
      'fuso', 'America/Maceio',
      'aproximado', pg_catalog.jsonb_build_array('ocorrencias_abertas'),
      'listas_truncadas', pg_catalog.to_jsonb(pg_catalog.array_remove(array[
        case when (select j.total from abertura_json j) > 1000 then 'cisu_abertura' end,
        case when (select j.total from fechamento_json j) > 1000 then 'cisu_fechamento' end,
        case when (select j.total from execucao_json j) > 1000 then 'em_execucao' end
      ]::text[], null::text)),
      -- total de conversas da carga publicada (todos os status)
      'total_conversas', (select pg_catalog.count(*) from conv_raw)
    ),
    'cisu_abertura', (select j.lista from abertura_json j),
    'cisu_fechamento', (select j.lista from fechamento_json j),
    'responsabilidade', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'responsavel', r.responsavel,
        'total', r.total
      ) order by case r.responsavel
        when 'DESO' then 1
        when 'Iguá' then 2
        when 'Terceiros' then 3
        when 'Manancial' then 4
        else 5
      end, r.responsavel), '[]'::jsonb)
      from responsabilidade r
    ),
    'dmp', (select j.obj from dmp_json j),
    'dmp_gerencia', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'gerencia', g.gerencia,
        'qd002', g.qd002,
        'qd003_segundos', g.qd003_segundos,
        'dmp_segundos', g.dmp_segundos
      ) order by g.dmp_segundos desc, g.gerencia asc), '[]'::jsonb)
      from dmp_gerencia g
    ),
    'ocorrencias_abertas', (
      select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'tipo_ocorrencia', o.tipo_ocorrencia,
        'total', o.total
      ) order by o.total desc, o.tipo_ocorrencia asc), '[]'::jsonb)
      from ocorrencias_abertas o
    ),
    'em_execucao', (select j.lista from execucao_json j),
    'soma_nao_programadas', (select j.obj from dmp_json j),
    'soma_nao_programadas_criacao', (select j.obj from criacao_json j)
  ) into v_out;

  return v_out;
end;
$$;

revoke all on function public.cisu_paineis(date, date) from public, anon, authenticated;
grant execute on function public.cisu_paineis(date, date) to service_role;

notify pgrst, 'reload schema';

commit;
