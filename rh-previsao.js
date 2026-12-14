'use strict';

/* =========================================================
   RH — 📆 Previsão da folha: quanto separar em caixa até um mês
   (sem gerar a folha e sem lançar nada em Contas a pagar).
   • Quem está ativo na folha da franquia aberta (Ceará e Piauí separados),
     com salário, VA/VT e encargos (FGTS, férias + 1/3, 13º e outros %).
   • Contratações previstas (cargo, quantidade, salário, a partir de / até).
   ========================================================= */

const prv = { from: '', to: '', open: {} };
const PRV_KEY = () => `casacor:prev:${state.unit || ''}`;
const PRV_DEF = { fgts: true, ferias: true, decimo: true, outros: 0, vaDays: 21 };
const WEEKS_MONTH = 52 / 12; // média de semanas por mês (≈ 4,33)
const prvVaDays = (o) => Math.max(0, Math.min(31, Number(o.vaDays ?? 21) || 0));
function prvOpts() {
  try { return { ...PRV_DEF, ...JSON.parse(localStorage.getItem(PRV_KEY()) || '{}') }; } catch { return { ...PRV_DEF }; }
}
function prvSave(o) { try { localStorage.setItem(PRV_KEY(), JSON.stringify(o)); } catch { /* ignora */ } }
const ymAdd = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const ymRange = (a, b) => { const out = []; for (let x = a; x <= b && out.length < 36; x = ymAdd(x, 1)) out.push(x); return out; };
const shortMonth = (ym) => { const s = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5)) - 1, 1).toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' }).replace('.', ''); return s.charAt(0).toUpperCase() + s.slice(1); };

/** Encargos sobre o salário do mês (em centavos), conforme o que está marcado. */
function prvCharges(sal, o) {
  const ferias = o.ferias ? Math.round((sal / 12) * (4 / 3)) : 0; // férias + 1/3 (provisão mensal: 11,11%)
  const decimo = o.decimo ? Math.round(sal / 12) : 0; // 13º (provisão mensal: 8,33%)
  const fgts = o.fgts ? Math.round((sal + ferias + decimo) * 0.08) : 0;
  const outros = Math.round(sal * (Number(o.outros) || 0) / 100);
  return { ferias, decimo, fgts, outros, total: ferias + decimo + fgts + outros };
}
/** Quantas vezes o dia da semana (0 = domingo) cai entre duas datas. */
function weekdayCount(wd, from, to) { let n = 0; for (let d = from; d <= to; d = addDaysISO(d, 1)) if (new Date(d + 'T12:00').getDay() === wd) n++; return n; }

/** Custo previsto de um funcionário num mês (null = não está na folha nesse mês). */
function prvEmpMonth(e, ym, o) {
  const first = `${ym}-01`, last = `${ym}-${pad(lastDay(ym))}`;
  if (!e.admission_date || e.admission_date > last) return null;
  if (e.status !== 'active' && !e.termination_date) return null; // desligado sem data de saída: não entra
  const end = e.termination_date || null;
  if (end && end < first) return null;
  const from = e.admission_date > first ? e.admission_date : first;
  const to = end && end < last ? end : last;
  let sal, ben, pays = 0;
  if (e.pay_type === 'weekly') {
    const n = weekdayCount(Number(e.pay_weekday ?? 5), from, to);
    sal = empCents(e) * n;
    // VA/VT: média de dias por mês (ex.: 21), proporcional às semanas pagas no mês
    ben = Math.round((toCents(e.va_daily || 0) + toCents(e.vt_daily || 0)) * prvVaDays(o) * (n / WEEKS_MONTH));
    pays = n;
  } else {
    const frac = (dateDiffDays(from, to) + 1) / lastDay(ym); // entrou ou sai no meio do mês: proporcional
    sal = Math.round(empCents(e) * Math.min(1, frac));
    ben = Math.round((toCents(e.va_daily || 0) + toCents(e.vt_daily || 0)) * prvVaDays(o) * Math.min(1, frac));
  }
  const ch = prvCharges(sal, o);
  return { sal, ben, ch, pays, total: sal + ben + ch.total };
}
function prvHireMonth(h, ym, o) {
  if (!h.start_month || ym < h.start_month || (h.end_month && ym > h.end_month)) return null;
  const q = Math.max(1, Number(h.qty) || 1);
  const sal = toCents(h.salary) * q;
  const ben = Math.round((toCents(h.va_daily || 0) + toCents(h.vt_daily || 0)) * prvVaDays(o) * q);
  const ch = prvCharges(sal, o);
  return { sal, ben, ch, total: sal + ben + ch.total };
}

