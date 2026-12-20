'use strict';

/* =========================================================
   Contratos e Recebíveis (por franquia): cota de participação, patrocínio, expositor…
   - Contrato: cliente, marca, valor, edição, anexo do contrato.
   - Parcelas a receber: data e valor; marca como recebida (com comprovante); atrasadas em vermelho; cobrança pelo WhatsApp.
   - Entregas (contrapartidas): o que a CASACOR entrega, por setor e responsável, com prazo.
   - "Conferência": o app aponta o que falta no contrato (data, assinatura, telefone, entregas…).
   Quem vê: Administrador e quem tem "Acesso a Contratos" (Equipe). O responsável por uma entrega vê só a dele.
   Usa as funções e o estado globais de app.js.
   ========================================================= */

const CT_KINDS = { cota: 'Cota de participação', patrocinio: 'Patrocínio', expositor: 'Expositor / fornecedor', locacao: 'Locação de espaço', outro: 'Outro' };
const CT_SECTORS = ['Comercial', 'Marketing', 'Obra', 'Administrativo', 'Financeiro', 'Eventos', 'Produção'];
const cui = { tab: 'receber', edition: '' };

const canContracts = () => !!state.me && (state.me.role === 'admin' || (state.me.can_contracts && ['member', 'payer'].includes(state.me.role)));
/** "Acesso às Entregas" (Equipe): vê e atualiza todas as entregas da franquia, sem valores. */
const canDeliveries = () => !!state.me && (canContracts() || (state.me.can_deliveries && ['member', 'payer'].includes(state.me.role)));
const contractsOn = () => Array.isArray(state.contracts);
const ctById = (id) => (state.contracts || []).find((c) => c.id === id);
const ctName = (c) => (c ? c.brand || c.client : '—');
const rcCents = (r) => (r.status === 'received' && r.received_amount != null ? toCents(r.received_amount) : toCents(r.amount));
const isClientOb = (d) => d.party === 'cliente';
const myDeliverables = () => (state.deliverables || []).filter((d) => d.owner_id === state.me?.user_id || (state.me?.can_deliveries && !canContracts() && !isClientOb(d)));
const delQty = (d) => (d.qty > 1 ? ` <span class="badge ${d.status === 'done' ? 'paid' : d.qty_done ? 'open' : ''}">${d.status === 'done' ? d.qty : d.qty_done || 0}/${d.qty}</span>` : '');
const delPartial = (d) => d.status === 'todo' && d.qty_done > 0;
const ctSectors = () => [...new Set([...CT_SECTORS, ...(state.deliverables || []).map((d) => d.sector).filter(Boolean)])];

async function loadContracts() {
  state.contracts = null; state.receivables = []; state.deliverables = [];
  if (!state.me || ['pending', 'blocked', 'gate'].includes(state.me.role)) return;
  try {
    const [cs, rs, ds] = await Promise.all([
      // Sem Acesso a Contratos: só o nome do cliente (sem valores), pela lista "contract_names"
      canContracts() ? api.select('contracts', 'select=*&order=created_at.desc')
        : api.select('contract_names', 'select=*').catch(() => api.select('contracts', 'select=id,unit,edition,kind,client,brand,status')),
      canContracts() ? api.select('receivables', 'select=*&order=due_date') : Promise.resolve([]),
      api.select('deliverables', 'select=*&order=due_date.nullslast'),
    ]);
    Object.assign(state, { contracts: cs, receivables: rs, deliverables: ds });
  } catch (e) {
    if (/não foi configurado/.test(e.message)) { state.contracts = null; } else throw e;
  }
}

/* ---------- Situação das parcelas ---------- */
const openRecs = () => (state.receivables || []).filter((r) => r.status === 'open' && ctById(r.contract_id)?.status !== 'cancelled');
const lateRecs = () => openRecs().filter((r) => r.due_date < todayISO());
const soonRecs = (days = 7) => openRecs().filter((r) => r.due_date >= todayISO() && r.due_date <= addDaysISO(todayISO(), days));
const cobLog = (r) => (Array.isArray(r.collections) ? r.collections : []);
const lastCob = (r) => cobLog(r).slice(-1)[0];
const COB_HOW = { whatsapp: 'WhatsApp', ligacao: 'ligação', email: 'e-mail', pessoal: 'pessoalmente' };
const cobTxt = (x) => (x ? `${x.how === 'whatsapp' && !x.note ? '📲 mensagem enviada' : `📝 ${COB_HOW[x.how] || 'cobrança'}`} em ${fmtDate(x.at)} por ${esc(x.by_name || '—')}${x.note ? ` — “${esc(x.note)}”` : ''}${x.promise ? ` · <b>prometeu pagar ${fmtDate(x.promise)}</b>` : ''}` : '');
async function addCob(r, entry) {
  const row = { at: todayISO(), by: state.me.user_id, by_name: state.me.name, ...entry };
  await api.update('receivables', `id=eq.${r.id}`, { collections: [...cobLog(r), row] });
  r.collections = [...cobLog(r), row];
}
const sumR = (list) => list.reduce((s, r) => s + rcCents(r), 0);
const lateDays = (r) => Math.max(0, Math.round((Date.parse(todayISO()) - Date.parse(r.due_date)) / 864e5));

/** O que falta/está estranho no contrato — o app orienta quem lança. */
function contractChecks(c) {
  const recs = (state.receivables || []).filter((r) => r.contract_id === c.id && r.status !== 'cancelled');
  const dels = (state.deliverables || []).filter((d) => d.contract_id === c.id && !isClientOb(d));
  const obs = (state.deliverables || []).filter((d) => d.contract_id === c.id && isClientOb(d));
  const out = [];
  if (!c.signed_both) out.push('Contrato ainda <b>não assinado pelas duas partes</b> — peça a assinatura do cliente.');
  if (!recs.length) out.push('Nenhuma parcela a receber cadastrada.');
  const tot = recs.reduce((s, r) => s + toCents(r.amount), 0);
  if (recs.length && toCents(c.total) && tot !== toCents(c.total)) out.push(`A soma das parcelas (${money(tot)}) é diferente do valor do contrato (${money(toCents(c.total))}).`);
  if (!c.phone) out.push('Sem telefone do cliente — não dá para cobrar pelo WhatsApp.');
  if (!dels.length) out.push('Nenhuma entrega (contrapartida) cadastrada — o que a CASACOR tem que entregar?');
  if (dels.some((d) => !d.owner_id)) out.push('Tem entrega sem responsável.');
  if (dels.some((d) => !d.due_date)) out.push('Tem entrega sem prazo.');
  if (obs.some((d) => !d.due_date)) out.push('Tem obrigação do cliente sem prazo.');
  if (!(c.attachments || []).length) out.push('Anexe o contrato (PDF ou foto).');
  if (c.signed_date && recs.some((r) => r.due_date < c.signed_date)) out.push('Tem parcela vencendo antes da data de assinatura — confira as datas.');
  return out;
}

/* ---------- Avisos no painel ---------- */
function contractsPainelAlert() {
  if (!contractsOn()) return '';
  const out = [];
  if (canContracts()) {
    const late = lateRecs(), soon = soonRecs();
    if (late.length || soon.length) out.push(`<div class="alerts"><div class="alert ${late.length ? 'danger' : 'info'}"><span class="alert-icon">💼</span><div class="alert-text"><b>A receber:</b> ${late.length ? `<b>${late.length} atrasada(s)</b> (${money(sumR(late))})` : ''}${late.length && soon.length ? ' · ' : ''}${soon.length ? `${soon.length} vence(m) em 7 dias (${money(sumR(soon))})` : ''}<span class="muted"> ${[...late, ...soon].slice(0, 3).map((r) => esc(ctName(ctById(r.contract_id)))).join(', ')}</span></div><button class="btn small" data-goview="contratos">Ver</button></div></div>`);
  }
  const mine = myDeliverables().filter((d) => d.status === 'todo');
  if (mine.length) {
    const late = mine.filter((d) => d.due_date && d.due_date < todayISO());
    const soon = mine.filter((d) => d.due_date && d.due_date >= todayISO() && d.due_date <= addDaysISO(todayISO(), 7));
    out.push(`<div class="alerts"><div class="alert ${late.length ? 'danger' : 'info'}"><span class="alert-icon">📋</span><div class="alert-text"><b>Entregas aos clientes:</b> ${mine.length} a fazer${late.length ? ` · <b>${late.length} atrasada(s)</b>` : ''}${soon.length ? ` · ${soon.length} vence(m) em 7 dias` : ''}<span class="muted"> ${[...late, ...soon].slice(0, 3).map((d) => esc(d.title) + ' (' + esc(ctName(ctById(d.contract_id))) + ')').join(', ')}</span></div><button class="btn small" data-goview="contratos" data-gotab="entregas">Ver</button></div></div>`);
  }
  return out.join('');
}
const contractsBadge = () => (contractsOn() ? (canContracts() ? lateRecs().length + soonRecs(0).length : 0) + myDeliverables().filter((d) => d.status === 'todo' && d.due_date && d.due_date <= todayISO()).length : 0);

/* ---------- Tela ---------- */
function renderContratos() {
  if (!contractsOn()) return `<div class="card"><div class="empty"><div style="font-size:44px">💼</div><p>Contratos e recebíveis ainda não foram ativados no banco de dados.<br>Rode o script <b>supabase-contratos.sql</b> no SQL Editor do Supabase.</p></div></div>`;
  if (!canContracts()) cui.tab = 'entregas';
  const nCob = lateRecs().length + soonRecs(7).length;
  const tabs = canContracts() ? [['receber', '💰 A receber'], ['cobranca', `📲 Cobrança${nCob ? ` (${nCob})` : ''}`], ['contratos', '📄 Contratos'], ['entregas', '✅ Entregas']] : [['entregas', '📋 Entregas']];
  const body = cui.tab === 'contratos' ? ctList() : cui.tab === 'entregas' ? ctDeliverables() : cui.tab === 'cobranca' ? ctCobrancaView() : ctReceivables();
  if (tabs.length < 2) return body;
  return `<div class="tabs">${tabs.map(([k, l]) => `<button class="tab ${cui.tab === k ? 'active' : ''}" data-cttab="${k}">${l}</button>`).join('')}</div>${body}`;
}

