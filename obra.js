'use strict';

/* =========================================================
   Obra — cronograma por ambiente (os mesmos ambientes da Portaria),
   QR Code em cada ambiente e atualização pelo celular de quem está na obra.
   - Equipe (login): monta etapas e datas, vê o cronograma, imprime os QR Codes.
   - Quem escaneia o QR (equipe da obra, com login): informa o andamento das etapas daquele ambiente.
   Usa as funções e o estado globais de app.js / portaria.js.
   ========================================================= */

const STAGE_TEMPLATES = ['Demolição / retirada', 'Alvenaria', 'Instalações elétricas', 'Instalações hidráulicas', 'Nivelamento de piso',
  'Assentamento de piso', 'Gesso / forro', 'Pintura', 'Marcenaria', 'Serralheria / vidros', 'Iluminação', 'Limpeza fina', 'Decoração / montagem', 'Entrega do ambiente'];
const STAGE_STATUS = {
  todo: { label: 'Não começou', icon: '⏳' },
  doing: { label: 'Em andamento', icon: '🔨' },
  done: { label: 'Concluído', icon: '✅' },
  blocked: { label: 'Parado', icon: '⛔' },
};
// Botões grandes do QR (quem está na obra)
const QR_CHOICES = [
  ['todo', 0, '⏳', 'Não começou'], ['doing', 10, '🔨', 'Começou'], ['doing', 50, '🌗', 'Metade'],
  ['doing', 80, '🔜', 'Quase pronto'], ['done', 100, '✅', 'Concluído'], ['blocked', null, '⛔', 'Parado / problema'],
];
const QR_LIB = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
const oui = { tab: 'cron', open: {}, envF: '', ed: null };

/* Quem vê a obra: Pagador, Administrador, Comprador que vê todas, ou quem tem "Acesso à Obra" (engenheiro: sem contas e sem valores). */
const canObra = () => (['member', 'payer', 'admin'].includes(state.me?.role) && !ownOnly()) || (state.me?.role === 'member' && !!state.me?.can_obra);
const bySortStage = (a, b) => (a.sort - b.sort) || String(a.start_date || '9').localeCompare(String(b.start_date || '9')) || a.name.localeCompare(b.name);
const stagesOf = (envId) => (state.obraStages || []).filter((s) => String(s.env_id) === String(envId)).sort(bySortStage);
/* Edição da obra (2026, 2027…): vem do campo "Edição" dos ambientes da Portaria. */
const obraEditions = () => [...new Set(envsSorted().map((e) => String(e.edition || '')))].sort().reverse();
function curEd() {
  const eds = obraEditions();
  if (oui.ed == null || !eds.includes(oui.ed)) oui.ed = eds.find((x) => x) ?? eds[0] ?? '';
  return oui.ed;
}
const msEdOk = (m) => !('edition' in m) || String(m.edition || '') === curEd();
const milestones = () => (state.obraStages || []).filter((s) => s.env_id == null && msEdOk(s)).sort((a, b) => String(a.start_date || '').localeCompare(String(b.start_date || '')));
const stagePct = (s) => (s.status === 'done' ? 100 : Number(s.progress) || 0);
const stageLate = (s) => s.status !== 'done' && s.end_date && s.end_date < todayISO();
const stageShouldStart = (s) => s.status === 'todo' && s.start_date && s.start_date <= todayISO() && !stageLate(s);
function envProgress(envId) { const st = stagesOf(envId); return st.length ? Math.round(st.reduce((a, s) => a + stagePct(s), 0) / st.length) : null; }
const obraEnvs = () => envsSorted().filter((e) => String(e.edition || '') === curEd());
const shortD = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '');
const qrUrl = (env) => `${location.origin}${location.pathname}#obra=${env.qr_token}`;
const statusChip = (s) => `<span class="st-chip ${stageLate(s) ? 'late' : s.status}">${STAGE_STATUS[s.status].icon} ${stageLate(s) ? 'Atrasada' : STAGE_STATUS[s.status].label}${s.status === 'doing' && s.progress ? ` ${s.progress}%` : ''}</span>`;

/* ---------- Carregamento ---------- */
async function loadObra() {
  state.obraStages = state.obraStages || []; state.obraUpdates = state.obraUpdates || [];
  if (!canObra()) return;
  try {
    const [st, up] = await Promise.all([
      api.select('obra_stages', 'select=*&order=sort,start_date'),
      api.select('obra_updates', 'select=*&order=created_at.desc&limit=200'),
    ]);
    Object.assign(state, { obraStages: st, obraUpdates: up, obraMissing: false });
  } catch (e) {
    if (/não foi configurado/.test(e.message)) state.obraMissing = true; else throw e;
  }
  // Engenheiro com "Acesso à Obra" não tem a Portaria: carrega só os ambientes
  if (!canGate()) {
    try { state.gateEnvs = await api.select('gate_envs', 'select=*'); } catch { state.gateEnvs = []; }
  }
  // Quem entrou em cada ambiente (Portaria), para cruzar com o cronograma
  try {
    state.obraGate = await api.select('gate_entries', `select=env_id,person_id,entered_at&entered_at=gte.${startOfDayISO(addDaysISO(todayISO(), -13))}&order=entered_at.desc&limit=10000`);
  } catch { state.obraGate = null; }
}

/* ---------- Custo por ambiente (contas com o campo "Ambiente da obra") ---------- */
const costOn = () => isPayer() && (state.bills || []).some((b) => 'env_id' in b);
function envCost(envId) {
  const l = (state.bills || []).filter((b) => String(b.env_id) === String(envId) && b.status !== 'cancelled' && !['requested', 'rejected'].includes(b.approval));
  const paid = l.filter((b) => b.status === 'paid').reduce((a, b) => a + (b.paidCents ?? b.cents), 0);
  const open = l.filter((b) => b.status !== 'paid').reduce((a, b) => a + b.cents, 0);
  return { n: l.length, paid, open, total: paid + open };
}

/* ---------- Portaria × cronograma ---------- */
const PARADO_DIAS = 3; // ambiente com etapa em curso/atrasada e ninguém entrou há N dias
const dayOf = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** Pessoas por ambiente: hoje, nos últimos 7 dias e a última entrada. null = portaria sem uso (não dá para concluir nada). */
function envPeople(envId) {
  const g = state.obraGate; if (!g || !g.length) return null;
  const mine = g.filter((x) => String(x.env_id) === String(envId));
  const today = todayISO(), d7 = addDaysISO(today, -6);
  const uniq = (l) => new Set(l.map((x) => x.person_id)).size;
  return { today: uniq(mine.filter((x) => dayOf(x.entered_at) === today)), week: uniq(mine.filter((x) => dayOf(x.entered_at) >= d7)), last: mine[0] ? dayOf(mine[0].entered_at) : null };
}
/** Ambiente que devia ter gente trabalhando (etapa em andamento, atrasada ou que já devia ter começado) e ninguém entrou há PARADO_DIAS dias. */
function envIdle(envId) {
  const p = envPeople(envId); if (!p) return null;
  const st = stagesOf(envId);
  const active = st.some((s) => s.status === 'doing' || stageLate(s) || stageShouldStart(s));
  if (!active) return null;
  const days = p.last ? dateDiffDays(p.last, todayISO()) : null;
  if (days != null && days < PARADO_DIAS) return null;
  return { days, p };
}
const peopleLine = (envId) => {
  const p = envPeople(envId); if (!p) return '';
  const idle = envIdle(envId);
  return `<div class="small ${idle ? 'neg' : 'muted'}">👷 ${p.today ? `<b>${p.today} pessoa(s) hoje</b>` : 'ninguém hoje'}${p.week ? ` · ${p.week} na semana` : ''}${idle ? ` · ⚠️ ${idle.days == null ? 'ninguém entrou nas últimas 2 semanas' : `ninguém entra há ${idle.days} dias`}` : p.last && !p.today ? ` · última entrada ${shortD(p.last)}` : ''}</div>`;
};
async function reloadObra() { await loadObra(); saveCache(); render(); }

/* ---------- Tela ---------- */
function renderObra() {
  if (state.obraMissing) {
    return `<div class="card"><div class="empty"><div style="font-size:44px">🏗️</div>
      <p>O cronograma da obra ainda não foi ativado no banco de dados.<br>Rode o script <b>supabase-obra.sql</b> no SQL Editor do Supabase.</p></div></div>`;
  }
  const tabs = [['cron', '📅 Cronograma'], ['amb', '🏠 Ambientes'], ['qr', '🔳 QR Codes'], ['upd', '📰 Atualizações']];
  const body = { cron: obraCronograma, amb: obraAmbientes, qr: obraQrTab, upd: obraUpdatesTab }[oui.tab]();
  const eds = obraEditions();
  const edBar = eds.length > 1 ? `<div class="o-eds"><span class="muted small">Edição:</span>${eds.map((x) => `<button type="button" class="btn small ${x === curEd() ? 'primary' : ''}" data-oed="${esc(x)}">${x ? esc(x) : 'sem edição'}</button>`).join('')}</div>` : '';
  return `${edBar}<div class="tabs">${tabs.map(([k, l]) => `<button class="tab ${oui.tab === k ? 'active' : ''}" data-otab="${k}">${l}</button>`).join('')}</div>${body}`;
}