/** Folha já paga (contas geradas pela folha) num mês: desconta da reserva. */
function prvPaidIn(ym) {
  return (state.bills || []).filter((b) => b.payroll_ref && b.status === 'paid' && monthOf(b.due_date) === ym)
    .reduce((s, b) => s + (b.paidCents ?? b.cents), 0);
}

function previsaoData() {
  const today = todayISO(); const cur = monthOf(today);
  if (!prv.from) prv.from = cur;
  if (!prv.to || prv.to < prv.from) prv.to = ymAdd(prv.from, 5);
  const o = prvOpts(); const months = ymRange(prv.from, prv.to);
  const hires = state.hrForecast || [];
  const zero = () => ({ sal: 0, ben: 0, fgts: 0, ferias: 0, decimo: 0, outros: 0, enc: 0, total: 0 });
  const add = (t, x) => { t.sal += x.sal; t.ben += x.ben; t.fgts += x.ch.fgts; t.ferias += x.ch.ferias; t.decimo += x.ch.decimo; t.outros += x.ch.outros; t.enc += x.ch.total; t.total += x.total; };
  const people = new Map(); const hireTot = new Map();
  const rows = months.map((ym) => {
    const t = zero(); let n = 0;
    for (const e of state.employees) {
      const x = prvEmpMonth(e, ym, o); if (!x) continue;
      add(t, x); n++;
      const p = people.get(e.id) || { e, months: 0, pays: 0, ...zero() }; add(p, x); p.months++; p.pays += x.pays || 0; people.set(e.id, p);
    }
    for (const h of hires) {
      const x = prvHireMonth(h, ym, o); if (!x) continue;
      add(t, x); n += Math.max(1, Number(h.qty) || 1);
      const p = hireTot.get(h.id) || { h, months: 0, ...zero() }; add(p, x); p.months++; hireTot.set(h.id, p);
    }
    const paid = ym <= cur ? Math.min(prvPaidIn(ym), t.total) : 0;
    return { ym, n, ...t, paid, left: Math.max(0, t.total - paid) };
  });
  const tot = rows.reduce((s, r) => { for (const k of Object.keys(s)) s[k] += r[k] || 0; return s; }, { ...zero(), paid: 0, left: 0 });
  return { o, months, rows, tot, people: [...people.values()].sort((a, b) => b.total - a.total), hires: [...hireTot.values()], hireList: hires };
}

