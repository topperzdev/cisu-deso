-- Endurecimento do worker (Fase 3): índices, checagens de integridade,
-- grant da sequence de execuções e RPC transacional de remoção de conversas.
-- Script incremental e idempotente: pode ser executado mais de uma vez no SQL
-- Editor do projeto Supabase do CISU, depois do consulta_padrao.sql.
begin;

-- 1. Índice parcial funcional para a última mensagem: atende a função
--    cisu_worker_ultima_mensagem sem varrer todas as mensagens da conversa.
--    O regex limita a 18 dígitos para o cast a bigint nunca estourar.
create index if not exists cisu_chatwoot_objetos_msg_ultima
  on public.cisu_chatwoot_objetos (carga, conversa_id, ((case when id ~ '^[0-9]{1,18}$' then id::bigint end)))
  where tipo = 'mensagem';

-- 2. Mesma função, agora com o mesmo limite de 18 dígitos do índice (IDs
--    numéricos maiores que bigint deixam de causar erro de overflow).
create or replace function public.cisu_worker_ultima_mensagem(p_carga uuid, p_conversa bigint)
returns bigint language sql stable security invoker set search_path = '' as $$
  select max(case when o.id ~ '^[0-9]{1,18}$' then o.id::bigint end)
  from public.cisu_chatwoot_objetos o
  where o.carga = p_carga and o.tipo = 'mensagem' and o.conversa_id = p_conversa;
$$;
revoke all on function public.cisu_worker_ultima_mensagem(uuid, bigint) from public, anon, authenticated;
grant execute on function public.cisu_worker_ultima_mensagem(uuid, bigint) to service_role;

-- 3. Índices para a ordenação (criado_em desc, id desc) usada na poda do
--    histórico de execuções; o índice antigo (tipo, criado_em desc) fica
--    redundante e é removido.
create index if not exists cisu_execucoes_criado_id
  on public.cisu_execucoes (criado_em desc, id desc);
create index if not exists cisu_execucoes_tipo_criado_id
  on public.cisu_execucoes (tipo, criado_em desc, id desc);
drop index if exists public.cisu_execucoes_tipo_criado;

-- 4. A sequence do histórico não pode ficar exposta a anon/authenticated;
--    o service_role continua com usage/select.
revoke all on sequence public.cisu_execucoes_id_seq from public, anon, authenticated;
grant usage, select on sequence public.cisu_execucoes_id_seq to service_role;

-- 5. atualizada_em obrigatória na publicação (backfill antes do not null para
--    bases antigas; reexecução é idempotente).
alter table public.cisu_padrao_publicacao add column if not exists atualizada_em timestamptz;
update public.cisu_padrao_publicacao set atualizada_em = concluida_em where atualizada_em is null;
alter table public.cisu_padrao_publicacao alter column atualizada_em set not null;

-- 6. Remoção transacional de conversas: apaga as linhas da Consulta Padrão e
--    os objetos (conversa e mensagens) da carga e devolve o total removido.
create or replace function public.cisu_remover_conversas(p_carga uuid, p_ids bigint[])
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  v_linhas integer := 0;
  v_objetos integer := 0;
begin
  if p_ids is null or coalesce(array_length(p_ids, 1), 0) = 0 then
    return 0;
  end if;

  delete from public.cisu_padrao_linhas
  where carga = p_carga and chamado = any(p_ids);
  get diagnostics v_linhas = row_count;

  delete from public.cisu_chatwoot_objetos
  where carga = p_carga
    and (
      (tipo = 'conversa' and id in (select x::text from unnest(p_ids) x))
      or (tipo = 'mensagem' and conversa_id = any(p_ids))
    );
  get diagnostics v_objetos = row_count;

  return v_linhas + v_objetos;
end;
$$;
revoke all on function public.cisu_remover_conversas(uuid, bigint[]) from public, anon, authenticated;
grant execute on function public.cisu_remover_conversas(uuid, bigint[]) to service_role;

-- 7. Checagens de integridade como NOT VALID: passam a valer para novas
--    gravações sem validar/derrubar dados antigos já existentes.
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.cisu_padrao_linhas'::regclass
      and conname = 'cisu_padrao_linhas_chamado_positivo'
  ) then
    alter table public.cisu_padrao_linhas
      add constraint cisu_padrao_linhas_chamado_positivo check (chamado > 0) not valid;
  end if;
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.cisu_chatwoot_objetos'::regclass
      and conname = 'cisu_chatwoot_objetos_conversa_positiva'
  ) then
    alter table public.cisu_chatwoot_objetos
      add constraint cisu_chatwoot_objetos_conversa_positiva check (conversa_id is null or conversa_id > 0) not valid;
  end if;
end;
$$;

commit;
