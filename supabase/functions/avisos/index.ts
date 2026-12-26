// =====================================================================
// CASACOR — função "avisos" (Supabase Edge Function)
// Manda notificação no celular de quem ativou os avisos no app.
// Como criar: Supabase → Edge Functions → Deploy a new function → Via Editor →
//   nome: avisos → cole este arquivo → Deploy.
//   Depois, em Details/Settings da função, DESLIGUE "Enforce JWT verification" (Verify JWT).
// Também avisa a obra: etapas atrasadas e ambientes parados (Portaria sem ninguém há 3+ dias).
// E as entregas dos contratos: contrato novo com entregas (?novas=1, chamado pelo app) e, às 8h, as atrasadas/próximas.
// Ela é chamada: todo dia às 8h pelo agendamento (supabase-avisos.sql), pelo app para
// preparar as chaves (?setup=1) e para o aviso de teste (?test=1).
// =====================================================================
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-cron-secret', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const brl = (c: number) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const ymd = (d: Date) => new Date(d.getTime() - 3 * 3600e3).toISOString().slice(0, 10); // horário de Fortaleza
const cents = (v: unknown) => Math.round(Number(v || 0) * 100);

async function keys() {
  const { data } = await db.from('push_config').select('*').eq('id', 1).single();
  if (data?.public_key && data?.private_key) return data;
  const k = webpush.generateVAPIDKeys();
  await db.from('push_config').update({ public_key: k.publicKey, private_key: k.privateKey }).eq('id', 1);
  return { ...data, public_key: k.publicKey, private_key: k.privateKey };
}

async function send(cfg: any, sub: any, payload: object) {
  webpush.setVapidDetails('mailto:avisos@casacor.app', cfg.public_key, cfg.private_key);
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), { TTL: 6 * 3600 });
    return true;
  } catch (e: any) {
    if (e?.statusCode === 404 || e?.statusCode === 410) await db.from('push_subs').delete().eq('id', sub.id); // aparelho desativado
    return false;
  }
}

/** Obra de uma franquia (edição mais nova): etapas atrasadas e ambientes parados (Portaria sem ninguém há 3+ dias). */
function obraNotice(u: string, ob: any, today: string): string {
  if (!ob) return '';
  const envs = (ob.envs || []).filter((e: any) => (e.unit || 'ce') === u && e.active);
  if (!envs.length) return '';
  const ed = [...new Set(envs.map((e: any) => String(e.edition || '')))].sort().reverse()[0] as string;
  const mine = envs.filter((e: any) => String(e.edition || '') === ed);
  const num = (e: any) => e.number || e.name;
  const stOf = (id: any) => (ob.stages || []).filter((s: any) => String(s.env_id) === String(id));
  const late = (s: any) => s.status !== 'done' && s.end_date && s.end_date < today;
  const shouldStart = (s: any) => s.status === 'todo' && s.start_date && s.start_date <= today;
  const lateEnvs = mine.filter((e: any) => stOf(e.id).some(late));
  const lateCount = mine.reduce((a: number, e: any) => a + stOf(e.id).filter(late).length, 0);
  const gate = (ob.gate || []).filter((g: any) => (g.unit || 'ce') === u);
  const day = (iso: string) => ymd(new Date(iso));
  const lim = ymd(new Date(Date.parse(today + 'T12:00:00Z') - 2 * 864e5)); // hoje e os 2 dias anteriores
  const idle = gate.length ? mine.filter((e: any) => stOf(e.id).some((s: any) => s.status === 'doing' || late(s) || shouldStart(s))
    && !gate.some((g: any) => String(g.env_id) === String(e.id) && day(g.entered_at) >= lim)) : [];
  const parts = [
    lateCount ? `${lateCount} etapa(s) atrasada(s) (amb. ${lateEnvs.map(num).join(', ')})` : '',
    idle.length ? `${idle.length} ambiente(s) parado(s) há 3+ dias (amb. ${idle.map(num).join(', ')})` : '',
  ].filter(Boolean);
  return parts.length ? `🏗️ Obra${ed ? ' ' + ed : ''}: ${parts.join(' · ')}` : '';
}

/** Entregas aos clientes (contratos): atrasadas e que vencem em 3 dias — para o responsável e para quem tem Acesso às Entregas. */
function delivNotice(m: any, u: string, dv: any, today: string): string {
  if (!dv) return '';
  const staff = m.can_deliveries && ['member', 'payer'].includes(m.role);
  const lim = ymd(new Date(Date.parse(today + 'T12:00:00Z') + 3 * 864e5));
  const name = (id: any) => { const c = (dv.contracts || []).find((x: any) => x.id === id); return c ? c.brand || c.client : ''; };
  const mine = (dv.items || []).filter((d: any) => (d.unit || 'ce') === u && d.status === 'todo' && d.due_date
    && (d.owner_id === m.user_id || (staff && d.party !== 'cliente'))
    && (dv.contracts || []).some((c: any) => c.id === d.contract_id && c.status !== 'cancelled'));
  const late = mine.filter((d: any) => d.due_date < today), soon = mine.filter((d: any) => d.due_date >= today && d.due_date <= lim);
  if (!late.length && !soon.length) return '';
  const ex = [...late, ...soon].slice(0, 3).map((d: any) => `${d.title} (${name(d.contract_id)})`).join('; ');
  return `📋 Entregas: ${late.length ? `${late.length} atrasada(s)` : ''}${late.length && soon.length ? ' · ' : ''}${soon.length ? `${soon.length} vence(m) em 3 dias` : ''} — ${ex}`;
}