/* ---------- Tela ---------- */
const prvSalLabel = (e) => `${money(empCents(e))}${e.pay_type === 'weekly' ? '/semana' : '/mês'}`;
const prvPeriodLabel = (p) => (p.e.pay_type === 'weekly' ? `${p.pays} pagamento(s) semanais` : `${p.months} ${p.months === 1 ? 'mês' : 'meses'}`);
function rhPrevisao() {
  const d = previsaoData(); const o = d.o;
  const missing = state.hrForecast === null;
  const pct = (v) => `${String(v).replace('.', ',')}%`;
  return `
  <div class="card">
    <h2 style="margin-top:0">📆 Previsão da folha — CASACOR ${esc(unitName())}</h2>
    <p class="muted small" style="margin-top:-6px">Quanto separar em caixa para pagar a folha até o mês escolhido. <b>Não gera a folha e não lança nada em Contas a pagar.</b> Para a outra franquia, troque a franquia lá em cima.</p>
    <div class="filters">
      <label class="inline">De <input type="month" id="prvFrom" value="${d.months[0]}"></label>
      <label class="inline">Até <input type="month" id="prvTo" value="${d.months[d.months.length - 1]}"></label>
    </div>
    <div class="chips-select prv-opts">
      <label class="check"><input type="checkbox" data-prvopt="fgts" ${o.fgts ? 'checked' : ''}><span>FGTS (8%)</span></label>
      <label class="check"><input type="checkbox" data-prvopt="ferias" ${o.ferias ? 'checked' : ''}><span>Férias + 1/3 (11,11%)</span></label>
      <label class="check"><input type="checkbox" data-prvopt="decimo" ${o.decimo ? 'checked' : ''}><span>13º salário (8,33%)</span></label>
      <label class="inline">Outros encargos <input type="number" id="prvOutros" min="0" max="100" step="0.5" value="${Number(o.outros) || 0}" style="width:70px"> %</label>
      <label class="inline">VA/VT: <input type="number" id="prvVaDays" min="0" max="31" step="1" value="${prvVaDays(o)}" style="width:60px"> dias por mês</label>
    </div>
    <p class="muted small">Encargos sobre o salário. <b>VA/VT</b>: média de dias trabalhados no mês (semanalistas: proporcional às semanas). <b>Outros encargos</b>: INSS da empresa e outros, se não forem pelo Simples (pergunte à contabilidade o %).</p>
  </div>

  <div class="grid cols-4 mt">
    <div class="card stat"><div class="label">💰 Separar em caixa</div><div class="value">${money(d.tot.left)}</div><div class="sub">${shortMonth(d.months[0])} a ${shortMonth(d.months[d.months.length - 1])} · ${d.months.length} mês(es)</div></div>
    <div class="card stat"><div class="label">Salários</div><div class="value">${money(d.tot.sal)}</div></div>
    <div class="card stat"><div class="label">VA + VT</div><div class="value">${money(d.tot.ben)}</div></div>
    <div class="card stat"><div class="label">Encargos</div><div class="value">${money(d.tot.enc)}</div><div class="sub">${[o.fgts && 'FGTS', o.ferias && 'férias', o.decimo && '13º', Number(o.outros) && 'outros ' + pct(o.outros)].filter(Boolean).join(' · ') || 'nenhum marcado'}</div></div>
  </div>

  <div class="card mt">
    <h3 class="sub-h" style="margin-top:0">Mês a mês</h3>
    <table class="pay-table prv-table"><thead><tr><th>Mês</th><th>Pessoas</th><th>Salários</th><th>VA + VT</th><th>Encargos</th><th>Total</th>${d.tot.paid ? '<th>Já pago</th><th>Falta</th>' : ''}</tr></thead><tbody>
      ${d.rows.map((r) => `<tr><td><b>${monthName(r.ym)}</b></td><td>${r.n}</td><td>${money(r.sal)}</td><td>${money(r.ben)}</td><td>${money(r.enc)}</td><td><b>${money(r.total)}</b></td>${d.tot.paid ? `<td>${r.paid ? money(r.paid) : '—'}</td><td><b>${money(r.left)}</b></td>` : ''}</tr>`).join('')}
    </tbody><tfoot><tr><td><b>Total</b></td><td></td><td>${money(d.tot.sal)}</td><td>${money(d.tot.ben)}</td><td>${money(d.tot.enc)}</td><td><b>${money(d.tot.total)}</b></td>${d.tot.paid ? `<td>${money(d.tot.paid)}</td><td><b>${money(d.tot.left)}</b></td>` : ''}</tr></tfoot></table>
    ${d.tot.paid ? '<p class="muted small">"Já pago": folha deste mês que já foi gerada e paga — sai do valor a separar.</p>' : ''}
    <div class="row-actions mt"><button class="btn wa-btn" id="prvShare">📲 Enviar pelo WhatsApp (PDF)</button><button class="btn" id="prvPrint">🖨️ Imprimir</button></div>
  </div>

  <div class="card mt">
    <h3 class="sub-h" style="margin-top:0">👷 Quem está na folha (${d.people.length})</h3>
    ${d.people.length ? `<table class="pay-table"><thead><tr><th>Funcionário</th><th>Salário</th><th>No período</th><th>Total no período</th></tr></thead><tbody>
      ${d.people.map((p) => `<tr><td><b>${esc(p.e.name)}</b><div class="tx-meta">${esc(p.e.job_title || '')}${p.e.pay_type === 'weekly' ? ' · semanal' : ''}${p.e.termination_date ? ` · sai em ${fmtDate(p.e.termination_date)}` : ''}</div></td><td>${prvSalLabel(p.e)}${p.e.pay_type === 'weekly' ? `<div class="tx-meta">≈ ${money(Math.round(empCents(p.e) * WEEKS_MONTH))}/mês</div>` : ''}</td><td>${prvPeriodLabel(p)}</td><td><b>${money(p.total)}</b></td></tr>`).join('')}
    </tbody></table>` : '<div class="empty small">Ninguém ativo na folha nesse período.</div>'}
  </div>

  <div class="card mt">
    <div class="card-head"><h3 class="sub-h" style="margin:0">➕ Contratações previstas</h3>${missing ? '' : '<button class="btn small primary" id="prvNewHire">+ Contratação</button>'}</div>
    ${missing ? `<div class="alert info mt"><span class="alert-icon">🛠️</span><div class="alert-text">Para cadastrar contratações futuras, rode o <b>supabase-rh-previsao.sql</b> no SQL Editor do Supabase (uma vez só).</div></div>`
      : d.hireList.length ? `<ul class="tx-list">${d.hireList.map((h) => { const t = d.hires.find((x) => x.h.id === h.id); return `<li class="tx-row" data-prvhire="${h.id}"><div class="tx-main"><b>${Number(h.qty) > 1 ? `${h.qty}× ` : ''}${esc(h.role)}</b>
          <div class="tx-meta">${money(toCents(h.salary))}/mês cada · ${shortMonth(h.start_month)}${h.end_month ? ` a ${shortMonth(h.end_month)}` : ' em diante'}${Number(h.va_daily) || Number(h.vt_daily) ? ` · VA/VT ${money(toCents(h.va_daily || 0) + toCents(h.vt_daily || 0))}/dia` : ''}</div></div>
          <div class="tx-amt">${t ? money(t.total) : '<span class="muted small">fora do período</span>'}</div></li>`; }).join('')}</ul>`
      : '<div class="empty small">Nenhuma. Ex.: "2 pedreiros a partir de março, R$ 2.500".</div>'}
  </div>`;
}

