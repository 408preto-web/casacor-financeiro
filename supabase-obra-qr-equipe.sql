-- =====================================================================
-- CASACOR — QR Code da obra só para a equipe da obra
-- • Antes: qualquer pessoa que lia o QR podia atualizar a etapa (só digitando o nome).
-- • Agora: precisa entrar com login de quem vê a obra (Administrador, Pagador, Comprador que vê
--   todas as contas ou quem tem "Acesso à Obra" — o engenheiro). O nome vem do login.
-- • Quem não tem acesso (ex.: arquiteto) vê o aviso para falar com a administração CASACOR.
-- Cole no Supabase em: SQL Editor → New query → Run. Pode rodar mais de uma vez.
-- Rode DEPOIS do supabase-acesso-obra.sql.
-- =====================================================================

create or replace function public.obra_info(p_token uuid) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  e public.gate_envs;
begin
  if auth.uid() is null then
    raise exception 'Entre com o seu login da equipe para atualizar a obra.';
  end if;
  select * into e from public.gate_envs where qr_token = p_token and active;
  if not found then
    raise exception 'QR Code inválido ou ambiente desativado.';
  end if;
  if not (public.is_obra() and public.has_unit(e.unit)) then
    raise exception 'Só a equipe da obra atualiza por aqui. Fale com a administração CASACOR.';
  end if;
  return json_build_object(
    'me', (select name from public.members where user_id = auth.uid()),
    'unit', (select name from public.units where code = e.unit),
    'env', json_build_object('id', e.id, 'number', e.number, 'name', e.name, 'architect', e.architect),
    'stages', coalesce((select json_agg(s order by s.sort, s.start_date nulls last, s.name)
                          from (select id, name, sort, start_date, end_date, status, progress, updated_at, updated_by
                                  from public.obra_stages where env_id = e.id) s), '[]'::json),
    'recent', coalesce((select json_agg(u order by u.created_at desc)
                          from (select u.created_at, u.author, u.status, u.progress, u.note, st.name as stage
                                  from public.obra_updates u left join public.obra_stages st on st.id = u.stage_id
                                 where u.env_id = e.id order by u.created_at desc limit 6) u), '[]'::json));
end;
$$;

create or replace function public.obra_post(p_token uuid, p_stage uuid, p_status text, p_progress int,
                                            p_note text, p_author text, p_photos jsonb default '[]'::jsonb) returns json
language plpgsql security definer set search_path = public as $$
declare
  e public.gate_envs;
  s public.obra_stages;
  who text;
  ph jsonb := coalesce(p_photos, '[]'::jsonb);
begin
  if auth.uid() is null then raise exception 'Entre com o seu login da equipe para atualizar a obra.'; end if;
  select * into e from public.gate_envs where qr_token = p_token and active;
  if not found then raise exception 'QR Code inválido ou ambiente desativado.'; end if;
  if not (public.is_obra() and public.has_unit(e.unit)) then
    raise exception 'Só a equipe da obra atualiza por aqui. Fale com a administração CASACOR.';
  end if;
  select * into s from public.obra_stages where id = p_stage and env_id = e.id for update;
  if not found then raise exception 'Etapa não encontrada neste ambiente.'; end if;
  if p_status not in ('todo', 'doing', 'done', 'blocked') then raise exception 'Situação inválida.'; end if;
  if length(coalesce(p_note, '')) > 600 then raise exception 'Observação muito longa.'; end if;
  if jsonb_typeof(ph) <> 'array' or jsonb_array_length(ph) > 3
     or exists (select 1 from jsonb_array_elements_text(ph) x where x not like p_token::text || '/%') then
    raise exception 'Fotos inválidas.';
  end if;
  -- o nome é o do login (não dá para se passar por outra pessoa)
  select left(coalesce(nullif(trim(name), ''), email), 60) into who from public.members where user_id = auth.uid();
  update public.obra_stages
     set status = p_status,
         progress = case when p_status = 'done' then 100 when p_status = 'todo' then 0
                         when p_progress is null then progress else greatest(0, least(100, p_progress)) end,
         updated_at = now(), updated_by = who
   where id = s.id returning * into s;
  insert into public.obra_updates (unit, env_id, stage_id, author, created_by, status, progress, note, photos, via)
  values (e.unit, e.id, s.id, who, auth.uid(), p_status, s.progress, trim(coalesce(p_note, '')),
          (select coalesce(jsonb_agg(jsonb_build_object('path', x, 'bucket', 'obra')), '[]'::jsonb) from jsonb_array_elements_text(ph) x),
          'qr-login');
  return json_build_object('id', s.id, 'status', s.status, 'progress', s.progress);
end;
$$;

-- Sem login não roda mais
revoke execute on function public.obra_info(uuid), public.obra_post(uuid, uuid, text, int, text, text, jsonb) from public, anon;
grant execute on function public.obra_info(uuid), public.obra_post(uuid, uuid, text, int, text, text, jsonb) to authenticated;

-- Fotos pelo QR: só quem é da equipe da obra
drop policy if exists "obra: enviar foto pelo QR" on storage.objects;
create policy "obra: enviar foto pelo QR" on storage.objects for insert to authenticated
  with check (bucket_id = 'obra' and public.is_obra() and public.obra_token_ok(split_part(name, '/', 1)));

-- Confere: deve mostrar 1 linha com "pronto"
select 'pronto' as qr_so_equipe
where not has_function_privilege('anon', 'public.obra_post(uuid, uuid, text, int, text, text, jsonb)', 'execute');
