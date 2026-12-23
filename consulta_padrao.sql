-- Execute uma vez no SQL Editor do projeto Supabase do CISU.
begin;
create table if not exists public.cisu_padrao_linhas (
  carga uuid not null,
  chamado bigint not null,
  dados jsonb not null,
  revisao text not null,
  cabecalho jsonb,
  lido_em timestamptz,
  primary key (carga, chamado)
);
create index if not exists cisu_padrao_periodo
  on public.cisu_padrao_linhas (carga, (dados->>'data_inicio'), (dados->>'data_conclusao'));

create table if not exists public.cisu_chatwoot_objetos (
  carga uuid not null,
  tipo text not null,
  id text not null,
  conversa_id bigint,
  dados jsonb not null,
  primary key (carga, tipo, id)
);
create index if not exists cisu_chatwoot_objetos_tipo
  on public.cisu_chatwoot_objetos (carga, tipo, conversa_id);

create table if not exists public.cisu_padrao_publicacao (
  id integer primary key check (id = 1),
  carga uuid not null,
  concluida_em timestamptz not null
);
alter table public.cisu_padrao_linhas enable row level security;
alter table public.cisu_padrao_publicacao enable row level security;
alter table public.cisu_chatwoot_objetos enable row level security;
revoke all on public.cisu_padrao_linhas, public.cisu_padrao_publicacao, public.cisu_chatwoot_objetos from public, anon, authenticated;
grant select, insert, update, delete on public.cisu_padrao_linhas, public.cisu_padrao_publicacao, public.cisu_chatwoot_objetos to service_role;

create or replace function public.cisu_publicar_padrao(lote uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  lock table public.cisu_padrao_publicacao in exclusive mode;
  if exists (select 1 from public.cisu_padrao_publicacao where carga = lote) then
    return true;
  end if;
  if not exists (select 1 from public.cisu_padrao_linhas where carga = lote) then
    return false;
  end if;
  insert into public.cisu_padrao_publicacao values (1, lote, clock_timestamp())
    on conflict (id) do update set carga = excluded.carga, concluida_em = excluded.concluida_em;
  return true;
end;
$$;

-- Remove em lotes as cargas antigas depois da publicação. A função devolve
-- quantas linhas apagou e se ainda sobrou alguma coisa para a próxima chamada.
create or replace function public.cisu_limpar_cargas_antigas(lote uuid, limite integer default 2000)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_limite integer := greatest(1, least(coalesce(limite, 2000), 10000));
  v_objetos integer := 0;
  v_linhas integer := 0;
begin
  if not exists (select 1 from public.cisu_padrao_publicacao where id = 1 and carga = lote) then
    return jsonb_build_object('objetos', 0, 'linhas', 0, 'restante', false, 'erro', 'carga_nao_publicada');
  end if;

  with alvo as (
    select ctid from public.cisu_chatwoot_objetos where carga <> lote limit v_limite
  )
  delete from public.cisu_chatwoot_objetos o using alvo where o.ctid = alvo.ctid;
  get diagnostics v_objetos = row_count;

  with alvo as (
    select ctid from public.cisu_padrao_linhas where carga <> lote limit v_limite
  )
  delete from public.cisu_padrao_linhas l using alvo where l.ctid = alvo.ctid;
  get diagnostics v_linhas = row_count;

  return jsonb_build_object(
    'objetos', v_objetos,
    'linhas', v_linhas,
    'restante', (v_objetos >= v_limite or v_linhas >= v_limite)
  );
end;
$$;

-- Histórico curto de execuções automáticas (carga, backup etc.) para a tela de saúde.
create table if not exists public.cisu_execucoes (
  id bigserial primary key,
  tipo text not null,
  status text not null,
  inicio timestamptz not null default now(),
  fim timestamptz,
  duracao_ms integer,
  mensagem text,
  detalhe jsonb,
  criado_em timestamptz not null default now()
);
create index if not exists cisu_execucoes_tipo_criado
  on public.cisu_execucoes (tipo, criado_em desc);
alter table public.cisu_execucoes enable row level security;
revoke all on public.cisu_execucoes from public, anon, authenticated;
grant select, insert, update, delete on public.cisu_execucoes to service_role;
grant usage, select on sequence public.cisu_execucoes_id_seq to service_role;

create or replace function public.cisu_registrar_execucao(
  p_tipo text,
  p_status text,
  p_inicio timestamptz,
  p_fim timestamptz,
  p_duracao_ms integer,
  p_mensagem text,
  p_detalhe jsonb default '{}'::jsonb
)
returns bigint language plpgsql security invoker set search_path = '' as $$
declare
  v_id bigint;
  v_tipo text := left(coalesce(nullif(trim(p_tipo), ''), 'desconhecido'), 60);
  v_status text := left(coalesce(nullif(trim(p_status), ''), 'info'), 20);
  v_total integer;
begin
  insert into public.cisu_execucoes
    (tipo, status, inicio, fim, duracao_ms, mensagem, detalhe)
  values
    (v_tipo, v_status, coalesce(p_inicio, now()), coalesce(p_fim, now()),
     greatest(0, coalesce(p_duracao_ms, 0)), left(coalesce(p_mensagem, ''), 1000),
     coalesce(p_detalhe, '{}'::jsonb))
  returning id into v_id;

  -- Mantém no máximo ~500 registros por tipo para a tabela não crescer sem limite.
  select count(*) into v_total from public.cisu_execucoes where tipo = v_tipo;
  if v_total > 600 then
    delete from public.cisu_execucoes
    where tipo = v_tipo
      and id not in (
        select id from public.cisu_execucoes
        where tipo = v_tipo order by criado_em desc, id desc limit 500
      );
  end if;
  return v_id;
end;
$$;

-- Uma leitura transacional devolve os dados e a data da mesma carga.
create or replace function public.cisu_consultar_padrao(inicio date, fim date)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'atualizado_em', p.concluida_em,
    'linhas', coalesce((
      select jsonb_agg(l.dados order by l.chamado)
      from public.cisu_padrao_linhas l
      where l.carga = p.carga
        and l.dados->>'data_inicio' between to_char(inicio,'YYYY-MM-DD') and to_char(fim,'YYYY-MM-DD')
        and l.dados->>'data_conclusao' between to_char(inicio,'YYYY-MM-DD') and to_char(fim,'YYYY-MM-DD')
    ), '[]'::jsonb)
  ) from public.cisu_padrao_publicacao p where p.id = 1;
$$;
revoke all on function public.cisu_publicar_padrao(uuid), public.cisu_consultar_padrao(date,date), public.cisu_limpar_cargas_antigas(uuid, integer), public.cisu_registrar_execucao(text, text, timestamptz, timestamptz, integer, text, jsonb) from public, anon, authenticated;
grant execute on function public.cisu_publicar_padrao(uuid), public.cisu_consultar_padrao(date,date), public.cisu_limpar_cargas_antigas(uuid, integer), public.cisu_registrar_execucao(text, text, timestamptz, timestamptz, integer, text, jsonb) to service_role;
commit;