function obraCronograma() {
  const envs = obraEnvs();
  const all = (state.obraStages || []).filter((s) => s.env_id != null && envs.some((e) => String(e.id) === String(s.env_id)));
  if (!envs.length) return '<div class="card"><div class="empty">Cadastre os ambientes em <b>Portaria → Ambientes</b> primeiro.</div></div>';
  const withSt = envs.filter((e) => stagesOf(e.id).length);
  const overall = withSt.length ? Math.round(withSt.reduce((a, e) => a + envProgress(e.id), 0) / withSt.length) : 0;
  const late = all.filter(stageLate); const doing = all.filter((s) => s.status === 'doing'); const done = all.filter((s) => s.status === 'done');
  const blocked = all.filter((s) => s.status === 'blocked'); const shouldStart = all.filter(stageShouldStart);
  const today = todayISO();
  const nowList = all.filter((s) => s.start_date && s.end_date && s.start_date <= today && s.end_date >= today && s.status !== 'done');
  const idle = envs.map((e) => ({ e, i: envIdle(e.id) })).filter((x) => x.i);
  const gateOn = !!(state.obraGate && state.obraGate.length);
  const peopleToday = gateOn ? envs.reduce((a, e) => a + (envPeople(e.id)?.today || 0), 0) : null;
  const envOf = (s) => gEnv(s.env_id);
  const li = (s, extra) => `<li data-oenv="${s.env_id}"><span class="o-li-name"><b>${esc(s.name)}</b> · ${esc(envLabel(envOf(s)))}</span><span>${extra}</span></li>`;
  return `
  <div class="grid cols-4">
    <div class="card stat"><div class="label">Obra concluída</div><div class="value">${overall}%</div><div class="o-bar big"><i style="width:${overall}%"></i></div></div>
    <div class="card stat ${late.length ? 'stat-danger' : ''}"><div class="label">Etapas atrasadas</div><div class="value ${late.length ? 'neg' : ''}">${late.length}</div><div class="sub">${blocked.length ? `${blocked.length} parada(s)` : 'nenhuma parada'}</div></div>
    <div class="card stat"><div class="label">Em andamento</div><div class="value">${doing.length}</div><div class="sub">${shouldStart.length ? `${shouldStart.length} deveria(m) ter começado` : 'tudo no tempo'}</div></div>
    <div class="card stat"><div class="label">Concluídas</div><div class="value pos">${done.length}<small class="muted"> / ${all.length}</small></div><div class="sub">${withSt.length} de ${envs.length} ambientes com cronograma</div></div>
  </div>
  ${costOn() ? (() => { const c = envs.map((e) => ({ e, c: envCost(e.id) })).filter((x) => x.c.n).sort((a, b) => b.c.total - a.c.total); const tot = c.reduce((a, x) => a + x.c.total, 0);
    return c.length ? `<div class="card mt"><h2>💰 Custo por ambiente</h2><p class="muted small" style="margin-top:-6px">Contas lançadas com o campo "Ambiente da obra". Total: <b>${money(tot)}</b></p><ul class="bars">${c.slice(0, 12).map((x) => `<li data-oenv="${x.e.id}"><div class="bar-top"><span>${esc(envLabel(x.e))}</span><b>${money(x.c.total)}</b></div><div class="bar"><div style="width:${(x.c.total / c[0].c.total) * 100}%;background:var(--primary)"></div></div></li>`).join('')}</ul></div>` : ''; })() : ''}
  ${gateOn ? `<div class="grid cols-2 mt">
    <div class="card stat"><div class="label">👷 Na obra hoje (Portaria)</div><div class="value">${peopleToday}</div><div class="sub">${envs.filter((e) => envPeople(e.id)?.today).length} ambiente(s) com gente trabalhando</div></div>
    <div class="card stat ${idle.length ? 'stat-danger' : ''}"><div class="label">Ambientes parados</div><div class="value ${idle.length ? 'neg' : ''}">${idle.length}</div><div class="sub">com etapa para fazer e ninguém entra há ${PARADO_DIAS}+ dias</div></div>
  </div>` : ''}
  ${idle.length ? `<div class="card mt attention"><h2>🚧 Ambientes parados</h2><p class="muted small" style="margin-top:-6px">Têm etapa em andamento, atrasada ou que já devia ter começado, mas a Portaria não registra ninguém entrando.</p><ul class="o-list">
    ${idle.map(({ e, i }) => `<li data-oenv="${e.id}"><span class="o-li-name"><b>${esc(envLabel(e))}</b></span><span class="neg">${i.days == null ? 'ninguém entrou em 2 semanas' : `ninguém entra há ${i.days} dias`}</span></li>`).join('')}</ul></div>` : ''}
  ${late.length || blocked.length || shouldStart.length ? `<div class="card mt attention"><h2>⚠️ Precisa de atenção</h2><ul class="o-list">
    ${late.map((s) => li(s, `<span class="neg">devia terminar ${shortD(s.end_date)}</span> ${statusChip(s)}`)).join('')}
    ${blocked.filter((s) => !stageLate(s)).map((s) => li(s, statusChip(s))).join('')}
    ${shouldStart.map((s) => li(s, `<span class="muted">devia começar ${shortD(s.start_date)}</span>`)).join('')}</ul></div>` : ''}
  ${nowList.length ? `<div class="card mt"><h2>🔨 Deve estar acontecendo hoje</h2><ul class="o-list">${nowList.map((s) => li(s, `<span class="muted">até ${shortD(s.end_date)}</span> ${statusChip(s)}`)).join('')}</ul></div>` : ''}
  <div class="card mt">
    <div class="card-head"><h2>📅 Cronograma</h2><div class="row-actions"><button class="btn small" id="oExpand">${Object.values(oui.open).some(Boolean) ? 'Recolher etapas' : 'Mostrar etapas'}</button><button class="btn small" id="oNewMs">+ Marco</button><button class="btn small" id="oRep">📄 Relatório da semana</button>${canAnalyze() ? '<button class="btn small primary" id="oAI">🤖 Analisar obra</button>' : ''}</div></div>
    ${gantt(envs)}
    <div class="o-legend"><span class="st-chip todo">⏳ Não começou</span><span class="st-chip doing">🔨 Em andamento</span><span class="st-chip done">✅ Concluído</span><span class="st-chip late">Atrasada</span><span class="st-chip blocked">⛔ Parado</span><span class="muted small">Linha vermelha = hoje · toque no ambiente para ver as etapas</span></div>
  </div>
  ${milestones().length ? `<div class="card mt"><h2>🚩 Marcos da obra</h2><ul class="o-list">${milestones().map((m) => `<li data-ms="${m.id}"><span class="o-li-name"><b>${esc(m.name)}</b></span><span>${fmtDate(m.start_date)} ${m.status === 'done' ? '<span class="st-chip done">✅ feito</span>' : m.start_date < today ? '<span class="st-chip late">passou</span>' : `<span class="muted">${dateDiffDays(today, m.start_date)} dia(s)</span>`}</span></li>`).join('')}</ul></div>` : ''}`;
}