function recRow(r) {
  const c = ctById(r.contract_id); const n = (state.receivables || []).filter((x) => x.contract_id === r.contract_id && x.status !== 'cancelled').length;
  const late = r.status === 'open' && r.due_date < todayISO();
  return `<li class="tx ${late ? 'late' : ''}" data-ctopen="${r.contract_id}"><div class="tx-icon">${r.status === 'received' ? '✅' : late ? '🔴' : '🗓️'}</div>
    <div class="tx-main"><div class="tx-title">${esc(ctName(c))} ${r.status === 'received' ? '<span class="badge paid">recebido</span>' : late ? `<span class="badge late">${lateDays(r)} dia(s) de atraso</span>` : ''}</div>
      <div class="tx-meta">${esc(CT_KINDS[c?.kind] || '')} · parcela ${r.n}/${n}${c?.edition ? ` · edição ${esc(c.edition)}` : ''} · ${r.status === 'received' ? `recebido em ${fmtDate(r.received_at)}` : `vence ${fmtDate(r.due_date)}`}</div></div>
    <div class="tx-amount ${r.status === 'received' ? 'pos' : late ? 'neg' : ''}">${money(rcCents(r))}</div></li>`;
}

function ctReceivables() {
  const late = lateRecs(), soon = soonRecs(7), later = openRecs().filter((r) => r.due_date > addDaysISO(todayISO(), 7));
  const ed = cui.edition; const inEd = (r) => !ed || ctById(r.contract_id)?.edition === ed;
  const rec = (state.receivables || []).filter((r) => r.status === 'received' && inEd(r)).sort((a, b) => (b.received_at || '').localeCompare(a.received_at || ''));
  const totalEd = (state.receivables || []).filter((r) => r.status !== 'cancelled' && inEd(r) && ctById(r.contract_id)?.status !== 'cancelled');
  const list = (title, l, cls = '') => (l.length ? `<div class="card mt ${cls}"><div class="card-head"><h2>${title}</h2><b>${money(sumR(l))}</b></div><ul class="tx-list">${l.map(recRow).join('')}</ul></div>` : '');
  return `
  <div class="grid cols-3">
    <div class="card stat ${late.length ? 'stat-danger' : ''}"><div class="label">Atrasado</div><div class="value neg">${money(sumR(late))}</div><div class="sub">${late.length} parcela(s)</div></div>
    <div class="card stat"><div class="label">Próximos 7 dias</div><div class="value">${money(sumR(soon))}</div><div class="sub">${soon.length} parcela(s)</div></div>
    <div class="card stat"><div class="label">Recebido ${ed ? 'na edição ' + esc(ed) : ''}</div><div class="value pos">${money(sumR(rec))}</div><div class="sub">de ${money(totalEd.reduce((s, r) => s + toCents(r.amount), 0))} em contratos</div></div>
  </div>
  <div class="card mt"><div class="row-actions"><button class="btn primary" id="ctNew">+ Novo contrato</button><button class="btn primary" id="ctRead">📷 Ler contrato</button><button class="btn" id="ctPaste">📋 Colar texto</button><button class="btn" id="ctXls">📊 Planilha</button>
    <label class="inline">Edição <select id="ctEd"><option value="">Todas</option>${ctEditions().map((e) => `<option ${ed === e ? 'selected' : ''}>${esc(e)}</option>`).join('')}</select></label></div></div>
  ${list('🔴 Atrasadas', late, 'attention')}
  ${list('🗓️ Vencem nos próximos 7 dias', soon)}
  ${list('📅 Depois', later)}
  ${list('✅ Recebidas', rec.slice(0, 30))}
  ${!openRecs().length && !rec.length ? '<div class="card mt"><div class="empty"><p>Nenhum recebível ainda.</p><p class="muted">Toque em <b>+ Novo contrato</b> e cadastre o primeiro.</p></div></div>' : ''}`;
}
const ctEditions = () => [...new Set((state.contracts || []).map((c) => c.edition).filter(Boolean).concat(state.settings.edition || []))].sort().reverse();

function ctList() {
  const ed = cui.edition;
  const list = (state.contracts || []).filter((c) => !ed || c.edition === ed);
  return `<div class="card"><div class="row-actions"><button class="btn primary" id="ctNew">+ Novo contrato</button><button class="btn primary" id="ctRead">📷 Ler contrato</button><button class="btn" id="ctPaste">📋 Colar texto</button><button class="btn" id="ctXls">📊 Planilha</button>
    <label class="inline">Edição <select id="ctEd"><option value="">Todas</option>${ctEditions().map((e) => `<option ${ed === e ? 'selected' : ''}>${esc(e)}</option>`).join('')}</select></label></div></div>
  <div class="card mt">${list.length ? `<ul class="tx-list">${list.map((c) => {
    const recs = (state.receivables || []).filter((r) => r.contract_id === c.id && r.status !== 'cancelled');
    const got = sumR(recs.filter((r) => r.status === 'received')); const tot = recs.reduce((s, r) => s + toCents(r.amount), 0) || toCents(c.total);
    const checks = contractChecks(c); const late = recs.some((r) => r.status === 'open' && r.due_date < todayISO());
    const pend = (state.deliverables || []).filter((d) => d.contract_id === c.id && d.status === 'todo').length;
    return `<li class="tx" data-ctopen="${c.id}"><div class="tx-icon">${c.status === 'cancelled' ? '🚫' : late ? '🔴' : '📄'}</div>
      <div class="tx-main"><div class="tx-title">${esc(ctName(c))}${c.brand && c.brand !== c.client ? ` <span class="muted small">${esc(c.client)}</span>` : ''} ${c.status === 'cancelled' ? '<span class="badge">cancelado</span>' : ''}</div>
        <div class="tx-meta">${esc(CT_KINDS[c.kind] || '')}${c.edition ? ` · edição ${esc(c.edition)}` : ''} · recebido ${money(got)} de ${money(tot)}${pend ? ` · ${pend} entrega(s) a fazer` : ''}${checks.length ? ` · <span class="neg">⚠️ ${checks.length} ponto(s) a conferir</span>` : ''}</div></div>
      <div class="tx-amount">${money(toCents(c.total))}</div></li>`;
  }).join('')}</ul>` : '<div class="empty"><p>Nenhum contrato.</p></div>'}</div>`;
}

