-- =====================================================================
-- CASACOR Piauí 2027 — ambientes do masterplan (versão preliminar V03)
-- • Cria o campo "Edição" nos ambientes da portaria (os antigos ficam como estão).
-- • Cadastra os 27 ambientes na franquia Piauí, edição 2027 (arquiteto, telefone e e-mail em branco).
-- Cole no Supabase em: SQL Editor → New query → Run. Pode rodar mais de uma vez (não duplica).
-- =====================================================================
alter table public.gate_envs add column if not exists edition text not null default '';

insert into public.gate_envs (unit, edition, number, name, architect)
select 'pi', '2027', v.number, v.name, ''
from (values
  ('01', 'Fachada e Desembarque'),
  ('02', 'Bilheteria'),
  ('03', 'Living'),
  ('04', 'Home Cinema'),
  ('05', 'Lavabo'),
  ('06', 'Sala de Jantar / Adega'),
  ('07', 'Cozinha'),
  ('08', 'Estar Íntimo'),
  ('09', 'Suíte de Hóspedes'),
  ('10', 'Suíte de Casal'),
  ('11', 'Suíte Filho'),
  ('12', 'Suíte Filha'),
  ('13', 'Quarto de Bebê'),
  ('14', 'Escritório'),
  ('15', 'SPA'),
  ('16', 'Cozinha Gourmet'),
  ('17', 'Praça'),
  ('18', 'Café'),
  ('19', 'Restaurante'),
  ('20', 'Loja'),
  ('21', 'Bar'),
  ('22', 'Jardim/Praça'),
  ('23', 'SEBRAE'),
  ('24', 'Loft'),
  ('25', 'Ótica'),
  ('26', 'Lavabos'),
  ('27', 'Bar Secreto')
) as v(number, name)
where not exists (
  select 1 from public.gate_envs x where x.unit = 'pi' and x.edition = '2027' and x.number = v.number
);

-- Confere: deve mostrar 27
select count(*) as ambientes_piaui_2027 from public.gate_envs where unit = 'pi' and edition = '2027';
