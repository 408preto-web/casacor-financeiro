-- =====================================================================
-- CASACOR — Comprador que VÊ TODAS as contas (sem poder pagar)
-- Ex.: quem ajuda no financeiro/RH e precisa acompanhar tudo que foi lançado e pago,
-- com boletos e comprovantes, mas não marca pagamentos.
-- A administração liga em Equipe → "Vê todas as contas" (só para quem é Comprador).
-- Cole no Supabase em: SQL Editor → New query → Run. Pode rodar mais de uma vez.
-- Rode DEPOIS do supabase-comprador-restrito.sql.
-- =====================================================================

alter table public.members add column if not exists see_all boolean not null default false;

-- Comprador é restrito (vê só o que lança), a não ser que a administração tenha liberado "vê todas"
create or replace function public.only_own() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select m.role = 'member' and not m.see_all from public.members m where m.user_id = auth.uid()), false)
$$;
grant execute on function public.only_own() to authenticated;

-- Só a administração muda isso (junto com função, RH e franquias)
create or replace function public.members_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.user_id <> old.user_id or new.email <> old.email then
    raise exception 'não é possível alterar o usuário ou o e-mail';
  end if;
  if new.role is distinct from old.role or new.units is distinct from old.units or new.can_hr is distinct from old.can_hr
     or new.only_own is distinct from old.only_own or new.see_all is distinct from old.see_all then
    if not public.is_admin() then
      raise exception 'só a administração pode mudar função, acesso ao RH, franquias ou o que a pessoa vê';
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

-- Comprador (mesmo o que vê todas) só ALTERA as contas que ele mesmo lançou; as dos outros ele só vê
drop policy if exists "contas: editar" on public.bills;
create policy "contas: editar" on public.bills for update
  using (public.is_member() and public.has_unit(unit) and (employee_id is null or public.is_hr())
         and (public.my_role() <> 'member' or created_by = auth.uid()))
  with check (public.is_member() and public.has_unit(unit) and (employee_id is null or public.is_hr()));

-- Anexos (boletos, notas, comprovantes): todos da equipe veem; só quem paga (Pagador/Administrador) apaga arquivo
drop policy if exists "anexos: apagar" on storage.objects;
create policy "anexos: apagar" on storage.objects for delete to authenticated
  using (bucket_id = 'anexos' and public.is_payer());