function delRow(d, withContract) {
  const c = ctById(d.contract_id); const late = d.status === 'todo' && d.due_date && d.due_date < todayISO();
  const proofs = (d.proof || []).length;
  return `<li class="tx ${late ? 'late' : ''}" data-delupd="${d.id}"><div class="tx-icon">${d.status === 'done' ? '✅' : late ? '🔴' : delPartial(d) ? '🌗' : isClientOb(d) ? '📥' : '🎁'}</div>
    <div class="tx-main"><div class="tx-title" ${d.status === 'done' ? 'style="text-decoration:line-through;opacity:.6"' : ''}>${esc(d.title)}${delQty(d)}${delPartial(d) && !(d.qty > 1) ? ' <span class="badge open">em parte</span>' : ''}</div>
      <div class="tx-meta"><b>${esc(ctName(c))}</b>${d.sector ? ` · ${esc(d.sector)}` : ''} · ${d.owner_id ? esc(memberName(d.owner_id)) : '<span class="neg">sem responsável</span>'}${d.status === 'done' ? ` · entregue ${fmtDate(d.done_at)}` : d.due_date ? ` · ${late ? `<b class="neg">prazo ${fmtDate(d.due_date)} (atrasada)</b>` : `prazo ${fmtDate(d.due_date)}`}` : ' · <span class="neg">sem prazo</span>'}${proofs ? ` · 📎 ${proofs} prova(s)` : ''}</div>
      ${d.notes ? `<div class="tx-meta">📝 ${esc(d.notes)}</div>` : ''}</div>
    <div class="row-actions"><button class="btn small ${d.status === 'done' ? '' : 'primary'}" data-delupd="${d.id}">${d.status === 'done' ? 'Ver' : 'Atualizar'}</button>${withContract && canContracts() ? `<button class="btn small" data-ctopen="${d.contract_id}">Contrato</button>` : ''}</div></li>`;
}
function ctDeliverables() {
  const mineOnly = canContracts() && cui.mine;
  const all = (state.deliverables || []).filter((d) => ctById(d.contract_id)?.status !== 'cancelled'
    && (canDeliveries() || d.owner_id === state.me.user_id) && (!mineOnly || d.owner_id === state.me.user_id));
  const clients = [...new Map(all.map((d) => [d.contract_id, ctName(ctById(d.contract_id))])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  if (cui.dcli && !clients.some(([id]) => id === cui.dcli)) cui.dcli = '';
  const list = all.filter((d) => (!cui.dcli || d.contract_id === cui.dcli) && (cui.dparty === 'cliente' ? isClientOb(d) : cui.dparty === 'all' ? true : !isClientOb(d)));
  const t = todayISO(), wk = addDaysISO(t, 7);
  const todo = list.filter((d) => d.status === 'todo'), done = list.filter((d) => d.status === 'done').sort((a, b) => (b.done_at || '').localeCompare(a.done_at || ''));
  const byDue = (a, b) => (a.due_date || '9').localeCompare(b.due_date || '9');
  const late = todo.filter((d) => d.due_date && d.due_date < t).sort(byDue), soon = todo.filter((d) => d.due_date && d.due_date >= t && d.due_date <= wk).sort(byDue);
  const later = todo.filter((d) => d.due_date && d.due_date > wk).sort(byDue), nodate = todo.filter((d) => !d.due_date);
  const sec = (title, l, cls = '') => (l.length ? `<div class="card mt ${cls}"><div class="card-head"><h2>${title}</h2><b>${l.length}</b></div><ul class="tx-list">${l.map((d) => delRow(d, true)).join('')}</ul></div>` : '');
  return `<div class="grid cols-3">
      <div class="card stat ${late.length ? 'stat-danger' : ''}"><div class="label">Atrasadas</div><div class="value ${late.length ? 'neg' : ''}">${late.length}</div><div class="sub">passaram do prazo</div></div>
      <div class="card stat"><div class="label">Próximos 7 dias</div><div class="value">${soon.length}</div><div class="sub">${todo.length} a fazer no total</div></div>
      <div class="card stat"><div class="label">Entregues</div><div class="value pos">${done.length}</div><div class="sub">de ${list.length}</div></div>
    </div>
    <div class="card mt"><div class="row-actions">
      <label class="inline">Cliente <select id="delCli"><option value="">Todos</option>${clients.map(([id, n]) => `<option value="${id}" ${cui.dcli === id ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
      <label class="inline">Mostrar <select id="delParty"><option value="">🎁 O que a CASACOR entrega</option><option value="cliente" ${cui.dparty === 'cliente' ? 'selected' : ''}>📥 O que o cliente entrega</option><option value="all" ${cui.dparty === 'all' ? 'selected' : ''}>Tudo</option></select></label>
      ${canContracts() ? `<label class="check"><input type="checkbox" id="ctMine" ${cui.mine ? 'checked' : ''}><span>Só as minhas</span></label>` : ''}</div></div>
    ${sec('🔴 Atrasadas', late, 'attention')}${sec('🗓️ Vencem nos próximos 7 dias', soon)}${sec('📅 Depois', later)}${sec('❔ Sem prazo', nodate)}${sec('✅ Entregues', done.slice(0, 40))}
    ${!list.length ? '<div class="card mt"><div class="empty"><div style="font-size:40px">📋</div><p>Nenhuma entrega.</p><p class="muted">Quando um contrato for cadastrado, as entregas da CASACOR para o cliente aparecem aqui.</p></div></div>' : ''}`;
}

/** Atualizar uma entrega: entregue / em parte (quantidade), prazo, observação e prova (foto, PDF, link). */
function openDelUpdate(id) {
  const d = (state.deliverables || []).find((x) => x.id === id); if (!d) return;
  const c = ctById(d.contract_id); const q = d.qty > 1 ? d.qty : 0;
  const st = d.status === 'done' ? 'done' : delPartial(d) ? 'part' : 'todo';
  const links = (d.proof || []).filter((p) => p.url);
  openModal(`<h2>📋 ${esc(d.title)}</h2>
    <p class="muted" style="margin-top:-6px"><b>${esc(ctName(c))}</b>${d.sector ? ` · ${esc(d.sector)}` : ''} · ${isClientOb(d) ? 'o cliente entrega' : 'a CASACOR entrega'}${d.owner_id ? ` · responsável: ${esc(memberName(d.owner_id))}` : ''}${d.status === 'done' && d.done_by ? ` · marcada por ${esc(memberName(d.done_by))}` : ''}</p>
    <div class="form-grid">
      <label class="field full"><span>Situação</span><select name="st">
        <option value="todo" ${st === 'todo' ? 'selected' : ''}>⏳ Ainda não entregue</option>
        <option value="part" ${st === 'part' ? 'selected' : ''}>🌗 Entregue em parte</option>
        <option value="done" ${st === 'done' ? 'selected' : ''}>✅ Entregue</option></select></label>
      ${q ? `<label class="field"><span>Quantos já foram entregues (de ${q})</span><input type="number" name="qd" min="0" max="${q}" value="${d.status === 'done' ? q : d.qty_done || 0}"></label>` : ''}
      <label class="field"><span>Prazo</span><input type="date" name="due" value="${d.due_date || ''}"></label>
      <label class="field full"><span>Observação</span><input name="notes" value="${esc(d.notes || '')}" placeholder="ex.: 6 convites entregues na loja, faltam 4"></label>
      <label class="field full"><span>🔗 Link da prova (post, site, drive…)</span><input name="link" type="url" placeholder="https://"></label>
    </div>
    <h3 class="sub-h">📎 Provas da entrega</h3>
    <div>${(d.proof || []).some((p) => p.path) ? attachmentList((d.proof || []).filter((p) => p.path)) : ''}${links.map((p) => `<div class="small">🔗 <a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.url)}</a></div>`).join('')}${(d.proof || []).length ? '' : '<p class="muted small">Nenhuma ainda. Anexe foto, print ou PDF mostrando que foi entregue.</p>'}</div>
    <label class="btn small file-btn">📷 Anexar foto / print / PDF<input type="file" name="files" accept="image/*,application/pdf" multiple hidden></label>
    <div id="delFiles" class="muted small"></div>
    <div class="modal-actions"><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Fechar</button><button class="btn primary" value="save">Salvar</button></div>`,
  async (action, fd) => {
    if (action !== 'save') return;
    let s = fd.get('st'); let qd = q ? Math.max(0, Math.min(q, Number(fd.get('qd')) || 0)) : 0;
    if (q && s === 'todo' && qd > 0) s = qd >= q ? 'done' : 'part';
    if (q && s === 'part' && qd >= q) s = 'done';
    if (q && s === 'done') qd = q;
    if (q && s === 'part' && !qd) { toast('Diga quantos já foram entregues'); return false; }
    const files = [...(modalForm.querySelector('input[name=files]')?.files || [])];
    const link = String(fd.get('link') || '').trim();
    const add = files.length ? await uploadFiles(files, `entregas/${d.id}`, 'comprovante') : [];
    if (link) add.push({ url: link, by: state.me.user_id, at: new Date().toISOString() });
    const row = { status: s === 'done' ? 'done' : 'todo', qty_done: s === 'todo' ? 0 : qd, due_date: fd.get('due') || null, notes: String(fd.get('notes') || '').trim(),
      done_at: s === 'done' ? (d.status === 'done' ? d.done_at : todayISO()) : null, done_by: s === 'todo' ? null : state.me.user_id };
    if (add.length) row.proof = [...(d.proof || []), ...add];
    await api.update('deliverables', `id=eq.${d.id}`, row);
    toast(s === 'done' ? '✅ Entrega marcada como feita' : s === 'part' ? '🌗 Entrega em parte registrada' : 'Entrega atualizada');
    await loadAll({ quiet: true }); render();
  }, () => {
    bindAttachments(modalForm);
    modalForm.querySelector('input[name=files]')?.addEventListener('change', (e) => { $('#delFiles').textContent = [...e.target.files].map((f) => '📎 ' + f.name).join(' · '); });
  });
}

/** Avisa no celular o responsável pelas entregas novas (função "avisos" do Supabase). */
async function notifyNewDeliverables() {
  try { const token = await api.token(); await fetch(fnUrl('novas=1'), { method: 'POST', headers: { apikey: cfg().key, Authorization: `Bearer ${token}` } }); } catch { /* sem aviso: segue */ }
}

/* ---------- Novo / editar contrato ---------- */
function openContractForm(c) {
  const isEdit = !!c;
  const x = c || { kind: 'cota', edition: state.settings.edition || '', client: '', brand: '', cnpj: '', contact: '', phone: '', email: '', total: 0, pay_info: '', signed_date: todayISO(), signed_both: false, notes: '' };
  const team = state.members.filter((m) => !['pending', 'blocked', 'gate'].includes(m.role));
  const memberOpts = (sel) => `<option value="">— responsável —</option>${team.map((m) => `<option value="${m.user_id}" ${sel === m.user_id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}`;
  const delRow = (d = {}) => `<div class="ct-del-row"><input name="d_title" placeholder="O que a CASACOR entrega (ex.: enviar o selo)" value="${esc(d.title || '')}">
    <input name="d_sector" list="ctSectors" placeholder="Setor" value="${esc(d.sector || '')}"><select name="d_owner">${memberOpts(d.owner_id)}</select><input type="date" name="d_due" value="${d.due_date || ''}"></div>`;
  const obRow = (d = {}) => `<div class="ct-del-row"><input name="o_title" placeholder="O que o cliente entrega (ex.: logo em alta, produtos até 10/10)" value="${esc(d.title || '')}">
    <input name="o_sector" list="ctSectors" placeholder="Setor que acompanha" value="${esc(d.sector || '')}"><select name="o_owner">${memberOpts(d.owner_id)}</select><input type="date" name="o_due" value="${d.due_date || ''}"></div>`;
  openModal(`<h2>${isEdit ? 'Editar contrato' : '📄 Novo contrato'}</h2>
    <div class="form-grid">
      <label class="field"><span>Tipo</span><select name="kind">${Object.entries(CT_KINDS).map(([k, l]) => `<option value="${k}" ${x.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <div class="field"><span>Edição</span><div class="chips-select">${editionChoices(x.edition).map((e) => `<label class="chip-opt"><input type="radio" name="edition" value="${esc(e)}" ${String(x.edition) === e ? 'checked' : ''}><span>${esc(e)}</span></label>`).join('')}</div></div>
      <label class="field full"><span>Cliente (razão social) *</span><input name="client" value="${esc(x.client)}" required placeholder="Ex.: PEDROSA DESIGN LTDA"></label>
      <label class="field"><span>Marca</span><input name="brand" value="${esc(x.brand)}" placeholder="Ex.: Bier Design"></label>
      <label class="field"><span>CNPJ</span><input name="cnpj" value="${esc(x.cnpj)}" inputmode="numeric"></label>
      <label class="field"><span>Contato (pessoa)</span><input name="contact" value="${esc(x.contact)}"></label>
      <label class="field"><span>Telefone / WhatsApp</span><input name="phone" value="${esc(x.phone)}" inputmode="tel" placeholder="(85) 99999-9999"></label>
      <label class="field full"><span>E-mail</span><input name="email" type="email" value="${esc(x.email)}"></label>
      <label class="field"><span>Valor total do contrato (R$) *</span><input class="amount-input" name="total" inputmode="decimal" value="${toCents(x.total) ? centsToInput(toCents(x.total)) : ''}" required></label>
      <label class="field"><span>Data da assinatura</span><input type="date" name="signed_date" value="${x.signed_date || ''}"></label>
      <label class="check full"><input type="checkbox" name="signed_both" ${x.signed_both ? 'checked' : ''}><span>Assinado pelas <b>duas partes</b> (CASACOR e cliente)</span></label>
      <label class="field full"><span>Como o cliente paga</span><input name="pay_info" value="${esc(x.pay_info)}" placeholder="Ex.: Pix casacorceara@casacorceara.com.br · boleto · transferência"></label>
      ${isEdit ? '' : `<div class="field full pay-section"><span class="pay-title">💰 Parcelas a receber</span></div>
      <label class="field"><span>Quantas parcelas</span><input type="number" name="n_parc" min="1" max="36" value="1"></label>
      <label class="field"><span>Vencimento da 1ª</span><input type="date" name="first_due" value="${todayISO()}" required></label>
      <label class="field"><span>Intervalo</span><select name="interval"><option value="month">Todo mês, no mesmo dia</option><option value="15">A cada 15 dias</option><option value="30">A cada 30 dias</option><option value="7">A cada 7 dias</option></select></label>
      <div class="field full" id="ctParcPrev"></div>
      <div class="field full pay-section"><span class="pay-title">🎁 Benefícios do cliente — o que a CASACOR entrega</span></div>
      <div class="field full" id="ctDels">${delRow()}</div>
      <div class="field full"><button type="button" class="btn small" id="ctAddDel">+ entrega da CASACOR</button></div>
      <div class="field full pay-section"><span class="pay-title">📥 O que o cliente tem que entregar</span></div>
      <div class="field full" id="ctObs">${obRow()}</div>
      <div class="field full"><button type="button" class="btn small" id="ctAddOb">+ obrigação do cliente</button></div>`}
      <label class="field full"><span>Observações</span><textarea name="notes" rows="2">${esc(x.notes)}</textarea></label>
      ${isEdit ? '' : '<label class="field full"><span>Contrato (PDF ou foto)</span><input type="file" name="ct_file" accept="application/pdf,image/*" multiple></label>'}
    </div>
    <datalist id="ctSectors">${ctSectors().map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
    <div class="modal-actions"><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Cancelar</button><button class="btn primary" value="save">Salvar</button></div>`,
  async (action, fd) => {
    const total = parseMoney(fd.get('total'));
    if (!String(fd.get('client') || '').trim()) { toast('Informe o cliente'); return false; }
    if (total <= 0) { toast('Informe o valor do contrato'); return false; }
    const data = { kind: fd.get('kind'), edition: String(fd.get('edition') || ''), client: fd.get('client').trim(), brand: fd.get('brand').trim(), cnpj: fd.get('cnpj').trim(),
      contact: fd.get('contact').trim(), phone: fd.get('phone').trim(), email: fd.get('email').trim(), total: total / 100, pay_info: fd.get('pay_info').trim(),
      signed_date: fd.get('signed_date') || null, signed_both: fd.get('signed_both') === 'on', notes: fd.get('notes').trim() };
    if (isEdit) {
      await api.update('contracts', `id=eq.${c.id}`, data);
      toast('Contrato atualizado'); await loadAll({ quiet: true }); render(); setTimeout(() => openContract(c.id), 0); return;
    }
    const id = uuid();
    const files = $('[name="ct_file"]', modalForm).files;
    const attachments = files.length ? await uploadFiles(files, `contratos/${id}`, 'contrato') : [];
    await api.insert('contracts', { id, ...data, attachments });
    const parcs = parcelPlan(total, Number(fd.get('n_parc') || 1), fd.get('first_due'), fd.get('interval'));
    await api.insert('receivables', parcs.map((p, i) => ({ contract_id: id, n: i + 1, amount: p.cents / 100, due_date: p.due })));
    const titles = fd.getAll('d_title'), sectors = fd.getAll('d_sector'), owners = fd.getAll('d_owner'), dues = fd.getAll('d_due');
    const dels = titles.map((t, i) => ({ contract_id: id, party: 'casacor', title: String(t).trim(), sector: String(sectors[i] || '').trim(), owner_id: owners[i] || null, due_date: dues[i] || null })).filter((d) => d.title);
    const oT = fd.getAll('o_title'), oS = fd.getAll('o_sector'), oO = fd.getAll('o_owner'), oD = fd.getAll('o_due');
    const obs = oT.map((t, i) => ({ contract_id: id, party: 'cliente', title: String(t).trim(), sector: String(oS[i] || '').trim(), owner_id: oO[i] || null, due_date: oD[i] || null })).filter((d) => d.title);
    if (dels.length || obs.length) await api.insert('deliverables', [...dels, ...obs]);
    toast('📄 Contrato cadastrado ✅'); await loadAll({ quiet: true }); render(); setTimeout(() => openContract(id), 0);
  }, () => {
    if (isEdit) return;
    const prev = () => {
      const total = parseMoney($('[name="total"]', modalForm).value); const n = Number($('[name="n_parc"]', modalForm).value || 1);
      const p = parcelPlan(total, n, $('[name="first_due"]', modalForm).value, $('[name="interval"]', modalForm).value);
      $('#ctParcPrev').innerHTML = total > 0 && p.length ? `<small class="muted">${p.map((x, i) => `${i + 1}ª ${money(x.cents)} em ${fmtDate(x.due)}`).join(' · ')}</small>` : '';
    };
    $$('[name="total"], [name="n_parc"], [name="first_due"], [name="interval"]', modalForm).forEach((el) => { el.addEventListener('input', prev); el.addEventListener('change', prev); }); prev();
    $('#ctAddDel').addEventListener('click', () => $('#ctDels').insertAdjacentHTML('beforeend', delRow()));
    $('#ctAddOb').addEventListener('click', () => $('#ctObs').insertAdjacentHTML('beforeend', obRow()));
  });
}
/** Divide o valor em parcelas (o centavo que sobra vai na 1ª). */
function parcelPlan(totalCents, n, first, interval) {
  if (!first || !totalCents || n < 1) return [];
  const per = Math.floor(totalCents / n), rest = totalCents - per * n;
  return Array.from({ length: n }, (_, i) => ({ cents: per + (i === 0 ? rest : 0),
    due: interval === 'month' ? addMonthsISO(first, i) : addDaysISO(first, i * Number(interval || 30)) }));
}

/* ---------- Detalhe do contrato ---------- */
function openContract(id) {
  const c = ctById(id); if (!c) return;
  const recs = (state.receivables || []).filter((r) => r.contract_id === id && r.status !== 'cancelled').sort((a, b) => a.n - b.n);
  const allDels = (state.deliverables || []).filter((d) => d.contract_id === id);
  const dels = allDels.filter((d) => !isClientOb(d)), obs = allDels.filter(isClientOb);
  const checks = canContracts() ? contractChecks(c) : [];
  const got = sumR(recs.filter((r) => r.status === 'received'));
  openModal(`<h2>📄 ${esc(ctName(c))}</h2>
    <p class="muted" style="margin-top:-6px">${esc(c.client)}${c.cnpj ? ` · CNPJ ${esc(c.cnpj)}` : ''} · ${esc(CT_KINDS[c.kind] || '')}${c.edition ? ` · edição ${esc(c.edition)}` : ''} · ${esc(unitName())}</p>
    ${checks.length ? `<div class="alert danger" style="margin-bottom:10px"><span class="alert-icon">🧐</span><div class="alert-text"><b>Conferência — falta ou precisa ver:</b><ul style="margin:4px 0 0;padding-left:18px">${checks.map((t) => `<li>${t}</li>`).join('')}</ul></div></div>`
      : canContracts() ? '<div class="alert info" style="margin-bottom:10px"><span class="alert-icon">✅</span><div class="alert-text">Contrato completo: assinado, parcelas, entregas com responsável e prazo, e o contrato anexado.</div></div>' : ''}
    ${canContracts() ? `<dl class="detail-list">
      <dt>Valor</dt><dd><b>${money(toCents(c.total))}</b> · recebido ${money(got)}</dd>
      ${c.contact || c.phone || c.email ? `<dt>Contato</dt><dd>${esc(c.contact)}${c.phone ? ` · <a href="${ctWa(c.phone)}" target="_blank" rel="noopener">📱 ${esc(c.phone)}</a>` : ''}${c.email ? ` · ${esc(c.email)}` : ''}</dd>` : ''}
      ${c.pay_info ? `<dt>Pagamento</dt><dd>${esc(c.pay_info)}</dd>` : ''}
      <dt>Assinatura</dt><dd>${c.signed_date ? fmtDate(c.signed_date) : '—'} · ${c.signed_both ? '✅ assinado pelas duas partes' : '<span class="neg">falta assinatura do cliente</span>'}</dd>
      ${c.notes ? `<dt>Observações</dt><dd>${esc(c.notes)}</dd>` : ''}
    </dl>
    <h3 class="sub-h">💰 Parcelas</h3>
    <ul class="tx-list">${recs.map((r) => { const late = r.status === 'open' && r.due_date < todayISO();
      return `<li class="tx ct-rec ${late ? 'late' : ''}"><div class="tx-main"><div class="tx-title">${r.n}ª parcela · ${money(rcCents(r))} ${r.status === 'received' ? '<span class="badge paid">recebido</span>' : late ? `<span class="badge late">${lateDays(r)} dia(s) de atraso</span>` : ''}</div>
        <div class="tx-meta">${r.status === 'received' ? `recebido em ${fmtDate(r.received_at)}` : `vence ${fmtDate(r.due_date)}`}${r.notes ? ' · ' + esc(r.notes) : ''}${(r.attachments || []).length ? ' · 📎 comprovante' : ''}</div>
        ${r.status === 'open' && lastCob(r) ? `<div class="tx-meta">Última cobrança: ${cobTxt(lastCob(r))}</div>` : ''}</div>
        <div class="row-actions">${r.status === 'open' ? `<button type="button" class="btn small primary" data-rcvok="${r.id}">✅ Recebido</button>${c.phone ? `<button type="button" class="btn small wa-btn" data-rcvwa="${r.id}">📲 Cobrar</button>` : ''}` : `<button type="button" class="btn small" data-rcvundo="${r.id}">Desfazer</button>`}<button type="button" class="btn small" data-rcvedit="${r.id}">Editar</button></div></li>`; }).join('') || '<li class="muted">Nenhuma parcela.</li>'}</ul>
    <button type="button" class="btn small" id="rcvAdd">+ parcela</button>` : ''}
    <h3 class="sub-h">🎁 Benefícios do cliente — o que a CASACOR entrega</h3>
    <ul class="tx-list">${dels.map((d) => `<li class="tx"><label class="check" style="margin-right:8px"><input type="checkbox" data-deldone="${d.id}" ${d.status === 'done' ? 'checked' : ''}><span></span></label>
      <div class="tx-main"><div class="tx-title" ${d.status === 'done' ? 'style="text-decoration:line-through;opacity:.6"' : ''}>${esc(d.title)}${delQty(d)}${(d.proof || []).length ? ' 📎' : ''}</div>
      <div class="tx-meta">${esc(d.sector || 'sem setor')} · ${d.owner_id ? esc(memberName(d.owner_id)) : '<span class="neg">sem responsável</span>'}${d.due_date ? ` · prazo ${fmtDate(d.due_date)}` : ' · <span class="neg">sem prazo</span>'}</div></div>
      ${canContracts() ? `<button type="button" class="btn small" data-deledit="${d.id}">Editar</button>` : ''}</li>`).join('') || '<li class="muted">Nenhuma entrega.</li>'}</ul>
    ${canContracts() ? '<button type="button" class="btn small" id="delAdd">+ entrega da CASACOR</button>' : ''}
    <h3 class="sub-h">📥 O que o cliente tem que entregar</h3>
    <ul class="tx-list">${obs.map((d) => { const late = d.status === 'todo' && d.due_date && d.due_date < todayISO();
      return `<li class="tx ${late ? 'late' : ''}"><label class="check" style="margin-right:8px"><input type="checkbox" data-deldone="${d.id}" ${d.status === 'done' ? 'checked' : ''}><span></span></label>
      <div class="tx-main"><div class="tx-title" ${d.status === 'done' ? 'style="text-decoration:line-through;opacity:.6"' : ''}>${esc(d.title)}</div>
      <div class="tx-meta">${d.status === 'done' ? `recebido ${fmtDate(d.done_at)}` : d.due_date ? `${late ? '<b class="neg">' : ''}até ${fmtDate(d.due_date)}${late ? ' (atrasado)</b>' : ''}` : '<span class="neg">sem prazo</span>'}${d.owner_id ? ` · acompanha: ${esc(memberName(d.owner_id))}` : ''}${d.sector ? ` · ${esc(d.sector)}` : ''}</div></div>
      ${canContracts() ? `<button type="button" class="btn small" data-deledit="${d.id}">Editar</button>` : ''}</li>`; }).join('') || '<li class="muted">Nada cadastrado.</li>'}</ul>
    ${canContracts() ? `<button type="button" class="btn small" id="obAdd">+ obrigação do cliente</button>
    <h3 class="sub-h">📎 Contrato e anexos</h3><div id="ctAtts">${attachmentList(c.attachments || [])}</div>
    <label class="btn small file-btn">📎 Anexar contrato / documento<input type="file" id="ctAttIn" accept="application/pdf,image/*" multiple hidden></label>` : ''}
    <div class="modal-actions">${canContracts() ? `<button type="button" class="btn danger" id="ctCancel">${c.status === 'cancelled' ? 'Reativar' : 'Cancelar contrato'}</button>` : ''}${isAdmin() ? '<button type="button" class="btn danger" id="ctDelete">🗑️ Excluir</button>' : ''}<span class="spacer"></span>
      <button class="btn" value="cancel" formnovalidate>Fechar</button>${canContracts() ? '<button type="button" class="btn primary" id="ctEdit">Editar dados</button>' : ''}</div>`,
  () => {}, () => {
    const reopen = async (msg) => { if (msg) toast(msg); await loadAll({ quiet: true }); render(); openContract(id); };
    bindAttachments(modalForm);
    $$('[data-deldone]', modalForm).forEach((cb) => cb.addEventListener('change', async () => { await setDelDone(cb.dataset.deldone, cb.checked); reopen(); }));
    $('#ctEdit')?.addEventListener('click', () => openContractForm(c));
    $('#ctDelete')?.addEventListener('click', async () => {
      if (!confirm(`Excluir DE VEZ o contrato ${ctName(c)}?\n\nApaga também as parcelas, os recebimentos, as cobranças e as entregas. Não dá para desfazer.\n\n(Para só parar de cobrar, use "Cancelar contrato".)`)) return;
      try { await api.remove('contracts', `id=eq.${id}`); modal.close(); toast('🗑️ Contrato excluído'); await loadAll({ quiet: true }); render(); } catch (e) { toast(e.message); }
    });
    $('#ctCancel')?.addEventListener('click', async () => { if (!confirm(c.status === 'cancelled' ? 'Reativar este contrato?' : 'Cancelar este contrato? As parcelas em aberto deixam de ser cobradas.')) return; await api.update('contracts', `id=eq.${id}`, { status: c.status === 'cancelled' ? 'active' : 'cancelled' }); reopen(c.status === 'cancelled' ? 'Contrato reativado' : 'Contrato cancelado'); });
    $('#ctAttIn')?.addEventListener('change', async (e) => { const atts = await uploadFiles(e.target.files, `contratos/${id}`, 'contrato'); await api.update('contracts', `id=eq.${id}`, { attachments: [...(c.attachments || []), ...atts] }); reopen('Anexado ✅'); });
    $$('[data-rcvok]', modalForm).forEach((b) => b.addEventListener('click', () => openReceive(recs.find((r) => r.id === b.dataset.rcvok), c)));
    $$('[data-rcvundo]', modalForm).forEach((b) => b.addEventListener('click', async () => { if (!confirm('Voltar esta parcela para "a receber"?')) return; await api.update('receivables', `id=eq.${b.dataset.rcvundo}`, { status: 'open', received_at: null, received_amount: null }); reopen(); }));
    $$('[data-rcvwa]', modalForm).forEach((b) => b.addEventListener('click', async () => { const r = recs.find((x) => x.id === b.dataset.rcvwa); window.open(ctCobranca(r, c), '_blank', 'noopener'); try { await addCob(r, { how: 'whatsapp', note: '' }); toast('📲 Cobrança registrada'); } catch (e) { toast(e.message); } }));
    $$('[data-rcvedit]', modalForm).forEach((b) => b.addEventListener('click', () => openRecForm(c, recs.find((r) => r.id === b.dataset.rcvedit))));
    $('#rcvAdd')?.addEventListener('click', () => openRecForm(c));
    $$('[data-deledit]', modalForm).forEach((b) => b.addEventListener('click', () => openDelForm(c, allDels.find((d) => d.id === b.dataset.deledit))));
    $('#delAdd')?.addEventListener('click', () => openDelForm(c, null, 'casacor'));
    $('#obAdd')?.addEventListener('click', () => openDelForm(c, null, 'cliente'));
  });
}
async function setDelDone(id, done) {
  const d = (state.deliverables || []).find((x) => x.id === id);
  await api.update('deliverables', `id=eq.${id}`, { status: done ? 'done' : 'todo', done_at: done ? todayISO() : null, done_by: done ? state.me.user_id : null, ...(d?.qty > 1 ? { qty_done: done ? d.qty : 0 } : {}) });
  toast(done ? 'Entrega feita ✅' : 'Entrega voltou para "a fazer"');
}

const ctWa = (phone) => { const d = String(phone || '').replace(/\D/g, ''); return `https://wa.me/${d.length <= 11 ? '55' + d : d}`; };
function ctCobranca(r, c) {
  const late = r.due_date < todayISO();
  const msg = `Olá${c.contact ? ', ' + c.contact.split(' ')[0] : ''}! Tudo bem? Aqui é da CASACOR ${unitName()}.\n\n`
    + `${late ? `Consta em aberto, há ${lateDays(r)} dia(s),` : r.due_date === todayISO() ? 'Passando para lembrar que vence hoje' : 'Passando para lembrar, com antecedência,'} a ${r.n}ª parcela do contrato ${ctName(c)} (${CT_KINDS[c.kind] || 'contrato'}${c.edition ? ' ' + c.edition : ''}), no valor de ${money(toCents(r.amount))}, com vencimento em ${fmtDate(r.due_date)}.\n`
    + (c.pay_info ? `Pagamento: ${c.pay_info}\n` : '') + `\nSe já pagou, por favor desconsidere e nos envie o comprovante. Obrigado!`;
  return `${ctWa(c.phone)}?text=${encodeURIComponent(msg)}`;
}

function openReceive(r, c) {
  openModal(`<h2>✅ Recebido — ${esc(ctName(c))}</h2><p class="muted" style="margin-top:-6px">${r.n}ª parcela · vencimento ${fmtDate(r.due_date)}</p>
    <div class="form-grid">
      <label class="field"><span>Valor recebido (R$)</span><input class="amount-input" name="amount" inputmode="decimal" value="${centsToInput(toCents(r.amount))}" required></label>
      <label class="field"><span>Data do recebimento</span><input type="date" name="received_at" value="${todayISO()}" required></label>
      <label class="field full"><span>Comprovante (opcional)</span><input type="file" name="rc_file" accept="application/pdf,image/*" multiple></label>
      <label class="field full"><span>Observação</span><input name="notes" value="${esc(r.notes || '')}"></label>
    </div>
    <div class="modal-actions"><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Cancelar</button><button class="btn primary" value="save">Confirmar recebimento</button></div>`,
  async (action, fd) => {
    const cents = parseMoney(fd.get('amount')); if (cents <= 0) { toast('Informe o valor'); return false; }
    const files = $('[name="rc_file"]', modalForm).files;
    const atts = files.length ? await uploadFiles(files, `contratos/${c.id}`, 'comprovante') : [];
    await api.update('receivables', `id=eq.${r.id}`, { status: 'received', received_at: fd.get('received_at'), received_amount: cents / 100, notes: fd.get('notes').trim(), attachments: [...(r.attachments || []), ...atts] });
    toast(`Recebido ${money(cents)} ✅`); await loadAll({ quiet: true }); render(); setTimeout(() => openContract(c.id), 0);
  });
}

function openRecForm(c, r) {
  const n = (state.receivables || []).filter((x) => x.contract_id === c.id && x.status !== 'cancelled').length;
  openModal(`<h2>${r ? `Editar ${r.n}ª parcela` : '+ Parcela'} — ${esc(ctName(c))}</h2>
    <div class="form-grid">
      <label class="field"><span>Valor (R$)</span><input class="amount-input" name="amount" inputmode="decimal" value="${r ? centsToInput(toCents(r.amount)) : ''}" required></label>
      <label class="field"><span>Vencimento</span><input type="date" name="due_date" value="${r?.due_date || todayISO()}" required></label>
    </div>
    <div class="modal-actions">${r ? '<button class="btn danger" value="del" formnovalidate>Excluir parcela</button>' : ''}<span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Cancelar</button><button class="btn primary" value="save">Salvar</button></div>`,
  async (action, fd) => {
    if (action === 'del') { if (!confirm('Excluir esta parcela?')) return false; await api.remove('receivables', `id=eq.${r.id}`); }
    else {
      const cents = parseMoney(fd.get('amount')); if (cents <= 0) { toast('Informe o valor'); return false; }
      if (r) await api.update('receivables', `id=eq.${r.id}`, { amount: cents / 100, due_date: fd.get('due_date') });
      else await api.insert('receivables', { contract_id: c.id, n: n + 1, amount: cents / 100, due_date: fd.get('due_date') });
    }
    await loadAll({ quiet: true }); render(); setTimeout(() => openContract(c.id), 0);
  });
}

function openDelForm(c, d, party0) {
  const party = d?.party || party0 || 'casacor'; const cli = party === 'cliente';
  const team = state.members.filter((m) => !['pending', 'blocked', 'gate'].includes(m.role));
  openModal(`<h2>${d ? 'Editar' : '+'} ${cli ? 'obrigação do cliente' : 'entrega da CASACOR'} — ${esc(ctName(c))}</h2>
    <div class="form-grid">
      <label class="field full"><span>${cli ? 'O que o cliente tem que entregar' : 'O que a CASACOR entrega'} *</span><input name="title" value="${esc(d?.title || '')}" required></label>
      <label class="field"><span>Setor</span><input name="sector" list="ctSectors2" value="${esc(d?.sector || '')}"></label>
      <label class="field"><span>Responsável</span><select name="owner"><option value="">—</option>${team.map((m) => `<option value="${m.user_id}" ${d?.owner_id === m.user_id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
      <label class="field"><span>Prazo</span><input type="date" name="due" value="${d?.due_date || ''}"></label>
      <label class="field"><span>Quantidade <small class="muted">(ex.: 10 convites)</small></span><input type="number" name="qty" min="1" value="${d?.qty || ''}"></label>
      <label class="field full"><span>Observação</span><input name="notes" value="${esc(d?.notes || '')}"></label>
    </div>
    <datalist id="ctSectors2">${ctSectors().map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
    <div class="modal-actions">${d ? '<button class="btn danger" value="del" formnovalidate>Excluir</button>' : ''}<span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Cancelar</button><button class="btn primary" value="save">Salvar</button></div>`,
  async (action, fd) => {
    if (action === 'del') { if (!confirm('Excluir esta entrega?')) return false; await api.remove('deliverables', `id=eq.${d.id}`); }
    else {
      const row = { title: fd.get('title').trim(), sector: fd.get('sector').trim(), owner_id: fd.get('owner') || null, due_date: fd.get('due') || null, notes: fd.get('notes').trim(), qty: Number(fd.get('qty')) > 1 ? Number(fd.get('qty')) : null };
      if (!row.title) { toast('Diga o que é a entrega'); return false; }
      if (d) await api.update('deliverables', `id=eq.${d.id}`, row); else { await api.insert('deliverables', { contract_id: c.id, party, ...row }); if (row.owner_id) notifyNewDeliverables(); }
    }
    await loadAll({ quiet: true }); render(); setTimeout(() => openContract(c.id), 0);
  });
}

function bindContratos(v) {
  $$('[data-cttab]', v).forEach((b) => b.addEventListener('click', () => { cui.tab = b.dataset.cttab; render(); }));
  $$('#ctNew', v).forEach((b) => b.addEventListener('click', () => openContractForm()));
  $('#ctPaste', v)?.addEventListener('click', openPasteContract);
  $('#ctRead', v)?.addEventListener('click', () => openReadContract());
  if (cui.tab === 'cobranca') bindCobranca(v);
  $('#ctXls', v)?.addEventListener('click', exportContractsXlsx);
  $('#ctEd', v)?.addEventListener('change', (e) => { cui.edition = e.target.value; render(); });
  $('#ctMine', v)?.addEventListener('change', (e) => { cui.mine = e.target.checked; render(); });
  $('#delCli', v)?.addEventListener('change', (e) => { cui.dcli = e.target.value; render(); });
  $('#delParty', v)?.addEventListener('change', (e) => { cui.dparty = e.target.value; render(); });
  $$('li[data-delupd]', v).forEach((el) => el.addEventListener('click', (e) => { const b = e.target.closest('[data-ctopen]'); if (b) return; openDelUpdate(el.dataset.delupd); }));
  $$('[data-ctopen]', v).forEach((el) => el.addEventListener('click', (e) => { if (e.target.closest('input,label')) return; openContract(el.dataset.ctopen); }));
  $$('[data-deldone]', v).forEach((cb) => cb.addEventListener('change', async () => { try { await setDelDone(cb.dataset.deldone, cb.checked); } catch (e) { toast(e.message); } await loadAll({ quiet: true }); render(); }));
}

/* ---------- Colar contrato lido pelo Claude ----------
   O Claude lê o contrato na conversa e devolve um bloco "CASACOR-CONTRATO { ... }" (JSON).
   Aqui: cola → confere o resumo → cadastra contrato, parcelas, benefícios e obrigações do cliente. */
function parseClaudeContract(txt) {
  const t = String(txt || ''); const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('Não achei os dados do contrato no texto colado. Copie o bloco inteiro do contrato lido.');
  let j; try { j = JSON.parse(t.slice(a, b + 1)); } catch { throw new Error('O texto colado está incompleto. Copie de novo o bloco inteiro, do primeiro { até o último }.'); }
  return normContract(j);
}
function normContract(j) {
  const num = (v) => (typeof v === 'number' ? Math.round(v * 100) : parseMoney(String(v ?? '')));
  const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
  const kinds = Object.keys(CT_KINDS);
  return {
    unit: String(j.franquia || '').toLowerCase().startsWith('pi') ? 'pi' : String(j.franquia || '').toLowerCase().startsWith('ce') ? 'ce' : state.unit,
    kind: kinds.includes(j.tipo) ? j.tipo : 'outro', edition: String(j.edicao || state.settings.edition || ''),
    client: String(j.cliente || '').trim(), brand: String(j.marca || '').trim(), cnpj: String(j.cnpj || '').trim(),
    contact: String(j.contato || '').trim(), phone: String(j.telefone || '').trim(), email: String(j.email || '').trim(),
    total: num(j.valor_total), pay_info: String(j.pagamento || '').trim(), signed_date: date(j.data_assinatura), signed_both: !!j.assinado_pelas_duas_partes,
    notes: [j.observacoes, ...(Array.isArray(j.pontos_de_atencao) ? j.pontos_de_atencao.map((x) => '⚠️ ' + x) : [])].filter(Boolean).join('\n'),
    parcelas: (j.parcelas || []).map((p) => ({ cents: num(p.valor), due: date(p.vencimento) })).filter((p) => p.cents > 0 && p.due),
    casacor: (j.entregas_casacor || []).map((d) => ({ title: String(d.o_que || '').trim(), sector: String(d.setor || '').trim(), due: date(d.prazo), qty: Number(d.quantidade) > 1 ? Math.round(Number(d.quantidade)) : null })).filter((d) => d.title),
    cliente: (j.obrigacoes_cliente || []).map((d) => ({ title: String(d.o_que || '').trim(), sector: String(d.setor || '').trim(), due: date(d.prazo) })).filter((d) => d.title),
    resumo: String(j.resumo || ''), atencao: Array.isArray(j.pontos_de_atencao) ? j.pontos_de_atencao : [],
  };
}
/** Cadastra o contrato lido (texto colado ou leitura automática), com parcelas, entregas e as páginas anexadas. */
async function saveReadContract(x, pageFiles = [], owner = '') {
  if (!x.client || !x.total) throw new Error('Faltam o cliente ou o valor do contrato.');
  if (unitsOn() && x.unit !== state.unit && !myUnits().some((u) => u.code === x.unit)) throw new Error(`Você não tem acesso à franquia ${unitName(x.unit)}.`);
  const id = uuid(); const unit = unitsOn() ? x.unit : undefined; const U = unit ? { unit } : {};
  const attachments = pageFiles.length ? await uploadFiles(pageFiles, `contratos/${id}`, 'contrato') : [];
  await api.insert('contracts', { id, ...U, kind: x.kind, edition: x.edition, client: x.client, brand: x.brand, cnpj: x.cnpj, contact: x.contact, phone: x.phone, email: x.email,
    total: x.total / 100, pay_info: x.pay_info, signed_date: x.signed_date, signed_both: x.signed_both, notes: x.notes, attachments });
  if (x.parcelas.length) await api.insert('receivables', x.parcelas.map((p, i) => ({ ...U, contract_id: id, n: i + 1, amount: p.cents / 100, due_date: p.due })));
  const dl = [...x.casacor.map((d) => ({ party: 'casacor', ...d })), ...x.cliente.map((d) => ({ party: 'cliente', ...d }))]
    .map((d) => ({ ...U, contract_id: id, party: d.party, title: d.title, sector: d.sector, due_date: d.due || null, qty: d.qty || null, owner_id: d.party === 'casacor' && owner ? owner : null }));
  if (dl.length) { await api.insert('deliverables', dl); if (owner && x.casacor.length) notifyNewDeliverables(); }
  if (unit && unit !== state.unit) { state.unit = unit; applyUnit(); }
  toast('📄 Contrato cadastrado ✅ — confira a Conferência'); await loadAll({ quiet: true }); render(); setTimeout(() => openContract(id), 0);
}
const CT_OWNER_KEY = 'ct_entregas_resp';
function ownerPick() {
  let last = ''; try { last = localStorage.getItem(CT_OWNER_KEY) || ''; } catch {}
  const team = state.members.filter((m) => !['pending', 'blocked', 'gate'].includes(m.role));
  if (!team.some((m) => m.user_id === last)) last = team.find((m) => m.can_deliveries && m.role !== 'admin')?.user_id || '';
  return `<label class="field full"><span>🎁 Responsável pelas entregas da CASACOR</span><select name="ct_owner"><option value="">— escolher depois —</option>${team.map((m) => `<option value="${m.user_id}" ${m.user_id === last ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>
    <small class="muted">Todas as entregas (benefícios do cliente) já vão para essa pessoa, com aviso no celular dela. Depois dá para trocar item por item em Editar.</small></label>`;
}
function ownerSaved(v) { try { localStorage.setItem(CT_OWNER_KEY, v || ''); } catch {} return v || ''; }
/** Resumo detalhado do contrato lido, para conferir antes de cadastrar. */
function readPreview(x) {
  const li = (l, f) => (l.length ? `<ul style="margin:4px 0 8px;padding-left:18px">${l.map(f).join('')}</ul>` : '<p class="muted small">— nada no contrato —</p>');
  return `${x.resumo ? `<div class="alert info"><span class="alert-icon">📄</span><div class="alert-text">${esc(x.resumo)}</div></div>` : ''}
    <dl class="detail-list"><dt>Cliente</dt><dd><b>${esc(x.brand || x.client)}</b>${x.brand && x.client ? ` · ${esc(x.client)}` : ''}${x.cnpj ? ` · CNPJ ${esc(x.cnpj)}` : ''}</dd>
      <dt>Contrato</dt><dd>${esc(CT_KINDS[x.kind])} · ${esc(unitName(x.unit))} · edição ${esc(x.edition || '—')} · assinado ${x.signed_date ? fmtDate(x.signed_date) : '—'} ${x.signed_both ? '✅ pelas duas partes' : '<span class="neg">(falta assinatura do cliente)</span>'}</dd>
      <dt>Valor</dt><dd><b>${money(x.total)}</b>${x.pay_info ? ` · ${esc(x.pay_info)}` : ''}</dd>
      ${x.contact || x.phone || x.email ? `<dt>Contato</dt><dd>${esc([x.contact, x.phone, x.email].filter(Boolean).join(' · '))}</dd>` : ''}</dl>
    <h3 class="sub-h">💰 Datas de pagamento</h3>${li(x.parcelas, (p, i) => `<li>${i + 1}ª: <b>${money(p.cents)}</b> em ${fmtDate(p.due)}</li>`)}
    <h3 class="sub-h">🎁 Benefícios do cliente — o que a CASACOR entrega</h3>${li(x.casacor, (d) => `<li>${esc(d.title)}${d.qty ? ` <b>(${d.qty})</b>` : ''}${d.sector ? ` <span class="muted">· ${esc(d.sector)}</span>` : ''}${d.due ? ` · até ${fmtDate(d.due)}` : ''}</li>`)}
    <h3 class="sub-h">📥 O que o cliente tem que entregar</h3>${li(x.cliente, (d) => `<li>${esc(d.title)}${d.due ? ` · até ${fmtDate(d.due)}` : ''}</li>`)}
    ${x.atencao.length ? `<h3 class="sub-h">⚠️ Pontos de atenção</h3>${li(x.atencao, (t) => `<li>${esc(t)}</li>`)}` : ''}`;
}
function openPasteContract() {
  openModal(`<h2>📋 Colar texto do contrato</h2>
    <p class="muted" style="margin-top:-6px">Cole aqui o texto do contrato lido — o bloco que começa com <b>CASACOR-CONTRATO</b>, inteiro. O app mostra um resumo para conferir antes de cadastrar.</p>
    <label class="field full"><textarea name="txt" rows="8" placeholder="CASACOR-CONTRATO { ... }"></textarea></label>
    <div id="ctPrev"></div>
    ${ownerPick()}
    <div class="modal-actions"><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Cancelar</button><button class="btn primary" value="save">Cadastrar contrato</button></div>`,
  async (action, fd) => {
    let x; try { x = parseClaudeContract(fd.get('txt')); } catch (e) { toast(e.message); return false; }
    try { await saveReadContract(x, [], ownerSaved(fd.get('ct_owner'))); } catch (e) { toast(e.message); return false; }
  }, () => {
    const ta = $('[name="txt"]', modalForm);
    ta.addEventListener('input', () => {
      const box = $('#ctPrev');
      try { const x = parseClaudeContract(ta.value);
        box.innerHTML = `<div class="alert info"><span class="alert-icon">📄</span><div class="alert-text"><b>${esc(x.brand || x.client)}</b> · ${esc(CT_KINDS[x.kind])} · ${esc(unitName(x.unit))} · edição ${esc(x.edition)}<br>
          Valor <b>${money(x.total)}</b> · ${x.parcelas.length} parcela(s): ${x.parcelas.map((p) => `${money(p.cents)} em ${fmtDate(p.due)}`).join(', ') || '—'}<br>
          🎁 ${x.casacor.length} entrega(s) da CASACOR · 📥 ${x.cliente.length} obrigação(ões) do cliente</div></div>`;
      } catch (e) { box.innerHTML = ta.value.trim() ? `<p class="neg small">${esc(e.message)}</p>` : ''; }
    });
  });
}

/* ---------- Planilha (Excel) dos contratos ---------- */
async function exportContractsXlsx() {
  try { await loadScriptOnce(XLSX_LIB); } catch { toast('Sem internet para gerar a planilha'); return; }
  const cs = state.contracts || []; const cn = (id) => ctName(ctById(id));
  const sheets = [
    ['Contratos', cs.map((c) => { const recs = (state.receivables || []).filter((r) => r.contract_id === c.id && r.status !== 'cancelled');
      return { Cliente: c.client, Marca: c.brand, CNPJ: c.cnpj, Tipo: CT_KINDS[c.kind] || c.kind, Franquia: unitName(c.unit), Edição: c.edition, 'Valor do contrato': toCents(c.total) / 100,
        Recebido: sumR(recs.filter((r) => r.status === 'received')) / 100, 'A receber': sumR(recs.filter((r) => r.status === 'open')) / 100,
        Atrasado: sumR(recs.filter((r) => r.status === 'open' && r.due_date < todayISO())) / 100, Pagamento: c.pay_info, Contato: c.contact, Telefone: c.phone, 'E-mail': c.email,
        'Assinado em': c.signed_date ? fmtDate(c.signed_date) : '', 'Assinado pelas duas partes': c.signed_both ? 'sim' : 'NÃO', Situação: c.status === 'cancelled' ? 'cancelado' : 'ativo', Observações: c.notes }; })],
    ['Parcelas a receber', (state.receivables || []).filter((r) => r.status !== 'cancelled').sort((a, b) => a.due_date.localeCompare(b.due_date)).map((r) => ({
      Cliente: cn(r.contract_id), Parcela: r.n, Valor: toCents(r.amount) / 100, Vencimento: fmtDate(r.due_date),
      Situação: r.status === 'received' ? 'recebido' : r.due_date < todayISO() ? `ATRASADA (${lateDays(r)} dias)` : 'a receber',
      'Recebido em': r.received_at ? fmtDate(r.received_at) : '', 'Valor recebido': r.received_amount != null ? toCents(r.received_amount) / 100 : '' }))],
    ['Cobranças', (state.receivables || []).flatMap((r) => cobLog(r).map((x) => ({ Cliente: cn(r.contract_id), Parcela: r.n, Valor: toCents(r.amount) / 100, Vencimento: fmtDate(r.due_date),
      'Cobrado em': fmtDate(x.at), Como: COB_HOW[x.how] || '', 'Quem cobrou': x.by_name || '', 'O que o cliente disse': x.note || '', 'Prometeu pagar': x.promise ? fmtDate(x.promise) : '',
      'Situação hoje': r.status === 'received' ? `recebido ${fmtDate(r.received_at)}` : r.due_date < todayISO() ? 'atrasada' : 'a receber' })))],
    ['Benefícios (CASACOR entrega)', (state.deliverables || []).filter((d) => !isClientOb(d)).map((d) => ({ Cliente: cn(d.contract_id), 'O que a CASACOR entrega': d.title, Setor: d.sector, Responsável: d.owner_id ? memberName(d.owner_id) : '', Prazo: d.due_date ? fmtDate(d.due_date) : '', Situação: d.status === 'done' ? `feito ${fmtDate(d.done_at)}` : 'a fazer' }))],
    ['O cliente entrega', (state.deliverables || []).filter(isClientOb).map((d) => ({ Cliente: cn(d.contract_id), 'O que o cliente entrega': d.title, Prazo: d.due_date ? fmtDate(d.due_date) : '', Acompanha: d.owner_id ? memberName(d.owner_id) : '', Situação: d.status === 'done' ? `recebido ${fmtDate(d.done_at)}` : d.due_date && d.due_date < todayISO() ? 'ATRASADO' : 'pendente' }))],
  ];
  const wb = XLSX.utils.book_new();
  for (const [n, rows] of sheets) {
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ '(vazio)': '' }]);
    if (rows.length) ws['!cols'] = Object.keys(rows[0]).map((k) => ({ wch: Math.min(50, Math.max(k.length + 2, ...rows.slice(0, 200).map((r) => String(r[k] ?? '').length + 1))) }));
    XLSX.utils.book_append_sheet(wb, ws, n.slice(0, 31));
  }
  const file = new File([XLSX.write(wb, { bookType: 'xlsx', type: 'array' })], `CASACOR ${unitName()} - contratos ${todayISO()}.xlsx`, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  try { if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: file.name }); return; } } catch (e) { if (e?.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast('📊 Planilha de contratos baixada');
}

/* ---------- Aba Cobrança: atrasadas e as que vencem em 7 dias, com histórico de quem cobrou ---------- */
function ctCobrancaView() {
  const late = lateRecs().sort((a, b) => a.due_date.localeCompare(b.due_date)), soon = soonRecs(7).sort((a, b) => a.due_date.localeCompare(b.due_date));
  const card = (r) => { const c = ctById(r.contract_id); const isLate = r.due_date < todayISO(); const lc = lastCob(r); const cobToday = lc && lc.at === todayISO();
    return `<li class="tx ct-rec ${isLate ? 'late' : ''}"><div class="tx-main"><div class="tx-title">${esc(ctName(c))} · <b>${money(rcCents(r))}</b> ${isLate ? `<span class="badge late">${lateDays(r)} dia(s) de atraso</span>` : r.due_date === todayISO() ? '<span class="badge">vence hoje</span>' : ''}</div>
      <div class="tx-meta">${r.n}ª parcela · vence ${fmtDate(r.due_date)}${c?.contact ? ` · ${esc(c.contact)}` : ''}${c?.phone ? ` · 📱 ${esc(c.phone)}` : ' · <span class="neg">sem telefone</span>'}</div>
      ${lc ? `<div class="tx-meta">Última: ${cobTxt(lc)}${cobLog(r).length > 1 ? ` · ${cobLog(r).length} cobranças` : ''}</div>` : '<div class="tx-meta muted">Ainda não cobrado.</div>'}
      ${cobToday ? '<div class="tx-meta pos">✔ Já cobrado hoje</div>' : ''}</div>
      <div class="row-actions">${c?.phone ? `<button type="button" class="btn small wa-btn" data-cobwa="${r.id}">📲 ${isLate ? 'Cobrar' : 'Lembrar'} no WhatsApp</button>` : ''}
        <button type="button" class="btn small" data-cobnote="${r.id}">📝 Anotar cobrança</button><button type="button" class="btn small primary" data-cobok="${r.id}">✅ Recebido</button>
        <button type="button" class="btn small" data-ctopen2="${r.contract_id}">Contrato</button></div></li>`; };
  const sec = (title, l, help) => `<div class="card mt"><div class="card-head"><h2>${title}</h2><b>${money(sumR(l))}</b></div>${help ? `<p class="muted small" style="margin-top:-6px">${help}</p>` : ''}
    ${l.length ? `<ul class="tx-list">${l.map(card).join('')}</ul>` : '<div class="empty small">Nada aqui. 👍</div>'}</div>`;
  return `<div class="card"><p class="muted" style="margin:0">Aqui ficam as parcelas para <b>cobrar</b> (atrasadas) e para <b>lembrar</b> (vencem nos próximos 7 dias). O botão do WhatsApp abre a conversa com a mensagem pronta e já registra a cobrança. Use <b>📝 Anotar cobrança</b> para ligação, e-mail ou o que o cliente respondeu.</p></div>
    ${sec('🔴 Atrasadas — cobrar', late)}
    ${sec('🟡 Vencem nos próximos 7 dias — lembrar', soon, 'Um lembrete amigável antes de vencer evita atraso.')}`;
}

function openCobNote(r) {
  const c = ctById(r.contract_id);
  openModal(`<h2>📝 Anotar cobrança — ${esc(ctName(c))}</h2><p class="muted" style="margin-top:-6px">${r.n}ª parcela · ${money(rcCents(r))} · vence ${fmtDate(r.due_date)}</p>
    ${cobLog(r).length ? `<h3 class="sub-h">Histórico</h3><ul class="tx-list">${cobLog(r).slice().reverse().map((x) => `<li class="tx"><div class="tx-main"><div class="tx-meta">${cobTxt(x)}</div></div></li>`).join('')}</ul>` : ''}
    <div class="form-grid">
      <label class="field"><span>Como cobrou</span><select name="how">${Object.entries(COB_HOW).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
      <label class="field"><span>Data</span><input type="date" name="at" value="${todayISO()}" required></label>
      <label class="field full"><span>O que o cliente disse</span><input name="note" placeholder="Ex.: vai pagar na sexta / pediu o Pix de novo / não atendeu"></label>
      <label class="field"><span>Prometeu pagar em (opcional)</span><input type="date" name="promise"></label>
    </div>
    <div class="modal-actions"><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Cancelar</button><button class="btn primary" value="save">Salvar</button></div>`,
  async (action, fd) => {
    await addCob(r, { at: fd.get('at') || todayISO(), how: fd.get('how'), note: String(fd.get('note') || '').trim(), promise: fd.get('promise') || null });
    toast('Cobrança anotada ✅'); await loadAll({ quiet: true }); render();
  });
}

function bindCobranca(v) {
  $$('[data-cobwa]', v).forEach((b) => b.addEventListener('click', async () => {
    const r = (state.receivables || []).find((x) => x.id === b.dataset.cobwa); const c = ctById(r.contract_id);
    window.open(ctCobranca(r, c), '_blank', 'noopener'); // abre primeiro (o iPhone bloqueia se esperar)
    try { await addCob(r, { how: 'whatsapp', note: '' }); toast('📲 Cobrança registrada'); render(); } catch (e) { toast(e.message); }
  }));
  $$('[data-cobnote]', v).forEach((b) => b.addEventListener('click', () => openCobNote((state.receivables || []).find((x) => x.id === b.dataset.cobnote))));
  $$('[data-cobok]', v).forEach((b) => b.addEventListener('click', () => { const r = (state.receivables || []).find((x) => x.id === b.dataset.cobok); openReceive(r, ctById(r.contract_id)); }));
  $$('[data-ctopen2]', v).forEach((b) => b.addEventListener('click', () => openContract(b.dataset.ctopen2)));
}

/* ---------- 📷 Ler contrato: fotos de cada página (ou PDF) → leitura automática → conferir → cadastrar ---------- */
/** Foto em formato que a leitura aceita (ex.: HEIC do iPhone → JPEG). */
async function toJpeg(f) {
  const img = await createImageBitmap(f); const k = Math.min(1, 1800 / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85)); return new File([blob], f.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
}
const fileToB64 = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(new Error('Não consegui abrir o arquivo')); r.readAsDataURL(f); });
function openReadContract(pages = []) {
  let result = null;
  openModal(`<h2>📷 Ler contrato</h2>
    <p class="muted" style="margin-top:-6px">Bata <b>uma foto de cada página</b>, na ordem (1ª, 2ª, 3ª…). Pode ser deitada. Se tiver o <b>PDF</b>, melhor ainda. Depois toque em <b>Ler</b>.</p>
    <ol class="pend-files" id="rdPages"></ol>
    <div class="row-actions"><label class="btn file-btn">📷 + Página (foto ou PDF)<input type="file" id="rdIn" accept="image/*,application/pdf" multiple hidden></label>
      <button type="button" class="btn primary" id="rdGo">🔎 Ler</button></div>
    <div id="rdOut"></div>
    <div id="rdOwner" hidden>${ownerPick()}</div>
    <div class="modal-actions"><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Fechar</button><button class="btn primary" value="save" id="rdSave" hidden>Cadastrar contrato</button></div>`,
  async (action, fd) => {
    if (!result) { toast('Toque em 🔎 Ler primeiro'); return false; }
    try { await saveReadContract(result, pages, ownerSaved(fd.get('ct_owner'))); } catch (e) { toast(e.message); return false; }
  }, () => {
    const list = $('#rdPages', modalForm), out = $('#rdOut', modalForm), go = $('#rdGo', modalForm), save = $('#rdSave', modalForm);
    const draw = () => {
      list.innerHTML = pages.map((f, i) => `<li><span>${/pdf/i.test(f.type) ? '📄' : '🖼️'} Página ${i + 1} · <span class="muted">${esc(f.name)}</span></span><span>${i ? `<button type="button" class="link-btn" data-pgup="${i}">▲</button> ` : ''}<button type="button" class="link-btn" data-pgrm="${i}">remover</button></span></li>`).join('') || '<li class="muted">Nenhuma página ainda.</li>';
      $$('[data-pgrm]', list).forEach((b) => b.addEventListener('click', () => { pages.splice(Number(b.dataset.pgrm), 1); result = null; save.hidden = true; draw(); }));
      $$('[data-pgup]', list).forEach((b) => b.addEventListener('click', () => { const i = Number(b.dataset.pgup); [pages[i - 1], pages[i]] = [pages[i], pages[i - 1]]; draw(); }));
      go.disabled = !pages.length;
    };
    $('#rdIn', modalForm).addEventListener('change', (e) => { pages.push(...e.target.files); e.target.value = ''; result = null; save.hidden = true; draw(); });
    go.addEventListener('click', async () => {
      go.disabled = true; out.innerHTML = '<div class="rc-loading"><div class="rc-bar" style="width:35%"></div></div><p class="muted small">⏳ Lendo o contrato… pode levar até 1 minuto.</p>';
      try {
        const files = [];
        for (const f0 of pages) { let f = await prepareFile(f0); if (/^image\//.test(f.type) && !/jpeg|png|webp|gif/.test(f.type)) f = await toJpeg(f); files.push({ type: /pdf/i.test(f.type) ? 'application/pdf' : f.type || 'image/jpeg', data: await fileToB64(f) }); }
        const hdr = { apikey: cfg().key, Authorization: `Bearer ${await api.token()}`, 'Content-Type': 'application/json' }, body = JSON.stringify({ files });
        let r;
        for (const nm of ['contratos-ler', 'Contratos-ler']) { // o nome da função no Supabase pode ter sido criado com maiúscula
          r = await fetch(`${cfg().url}/functions/v1/${nm}`, { method: 'POST', headers: hdr, body });
          if (r.status !== 404) break;
        }
        if (r.status === 404) throw new Error('A leitura automática ainda não foi ligada no Supabase (função "contratos-ler"). Enquanto isso, use 📋 Colar texto.');
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) throw new Error(j.error || 'Não consegui ler o contrato.');
        result = normContract(j.contrato);
        out.innerHTML = readPreview(result) + '<p class="muted small">Confira. Depois de cadastrar, dá para corrigir qualquer coisa no contrato (Editar). As fotos ficam anexadas.</p>';
        save.hidden = false; $('#rdOwner', modalForm).hidden = false;
      } catch (e) { out.innerHTML = `<p class="neg">⚠️ ${esc(e.message)}</p>`; }
      finally { go.disabled = !pages.length; }
    });
    draw();
  });
}
