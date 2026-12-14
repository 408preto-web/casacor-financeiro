-- =====================================================================
-- CASACOR — RH: 📆 Previsão da folha · contratações previstas
-- Guarda as contratações futuras (cargo, quantidade, salário, a partir de / até) de cada franquia,
-- para a Previsão da folha já contar com elas. Não gera folha nem contas a pagar.
-- Só quem tem acesso ao RH vê e altera.
-- Cole no Supabase em: SQL Editor → New query → Run. Pode rodar mais de uma vez.
-- =====================================================================

create table if not exists public.hr_forecast (
  id           uuid primary key default gen_random_uuid(),
  unit         text not null default 'ce' references public.units (code),
  role         text not null,
  qty          int  not null default 1 check (qty between 1 and 500),
  salary       numeric(12, 2) not null default 0,
  va_daily     numeric(10, 2) not null default 0,
  vt_daily     numeric(10, 2) not null default 0,
  start_month  text not null,              -- 'AAAA-MM'
  end_month    text not null default '',   -- 'AAAA-MM' ou vazio (sem fim)
  created_at   timestamptz not null default now(),
  created_by   uuid default auth.uid()
);
alter table public.hr_forecast enable row level security;
drop policy if exists "previsão: RH" on public.hr_forecast;
create policy "previsão: RH" on public.hr_forecast for all
  using (public.is_hr() and public.has_unit(unit)) with check (public.is_hr() and public.has_unit(unit));
grant select, insert, update, delete on public.hr_forecast to authenticated;

-- Confere: deve mostrar 1 linha com "pronto"
select 'pronto' as previsao_folha from information_schema.tables where table_schema = 'public' and table_name = 'hr_forecast';