function bindPrevisao(v) {
  if (!$('#prvFrom', v)) return;
  const setOpt = (k, val) => { const o = prvOpts(); o[k] = val; prvSave(o); render(); };
  $('#prvFrom', v).addEventListener('change', (e) => { if (e.target.value) { prv.from = e.target.value; if (prv.to < prv.from) prv.to = prv.from; } render(); });
  $('#prvTo', v).addEventListener('change', (e) => { if (e.target.value) prv.to = e.target.value; render(); });
  $$('[data-prvopt]', v).forEach((c) => c.addEventListener('change', () => setOpt(c.dataset.prvopt, c.checked)));
  $('#prvOutros', v).addEventListener('change', (e) => setOpt('outros', Math.max(0, Math.min(100, Number(e.target.value) || 0))));
  $('#prvVaDays', v).addEventListener('change', (e) => setOpt('vaDays', Math.max(0, Math.min(31, Math.round(Number(e.target.value) || 0)))));
  $('#prvNewHire', v)?.addEventListener('click', () => openHireForm());
  $$('[data-prvhire]', v).forEach((el) => el.addEventListener('click', () => openHireForm((state.hrForecast || []).find((h) => h.id === el.dataset.prvhire))));
  loadPdfLibs().catch(() => {});
  $('#prvShare', v).addEventListener('click', sharePrevisao);
  $('#prvPrint', v).addEventListener('click', (e) => printPdfFile(() => previsaoPdfFile(previsaoData()), e.currentTarget));
}

function openHireForm(h) {
  const start = h?.start_month || ymAdd(monthOf(todayISO()), 1);
  openModal(`<h2>${h ? 'Contratação prevista' : '➕ Nova contratação prevista'}</h2>
    <div class="form-grid">
      <label class="field full"><span>Cargo / função</span><input name="role" value="${esc(h?.role || '')}" required placeholder="Ex.: Pedreiro, Auxiliar administrativo"></label>
      <label class="field"><span>Quantidade de pessoas</span><input name="qty" type="number" min="1" max="200" inputmode="numeric" value="${h?.qty || 1}" required></label>
      <label class="field"><span>Salário mensal de cada (R$)</span><input class="amount-input" name="salary" inputmode="decimal" value="${h ? centsToInput(toCents(h.salary)) : ''}" required></label>
      <label class="field"><span>VA por dia (R$, opcional)</span><input class="amount-input" name="va_daily" inputmode="decimal" value="${h && Number(h.va_daily) ? centsToInput(toCents(h.va_daily)) : ''}"></label>
      <label class="field"><span>VT por dia (R$, opcional)</span><input class="amount-input" name="vt_daily" inputmode="decimal" value="${h && Number(h.vt_daily) ? centsToInput(toCents(h.vt_daily)) : ''}"></label>
      <label class="field"><span>A partir de</span><input type="month" name="start_month" value="${start}" required></label>
      <label class="field"><span>Até (opcional)</span><input type="month" name="end_month" value="${h?.end_month || ''}"></label>
    </div>
    <p class="muted small">Entra só na previsão. Quando a pessoa for contratada de verdade, cadastre em Funcionários e apague esta linha.</p>
    <div class="modal-actions">${h ? '<button class="btn danger" value="delete" formnovalidate>Apagar</button>' : ''}<span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Cancelar</button><button class="btn primary" value="save">Salvar</button></div>`,
  async (action, fd) => {
    if (action === 'delete') { if (!confirm('Apagar esta contratação prevista?')) return false; await api.remove('hr_forecast', `id=eq.${h.id}`); toast('Apagada'); await reloadForecast(); return; }
    const salary = parseMoney(fd.get('salary'));
    if (salary <= 0) { toast('Informe o salário'); return false; }
    const end = fd.get('end_month') || '';
    if (end && end < fd.get('start_month')) { toast('"Até" precisa ser depois de "A partir de"'); return false; }
    const data = { role: String(fd.get('role')).trim(), qty: Math.max(1, Math.round(Number(fd.get('qty')) || 1)), salary: salary / 100,
      va_daily: parseMoney(fd.get('va_daily') || '0') / 100, vt_daily: parseMoney(fd.get('vt_daily') || '0') / 100, start_month: fd.get('start_month'), end_month: end };
    if (h) await api.update('hr_forecast', `id=eq.${h.id}`, data); else await api.insert('hr_forecast', data);
    toast('Contratação prevista salva ✅'); await reloadForecast();
  });
}
async function loadForecast() {
  try { state.hrForecast = await api.select('hr_forecast', 'select=*&order=start_month,role'); }
  catch (e) { state.hrForecast = /não foi configurado|does not exist|42P01|relation/.test(e.message) ? null : (state.hrForecast || []); }
}
async function reloadForecast() { await loadForecast(); saveCache(); render(); }