function gantt(envs) {
  const ids = new Set(envs.map((e) => String(e.id)));
  const dated = (state.obraStages || []).filter((s) => (s.start_date || s.end_date) && (s.env_id == null ? msEdOk(s) : ids.has(String(s.env_id))));
  if (!dated.length) return '<div class="empty small">Ainda não há datas. Na aba <b>Ambientes</b>, toque em <b>Montar etapas</b> para criar o cronograma de cada ambiente.</div>';
  const today = todayISO();
  let from = dated.reduce((m, s) => [s.start_date, s.end_date].filter(Boolean).reduce((x, d) => (d < x ? d : x), m), today);
  let to = dated.reduce((m, s) => [s.start_date, s.end_date].filter(Boolean).reduce((x, d) => (d > x ? d : x), m), today);
  from = addDaysISO(from, -2); to = addDaysISO(to, 3);
  const days = dateDiffDays(from, to) + 1;
  const pos = (d) => dateDiffDays(from, d);
  const bar = (s, cls = '') => {
    const st = s.start_date || s.end_date; const en = s.end_date || s.start_date;
    if (!st) return '';
    const left = pos(st), w = Math.max(1, dateDiffDays(st, en) + 1);
    return `<div class="gt-bar ${cls} ${stageLate(s) ? 'late' : s.status}" style="left:calc(${left} * var(--dw));width:calc(${w} * var(--dw))" title="${esc(s.name)}: ${shortD(st)} a ${shortD(en)}"><i style="width:${stagePct(s)}%"></i><span>${esc(s.name)}</span></div>`;
  };
  const head = [];
  for (let i = 0; i < days; i++) {
    const d = addDaysISO(from, i); const dt = new Date(d + 'T12:00'); const wd = dt.getDay();
    head.push(`<div class="gt-day ${wd === 0 || wd === 6 ? 'we' : ''} ${d === today ? 'today' : ''}">${d.slice(8) === '01' || i === 0 ? `<b>${dt.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')}</b>` : ''}<span>${Number(d.slice(8))}</span></div>`);
  }
  const todayLine = `<div class="gt-today" style="left:calc(${pos(today)} * var(--dw) + var(--dw) / 2)"></div>`;
  const rows = [];
  const ms = milestones().filter((m) => m.start_date);
  if (ms.length) rows.push(`<div class="gt-row ms"><div class="gt-lab">🚩 Marcos</div><div class="gt-track">${todayLine}${ms.map((m) => `<div class="gt-ms" style="left:calc(${pos(m.start_date)} * var(--dw))" title="${esc(m.name)} — ${fmtDate(m.start_date)}">◆<span>${esc(m.name)}</span></div>`).join('')}</div></div>`);
  for (const e of envs.filter((x) => !oui.envF || String(x.id) === oui.envF)) {
    const st = stagesOf(e.id).filter((s) => s.start_date || s.end_date);
    const pct = envProgress(e.id);
    const anyLate = stagesOf(e.id).some(stageLate);
    const envSpan = st.length ? { start_date: st.reduce((m, s) => (s.start_date && s.start_date < m ? s.start_date : m), st[0].start_date || st[0].end_date), end_date: st.reduce((m, s) => ((s.end_date || s.start_date) > m ? (s.end_date || s.start_date) : m), st[0].end_date || st[0].start_date), status: pct === 100 ? 'done' : pct ? 'doing' : 'todo', progress: pct, name: `${pct ?? 0}%` } : null;
    rows.push(`<div class="gt-row env" data-oexp="${e.id}"><div class="gt-lab"><span class="gt-caret">${oui.open[e.id] ? '▾' : '▸'}</span>${e.number ? `<b class="g-num">${esc(e.number)}</b> ` : ''}${esc(e.name)}${anyLate ? ' <span class="neg">⚠️</span>' : ''}<small>${pct == null ? 'sem etapas' : pct + '%'}</small></div>
      <div class="gt-track">${todayLine}${envSpan ? bar({ ...envSpan, status: anyLate ? envSpan.status : envSpan.status }, 'env') : ''}</div></div>`);
    if (oui.open[e.id]) for (const s of stagesOf(e.id)) rows.push(`<div class="gt-row st" data-oenv="${e.id}"><div class="gt-lab sub">${esc(s.name)}</div><div class="gt-track">${todayLine}${bar(s)}</div></div>`);
  }
  return `<div class="gt-wrap"><div class="gantt" style="--days:${days}"><div class="gt-row head"><div class="gt-lab"></div><div class="gt-track gt-scale">${head.join('')}</div></div>${rows.join('')}</div></div>`;
}

function obraAmbientes() {
  const envs = obraEnvs();
  if (!envs.length) return '<div class="card"><div class="empty">Cadastre os ambientes em <b>Portaria → Ambientes</b> primeiro.</div></div>';
  const noSt = envs.filter((e) => !stagesOf(e.id).length);
  return `${noSt.length ? `<div class="alerts"><div class="alert info"><span class="alert-icon">🧩</span><div class="alert-text"><b>${noSt.length} ambiente(s) sem cronograma.</b> <span class="muted">Monte as etapas de todos de uma vez, com datas distribuídas automaticamente.</span></div><button class="btn small primary" id="oTplAll">Montar etapas</button></div></div>` : ''}
  <div class="o-envs">${envs.map((e) => {
    const st = stagesOf(e.id); const pct = envProgress(e.id);
    const cur = st.filter((s) => s.status === 'doing' || s.status === 'blocked'); const late = st.filter(stageLate);
    const last = (state.obraUpdates || []).find((u) => String(u.env_id) === String(e.id));
    return `<div class="card o-env ${late.length ? 'late' : ''}" data-oedit="${e.id}">
      <div class="o-env-head">${e.number ? `<b class="g-num">${esc(e.number)}</b>` : ''}<div><b>${esc(e.name)}</b><small>${esc(e.architect || '')}</small></div><span class="o-pct">${pct == null ? '—' : pct + '%'}</span></div>
      <div class="o-bar"><i style="width:${pct || 0}%"></i></div>
      <div class="o-env-body">${!st.length ? '<span class="muted">Sem etapas ainda</span>'
        : cur.length ? cur.map((s) => `<div>${statusChip(s)} <b>${esc(s.name)}</b></div>`).join('')
        : st.every((s) => s.status === 'done') ? '<div class="pos"><b>✅ Ambiente concluído</b></div>'
        : `<div class="muted">Próxima: <b>${esc((st.find((s) => s.status === 'todo') || {}).name || '')}</b>${(st.find((s) => s.status === 'todo') || {}).start_date ? ' · ' + shortD(st.find((s) => s.status === 'todo').start_date) : ''}</div>`}
        ${late.length ? `<div class="neg small">⚠️ ${late.length} etapa(s) atrasada(s)</div>` : ''}
        ${peopleLine(e.id)}
        ${costOn() && envCost(e.id).n ? `<div class="small">💰 <b>${money(envCost(e.id).total)}</b> <span class="muted">(${envCost(e.id).n} conta(s)${envCost(e.id).open ? `, ${money(envCost(e.id).open)} a pagar` : ''})</span></div>` : ''}
        ${last ? `<div class="muted small">Última atualização: ${esc(last.author || '—')} · ${new Date(last.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</div>` : ''}</div>
      <div class="row-actions"><button class="btn small primary" data-oedit="${e.id}">${st.length ? 'Etapas e datas' : 'Montar etapas'}</button><button class="btn small" data-oqr="${e.id}">🔳 QR</button></div>
    </div>`;
  }).join('')}</div>`;
}

function obraQrTab() {
  const envs = obraEnvs();
  if (!envs.length) return '<div class="card"><div class="empty">Cadastre os ambientes em <b>Portaria → Ambientes</b> primeiro.</div></div>';
  if (!envs[0].qr_token) return '<div class="card"><div class="empty">Rode o script <b>supabase-obra.sql</b> para gerar os QR Codes.</div></div>';
  return `<div class="card"><div class="card-head"><h2>🔳 QR Codes dos ambientes</h2><button class="btn primary" id="oPrintQr">🖨️ Imprimir todos</button></div>
    <p class="muted">Imprima e cole na entrada de cada ambiente. Quem é da equipe da obra (com "Acesso à Obra" ou administração) aponta a câmera do celular, entra com o login na primeira vez, toca na etapa e diz como está. Quem não é da equipe não consegue alterar nada.
    Cada QR só atualiza o próprio ambiente.</p></div>
    <div class="o-qrs mt">${envs.map((e) => `<div class="card o-qr"><div class="o-qr-img" data-qrsvg="${e.id}"></div>
      <div><b>${e.number ? esc(e.number) + ' · ' : ''}${esc(e.name)}</b><small>${esc(e.architect || '')}</small></div>
      <div class="row-actions"><button class="btn small" data-oprint1="${e.id}">🖨️ Imprimir</button><button class="btn small" data-ocopy="${e.id}">Copiar link</button></div></div>`).join('')}</div>`;
}

function obraUpdatesTab() {
  const ids = new Set(obraEnvs().map((e) => String(e.id)));
  const list = (state.obraUpdates || []).filter((u) => ids.has(String(u.env_id)) && (!oui.envF || String(u.env_id) === oui.envF));
  return `<div class="card filters"><select id="oEnvF"><option value="">Todos os ambientes</option>${obraEnvs().map((e) => `<option value="${e.id}" ${oui.envF === String(e.id) ? 'selected' : ''}>${esc(envLabel(e))}</option>`).join('')}</select></div>
  <div class="card">${list.length ? `<ul class="o-feed">${list.map(updateItem).join('')}</ul>` : '<div class="empty small">Nenhuma atualização ainda. Elas aparecem aqui quando alguém usa o QR Code do ambiente.</div>'}</div>`;
}

function updateItem(u) {
  const s = (state.obraStages || []).find((x) => x.id === u.stage_id); const e = gEnv(u.env_id);
  const st = STAGE_STATUS[u.status];
  return `<li class="o-upd"><div class="o-upd-top"><b>${esc(s?.name || 'Etapa')}</b> · ${esc(envLabel(e))}
      ${st ? `<span class="st-chip ${u.status}">${st.icon} ${st.label}${u.status === 'doing' && u.progress != null ? ' ' + u.progress + '%' : ''}</span>` : ''}</div>
    ${u.note ? `<div class="o-note">“${esc(u.note)}”</div>` : ''}
    ${(u.photos || []).length ? `<div class="o-photos">${u.photos.map((p) => `<button type="button" class="o-ph" data-ophoto="${esc(p.path)}"><img alt="foto" data-obraphoto="${esc(p.path)}"></button>`).join('')}</div>` : ''}
    <div class="muted small">${esc(u.author || '—')} · ${new Date(u.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}${u.via !== 'app' ? ' · pelo QR' : ''}
      ${isAdmin() ? ` · <button type="button" class="link-btn" data-odelupd="${u.id}">apagar</button>` : ''}</div></li>`;
}

/* ---------- Fotos (URLs assinadas, guardadas por alguns minutos) ---------- */
const photoUrlCache = {};
async function fillObraPhotos(root) {
  for (const img of $$('[data-obraphoto]', root)) {
    const p = img.dataset.obraphoto;
    try {
      if (!photoUrlCache[p] || photoUrlCache[p].t < Date.now() - 40 * 60000) photoUrlCache[p] = { u: await api.signedUrl(p, 'obra'), t: Date.now() };
      img.src = photoUrlCache[p].u;
    } catch { img.alt = 'foto indisponível'; }
  }
}

/* ---------- Etapas de um ambiente (editar datas e situação) ---------- */
function openEnvStages(env, draft) {
  const existing = stagesOf(env.id);
  const rows = draft || existing.map((s) => ({ ...s }));
  const ups = (state.obraUpdates || []).filter((u) => String(u.env_id) === String(env.id)).slice(0, 8);
  const others = obraEnvs().filter((e) => String(e.id) !== String(env.id) && stagesOf(e.id).length);
  openModal(`
    <h2>🏠 ${esc(envLabel(env))}</h2>
    <p class="muted" style="margin-top:-6px">Etapas, datas previstas e situação. ${rows.length ? '' : 'Use as etapas padrão ou copie de outro ambiente.'}</p>
    ${!rows.length ? `<div class="row-actions" style="margin-bottom:10px"><button type="button" class="btn primary" id="oTpl1">🧩 Etapas padrão</button>${others.length ? `<select id="oCopyFrom"><option value="">Copiar de outro ambiente…</option>${others.map((e) => `<option value="${e.id}">${esc(envLabel(e))}</option>`).join('')}</select>` : ''}</div>` : ''}
    <div class="o-edit">${rows.map((s, i) => `<div class="o-edit-row" data-i="${i}">
      <input name="n${i}" value="${esc(s.name)}" placeholder="Etapa" required>
      <label><span>Início</span><input type="date" name="s${i}" value="${s.start_date || ''}"></label>
      <label><span>Fim</span><input type="date" name="e${i}" value="${s.end_date || ''}"></label>
      <select name="t${i}">${Object.entries(STAGE_STATUS).map(([k, v]) => `<option value="${k}" ${s.status === k ? 'selected' : ''}>${v.icon} ${v.label}</option>`).join('')}</select>
      <label class="o-pc"><input type="number" name="p${i}" min="0" max="100" step="5" value="${stagePct(s)}"><span>%</span></label>
      <button type="button" class="btn small" data-odel="${i}" title="Remover">✕</button></div>`).join('')}</div>
    <button type="button" class="btn small" id="oAddStage">+ Etapa</button>
    ${ups.length ? `<h3 class="sub-h">Últimas atualizações</h3><ul class="o-feed small">${ups.map(updateItem).join('')}</ul>` : ''}
    <div class="modal-actions"><button type="button" class="btn" data-oqr="${env.id}">🔳 QR</button><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Cancelar</button><button class="btn primary" value="save">Salvar</button></div>`,
  async (action, fd) => {
    const now = readRows(fd, rows);
    for (const r of now) if (r.start_date && r.end_date && r.end_date < r.start_date) { toast(`"${r.name}": o fim é antes do início`); return false; }
    const keep = new Set(now.filter((r) => r.id).map((r) => r.id));
    const removed = existing.filter((s) => !keep.has(s.id));
    if (removed.length && !confirm(`Remover ${removed.length} etapa(s) e o histórico delas?`)) return false;
    for (const s of removed) await api.remove('obra_stages', `id=eq.${s.id}`);
    const inserts = [];
    for (const [i, r] of now.entries()) {
      const data = { name: r.name, start_date: r.start_date || null, end_date: r.end_date || null, status: r.status, progress: r.status === 'done' ? 100 : r.status === 'todo' ? 0 : r.progress, sort: i + 1 };
      const old = existing.find((s) => s.id === r.id);
      if (!old) inserts.push({ ...data, env_id: env.id, updated_by: state.me.name });
      else if (['name', 'start_date', 'end_date', 'status', 'progress', 'sort'].some((k) => String(old[k] ?? '') !== String(data[k] ?? ''))) {
        await api.update('obra_stages', `id=eq.${r.id}`, { ...data, updated_at: new Date().toISOString(), updated_by: state.me.name });
        if (old.status !== data.status || Number(old.progress) !== Number(data.progress)) {
          await api.insert('obra_updates', { env_id: env.id, stage_id: r.id, author: state.me.name, status: data.status, progress: data.progress, note: '', via: 'app' });
        }
      }
    }
    if (inserts.length) await api.insert('obra_stages', inserts);
    toast('Cronograma salvo ✅'); await reloadObra();
  }, () => {
    const keepDraft = () => readRows(new FormData(modalForm), rows);
    $('#oAddStage').addEventListener('click', () => openEnvStages(env, [...keepDraft(), { name: '', start_date: '', end_date: '', status: 'todo', progress: 0 }]));
    $$('[data-odel]', modalForm).forEach((b) => b.addEventListener('click', () => { const d = keepDraft(); d.splice(Number(b.dataset.odel), 1); openEnvStages(env, d); }));
    $('#oTpl1')?.addEventListener('click', () => openStageTemplate([env]));
    $('#oCopyFrom')?.addEventListener('change', (e) => { if (e.target.value) openEnvStages(env, stagesOf(e.target.value).map((s) => ({ name: s.name, start_date: s.start_date, end_date: s.end_date, status: 'todo', progress: 0 }))); });
    $$('[data-oqr]', modalForm).forEach((b) => b.addEventListener('click', () => showEnvQr(env)));
    fillObraPhotos(modalForm);
  });
}
function readRows(fd, rows) {
  return rows.map((r, i) => ({ id: r.id, name: String(fd.get('n' + i) || '').trim(), start_date: fd.get('s' + i) || '', end_date: fd.get('e' + i) || '', status: fd.get('t' + i) || 'todo', progress: Math.max(0, Math.min(100, Number(fd.get('p' + i)) || 0)) }))
    .filter((r) => r.name);
}

/** Etapas padrão: escolhe as etapas e distribui as datas entre o início da obra e a entrega. */
function openStageTemplate(envs) {
  const start = todayISO();
  openModal(`
    <h2>🧩 Montar etapas</h2>
    <p class="muted" style="margin-top:-6px">${envs.length === 1 ? esc(envLabel(envs[0])) : `${envs.length} ambientes sem cronograma`} · desmarque o que não se aplica. Dá para ajustar as datas depois.</p>
    <div class="o-tpl">${STAGE_TEMPLATES.map((n, i) => `<label class="check"><input type="checkbox" name="tpl" value="${i}" ${['Demolição / retirada', 'Serralheria / vidros'].includes(n) ? '' : 'checked'}><span>${esc(n)}</span></label>`).join('')}</div>
    <div class="form-grid">
      <label class="field"><span>Início da obra</span><input type="date" name="from" value="${start}" required></label>
      <label class="field"><span>Entrega dos ambientes</span><input type="date" name="to" value="${addDaysISO(start, 45)}" required></label>
    </div>
    <p class="muted small">As etapas são distribuídas em sequência nesse período (cada uma começa quando a anterior está na metade).</p>
    <div class="modal-actions"><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Cancelar</button><button class="btn primary" value="save">Criar etapas</button></div>`,
  async (action, fd) => {
    const names = fd.getAll('tpl').map((i) => STAGE_TEMPLATES[Number(i)]);
    const from = fd.get('from'), to = fd.get('to');
    if (!names.length) { toast('Marque pelo menos uma etapa'); return false; }
    if (to <= from) { toast('A entrega precisa ser depois do início'); return false; }
    const total = dateDiffDays(from, to) + 1; const n = names.length;
    const len = Math.max(1, Math.round((total * 2) / (n + 1))); // com sobreposição de meia etapa
    const rows = [];
    for (const env of envs) names.forEach((name, i) => {
      const s = addDaysISO(from, Math.round((i * len) / 2)); let e = addDaysISO(s, len - 1); if (e > to) e = to;
      rows.push({ env_id: env.id, name, sort: i + 1, start_date: s < to ? s : to, end_date: e, status: 'todo', progress: 0, updated_by: state.me.name });
    });
    await api.insert('obra_stages', rows);
    toast(`${rows.length} etapa(s) criadas ✅`); await reloadObra();
  });
}

function openMilestone(m) {
  openModal(`<h2>🚩 ${m ? 'Marco da obra' : 'Novo marco'}</h2>
    <div class="form-grid one">
      <label class="field"><span>O quê</span><input name="name" value="${esc(m?.name || '')}" placeholder="Ex.: Entrega aos arquitetos, Abertura do evento" required></label>
      <label class="field"><span>Data</span><input type="date" name="date" value="${m?.start_date || ''}" required></label>
      ${m ? `<label class="check"><input type="checkbox" name="done" ${m.status === 'done' ? 'checked' : ''}><span>Já aconteceu / concluído</span></label>` : ''}
    </div>
    <div class="modal-actions">${m ? '<button class="btn danger" value="delete" formnovalidate>Excluir</button>' : ''}<span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Cancelar</button><button class="btn primary" value="save">Salvar</button></div>`,
  async (action, fd) => {
    if (action === 'delete') { await api.remove('obra_stages', `id=eq.${m.id}`); toast('Marco excluído'); return reloadObra(); }
    const data = { name: fd.get('name').trim(), start_date: fd.get('date'), end_date: fd.get('date'), status: fd.get('done') === 'on' ? 'done' : 'todo', progress: fd.get('done') === 'on' ? 100 : 0, updated_by: state.me.name };
    if (m) await api.update('obra_stages', `id=eq.${m.id}`, data); else await api.insert('obra_stages', { ...data, env_id: null, edition: curEd() }).catch(() => api.insert('obra_stages', { ...data, env_id: null })); // sem a coluna edição (SQL antigo): grava sem
    toast('Marco salvo ✅'); await reloadObra();
  });
}

/* ---------- QR Codes ---------- */
let qrReady = null;
const loadQrLib = () => (qrReady ||= loadScriptOnce(QR_LIB).catch((e) => { qrReady = null; throw e; }));
function qrSvg(text) {
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  return q.createSvgTag(4, 0).replace(/width="\d+px" height="\d+px"/, 'width="100%" height="100%"');
}
async function fillQrCodes(root) {
  const boxes = $$('[data-qrsvg]', root); if (!boxes.length) return;
  try { await loadQrLib(); } catch (e) { boxes.forEach((b) => { b.textContent = 'Sem internet para gerar o QR'; }); return; }
  boxes.forEach((b) => { const env = gEnv(b.dataset.qrsvg); if (env?.qr_token) b.innerHTML = qrSvg(qrUrl(env)); });
}
function showEnvQr(env) {
  openModal(`<h2>🔳 ${esc(envLabel(env))}</h2>
    <div class="o-qr-big" data-qrsvg="${env.id}"></div>
    <p class="muted small" style="text-align:center">Aponte a câmera do celular para atualizar este ambiente.</p>
    <div class="modal-actions"><button type="button" class="btn" id="oCopy1">Copiar link</button><span class="spacer"></span><button type="button" class="btn" id="oPrint1">🖨️ Imprimir</button><button class="btn primary" value="cancel" formnovalidate>Fechar</button></div>`, () => {}, () => {
    fillQrCodes(modalForm);
    $('#oCopy1').addEventListener('click', () => copyText(qrUrl(env)));
    $('#oPrint1').addEventListener('click', () => printQrSheet([env]));
  });
}
async function printQrSheet(envs) {
  try { await loadQrLib(); } catch (e) { toast(e.message); return; }
  let area = $('#printArea');
  if (!area) { area = document.createElement('div'); area.id = 'printArea'; document.body.appendChild(area); }
  area.innerHTML = `<div class="qr-sheet">${envs.map((e) => `<div class="qr-card">
    <div class="qr-brand"><img src="icons/casacor.png" alt="CASACOR"><b>${esc(unitName())}</b></div>
    <div class="qr-num">${esc(e.number || '')}</div><div class="qr-name">${esc(e.name)}</div><div class="qr-arch">${esc(e.architect || '')}</div>
    <div class="qr-code">${qrSvg(qrUrl(e))}</div>
    <div class="qr-help">📱 Equipe CASACOR: aponte a câmera<br>para atualizar a obra deste ambiente</div></div>`).join('')}</div>`;
  const done = () => { document.body.classList.remove('printing'); area.innerHTML = ''; };
  document.body.classList.add('printing');
  window.addEventListener('afterprint', done, { once: true });
  setTimeout(() => { window.print(); setTimeout(() => { if (!window.matchMedia('print').matches) done(); }, 1500); }, 300);
}

/* ---------- Eventos ---------- */
function bindObra(v) {
  $$('[data-otab]', v).forEach((b) => b.addEventListener('click', () => { oui.tab = b.dataset.otab; render(); }));
  $$('[data-oexp]', v).forEach((el) => el.addEventListener('click', () => { oui.open[el.dataset.oexp] = !oui.open[el.dataset.oexp]; render(); }));
  $('#oExpand', v)?.addEventListener('click', () => { const any = Object.values(oui.open).some(Boolean); oui.open = {}; if (!any) obraEnvs().forEach((e) => { oui.open[e.id] = true; }); render(); });
  $$('[data-oenv]', v).forEach((el) => el.addEventListener('click', () => { const e = gEnv(el.dataset.oenv); if (e) openEnvStages(e); }));
  $$('[data-oedit]', v).forEach((el) => el.addEventListener('click', (ev) => { ev.stopPropagation(); const e = gEnv(el.dataset.oedit); if (e) openEnvStages(e); }));
  $$('[data-oqr]', v).forEach((el) => el.addEventListener('click', (ev) => { ev.stopPropagation(); const e = gEnv(el.dataset.oqr); if (e) showEnvQr(e); }));
  $('#oTplAll', v)?.addEventListener('click', () => openStageTemplate(obraEnvs().filter((e) => !stagesOf(e.id).length)));
  $('#oNewMs', v)?.addEventListener('click', () => openMilestone());
  $('#oAI', v)?.addEventListener('click', () => openObraAnalysis());
  $('#oRep', v)?.addEventListener('click', () => openWeekReport());
  $$('[data-ms]', v).forEach((el) => el.addEventListener('click', () => openMilestone((state.obraStages || []).find((s) => s.id === el.dataset.ms))));
  $('#oPrintQr', v)?.addEventListener('click', () => printQrSheet(obraEnvs()));
  $$('[data-oprint1]', v).forEach((b) => b.addEventListener('click', () => printQrSheet([gEnv(b.dataset.oprint1)])));
  $$('[data-ocopy]', v).forEach((b) => b.addEventListener('click', () => copyText(qrUrl(gEnv(b.dataset.ocopy)))));
  $$('[data-oed]', v).forEach((b) => b.addEventListener('click', () => { oui.ed = b.dataset.oed; oui.envF = ''; oui.open = {}; render(); }));
  $('#oEnvF', v)?.addEventListener('change', (e) => { oui.envF = e.target.value; render(); });
  $$('[data-odelupd]', v).forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Apagar esta atualização? (a situação da etapa não muda)')) return;
    try { await api.remove('obra_updates', `id=eq.${b.dataset.odelupd}`); toast('Apagada'); await reloadObra(); } catch (e) { toast(e.message); }
  }));
  $$('[data-ophoto]', v).forEach((b) => b.addEventListener('click', () => { const u = photoUrlCache[b.dataset.ophoto]?.u; if (u) window.open(u, '_blank', 'noopener'); }));
  fillObraPhotos(v); fillQrCodes(v);
}

