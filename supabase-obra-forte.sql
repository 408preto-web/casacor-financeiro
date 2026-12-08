-- =====================================================================
-- CASACOR — Controle de obra mais forte
-- • Marcos da obra (entrega, abertura…) por edição (2026, 2027…), junto com os ambientes da edição.
--   Os marcos que já existem continuam na edição antiga ("sem edição").
-- • Custo por ambiente: cada conta pode dizer de qual ambiente da obra ela é.
-- Cole no Supabase em: SQL Editor → New query → Run. Pode rodar mais de uma vez.
-- Rode DEPOIS do supabase-obra.sql e do supabase-ambientes-pi-2027.sql.
-- =====================================================================

alter table public.obra_stages add column if not exists edition text not null default '';

alter table public.bills add column if not exists env_id bigint references public.gate_envs (id) on delete set null;
create index if not exists bills_env on public.bills (env_id) where env_id is not null;

-- Confere: deve mostrar 2 linhas (obra_stages.edition e bills.env_id)
select table_name, column_name from information_schema.columns
where table_schema = 'public' and ((table_name = 'obra_stages' and column_name = 'edition') or (table_name = 'bills' and column_name = 'env_id'));
