-- =====================================================================
-- CASACOR — Entregas dos contratos (para quem cuida das entregas, ex.: Eduarda)
-- • Nova opção na Equipe: "📋 Acesso às Entregas".
--   Quem tem vê e atualiza TODAS as entregas dos contratos da(s) franquia(s) dele:
--   marca entregue / entregue em parte (ex.: 6 de 10), anexa a prova (foto, print, link).
-- • Quem não tem "Acesso a Contratos" NÃO vê valores: só o nome do cliente e as entregas.
--   (o contrato com valores, parcelas e cobranças continua só para Contratos/Administração)
-- • Aviso no celular quando chega contrato novo com entregas, e às 8h as atrasadas/próximas.
-- Cole no Supabase em: SQL Editor → New query → Run. Pode rodar mais de uma vez.
-- Rode DEPOIS de supabase-contratos.sql e supabase-so-visualiza.sql.
-- =====================================================================

alter table public.members add column if not exists can_deliveries boolean not null default false;

create or replace function public.is_deliveries() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select m.role = 'admin' or (m.can_deliveries and m.role in ('member', 'payer'))
                     from public.members m where m.user_id = auth.uid()), false)
$$;
grant execute on function public.is_deliveries() to authenticated;

-- Quantidade (ex.: 10 convites), quanto já foi entregue, prova da entrega e aviso enviado
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'deliverables' and column_name = 'notified') then
    alter table public.deliverables add column notified boolean not null default false;
    update public.deliverables set notified = true; -- as que já existiam não geram aviso
  end if;
end $$;
alter table public.deliverables add column if not exists qty      int;
alter table public.deliverables add column if not exists qty_done int not null default 0;
alter table public.deliverables add column if not exists proof    jsonb not null default '[]';
alter table public.deliverables add column if not exists done_by  uuid;

-- Quem tem "Acesso às Entregas" vê e atualiza as entregas da franquia
drop policy if exists "entregas: equipe de entregas ver" on public.deliverables;
create policy "entregas: equipe de entregas ver" on public.deliverables for select
  using (public.is_deliveries() and public.has_unit(unit));
drop policy if exists "entregas: equipe de entregas atualizar" on public.deliverables;
create policy "entregas: equipe de entregas atualizar" on public.deliverables for update
  using (public.is_deliveries() and public.has_unit(unit)) with check (public.is_deliveries() and public.has_unit(unit));

-- Quem não tem Acesso a Contratos só muda a situação da entrega (não troca contrato, franquia nem o que é)
create or replace function public.deliverables_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_contracts() and (new.contract_id is distinct from old.contract_id or new.unit is distinct from old.unit
     or new.party is distinct from old.party or new.title is distinct from old.title or new.qty is distinct from old.qty) then
    raise exception 'só quem tem Acesso a Contratos muda o que é a entrega; você pode marcar entregue, anexar a prova e mudar o prazo';
  end if;
  return new;
end;
$$;
drop trigger if exists deliverables_guard on public.deliverables;
create trigger deliverables_guard before update on public.deliverables for each row execute function public.deliverables_guard();

-- Sem valores: quem só cuida das entregas vê o nome do cliente por esta lista (sem valor, parcelas, pagamento, contato)
drop policy if exists "contratos: das minhas entregas" on public.contracts; -- esta mostrava a linha inteira (com valor)
create or replace view public.contract_names as
  select c.id, c.unit, c.edition, c.kind, c.client, c.brand, c.status
  from public.contracts c
  where public.has_unit(c.unit)
    and (public.is_contracts() or public.is_deliveries()
         or exists (select 1 from public.deliverables d where d.contract_id = c.id and d.owner_id = auth.uid()));
revoke all on public.contract_names from anon;
grant select on public.contract_names to authenticated;

-- Só a administração muda os acessos (agora também "Acesso às Entregas")
create or replace function public.members_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.user_id <> old.user_id or new.email <> old.email then
    raise exception 'não é possível alterar o usuário ou o e-mail';
  end if;
  if new.role is distinct from old.role or new.units is distinct from old.units or new.can_hr is distinct from old.can_hr
     or new.only_own is distinct from old.only_own or new.see_all is distinct from old.see_all
     or new.can_contracts is distinct from old.can_contracts or new.can_obra is distinct from old.can_obra
     or new.view_only is distinct from old.view_only or new.can_deliveries is distinct from old.can_deliveries then
    if not public.is_admin() then
      raise exception 'só a administração pode mudar função, acessos (RH, contratos, obra, entregas), franquias ou o que a pessoa vê';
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

-- Confere: deve mostrar 1 linha com "pronto"
select 'pronto' as entregas from information_schema.columns
where table_schema = 'public' and table_name = 'members' and column_name = 'can_deliveries';