/** Mensagens do dia para uma pessoa (pela função e pelas franquias dela). */
function noticesFor(m: any, bills: any[], units: any[], employees: any[], today: string, ob: any = null, dv: any = null, skips: any[] = []) {
  const out: string[] = [];
  const myUnits: string[] = Array.isArray(m.units) && m.units.length ? m.units : ['ce'];
  const uname = (c: string) => units.find((u) => u.code === c)?.name || c;
  const payer = ['payer', 'admin'].includes(m.role);
  const tomorrow = ymd(new Date(Date.parse(today + 'T12:00:00Z') + 864e5));
  for (const u of myUnits) {
    const mine = bills.filter((b) => (b.unit || 'ce') === u && b.status === 'pending');
    const appr = mine.filter((b) => !b.approval || b.approval === 'approved');
    const tag = myUnits.length > 1 ? `${uname(u)}: ` : '';
    if (payer) {
      const late = appr.filter((b) => b.due_date < today), now = appr.filter((b) => b.due_date === today), tom = appr.filter((b) => b.due_date === tomorrow);
      const sum = (l: any[]) => brl(l.reduce((s, b) => s + cents(b.amount), 0));
      const parts = [late.length ? `${late.length} atrasada(s) (${sum(late)})` : '', now.length ? `${now.length} vence(m) hoje (${sum(now)})` : '', tom.length ? `${tom.length} vence(m) amanhã (${sum(tom)})` : ''].filter(Boolean);
      if (parts.length) out.push(`${tag}${parts.join(' · ')}`);
      const req = mine.filter((b) => b.approval === 'requested');
      if (req.length) out.push(`${tag}${req.length} solicitação(ões) de compra para aprovar (${sum(req)})`);
    }
    // Obra: quem vê a obra no app (comprador que vê só o que lança não recebe)
    if (['payer', 'admin'].includes(m.role) || (m.role === 'member' && (m.see_all || m.only_own === undefined || m.can_obra))) {
      const o = obraNotice(u, ob, today); if (o) out.push(`${tag}${o}`);
    }
    const dn = delivNotice(m, u, dv, today); if (dn) out.push(`${tag}${dn}`);
    const hr = m.role === 'admin' || m.can_hr;
    const day = Number(today.slice(8)); const ym = today.slice(0, 7);
    if (hr && [13, 14, 28, 29].includes(day)) {
      const t = day <= 14 ? 'M15' : 'M30'; const ref = t === 'M15' ? `${ym}-15` : `${ym}-${Math.min(30, new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0)).getUTCDate())}`;
      // 100% no dia 15 = não recebe no dia 30 nesta franquia (e 0% = não recebe no dia 15)
      const pct = (e: any) => Number(e.first_pay_percent ?? 50);
      const monthly = employees.filter((e) => (e.unit || 'ce') === u && e.pay_type === 'monthly' && e.status === 'active' && e.admission_date <= ref
        && !(t === 'M30' && pct(e) >= 100) && !(t === 'M15' && pct(e) <= 0));
      const done = new Set(bills.filter((b) => (b.payroll_ref || '').endsWith(`:${t}:${ref}`)).map((b) => b.payroll_ref.split(':')[0]));
      // "Não recebe nesta data" (férias, afastamento…) marcado na folha
      skips.filter((s: any) => String(s.ref || '').endsWith(`:${t}:${ref}`)).forEach((s: any) => done.add(String(s.ref).split(':')[0]));
      const missing = monthly.filter((e) => !done.has(e.id));
      if (missing.length) out.push(`${tag}folha do dia ${t === 'M15' ? '15' : '30'} ainda não gerada (${missing.length} funcionário(s))`);
    }
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const url = new URL(req.url);
  const cfg = await keys();

  // Prepara as chaves (o app chama ao ativar os avisos)
  if (url.searchParams.has('setup')) return json({ ok: true, publicKey: cfg.public_key });

  // Aviso de teste para a própria pessoa
  if (url.searchParams.has('test')) {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: u } = await db.auth.getUser(token);
    if (!u?.user) return json({ error: 'faça login' }, 401);
    const { data: subs } = await db.from('push_subs').select('*').eq('user_id', u.user.id);
    let n = 0; for (const s of subs || []) if (await send(cfg, s, { title: 'CASACOR — teste', body: 'Os avisos estão funcionando neste aparelho ✅', url: './' })) n++;
    return json({ ok: true, sent: n });
  }

  // Contrato novo com entregas: avisa o responsável (o app chama logo depois de cadastrar)
  if (url.searchParams.has('novas')) {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: u } = await db.auth.getUser(token);
    if (!u?.user) return json({ error: 'faça login' }, 401);
    const { data: me } = await db.from('members').select('role,units').eq('user_id', u.user.id).single();
    if (!me || ['pending', 'blocked', 'gate'].includes(me.role)) return json({ error: 'sem acesso' }, 403);
    const { data: items } = await db.from('deliverables').select('id,unit,contract_id,owner_id,title,due_date').eq('notified', false);
    const myU: string[] = Array.isArray(me.units) && me.units.length ? me.units : ['ce'];
    const list = (items || []).filter((d: any) => me.role === 'admin' || myU.includes(d.unit || 'ce'));
    if (!list.length) return json({ ok: true, sent: 0 });
    const { data: cs } = await db.from('contracts').select('id,client,brand').in('id', [...new Set(list.map((d: any) => d.contract_id))]);
    const { data: staff } = await db.from('members').select('user_id,role,units,can_deliveries').eq('can_deliveries', true);
    const groups = new Map<string, any[]>(); // pessoa → entregas
    for (const d of list) {
      const to = d.owner_id ? [d.owner_id] : (staff || []).filter((s: any) => ['member', 'payer'].includes(s.role) && (s.units || ['ce']).includes(d.unit || 'ce')).map((s: any) => s.user_id);
      for (const t of to) groups.set(t, [...(groups.get(t) || []), d]);
    }
    let n = 0;
    for (const [uid, ds] of groups) {
      const { data: subs } = await db.from('push_subs').select('*').eq('user_id', uid);
      const byC = new Map<string, number>(); ds.forEach((d: any) => byC.set(d.contract_id, (byC.get(d.contract_id) || 0) + 1));
      const body = [...byC].map(([cid, k]) => { const c = (cs || []).find((x: any) => x.id === cid); return `${c?.brand || c?.client || 'Contrato'}: ${k} entrega(s) para fazer`; }).join('\n');
      for (const s of subs || []) if (await send(cfg, s, { title: '📋 Novo contrato — entregas para você', body, url: './' })) n++;
    }
    await db.from('deliverables').update({ notified: true }).in('id', list.map((d: any) => d.id));
    return json({ ok: true, sent: n });
  }

  // Envio diário (agendamento)
  if (req.headers.get('x-cron-secret') !== cfg.cron_secret) return json({ error: 'não autorizado' }, 401);
  const today = ymd(new Date());
  const [{ data: subs }, { data: members }, { data: bills }, { data: units }, { data: employees }] = await Promise.all([
    db.from('push_subs').select('*'), db.from('members').select('*'),
    db.from('bills').select('id,unit,status,approval,amount,due_date,payroll_ref,employee_id').neq('status', 'cancelled'),
    db.from('units').select('*'), db.from('employees').select('id,unit,pay_type,status,admission_date,first_pay_percent'),
  ]);
  // Obra (se a parte de obra estiver ativa): ambientes, etapas e entradas da portaria dos últimos 3 dias
  let ob: any = null;
  try {
    const since = new Date(Date.parse(today + 'T03:00:00Z') - 2 * 864e5).toISOString();
    const [e1, s1, g1] = await Promise.all([
      db.from('gate_envs').select('*'), db.from('obra_stages').select('env_id,status,start_date,end_date'),
      db.from('gate_entries').select('unit,env_id,entered_at').gte('entered_at', since),
    ]);
    if (!e1.error && !s1.error) ob = { envs: e1.data, stages: s1.data, gate: g1.error ? [] : g1.data };
  } catch { ob = null; }
  // Entregas dos contratos (se a parte de entregas estiver ativa)
  let dv: any = null;
  try {
    const [d1, c1] = await Promise.all([
      db.from('deliverables').select('unit,contract_id,owner_id,party,title,due_date,status').eq('status', 'todo'),
      db.from('contracts').select('id,client,brand,status'),
    ]);
    if (!d1.error && !c1.error) dv = { items: d1.data, contracts: c1.data };
  } catch { dv = null; }
  // Folha: quem foi marcado como "não recebe nesta data" (se a tabela existir)
  let skips: any[] = [];
  try { const r = await db.from('payroll_skips').select('ref'); if (!r.error) skips = r.data || []; } catch { skips = []; }
  let sent = 0;
  for (const m of members || []) {
    const mySubs = (subs || []).filter((s: any) => s.user_id === m.user_id); if (!mySubs.length) continue;
    const lines = noticesFor(m, bills || [], units || [], employees || [], today, ob, dv, skips); if (!lines.length) continue;
    for (const s of mySubs) if (await send(cfg, s, { title: 'CASACOR — avisos de hoje', body: lines.join('\n'), url: './' })) sent++;
  }
  return json({ ok: true, sent });
});