/* =========================================================
   Página do QR Code: só a equipe da obra (com login) atualiza o ambiente
   ========================================================= */
const OP_NAME_KEY = 'casacor:obra:nome';
const opShell = (inner) => `<div class="op"><div class="op-head"><span class="cc-logo big"><img src="icons/casacor.png" alt="CASACOR" class="cc-word"></span></div>${inner}</div>`;
/** Sem login: aviso para quem não é da equipe e o login de quem é. */
function obraQrLogin(token, msg = '') {
  const g = $('#gate');
  g.innerHTML = opShell(`<div class="card op-lock"><h2>🔒 Atualização da obra</h2>
      <p>Só a <b>equipe da obra da CASACOR</b> atualiza o andamento por este QR Code.</p>
      <p class="muted">É arquiteto ou fornecedor? <b>Fale com a administração CASACOR.</b></p></div>
    <form id="opLogin" class="card form-grid one"><h3 class="g-h" style="margin:0">Sou da equipe: entrar</h3>
      <label class="field"><span>E-mail</span><input name="email" type="email" autocomplete="username" inputmode="email" autocapitalize="off" required></label>
      <label class="field"><span>Senha</span><input name="password" type="password" autocomplete="current-password" required></label>
      ${msg ? `<p class="gate-msg">${esc(msg)}</p>` : ''}
      <button class="btn primary big">Entrar</button></form>`);
  $('#opLogin').addEventListener('submit', async (e) => {
    e.preventDefault(); const fd = new FormData(e.target);
    const btn = $('button.primary', e.target); btn.disabled = true; btn.textContent = 'Aguarde…';
    try { await api.signIn(fd.get('email').trim(), fd.get('password')); obraPublicPage(token); }
    catch (err) { obraQrLogin(token, err.message); }
  });
}
async function obraPublicPage(token, msg = '') {
  $('#app').hidden = true; $('#fab').hidden = true;
  const g = $('#gate'); g.hidden = false; g.classList.add('op-gate');
  if (!api.session()) return obraQrLogin(token);
  g.innerHTML = '<div class="op"><div class="empty">Carregando…</div></div>';
  let info;
  try { info = await api.rpc('obra_info', { p_token: token }); }
  catch (e) {
    if (/login|JWT|sess/i.test(e.message)) return obraQrLogin(token, 'Entre de novo para continuar.');
    g.innerHTML = opShell(`<div class="card op-lock"><h2>🔒 Atualização da obra</h2><p>${esc(e.message)}</p>
      <p class="muted">Se você é da equipe e deveria ter acesso, peça para a administração liberar <b>"Acesso à Obra"</b> no seu nome.</p>
      <div class="row-actions"><a class="btn" href="./">Abrir o sistema</a><button type="button" class="btn" id="opOut">Entrar com outro login</button></div></div>`);
    $('#opOut').addEventListener('click', () => { api.signOut(); obraQrLogin(token); });
    return;
  }
  let name = info.me || ''; if (!name) { try { name = localStorage.getItem(OP_NAME_KEY) || ''; } catch { /* ignora */ } }
  if (!name) name = (api.session()?.user?.email || '').split('@')[0];
  const env = info.env; const stages = info.stages || [];
  const today = todayISO();
  g.innerHTML = `<div class="op">
    <div class="op-head"><span class="cc-logo big"><img src="icons/casacor.png" alt="CASACOR" class="cc-word"><b>${esc(info.unit || '')}</b></span>
      <div class="op-env">${env.number ? `<b class="g-num">${esc(env.number)}</b>` : ''}<div><b>${esc(env.name)}</b><small>${esc(env.architect || '')}</small></div></div></div>
    ${msg ? `<div class="op-ok">${esc(msg)}</div>` : ''}
    <p class="muted small op-who">👷 Atualizando como <b>${esc(name)}</b></p>
    <h3 class="g-h">Toque na etapa para dizer como está</h3>
    ${stages.length ? `<ul class="op-stages">${stages.map((s) => {
      const late = s.status !== 'done' && s.end_date && s.end_date < today;
      return `<li><button type="button" class="op-stage ${late ? 'late' : s.status}" data-opst="${s.id}">
        <span class="op-st-name">${esc(s.name)}</span>
        <span class="st-chip ${late ? 'late' : s.status}">${STAGE_STATUS[s.status].icon} ${late ? 'Atrasada' : STAGE_STATUS[s.status].label}</span>
        <span class="o-bar"><i style="width:${s.status === 'done' ? 100 : s.progress}%"></i></span>
        <span class="muted small">${s.start_date ? `Previsto ${shortD(s.start_date)} a ${shortD(s.end_date || s.start_date)}` : 'Sem data prevista'}${s.updated_by ? ` · último: ${esc(s.updated_by)}` : ''}</span></button></li>`;
    }).join('')}</ul>` : '<div class="card"><div class="empty small">O cronograma deste ambiente ainda não foi montado. Monte as etapas na aba Obra do sistema.</div></div>'}
    ${(info.recent || []).length ? `<h3 class="g-h">Últimas atualizações</h3><ul class="op-recent">${info.recent.map((u) => `<li><b>${esc(u.stage || '')}</b> · ${STAGE_STATUS[u.status]?.icon || ''} ${esc(STAGE_STATUS[u.status]?.label || '')}${u.status === 'doing' && u.progress != null ? ' ' + u.progress + '%' : ''}${u.note ? ` — “${esc(u.note)}”` : ''}<small>${esc(u.author)} · ${new Date(u.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</small></li>`).join('')}</ul>` : ''}
    <p class="op-foot"><a href="./" class="link-btn">Abrir o sistema</a></p>
  </div>`;
  $$('[data-opst]', g).forEach((b) => b.addEventListener('click', () => openPublicStage(token, stages.find((s) => s.id === b.dataset.opst), name)));
}