/* ---------- PDF e WhatsApp ---------- */
const prvShareText = (d) => `CASACOR ${unitName()} — Previsão da folha\n${monthName(d.months[0])} a ${monthName(d.months[d.months.length - 1])}\n\n💰 Separar em caixa: ${money(d.tot.left)}\n${d.rows.map((r) => `• ${monthName(r.ym)}: ${money(r.left)}`).join('\n')}\n\nSalários ${money(d.tot.sal)} · VA/VT ${money(d.tot.ben)} · Encargos ${money(d.tot.enc)}`;

function previsaoPdfFile(d) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth(); const M = 14; const BR = [154, 52, 18];
  const m = (c) => money(c).replace(/ /g, ' ');
  if (ccLogo) { const h = 4.2, w = (ccLogo.w / ccLogo.h) * h; doc.addImage(ccLogo.data, 'PNG', M, 4.5, w, h); doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.setTextColor(20); doc.text(unitName(), M + w + 1.8, 8.4); }
  doc.setTextColor(20); doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.text('Previsão da folha de pagamento', M, 17);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(80);
  doc.text(`CASACOR ${unitName()} · ${monthName(d.months[0])} a ${monthName(d.months[d.months.length - 1])}`, M, 23);
  doc.text(`Emitido em ${new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })} por ${state.me.name}`, W - M, 23, { align: 'right' });
  doc.setDrawColor(...BR); doc.setLineWidth(0.8); doc.line(M, 26, W - M, 26);
  doc.setFontSize(11); doc.setTextColor(20); doc.text('Valor para separar em caixa:', M, 34);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.setTextColor(...BR); doc.text(m(d.tot.left), M, 42); doc.setFont('helvetica', 'normal');
  const enc = [d.o.fgts && 'FGTS 8%', d.o.ferias && 'férias + 1/3 (11,11%)', d.o.decimo && '13º (8,33%)', Number(d.o.outros) && `outros ${String(d.o.outros).replace('.', ',')}%`].filter(Boolean).join(', ') || 'nenhum';
  doc.setFontSize(8.5); doc.setTextColor(80); doc.text(`Encargos incluídos: ${enc}. VA/VT: ${prvVaDays(d.o)} dias por mês. Previsão — não gera a folha nem contas a pagar.`, M, 48);
  const base = { theme: 'plain', margin: { left: M, right: M }, styles: { fontSize: 8.5, cellPadding: 1.7, textColor: 20, lineColor: 225, lineWidth: { bottom: 0.2 } },
    headStyles: { fillColor: [243, 240, 238], fontStyle: 'bold', fontSize: 8 }, footStyles: { fillColor: [250, 248, 246], fontStyle: 'bold' } };
  const num = { halign: 'right' };
  const title = (txt, y) => { doc.setTextColor(...BR); doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.text(txt, M, y); doc.setDrawColor(...BR); doc.setLineWidth(0.5); doc.line(M, y + 1.5, W - M, y + 1.5); doc.setFont('helvetica', 'normal'); return y + 4; };
  const paidCols = !!d.tot.paid;
  doc.autoTable({ ...base, startY: title('Mês a mês', 56),
    head: [['Mês', 'Pessoas', 'Salários', 'VA + VT', 'Encargos', 'Total', ...(paidCols ? ['Já pago', 'Falta'] : [])]],
    body: d.rows.map((r) => [monthName(r.ym), r.n, m(r.sal), m(r.ben), m(r.enc), m(r.total), ...(paidCols ? [r.paid ? m(r.paid) : '—', m(r.left)] : [])]),
    foot: [['Total', '', m(d.tot.sal), m(d.tot.ben), m(d.tot.enc), m(d.tot.total), ...(paidCols ? [m(d.tot.paid), m(d.tot.left)] : [])]],
    columnStyles: { 1: num, 2: num, 3: num, 4: num, 5: { ...num, fontStyle: 'bold' }, 6: num, 7: { ...num, fontStyle: 'bold' } },
    didParseCell: (c) => { if (c.section !== 'body' && c.column.index >= 1) c.cell.styles.halign = 'right'; } });
  let y = doc.lastAutoTable.finalY + 8;
  doc.autoTable({ ...base, startY: title(`Funcionários (${d.people.length})`, y),
    head: [['Funcionário', 'Cargo', 'Salário', 'No período', 'Total no período']],
    body: d.people.map((p) => [p.e.name, p.e.job_title || '', `${m(empCents(p.e))}${p.e.pay_type === 'weekly' ? '/semana' : '/mês'}`, prvPeriodLabel(p), m(p.total)]),
    columnStyles: { 2: num, 3: num, 4: { ...num, fontStyle: 'bold' } }, didParseCell: (c) => { if (c.section === 'head' && c.column.index >= 2) c.cell.styles.halign = 'right'; } });
  if (d.hires.length) {
    y = doc.lastAutoTable.finalY + 8;
    doc.autoTable({ ...base, startY: title('Contratações previstas', y),
      head: [['Cargo', 'Qtd.', 'Salário (cada)', 'Período', 'Total no período']],
      body: d.hires.map((x) => [x.h.role, x.h.qty, m(toCents(x.h.salary)), `${shortMonth(x.h.start_month)}${x.h.end_month ? ' a ' + shortMonth(x.h.end_month) : ' em diante'}`, m(x.total)]),
      columnStyles: { 1: num, 2: num, 4: { ...num, fontStyle: 'bold' } }, didParseCell: (c) => { if (c.section === 'head' && [1, 2, 4].includes(c.column.index)) c.cell.styles.halign = 'right'; } });
  }
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFontSize(7.5); doc.setTextColor(140); doc.text(`Página ${i} de ${pages}`, W - M, doc.internal.pageSize.getHeight() - 6, { align: 'right' }); }
  const name = `Previsao da folha ${shortMonth(d.months[0])} a ${shortMonth(d.months[d.months.length - 1])} - CASACOR ${unitName()}.pdf`.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\//g, '-');
  return new File([doc.output('blob')], name, { type: 'application/pdf' });
}

