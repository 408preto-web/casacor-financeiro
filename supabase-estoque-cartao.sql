-- =====================================================================
-- CASACOR — Estoque: compra no CARTÃO entra no estoque na hora
-- (o material já foi entregue; a fatura é paga depois).
-- Outras formas (Pix, boleto, transferência…) continuam entrando quando a conta é paga.
-- Cole no Supabase em: SQL Editor → New query → Run. Pode rodar mais de uma vez.
-- Rode DEPOIS do supabase-estoque.sql.
-- =====================================================================

create or replace function public.stock_from_bill() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  appr   text    := coalesce(to_jsonb(new) ->> 'approval', 'approved');
  should boolean := new.status = 'paid'
                    or (new.method = 'cartao' and new.status = 'pending' and appr = 'approved');
  had    boolean := exists (select 1 from public.stock_moves where bill_id = new.id and kind = 'in');
begin
  if should and not had then
    insert into public.stock_moves (unit, item_id, kind, qty, date, bill_id, note, created_by)
    select new.unit, i.id, 'in', (x ->> 'qty')::numeric,
           case when new.method = 'cartao' then coalesce(new.purchase_date, new.paid_at, current_date)
                else coalesce(new.paid_at, current_date) end,
           new.id, 'Compra: ' || new.supplier, new.created_by
      from jsonb_array_elements(coalesce(new.items, '[]'::jsonb)) x
      join public.stock_items i on i.id::text = x ->> 'item_id' and i.unit = new.unit
     where coalesce((x ->> 'qty')::numeric, 0) > 0;
  elsif not should and had then   -- cancelada, recusada, desmarcada como paga (fora do cartão)…
    delete from public.stock_moves where bill_id = new.id and kind = 'in';
  end if;
  return new;
end;
$$;

drop trigger if exists stock_from_bill on public.bills;
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'bills' and column_name = 'approval') then
    execute 'create trigger stock_from_bill after insert or update of status, method, approval on public.bills for each row execute function public.stock_from_bill()';
  else
    execute 'create trigger stock_from_bill after insert or update of status, method on public.bills for each row execute function public.stock_from_bill()';
  end if;
end $$;

-- Compras no cartão já lançadas (ainda "a chegar"): entram no estoque agora
insert into public.stock_moves (unit, item_id, kind, qty, date, bill_id, note, created_by)
select b.unit, i.id, 'in', (x ->> 'qty')::numeric, coalesce(b.purchase_date, current_date), b.id, 'Compra: ' || b.supplier, b.created_by
  from public.bills b
  cross join lateral jsonb_array_elements(coalesce(b.items, '[]'::jsonb)) x
  join public.stock_items i on i.id::text = x ->> 'item_id' and i.unit = b.unit
 where b.method = 'cartao' and b.status = 'pending'
   and coalesce(to_jsonb(b) ->> 'approval', 'approved') = 'approved'
   and coalesce((x ->> 'qty')::numeric, 0) > 0
   and not exists (select 1 from public.stock_moves m where m.bill_id = b.id and m.kind = 'in');