function openPublicStage(token, s, author) {
  let choice = null;
  openModal(`<div class="g-modal"><h2>${esc(s.name)}</h2>
    <p class="muted" style="margin-top:-6px">Agora: ${STAGE_STATUS[s.status].icon} ${STAGE_STATUS[s.status].label}${s.status === 'doing' ? ` (${s.progress}%)` : ''}</p>
    <div class="op-choices">${QR_CHOICES.map(([st, pc, ic, lb], i) => `<button type="button" class="op-choice ${st}" data-opc="${i}"><span>${ic}</span>${lb}</button>`).join('')}</div>
    <label class="field"><span>Observação (opcional)</span><textarea name="note" rows="2" maxlength="600" placeholder="Ex.: falta material, terminamos a primeira demão…"></textarea></label>
    <label class="field"><span>📷 Foto (opcional, até 3)</span><input type="file" name="photos" accept="image/*" multiple></label>
    <p id="opErr" class="g-err"></p>
    <div class="modal-actions"><button class="btn big" value="cancel" formnovalidate>Cancelar</button><button class="btn primary big" value="save">Enviar</button></div></div>`,
  async (action, fd) => {
    const err = (m) => { $('#opErr').textContent = m; return false; };
    if (choice == null) return err('Toque em como está a etapa.');
    const [st, pc] = QR_CHOICES[choice];
    const note = String(fd.get('note') || '').trim();
    if (st === 'blocked' && !note) return err('Conte na observação o que está parado.');
    const files = [...($('[name=photos]', modalForm).files || [])].slice(0, 3);
    const paths = []; let photoFail = false;
    for (const [i, f] of files.entries()) {
      try {
        const small = await prepareFile(f);
        const path = `${token}/${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}.jpg`;
        await api.upload(path, small, 'obra'); paths.push(path);
      } catch { photoFail = true; }
    }
    const progress = st === 'doing' ? Math.max(Number(s.progress) || 0, pc) : pc;
    await api.rpc('obra_post', { p_token: token, p_stage: s.id, p_status: st, p_progress: progress, p_note: note, p_author: author, p_photos: paths });
    setTimeout(() => obraPublicPage(token, `✅ Obrigado, ${author.split(' ')[0]}! "${s.name}" atualizada${photoFail ? ' (a foto não foi enviada)' : ''}.`), 0);
  }, () => {
    $$('[data-opc]', modalForm).forEach((b) => b.addEventListener('click', () => {
      choice = Number(b.dataset.opc);
      $('#opErr').textContent = '';
      $$('[data-opc]', modalForm).forEach((x) => x.classList.toggle('sel', x === b));
    }));
  });
}

