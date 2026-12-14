-- =====================================================================
-- CASACOR — "Só visualiza (não lança)"
-- • A pessoa continua vendo as contas (lançadas e pagas, com boletos e comprovantes),
--   mas NÃO lança, NÃO edita, NÃO paga e NÃO exclui contas — em nenhuma franquia.
-- • A administração liga e desliga em Equipe → "Só visualiza (não lança)".
-- Cole no Supabase em: SQL Editor → New query → Run. Pode rodar mais de uma vez.
-- Rode DEPOIS do supabase-acesso-obra.sql.
-- =====================================================================

alter table public.members add column if not exists view_only boolean not null default false;

create or replace function public.view_only() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select m.view_only and m.role <> 'admin' from public.members m where m.user_id = auth.uid()), false)
$$;
grant execute on function public.view_only() to authenticated;

-- Bloqueio no banco (vale junto com as regras que já existem: só tira, nunca dá acesso)
drop policy if exists "contas: só visualiza não lança" on public.bills;
create policy "contas: só visualiza não lança" on public.bills as restrictive for insert to authenticated
  with check (not public.view_only());
drop policy if exists "contas: só visualiza não edita" on public.bills;
create policy "contas: só visualiza não edita" on public.bills as restrictive for update to authenticated
  using (not public.view_only()) with check (not public.view_only());
drop policy if exists "contas: só visualiza não exclui" on public.bills;
create policy "contas: só visualiza não exclui" on public.bills as restrictive for delete to authenticated
  using (not public.view_only());

-- Só a administração muda isso (junto com função, acessos e franquias)
create or replace function public.members_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.user_id <> old.user_id or new.email <> old.email then
    raise exception 'não é possível alterar o usuário ou o e-mail';
  end if;
  if new.role is distinct from old.role or new.units is distinct from old.units or new.can_hr is distinct from old.can_hr
     or new.only_own is distinct from old.only_own or new.see_all is distinct from old.see_all
     or new.can_contracts is distinct from old.can_contracts or new.can_obra is distinct from old.can_obra
     or new.view_only is distinct from old.view_only then
    if not public.is_admin() then
      raise exception 'só a administração pode mudar função, acessos (RH, contratos, obra), franquias ou o que a pessoa vê';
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
select 'pronto' as so_visualiza from information_schema.columns
where table_schema = 'public' and table_name = 'members' and column_name = 'view_only';
