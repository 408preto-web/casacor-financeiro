-- =====================================================================
-- CASACOR — "Acesso à Obra" (para o engenheiro)
-- • O Comprador que vê só o que lança ganha a aba Obra (cronograma, etapas, QR Codes, relatório,
--   quem entrou em cada ambiente) SEM ver as contas a pagar dos outros e SEM ver valores.
-- • A administração liga e desliga em Equipe → "Acesso à Obra".
-- Cole no Supabase em: SQL Editor → New query → Run. Pode rodar mais de uma vez.
-- Rode DEPOIS do supabase-contratos.sql e do supabase-obra-forte.sql.
-- =====================================================================

alter table public.members add column if not exists can_obra boolean not null default false;

-- Quem vê a obra: Pagador, Administrador, Comprador que vê todas as contas, ou quem tem "Acesso à Obra"
create or replace function public.is_obra() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.is_member() and (not public.only_own()
           or (select m.can_obra from public.members m where m.user_id = auth.uid())), false)
$$;
grant execute on function public.is_obra() to authenticated;

-- Etapas e atualizações da obra
drop policy if exists "obra etapas: ver" on public.obra_stages;
create policy "obra etapas: ver" on public.obra_stages for select using (public.is_obra() and public.has_unit(unit));
drop policy if exists "obra etapas: editar" on public.obra_stages;
create policy "obra etapas: editar" on public.obra_stages for all
  using (public.is_obra() and public.has_unit(unit)) with check (public.is_obra() and public.has_unit(unit));
drop policy if exists "obra atualizações: ver" on public.obra_updates;
create policy "obra atualizações: ver" on public.obra_updates for select using (public.is_obra() and public.has_unit(unit));
drop policy if exists "obra atualizações: registrar" on public.obra_updates;
create policy "obra atualizações: registrar" on public.obra_updates for insert with check (public.is_obra() and public.has_unit(unit));

-- Ambientes e entradas da portaria: o engenheiro só VÊ (para o cronograma e os "ambientes parados")
drop policy if exists "ambientes: ver" on public.gate_envs;
create policy "ambientes: ver" on public.gate_envs for select using ((public.is_gate() or public.is_obra()) and public.has_unit(unit));
drop policy if exists "entradas: ver" on public.gate_entries;
create policy "entradas: ver" on public.gate_entries for select using ((public.is_gate() or public.is_obra()) and public.has_unit(unit));

-- Só a administração dá ou tira acessos (função, RH, contratos, obra, franquias)
create or replace function public.members_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.user_id <> old.user_id or new.email <> old.email then
    raise exception 'não é possível alterar o usuário ou o e-mail';
  end if;
  if new.role is distinct from old.role or new.units is distinct from old.units or new.can_hr is distinct from old.can_hr
     or new.only_own is distinct from old.only_own or new.see_all is distinct from old.see_all
     or new.can_contracts is distinct from old.can_contracts or new.can_obra is distinct from old.can_obra then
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

-- Confere: deve mostrar 1 linha (members.can_obra)
select table_name, column_name from information_schema.columns
where table_schema = 'public' and table_name = 'members' and column_name = 'can_obra';
