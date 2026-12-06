-- =====================================================================
-- CASACOR — Contratos e Recebíveis (patrocínio, cota de participação, expositor…)
-- • Contrato: quem é o cliente, quanto vale, franquia e edição.
-- • Parcelas a receber: valor e data; marca como recebida (com comprovante); atrasada aparece em vermelho.
-- • Entregas (contrapartidas): o que a CASACOR tem que entregar, por setor e responsável, com prazo.
-- Quem vê: Administrador e quem tiver "Acesso a Contratos" (Equipe). O responsável por uma entrega vê a entrega dele.
-- Cole no Supabase em: SQL Editor → New query → Run. Pode rodar mais de uma vez.
-- Rode DEPOIS dos outros scripts (franquias, admin-franquia, comprador-restrito, comprador-ve-tudo).
-- =====================================================================

alter table public.members add column if not exists can_contracts boolean not null default false;

create or replace function public.is_contracts() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select m.role = 'admin' or (m.can_contracts and m.role in ('member', 'payer'))
                     from public.members m where m.user_id = auth.uid()), false)
$$;
grant execute on function public.is_contracts() to authenticated;

-- ---------- Contratos ----------
create table if not exists public.contracts (
  id           uuid primary key default gen_random_uuid(),
  unit         text not null default 'ce' references public.units (code),
  edition      text not null default '',
  kind         text not null default 'cota',          -- cota, patrocinio, expositor, locacao, outro
  client       text not null,                          -- razão social
  brand        text not null default '',               -- marca / nome fantasia
  cnpj         text not null default '',
  contact      text not null default '',
  phone        text not null default '',
  email        text not null default '',
  total        numeric(14, 2) not null default 0,
  pay_info     text not null default '',               -- ex.: Pix casacorceara@…, boleto, transferência
  signed_date  date,
  signed_both  boolean not null default false,          -- assinado pelas duas partes?
  status       text not null default 'active' check (status in ('active', 'cancelled')),
  notes        text not null default '',
  attachments  jsonb not null default '[]',
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now()
);
alter table public.contracts enable row level security;
drop policy if exists "contratos: acesso" on public.contracts;
create policy "contratos: acesso" on public.contracts for all
  using (public.is_contracts() and public.has_unit(unit)) with check (public.is_contracts() and public.has_unit(unit));
grant select, insert, update, delete on public.contracts to authenticated;

-- ---------- Parcelas a receber ----------
create table if not exists public.receivables (
  id              uuid primary key default gen_random_uuid(),
  unit            text not null default 'ce' references public.units (code),
  contract_id     uuid not null references public.contracts (id) on delete cascade,
  n               int  not null default 1,
  amount          numeric(14, 2) not null check (amount >= 0),
  due_date        date not null,
  status          text not null default 'open' check (status in ('open', 'received', 'cancelled')),
  received_at     date,
  received_amount numeric(14, 2),
  notes           text not null default '',
  attachments     jsonb not null default '[]',
  created_at      timestamptz not null default now()
);
alter table public.receivables enable row level security;
drop policy if exists "recebíveis: acesso" on public.receivables;
create policy "recebíveis: acesso" on public.receivables for all
  using (public.is_contracts() and public.has_unit(unit)) with check (public.is_contracts() and public.has_unit(unit));
grant select, insert, update, delete on public.receivables to authenticated;

-- ---------- Entregas (contrapartidas) ----------
create table if not exists public.deliverables (
  id          uuid primary key default gen_random_uuid(),
  unit        text not null default 'ce' references public.units (code),
  contract_id uuid not null references public.contracts (id) on delete cascade,
  title       text not null,
  sector      text not null default '',
  owner_id    uuid,                                    -- responsável (pessoa da equipe)
  due_date    date,
  status      text not null default 'todo' check (status in ('todo', 'done')),
  done_at     date,
  notes       text not null default '',
  created_at  timestamptz not null default now()
);
alter table public.deliverables enable row level security;
drop policy if exists "entregas: acesso" on public.deliverables;
create policy "entregas: acesso" on public.deliverables for all
  using (public.is_contracts() and public.has_unit(unit)) with check (public.is_contracts() and public.has_unit(unit));
drop policy if exists "entregas: minhas" on public.deliverables;
create policy "entregas: minhas" on public.deliverables for select using (owner_id = auth.uid() and public.has_unit(unit));
drop policy if exists "entregas: marcar as minhas" on public.deliverables;
create policy "entregas: marcar as minhas" on public.deliverables for update
  using (owner_id = auth.uid() and public.has_unit(unit)) with check (owner_id = auth.uid() and public.has_unit(unit));
grant select, insert, update, delete on public.deliverables to authenticated;

-- Quem é responsável por uma entrega vê o nome do cliente dela (só o contrato dessa entrega)
drop policy if exists "contratos: das minhas entregas" on public.contracts;
create policy "contratos: das minhas entregas" on public.contracts for select
  using (public.has_unit(unit) and exists (select 1 from public.deliverables d where d.contract_id = contracts.id and d.owner_id = auth.uid()));

-- Só a administração dá ou tira o acesso a contratos (junto com função, RH e franquias)
create or replace function public.members_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.user_id <> old.user_id or new.email <> old.email then
    raise exception 'não é possível alterar o usuário ou o e-mail';
  end if;
  if new.role is distinct from old.role or new.units is distinct from old.units or new.can_hr is distinct from old.can_hr
     or new.only_own is distinct from old.only_own or new.see_all is distinct from old.see_all
     or new.can_contracts is distinct from old.can_contracts then
    if not public.is_admin() then
      raise exception 'só a administração pode mudar função, acessos (RH, contratos), franquias ou o que a pessoa vê';
    end if;
    if not public.is_super() then
      if not (new.units <@ public.my_units()) then
        raise exception 'você só pode dar acesso às suas franquias';
      end if;
      if old.role <> 'pending' and not (old.units <@ public.my_units()) then
        raise exception 'esta pessoa também é de outra franquia: fale com a administração geral';
      end if;
    end if;
    if old.role = 'admin' and new.role <> 'admin'
       and (select count(*) from public.members where role = 'admin') <= 1 then
      raise exception 'é preciso ter pelo menos uma pessoa administradora';
    end if;
  end if;
  return new;
end;
$$;

-- Entregas dos dois lados: o que a CASACOR entrega (benefícios do cliente) e o que o cliente tem que entregar
alter table public.deliverables add column if not exists party text not null default 'casacor';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'deliverables_party_check') then
    alter table public.deliverables add constraint deliverables_party_check check (party in ('casacor', 'cliente'));
  end if;
end $$;

-- Histórico de cobranças de cada parcela (quem cobrou, quando, como, o que o cliente disse, promessa de pagamento)
alter table public.receivables add column if not exists collections jsonb not null default '[]';

-- Excluir contrato de vez: só a administração (quem tem acesso a contratos lança, altera e cancela)
drop policy if exists "contratos: acesso" on public.contracts;
drop policy if exists "contratos: ver" on public.contracts;
create policy "contratos: ver" on public.contracts for select using (public.is_contracts() and public.has_unit(unit));
drop policy if exists "contratos: lançar" on public.contracts;
create policy "contratos: lançar" on public.contracts for insert with check (public.is_contracts() and public.has_unit(unit));
drop policy if exists "contratos: alterar" on public.contracts;
create policy "contratos: alterar" on public.contracts for update
  using (public.is_contracts() and public.has_unit(unit)) with check (public.is_contracts() and public.has_unit(unit));
drop policy if exists "contratos: excluir" on public.contracts;
create policy "contratos: excluir" on public.contracts for delete using (public.is_admin() and public.has_unit(unit));
