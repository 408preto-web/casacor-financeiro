-- =====================================================================
-- CASACOR — Folha: "⏭️ Não recebe nesta data" (férias, afastamento…)
-- Marca que a pessoa NÃO recebe naquele pagamento da folha: sai dos pendentes,
-- o aviso "folha ainda não gerada" para de cobrar (no app e no aviso das 8h). Dá para desfazer.
-- Quem vê e marca: quem tem acesso ao RH (e a Administração), na própria franquia.
-- Cole no Supabase em: SQL Editor → New query → Run. Pode rodar mais de uma vez.
-- =====================================================================

create table if not exists public.payroll_skips (
  ref         text primary key,                 -- funcionário:tipo:data (o mesmo código da conta gerada pela folha)
  unit        text not null default 'ce' references public.units (code),
  employee_id uuid,
  reason      text not null default 'ferias',   -- ferias, afastamento, outro
  note        text not null default '',
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now()
);
alter table public.payroll_skips enable row level security;
drop policy if exists "folha não recebe: RH" on public.payroll_skips;
create policy "folha não recebe: RH" on public.payroll_skips for all
  using (public.is_hr() and public.has_unit(unit)) with check (public.is_hr() and public.has_unit(unit));
grant select, insert, update, delete on public.payroll_skips to authenticated;

-- Confere: deve mostrar 1 linha com "pronto"
select 'pronto' as folha_nao_recebe from information_schema.tables
where table_schema = 'public' and table_name = 'payroll_skips';