async function sharePrevisao(ev) {
  const d = previsaoData(); const btn = ev?.currentTarget; const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.textContent = 'Gerando PDF…'; }
  let file;
  try { await loadPdfLibs(); file = previsaoPdfFile(d); }
  catch (e) { toast(e.message || 'Não foi possível gerar o PDF'); return; }
  finally { if (btn && document.contains(btn)) { btn.disabled = false; btn.textContent = label; } }
  const send = async () => {
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: file.name.replace(/\.pdf$/, ''), text: prvShareText(d) }); return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    window.open(`https://wa.me/?text=${encodeURIComponent(prvShareText(d) + '\n\n(PDF em anexo)')}`, '_blank', 'noopener');
    toast('PDF baixado — anexe na conversa do WhatsApp');
  };
  try { await send(); }
  catch (e) {
    if (e?.name === 'AbortError') return;
    openModal(`<h2>📄 PDF pronto</h2><p class="muted">${esc(file.name)}</p>
      <button type="button" class="btn wa-btn big" id="prvSendNow">📲 Enviar pelo WhatsApp</button>
      <div class="modal-actions"><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Fechar</button></div>`, () => {},
    () => $('#prvSendNow').addEventListener('click', async () => { try { await send(); modal.close(); } catch (er) { if (er?.name !== 'AbortError') toast(er.message); } }));
  }
}
