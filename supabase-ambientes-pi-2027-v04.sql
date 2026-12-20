-- =====================================================================
-- CASACOR Piauí 2027 — atualiza os ambientes para o MASTERPLAN V04 (28 ambientes)
-- • Renumera e renomeia os ambientes que já existem (não apaga: mantém arquiteto, etapas, portaria e QR).
-- • Cria os novos: 03 Casa e 05 Sala de Som e Adega.
-- • "Estar Íntimo" (saiu da V04) fica desativado (não apaga nada que estiver ligado a ele).
-- Cole no Supabase em: SQL Editor → New query → Run. Pode rodar mais de uma vez.
-- =====================================================================

-- 1) Renumera/renomeia pelo nome atual (V03 → V04)
with m(antigo, numero, nome) as (values
  ('fachada e desembarque',  '01', 'Fachada e Desembarque'),
  ('bilheteria',             '02', 'Bilheteria'),
  ('living',                 '04', 'Living'),
  ('lavabo',                 '06', 'Lavabo'),
  ('sala de jantar / adega', '07', 'Sala de Jantar'),
  ('sala de jantar',         '07', 'Sala de Jantar'),
  ('cozinha',                '08', 'Cozinha e Área de Serviço'),
  ('cozinha e área de serviço', '08', 'Cozinha e Área de Serviço'),
  ('home cinema',            '09', 'Home Cinema'),
  ('suíte de hóspedes',      '10', 'Suíte de Hóspedes'),
  ('suíte de casal',         '11', 'Suíte de Casal'),
  ('suíte filho',            '12', 'Suíte Filho/a'),
  ('suíte filha',            '13', 'Suíte Filho/a'),
  ('quarto de bebê',         '14', 'Quarto de Bebê'),
  ('escritório',             '15', 'Escritório'),
  ('spa',                    '16', 'SPA'),
  ('cozinha gourmet',        '17', 'Cozinha Gourmet'),
  ('praça',                  '18', 'Praça'),
  ('café',                   '19', 'Café'),
  ('restaurante',            '20', 'Restaurante'),
  ('loja',                   '21', 'Loja'),
  ('bar',                    '22', 'Bar'),
  ('jardim/praça',           '23', 'Jardim/Praça'),
  ('sebrae',                 '24', 'SEBRAE'),
  ('loft',                   '25', 'Loft'),
  ('ótica',                  '26', 'Ótica'),
  ('lavabos',                '27', 'Lavabos'),
  ('bar secreto',            '28', 'Bar Secreto')
)
update public.gate_envs g
set number = m.numero, name = m.nome, active = true
from m
where g.unit = 'pi' and g.edition = '2027' and lower(trim(g.name)) = m.antigo
  and not (lower(trim(g.name)) = 'suíte filho/a');

-- as duas "Suíte Filho/a" já renomeadas: não mexe de novo (12 e 13 continuam como estão)

-- 2) Novos ambientes da V04
insert into public.gate_envs (unit, edition, number, name, architect)
select 'pi', '2027', v.numero, v.nome, ''
from (values ('03', 'Casa'), ('05', 'Sala de Som e Adega')) as v(numero, nome)
where not exists (select 1 from public.gate_envs x where x.unit = 'pi' and x.edition = '2027' and lower(trim(x.name)) = lower(v.nome));

-- 3) Saiu da V04: desativa (não apaga)
update public.gate_envs set active = false
where unit = 'pi' and edition = '2027' and lower(trim(name)) = 'estar íntimo';

-- Confere: deve mostrar 28 ambientes ativos, de 01 a 28, sem número repetido
select number as numero, name as ambiente, architect as arquiteto
from public.gate_envs where unit = 'pi' and edition = '2027' and active
order by number;