/* =========================================================
   🤖 Análise da obra pela IA (mesma função "contratos-ler" no Supabase, modo obra)
   O app resume a obra da edição (cronograma, atualizações, portaria) e a IA devolve a opinião.
   ========================================================= */
const canAnalyze = () => canObra();
const AI_LAST_KEY = () => `casacor:obra:ia:${state.unit || ''}:${curEd()}`;
function obraSummary() {
  const envs = obraEnvs(); const today = todayISO(); const d14 = addDaysISO(today, -13);
  const st = (s) => ({ etapa: s.name, inicio: s.start_date || null, fim: s.end_date || null, situacao: stageLate(s) ? 'atrasada' : STAGE_STATUS[s.status]?.label, pct: stagePct(s) });
  return {
    franquia: unitName(), edicao: curEd() || '(sem edição)', hoje: today,
    portaria_em_uso: !!(state.obraGate && state.obraGate.length),
    marcos: milestones().map((m) => ({ marco: m.name, data: m.start_date, feito: m.status === 'done' })),
    ambientes: envs.map((e) => {
      const p = envPeople(e.id); const idle = envIdle(e.id);
      return {
        numero: e.number, nome: e.name, arquiteto: e.architect || '', pct: envProgress(e.id),
        etapas: stagesOf(e.id).map(st),
        portaria: p ? { pessoas_hoje: p.today, pessoas_7_dias: p.week, ultima_entrada: p.last, parado: !!idle } : null,
        ...(costOn() && envCost(e.id).n ? { custo_reais: Math.round(envCost(e.id).total / 100) } : {}),
        atualizacoes: (state.obraUpdates || []).filter((u) => String(u.env_id) === String(e.id) && u.created_at.slice(0, 10) >= d14).slice(0, 6)
          .map((u) => ({ quando: u.created_at.slice(0, 10), etapa: (state.obraStages || []).find((x) => x.id === u.stage_id)?.name || '', situacao: STAGE_STATUS[u.status]?.label || '', pct: u.progress, obs: u.note || '' })),
      };
    }),
  };
}
const SIT = { no_prazo: ['✅', 'No prazo', 'pos'], atencao: ['⚠️', 'Atenção', 'warn-t'], critico: ['🚨', 'Crítico', 'neg'] };
const GRAV = { alta: '🔴', media: '🟠', baixa: '🟡' };
function analysisHtml(a, when) {
  const sit = SIT[a.situacao] || SIT.atencao;
  const ul = (l, f) => (l && l.length ? `<ul style="margin:4px 0 10px;padding-left:18px">${l.map(f).join('')}</ul>` : '<p class="muted small">—</p>');
  return `<div class="alert ${a.situacao === 'critico' ? 'danger' : a.situacao === 'no_prazo' ? 'info' : 'warn'}"><span class="alert-icon">${sit[0]}</span><div class="alert-text"><b class="${sit[2]}">${sit[1]}</b> — ${esc(a.resumo)}</div></div>
    <h3 class="sub-h">📅 Previsão</h3><p>${esc(a.previsao)}</p>
    <h3 class="sub-h">⚠️ Riscos</h3>${ul(a.riscos, (r) => `<li>${GRAV[r.gravidade] || ''} <b>${esc(r.ambiente)}</b>: ${esc(r.problema)}</li>`)}
    <h3 class="sub-h">📣 Quem cobrar</h3>${ul(a.cobrar, (c) => `<li><b>${esc(c.quem)}</b>: ${esc(c.o_que)}</li>`)}
    <h3 class="sub-h">🎯 Prioridades da semana</h3>${a.prioridades?.length ? `<ol style="margin:4px 0 10px;padding-left:20px">${a.prioridades.map((p) => `<li>${esc(p)}</li>`).join('')}</ol>` : '<p class="muted small">—</p>'}
    ${a.pontos_positivos?.length ? `<h3 class="sub-h">👍 Andando bem</h3>${ul(a.pontos_positivos, (p) => `<li>${esc(p)}</li>`)}` : ''}
    ${when ? `<p class="muted small">Análise de ${esc(when)}</p>` : ''}`;
}
function analysisText(a) {
  const sit = SIT[a.situacao] || SIT.atencao;
  return [`🏗️ *Obra ${unitName()}${curEd() ? ' ' + curEd() : ''} — ${sit[0]} ${sit[1]}*`, a.resumo, '', `📅 *Previsão:* ${a.previsao}`,
    a.riscos?.length ? `\n⚠️ *Riscos*\n${a.riscos.map((r) => `${GRAV[r.gravidade] || '•'} ${r.ambiente}: ${r.problema}`).join('\n')}` : '',
    a.cobrar?.length ? `\n📣 *Cobrar*\n${a.cobrar.map((c) => `• ${c.quem}: ${c.o_que}`).join('\n')}` : '',
    a.prioridades?.length ? `\n🎯 *Prioridades da semana*\n${a.prioridades.map((p, i) => `${i + 1}. ${p}`).join('\n')}` : ''].filter((x) => x !== '').join('\n');
}
function openObraAnalysis() {
  let last = null; try { last = JSON.parse(localStorage.getItem(AI_LAST_KEY()) || 'null'); } catch { last = null; }
  let cur = last?.a || null;
  openModal(`<h2>🤖 Análise da obra</h2>
    <p class="muted" style="margin-top:-6px">${esc(unitName())}${curEd() ? ' · edição ' + esc(curEd()) : ''}. A IA lê o cronograma, as atualizações do QR Code e as entradas da Portaria e diz o que fazer. Cada análise gasta uns centavos dos créditos.</p>
    <div id="aiOut">${cur ? analysisHtml(cur, last.when) : '<p class="muted">Toque em <b>Analisar agora</b>.</p>'}</div>
    <div class="modal-actions"><button type="button" class="btn" id="aiWa" ${cur ? '' : 'hidden'}>📲 WhatsApp</button><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Fechar</button><button type="button" class="btn primary" id="aiGo">🤖 Analisar agora</button></div>`,
  () => {}, () => {
    const out = $('#aiOut', modalForm), go = $('#aiGo', modalForm), wa = $('#aiWa', modalForm);
    wa.addEventListener('click', () => { if (cur) window.open(`https://wa.me/?text=${encodeURIComponent(analysisText(cur))}`, '_blank', 'noopener'); });
    go.addEventListener('click', async () => {
      const envs = obraEnvs();
      if (!envs.some((e) => stagesOf(e.id).length)) { toast('Monte o cronograma dos ambientes primeiro'); return; }
      go.disabled = true; out.innerHTML = '<div class="rc-loading"><div class="rc-bar" style="width:35%"></div></div><p class="muted small">⏳ Analisando a obra… pode levar até 1 minuto.</p>';
      try {
        const hdr = { apikey: cfg().key, Authorization: `Bearer ${await api.token()}`, 'Content-Type': 'application/json' };
        const body = JSON.stringify({ modo: 'obra', dados: obraSummary() });
        let r;
        for (const nm of ['contratos-ler', 'Contratos-ler']) { r = await fetch(`${cfg().url}/functions/v1/${nm}`, { method: 'POST', headers: hdr, body }); if (r.status !== 404) break; }
        if (r.status === 404) throw new Error('A função de leitura (contratos-ler) não foi encontrada no Supabase.');
        const j = await r.json().catch(() => ({}));
        if (/foto ou o PDF/.test(j.error || '')) throw new Error('A função do Supabase ainda é a versão antiga: atualize o código da função contratos-ler (Contratos-ler) com o novo.');
        if (!r.ok || !j.ok) throw new Error(j.error || 'Não consegui analisar a obra.');
        if (!j.analise) throw new Error('A função do Supabase ainda é a versão antiga: atualize o código dela (ver instruções).');
        cur = j.analise;
        const when = new Date().toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
        try { localStorage.setItem(AI_LAST_KEY(), JSON.stringify({ a: cur, when })); } catch { /* ignora */ }
        out.innerHTML = analysisHtml(cur, when); wa.hidden = false;
      } catch (e) { out.innerHTML = `<p class="neg">⚠️ ${esc(e.message)}</p>`; }
      finally { go.disabled = false; }
    });
  });
}

/* =========================================================
   📄 Relatório semanal da obra (PDF para imprimir/WhatsApp + texto para WhatsApp)
   ========================================================= */
function weekData() {
  const envs = obraEnvs(); const today = todayISO(); const from = addDaysISO(today, -6);
  const ids = new Set(envs.map((e) => String(e.id)));
  const ups = (state.obraUpdates || []).filter((u) => ids.has(String(u.env_id)) && dayOf(u.created_at) >= from);
  const withSt = envs.filter((e) => stagesOf(e.id).length);
  const overall = withSt.length ? Math.round(withSt.reduce((a, e) => a + envProgress(e.id), 0) / withSt.length) : 0;
  const late = envs.flatMap((e) => stagesOf(e.id).filter(stageLate).map((s) => ({ e, s })));
  const idle = envs.filter((e) => envIdle(e.id));
  const gateOn = !!(state.obraGate && state.obraGate.length);
  const weekPeople = gateOn ? new Set((state.obraGate || []).filter((x) => ids.has(String(x.env_id)) && dayOf(x.entered_at) >= from).map((x) => x.person_id)).size : null;
  const rows = envs.map((e) => {
    const st = stagesOf(e.id); const cur = st.filter((s) => s.status === 'doing' || s.status === 'blocked');
    const nxt = st.find((s) => s.status === 'todo');
    const now = !st.length ? 'sem cronograma' : st.every((s) => s.status === 'done') ? 'concluído' : cur.length ? cur.map((s) => `${s.name}${s.status === 'blocked' ? ' (parado)' : s.progress ? ` ${s.progress}%` : ''}`).join(', ') : nxt ? `próxima: ${nxt.name}` : '';
    return { e, pct: envProgress(e.id), now, late: st.filter(stageLate).length, people: envPeople(e.id)?.week ?? null, ups: ups.filter((u) => String(u.env_id) === String(e.id)).length, idle: !!envIdle(e.id), cost: costOn() ? envCost(e.id).total : null };
  });
  return { envs, from, today, ups, overall, late, idle, weekPeople, rows, ms: milestones() };
}
function weekText(d) {
  const L = [`🏗️ *Obra ${unitName()}${curEd() ? ' ' + curEd() : ''} — semana ${shortD(d.from)} a ${shortD(d.today)}*`, `Concluído: *${d.overall}%*`];
  const nx = d.ms.find((m) => m.status !== 'done' && m.start_date >= d.today); if (nx) L.push(`Próximo marco: ${nx.name} em ${fmtDate(nx.start_date)} (${dateDiffDays(d.today, nx.start_date)} dias)`);
  if (d.late.length) L.push('', `⚠️ *Atrasadas (${d.late.length})*`, ...d.late.map(({ e, s }) => `• ${e.number || ''} ${e.name}: ${s.name} (devia terminar ${shortD(s.end_date)})`));
  if (d.idle.length) L.push('', `🚧 *Parados (ninguém entra há ${PARADO_DIAS}+ dias)*`, ...d.idle.map((e) => `• ${e.number || ''} ${e.name}`));
  L.push('', '📊 *Ambientes*', ...d.rows.map((r) => `${r.e.number || '•'} ${r.e.name}: ${r.pct == null ? '—' : r.pct + '%'}${r.now ? ` · ${r.now}` : ''}`));
  return L.join('\n');
}
async function obraPhotoData(path) {
  try {
    if (!photoUrlCache[path] || photoUrlCache[path].t < Date.now() - 40 * 60000) photoUrlCache[path] = { u: await api.signedUrl(path, 'obra'), t: Date.now() };
    const blob = await (await fetch(photoUrlCache[path].u)).blob();
    const bmp = await createImageBitmap(blob); const sc = Math.min(1, 700 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return { data: c.toDataURL('image/jpeg', 0.75), w: c.width, h: c.height };
  } catch { return null; }
}
function weekPdfFile(d, photos) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 12, BR = [154, 52, 18];
  if (typeof ccLogo !== 'undefined' && ccLogo) { const h = 4.2, w = (ccLogo.w / ccLogo.h) * h; doc.addImage(ccLogo.data, 'PNG', M, 4.5, w, h); doc.setFontSize(11); doc.setTextColor(20); doc.text(unitName(), M + w + 1.8, 8.4); }
  doc.setTextColor(20); doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.text(`Relatório semanal da obra${curEd() ? ' — edição ' + curEd() : ''}`, M, 16);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(80);
  doc.text(`Semana de ${fmtDate(d.from)} a ${fmtDate(d.today)}`, M, 22);
  doc.text(`Emitido em ${new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })} por ${state.me.name}`, W - M, 22, { align: 'right' });
  doc.setDrawColor(...BR); doc.setLineWidth(0.8); doc.line(M, 25, W - M, 25);
  const boxes = [['Obra concluída', `${d.overall}%`], ['Etapas atrasadas', String(d.late.length)], ['Ambientes parados', d.weekPeople == null ? '—' : String(d.idle.length)], ['Pessoas na semana', d.weekPeople == null ? '—' : String(d.weekPeople)]];
  const bw = (W - 2 * M - 9) / 4;
  boxes.forEach(([l, v], i) => { const x = M + i * (bw + 3); doc.setDrawColor(210); doc.setLineWidth(0.2); doc.roundedRect(x, 29, bw, 14, 1.5, 1.5); doc.setTextColor(100); doc.setFontSize(7.5); doc.text(l, x + 2.5, 33.5); doc.setTextColor(20); doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.text(v, x + 2.5, 40); doc.setFont('helvetica', 'normal'); });
  const base = { theme: 'plain', margin: { left: M, right: M }, styles: { fontSize: 8, cellPadding: 1.6, textColor: 20, lineColor: 225, lineWidth: { bottom: 0.2 } }, headStyles: { fillColor: [243, 240, 238], fontStyle: 'bold', fontSize: 7.5 } };
  const title = (t, y) => { if (y > H - 30) { doc.addPage(); y = 16; } doc.setTextColor(...BR); doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.text(t, M, y); doc.setDrawColor(...BR); doc.setLineWidth(0.5); doc.line(M, y + 1.5, W - M, y + 1.5); doc.setFont('helvetica', 'normal'); return y + 4; };
  let y = 50;
  const nx = d.ms.filter((m) => m.status !== 'done');
  if (nx.length) { doc.autoTable({ ...base, startY: title('Marcos', y), head: [['Marco', 'Data', 'Faltam']], body: nx.map((m) => [m.name, fmtDate(m.start_date), m.start_date >= d.today ? `${dateDiffDays(d.today, m.start_date)} dia(s)` : 'passou']) }); y = doc.lastAutoTable.finalY + 7; }
  const head = ['Nº', 'Ambiente', 'Arquiteto', '%', 'Agora', 'Atrasos', ...(d.weekPeople != null ? ['Pessoas'] : []), 'Atualiz.', ...(costOn() ? ['Custo'] : [])];
  doc.autoTable({ ...base, startY: title('Ambientes', y), head: [head],
    body: d.rows.map((r) => [r.e.number || '', r.e.name, r.e.architect || '', r.pct == null ? '—' : r.pct + '%', r.now + (r.idle ? ' — PARADO' : ''), r.late || '', ...(d.weekPeople != null ? [r.people ?? ''] : []), r.ups || '', ...(costOn() ? [r.cost ? money(r.cost) : ''] : [])]),
    columnStyles: { 3: { halign: 'right' } }, didParseCell: (c) => { if (c.section === 'body' && (d.rows[c.row.index].late || d.rows[c.row.index].idle) && c.column.index <= 1) c.cell.styles.textColor = [185, 28, 28]; } });
  y = doc.lastAutoTable.finalY + 7;
  if (d.late.length) { doc.autoTable({ ...base, startY: title('Etapas atrasadas', y), head: [['Ambiente', 'Etapa', 'Devia terminar', 'Situação']], body: d.late.map(({ e, s }) => [envLabel(e), s.name, fmtDate(s.end_date), `${STAGE_STATUS[s.status].label}${s.status === 'doing' ? ` ${s.progress}%` : ''}`]) }); y = doc.lastAutoTable.finalY + 7; }
  if (d.ups.length) { doc.autoTable({ ...base, startY: title('Atualizações da semana', y), head: [['Data', 'Ambiente', 'Etapa', 'Situação', 'Quem', 'Observação']],
    body: d.ups.slice(0, 80).map((u) => [new Date(u.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }), envLabel(gEnv(u.env_id)), (state.obraStages || []).find((x) => x.id === u.stage_id)?.name || '', `${STAGE_STATUS[u.status]?.label || ''}${u.status === 'doing' && u.progress != null ? ' ' + u.progress + '%' : ''}`, u.author || '', u.note || '']),
    columnStyles: { 5: { cellWidth: 60 } } }); y = doc.lastAutoTable.finalY + 7; }
  if (photos.length) {
    y = title('Fotos da semana', y); const cw = (W - 2 * M - 6) / 3; const ch = cw * 0.75; let i = 0;
    for (const p of photos) {
      if (y + ch + 8 > H - 10) { doc.addPage(); y = 16; }
      const x = M + (i % 3) * (cw + 3); const r = Math.min(cw / p.img.w, ch / p.img.h);
      doc.addImage(p.img.data, 'JPEG', x, y, p.img.w * r, p.img.h * r);
      doc.setFontSize(7); doc.setTextColor(80); doc.text(doc.splitTextToSize(p.cap, cw), x, y + ch + 3);
      i++; if (i % 3 === 0) y += ch + 9;
    }
  }
  const n = doc.getNumberOfPages();
  for (let k = 1; k <= n; k++) { doc.setPage(k); doc.setFontSize(7); doc.setTextColor(140); doc.text(`CASACOR ${unitName()} · Relatório semanal da obra · página ${k}/${n}`, W / 2, H - 6, { align: 'center' }); }
  return new File([doc.output('blob')], `obra-${(unitName() || '').toLowerCase()}-${d.today}.pdf`, { type: 'application/pdf' });
}
function openWeekReport() {
  const d = weekData();
  const nPh = d.ups.reduce((a, u) => a + (u.photos || []).length, 0);
  openModal(`<h2>📄 Relatório da semana</h2>
    <p class="muted" style="margin-top:-6px">${esc(unitName())}${curEd() ? ' · edição ' + esc(curEd()) : ''} · ${fmtDate(d.from)} a ${fmtDate(d.today)}</p>
    <ul class="o-list"><li><span>Obra concluída</span><b>${d.overall}%</b></li><li><span>Etapas atrasadas</span><b class="${d.late.length ? 'neg' : ''}">${d.late.length}</b></li>
      <li><span>Ambientes parados</span><b class="${d.idle.length ? 'neg' : ''}">${d.weekPeople == null ? '—' : d.idle.length}</b></li><li><span>Atualizações na semana</span><b>${d.ups.length}</b></li><li><span>Fotos na semana</span><b>${nPh}</b></li></ul>
    <label class="check"><input type="checkbox" id="wrPh" ${nPh ? 'checked' : 'disabled'}><span>Colocar as fotos no PDF (até 12)</span></label>
    <div class="modal-actions"><button type="button" class="btn" id="wrWa">📲 Resumo no WhatsApp</button><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Fechar</button><button type="button" class="btn primary" id="wrPdf">📄 Gerar PDF</button></div>`,
  () => {}, () => {
    $('#wrWa', modalForm).addEventListener('click', () => window.open(`https://wa.me/?text=${encodeURIComponent(weekText(d))}`, '_blank', 'noopener'));
    $('#wrPdf', modalForm).addEventListener('click', async (ev) => {
      const btn = ev.currentTarget; const lab = btn.textContent;
      const photos = [];
      if ($('#wrPh', modalForm).checked) {
        btn.disabled = true; btn.textContent = 'Juntando as fotos…';
        for (const u of d.ups) for (const p of u.photos || []) {
          if (photos.length >= 12) break;
          const img = await obraPhotoData(p.path);
          if (img) photos.push({ img, cap: `${gEnv(u.env_id)?.number || ''} ${gEnv(u.env_id)?.name || ''} · ${new Date(u.created_at).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}` });
        }
        btn.disabled = false; btn.textContent = lab;
      }
      printPdfFile(() => weekPdfFile(d, photos), btn);
    });
  });
}
