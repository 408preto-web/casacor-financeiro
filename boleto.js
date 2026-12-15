'use strict';

/* =========================================================
   Leitura de boleto: foto, PDF ou código colado → valor, vencimento,
   linha digitável e beneficiário no formulário de conta.
   - Boleto bancário: linha digitável de 47 números (ou código de barras de 44).
   - Contas de consumo/tributos (começam com 8): 48 números; valor, sem vencimento.
   Usa readReceipt/extractPayee (comprovante.js) e as funções globais de app.js.
   ========================================================= */

const onlyNum = (s) => String(s || '').replace(/\D/g, '');
const mod10 = (num) => { let s = 0, w = 2; for (let i = num.length - 1; i >= 0; i--) { let p = Number(num[i]) * w; if (p > 9) p = Math.floor(p / 10) + (p % 10); s += p; w = w === 2 ? 1 : 2; } return (10 - (s % 10)) % 10; };

/** Fator de vencimento → data (o fator recomeçou em 1000 em 22/02/2025; usa a data mais próxima de hoje). */
function fatorToDate(f) {
  if (!f) return '';
  const a = addDaysISO('1997-10-07', f); const b = f >= 1000 ? addDaysISO('2025-02-22', f - 1000) : a;
  const t = todayISO(); return Math.abs(dateDiffDays(a, t)) <= Math.abs(dateDiffDays(b, t)) ? a : b;
}
/** Dígito verificador geral do código de barras do boleto (posição 5, módulo 11). */
function dv11ok(bc) {
  const n = bc.slice(0, 4) + bc.slice(5); let sum = 0, w = 2;
  for (let i = n.length - 1; i >= 0; i--) { sum += Number(n[i]) * w; w = w === 9 ? 2 : w + 1; }
  const r = 11 - (sum % 11); return (r === 0 || r === 10 || r === 11 ? 1 : r) === Number(bc[4]);
}
const fmtLinha = (l) => (l.length === 47 ? `${l.slice(0, 5)}.${l.slice(5, 10)} ${l.slice(10, 15)}.${l.slice(15, 21)} ${l.slice(21, 26)}.${l.slice(26, 32)} ${l[32]} ${l.slice(33)}`
  : l.length === 48 ? `${l.slice(0, 12)} ${l.slice(12, 24)} ${l.slice(24, 36)} ${l.slice(36)}` : l);

/** Interpreta linha digitável (47/48) ou código de barras (44). */
function parseBoleto(code) {
  const d = onlyNum(code);
  if (d.length === 47) {
    const ok = mod10(d.slice(0, 9)) === Number(d[9]) && mod10(d.slice(10, 20)) === Number(d[20]) && mod10(d.slice(21, 31)) === Number(d[31]);
    return { kind: 'bancario', linha: d, ok, due: fatorToDate(Number(d.slice(33, 37))), cents: Number(d.slice(37, 47)), bank: d.slice(0, 3) };
  }
  if (d.length === 44 && d[0] !== '8') {
    if (!dv11ok(d)) return null;
    const linha = (() => { const c1 = d.slice(0, 4) + d.slice(19, 24), c2 = d.slice(24, 34), c3 = d.slice(34, 44); return c1 + mod10(c1) + c2 + mod10(c2) + c3 + mod10(c3) + d[4] + d.slice(5, 19); })();
    return { kind: 'bancario', linha, ok: true, due: fatorToDate(Number(d.slice(5, 9))), cents: Number(d.slice(9, 19)), bank: d.slice(0, 3) };
  }
  if ((d.length === 48 || d.length === 44) && d[0] === '8') {
    const bc = d.length === 48 ? d.slice(0, 11) + d.slice(12, 23) + d.slice(24, 35) + d.slice(36, 47) : d;
    const valued = ['6', '7'].includes(bc[2]);
    return { kind: 'arrecadacao', linha: d.length === 48 ? d : bc, ok: true, due: '', cents: valued ? Number(bc.slice(4, 15)) : 0 };
  }
  return null;
}

/** Procura a linha digitável no texto lido (PDF ou foto). */
function findBoletoInText(text) {
  const raw = String(text || '');
  const cands = [];
  for (const line of raw.split('\n')) { const n = onlyNum(line); if ([47, 48, 44].includes(n.length)) cands.push(n); }
  for (const m of raw.matchAll(/(\d{5}[.\s]?\d{5}\s+\d{5}[.\s]?\d{6}\s+\d{5}[.\s]?\d{6}\s+\d\s+\d{14})/g)) cands.push(onlyNum(m[1]));
  for (const m of raw.matchAll(/(8\d{10}[\s-]?\d[\s.]+\d{11}[\s-]?\d[\s.]+\d{11}[\s-]?\d[\s.]+\d{11}[\s-]?\d)/g)) cands.push(onlyNum(m[1]));
  const parsed = cands.map(parseBoleto).filter(Boolean);
  const full = parsed.find((p) => p.ok) || parsed[0];
  if (full) return full;
  // só o final da linha digitável saiu legível ("… 05006.016496 7 12940000056861"): fator de vencimento (4) + valor (10)
  for (const m of raw.matchAll(/(?<![\d.])\d\s+(\d{4})(\d{10})(?!\d)/g)) {
    const f = Number(m[1]), cents = Number(m[2]); if (f < 1000 || !cents || cents > 1e10) continue;
    const due = fatorToDate(f); if (Math.abs(dateDiffDays(due, todayISO())) > 400) continue;
    return { kind: 'bancario', linha: '', ok: false, partial: true, due, cents };
  }
  return null;
}

/* Leitor de códigos (código de barras do boleto e QR Code) que funciona também no iPhone/iPad,
   com a foto em qualquer posição (ZXing compilado para o navegador). */
const ZXW_VER = '2.2.4';
const ZXW = `https://cdn.jsdelivr.net/npm/zxing-wasm@${ZXW_VER}/dist/iife/reader/index.js`;
function zxw() { // carrega uma vez só (o QR e o código de barras são lidos ao mesmo tempo)
  zxw.p ||= (async () => {
    await loadScriptOnce(ZXW);
    await ZXingWASM.prepareZXingModule({ overrides: { locateFile: (p, pre) => (p.endsWith('.wasm') ? `https://cdn.jsdelivr.net/npm/zxing-wasm@${ZXW_VER}/dist/reader/${p}` : pre + p) }, fireImmediately: true });
    return ZXingWASM;
  })().catch((e) => { zxw.p = null; throw e; });
  return zxw.p;
}
/** Lê códigos da foto/PDF. formats: ['ITF'] (boleto) ou ['QRCode'] (Pix). Tenta a foto inteira e, se preciso, em tamanho maior. */
async function readCodes(file, formats) {
  const Z = await zxw(); const src = await fileToCanvas(file); const found = [];
  for (const maxSide of [2400, 3600, 1400]) {
    const k = Math.min(1, maxSide / Math.max(src.width, src.height));
    const cv = document.createElement('canvas'); cv.width = Math.round(src.width * k); cv.height = Math.round(src.height * k);
    const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(src, 0, 0, cv.width, cv.height);
    const res = await Z.readBarcodes(ctx.getImageData(0, 0, cv.width, cv.height), { formats, tryHarder: true, tryRotate: true, tryInvert: true, tryDownscale: true, maxNumberOfSymbols: 8 });
    for (const r of res) if (r.isValid && r.text && !found.includes(r.text)) found.push(r.text);
    if (found.length || k === 1) break;
  }
  return found;
}
async function readBarcodeZX(file) {
  const codes = await readCodes(file, ['ITF']);
  return codes.map(parseBoleto).find(Boolean) || null;
}

async function readBoletoFile(file) {
  // Android: leitor de código de barras do próprio aparelho, se existir
  if (/^image\//.test(file.type) && 'BarcodeDetector' in window) {
    try {
      const det = new BarcodeDetector({ formats: ['itf'] }); const codes = await det.detect(await createImageBitmap(file));
      const hit = codes.map((c) => parseBoleto(c.rawValue)).find(Boolean); if (hit) return { info: hit, text: '' };
    } catch { /* segue com a leitura do texto */ }
  }
  // iPhone/iPad e foto deitada: lê o código de barras (mais certo que ler os números pela foto)
  if (/^image\//.test(file.type) || /pdf/i.test(file.type) || /\.pdf$/i.test(file.name)) {
    const hit = await readBarcodeZX(file).catch((e) => { window.__scanErr = 'leitor de código: ' + (e?.message || e); return null; });
    if (hit) { const text = await readReceipt(file).catch(() => ''); return { info: hit, text }; }
  }
  const text = await readReceipt(file);
  return { info: findBoletoInText(text), text };
}

/** Preenche o formulário de conta com o boleto lido. */
function applyBoleto(b, text = '') {
  const f = modalForm; const filled = [];
  const radio = $('[name="method"][value="boleto"]', f); if (radio && !radio.checked) { radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); }
  const code = $('[name="boleto_code"]', f); if (code && b.linha) { code.value = fmtLinha(b.linha); filled.push('código'); }
  if (b.cents > 0) { const a = $('[name="amount"]', f); a.value = centsToInput(b.cents); a.dispatchEvent(new Event('input', { bubbles: true })); filled.push(`valor ${money(b.cents)}`); }
  if (!b.due && text) { const g = parsePixGuide(text); if (g.dueLabeled) b = { ...b, due: g.due }; } // conta de consumo (luz, água): o vencimento está no texto
  if (b.due) {
    const c = $('[name="term"][value="custom"]', f); if (c) c.checked = true;
    const due = $('[name="due_date"]', f); if (due) { due.value = b.due; due.dispatchEvent(new Event('change', { bubbles: true })); filled.push(`vencimento ${fmtDate(b.due)}`); }
  }
  const sup = $('[name="supplier"]', f); const payee = text ? guessSupplier(text) || extractPayee(text) : '';
  if (sup && !sup.value && payee) { sup.value = payee; sup.dispatchEvent(new Event('change', { bubbles: true })); filled.push(`beneficiário ${payee}`); }
  return filled;
}

/* ---------- Guia com Pix (ex.: FGTS Digital, DAE, impostos): lê o QR Code e o texto ---------- */
const JSQR = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js';

/** Lê o "Pix copia e cola" (padrão EMV do Banco Central): chave, valor, nome de quem recebe. */
function parsePixPayload(p) {
  const s = String(p || '').trim(); if (!/^000201/.test(s)) return null;
  const tlv = (str) => { const o = {}; let i = 0; while (i + 4 <= str.length) { const id = str.slice(i, i + 2), n = Number(str.slice(i + 2, i + 4)); if (Number.isNaN(n)) break; o[id] = str.slice(i + 4, i + 4 + n); i += 4 + n; } return o; };
  const t = tlv(s); const acc = t['26'] ? tlv(t['26']) : {};
  return { payload: s, key: acc['01'] || '', url: acc['25'] || '', cents: t['54'] ? Math.round(Number(t['54']) * 100) : 0, name: (t['59'] || '').trim(), city: (t['60'] || '').trim() };
}

/** Imagem (ou 1ª página do PDF) num canvas, para procurar o QR Code. */
async function fileToCanvas(file) {
  if (/pdf/i.test(file.type) || /\.pdf$/i.test(file.name)) {
    await loadScriptOnce(PDFJS + 'pdf.min.js'); pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js';
    const doc = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
    const page = await doc.getPage(1); const vp = page.getViewport({ scale: 2.5 });
    const cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height;
    await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise; return cv;
  }
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => createImageBitmap(file));
  const k = Math.min(1, 3600 / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height); return cv;
}

/** Todos os QR Codes de um pedaço do canvas: lê um, apaga, lê o próximo (nota fiscal + Pix na mesma foto). */
function qrCodesIn(cv, sx, sy, sw, sh, k) {
  const c2 = document.createElement('canvas'); c2.width = Math.max(1, Math.round(sw * k)); c2.height = Math.max(1, Math.round(sh * k));
  const ctx = c2.getContext('2d', { willReadFrequently: true }); ctx.drawImage(cv, sx, sy, sw, sh, 0, 0, c2.width, c2.height);
  const out = [];
  for (let i = 0; i < 4; i++) {
    const r = jsQR(ctx.getImageData(0, 0, c2.width, c2.height).data, c2.width, c2.height, { inversionAttempts: 'attemptBoth' });
    if (!r) break; out.push(r.data);
    const l = r.location; const xs = [l.topLeftCorner.x, l.topRightCorner.x, l.bottomLeftCorner.x, l.bottomRightCorner.x], ys = [l.topLeftCorner.y, l.topRightCorner.y, l.bottomLeftCorner.y, l.bottomRightCorner.y];
    const pad = 12; ctx.fillStyle = '#fff'; ctx.fillRect(Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + 2 * pad, Math.max(...ys) - Math.min(...ys) + 2 * pad);
  }
  return out;
}

/** QR Code de nota fiscal (NFC-e / cupom): não é de pagamento. Tira a chave, o CNPJ de quem vendeu e, se tiver, o valor. */
function parseNfQr(t) {
  const s = String(t || '').trim(); if (/^000201/.test(s)) return null; // isso é Pix
  const q = s.match(/[?&]p=([^&\s]+)/i); const ch = s.match(/(?:chNFe=|[?&]p=)(\d{44})/i) || s.match(/(?<!\d)(\d{44})(?!\d)/);
  if (!ch && !/nfc-?e|sefaz|fazenda|nfe\./i.test(s)) return null;
  const chave = ch ? ch[1] : ''; let cents = 0;
  const v1 = s.match(/[?&]vNF=([\d.]+)/i); if (v1) cents = Math.round(Number(v1[1]) * 100);
  if (!cents && q) { const parts = decodeURIComponent(q[1]).split('|'); if (parts.length >= 8 && /^\d+(\.\d+)?$/.test(parts[4])) cents = Math.round(Number(parts[4]) * 100); } // QR "offline" traz o valor
  const cnpj = chave ? chave.slice(6, 20) : '';
  return { chave, cnpj, cents, url: s.slice(0, 300) };
}
const fmtCnpj = (c) => (c && c.length === 14 ? `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}` : c);

async function readQrPix(file) {
  window.__qrTexts = [];
  try { const all = await readCodes(file, ['QRCode']); window.__qrTexts = all; const hit = all.map(parsePixPayload).find(Boolean); if (hit) return hit; } catch (e) { window.__scanErr = 'leitor de QR: ' + (e?.message || e); }
  const cv = await fileToCanvas(file);
  if ('BarcodeDetector' in window) {
    try { const codes = await new BarcodeDetector({ formats: ['qr_code'] }).detect(cv); const hit = codes.map((c) => parsePixPayload(c.rawValue)).find(Boolean); if (hit) return hit; } catch { /* usa o leitor abaixo */ }
  }
  await loadScriptOnce(JSQR);
  const W = cv.width, H = cv.height; const pix = (list) => list.map(parsePixPayload).find(Boolean);
  // 1º a foto inteira em alguns tamanhos; depois pedaços (QR pequeno num canto da folha) em tamanho maior
  const fit = (n) => Math.min(1, n / Math.max(W, H));
  for (const k of [fit(1600), fit(2400), fit(900)]) { const hit = pix(qrCodesIn(cv, 0, 0, W, H, k)); if (hit) return hit; }
  for (const n of [2, 3]) {
    const tw = Math.ceil(W / n), th = Math.ceil(H / n), ox = Math.round(tw * 0.25), oy = Math.round(th * 0.25);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const sx = Math.max(0, x * tw - ox), sy = Math.max(0, y * th - oy), sw = Math.min(W - sx, tw + 2 * ox), sh = Math.min(H - sy, th + 2 * oy);
      for (const k of [Math.min(2, 1400 / Math.max(sw, sh)), Math.min(1, 900 / Math.max(sw, sh))]) { const hit = pix(qrCodesIn(cv, sx, sy, sw, sh, k)); if (hit) return hit; }
    }
  }
  return null;
}

/** Do texto da guia: valor, vencimento e quem recebe (FGTS, DAE, Receita…). Também acha o "copia e cola" impresso. */
function parsePixGuide(text) {
  const raw = String(text || ''); const t = normR(raw).replace(/[ \t]+/g, ' ');
  const money2c = (v) => Math.round(Number(v.replace(/\./g, '').replace(',', '.')) * 100);
  let cents = 0;
  const lab = t.match(/(?:valor\s*(?:total|a\s*(?:recolher|pagar)|do\s*documento|da\s*guia|cobrado)?|total\s*(?:a\s*(?:recolher|pagar)|da\s*guia|fgts|geral))\s*:?\s*(?:r\$)?\s*(\d{1,3}(?:\.\d{3})*,\d{2})/);
  if (lab) cents = money2c(lab[1]);
  if (!cents) { // o valor que mais se repete na guia (ex.: 449,40 aparece no total, no FGTS mensal e no "valor a recolher")
    const all = [...t.matchAll(/(?<![\d,.])(\d{1,3}(?:\.\d{3})*,\d{2})(?![\d,])/g)].map((m) => money2c(m[1])).filter((c) => c > 0);
    const cnt = {}; all.forEach((c) => { cnt[c] = (cnt[c] || 0) + 1; });
    const best = Object.entries(cnt).sort((x, y) => y[1] - x[1] || Number(y[0]) - Number(x[0]))[0];
    if (best && best[1] >= 2) cents = Number(best[0]);
    else { const rs = [...t.matchAll(/r\$\s*(\d{1,3}(?:\.\d{3})*,\d{2})/g)].map((m) => money2c(m[1])); if (rs.length) cents = Math.max(...rs); }
  }
  const toISO = (d, m, y) => `${y}-${m}-${d}`;
  let due = '';
  // data plausível de vencimento; a leitura da foto às vezes troca o ano (ex.: 2026 → 2020): usa o ano atual (ou o próximo)
  const plaus = (d, m, y) => {
    if (Number(m) < 1 || Number(m) > 12 || Number(d) < 1 || Number(d) > 31) return '';
    let iso = toISO(d, m, y); const lo = addDaysISO(todayISO(), -60), hi = addDaysISO(todayISO(), 400);
    if (iso >= lo && iso <= hi) return iso;
    if (/^20\d\d$/.test(y) && Math.abs(Number(y) - Number(todayISO().slice(0, 4))) >= 2) { const cy = todayISO().slice(0, 4); for (const yy of [cy, String(Number(cy) + 1)]) { iso = toISO(d, m, yy); if (iso >= lo && iso <= hi) return iso; } }
    return '';
  };
  let dueLabeled = false;
  for (const m of t.matchAll(/(?:pagar\s*(?:este\s*documento\s*)?ate|pague\s*ate|vencimento|venc\.?|data\s*limite|valid[oa]\s*ate|data\s*de\s*validade|data\s*para\s*pagamento)/g)) {
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 160);
    // aceita o ano quebrado pela leitura da foto (ex.: "18/12/ 20/26")
    for (const d of after.matchAll(/(?<!\d)(\d{2})\/(\d{2})\/\s?(\d{2})[\s/]{0,2}(\d{2})(?!\d)/g)) { const iso = plaus(d[1], d[2], d[3] + d[4]); if (iso) { due = iso; dueLabeled = true; break; } }
    if (due) break;
  }
  if (!due) { // sem rótulo: a data mais adiante (a de geração/emissão da guia vem antes do vencimento)
    const skip = new Set([...t.matchAll(/(?:geracao|gerad[ao]|emissao|emitid[ao]|impress[ao])[^\d]{0,40}(\d{2})\/(\d{2})\/(\d{4})/g)].map((m) => toISO(m[1], m[2], m[3])));
    const fut = [...t.matchAll(/(\d{2})\/(\d{2})\/(\d{4})/g)].map((m) => toISO(m[1], m[2], m[3]))
      .filter((d) => !Number.isNaN(Date.parse(d)) && !skip.has(d) && d >= addDaysISO(todayISO(), -10) && d <= addDaysISO(todayISO(), 120)).sort();
    due = fut[fut.length - 1] || '';
  }
  const payee = /\bfgts\b/.test(t) ? 'FGTS' : /\bdae\b|documento de arrecadacao estadual/.test(t) ? 'DAE' : /\bdarf\b/.test(t) ? 'DARF (Receita Federal)' : /\bgps\b|previdencia social/.test(t) ? 'INSS (GPS)' : /\bdas\b.*simples|simples nacional/.test(t) ? 'DAS (Simples Nacional)' : '';
  const cc = raw.replace(/\s+/g, '').match(/000201\S{40,}?6304[0-9A-Fa-f]{4}/);
  return { cents, due, dueLabeled, payee, copia: cc ? cc[0] : '' };
}

/** Lê a foto girada (90° para um lado, para o outro e de cabeça para baixo); fica com a leitura que tem mais palavras da guia. */
async function readRotated(file, firstText, good) {
  file._rotTried = true;
  const score = (t) => { const n = normR(t); const g = parsePixGuide(t); return ['pagar', 'valor', 'total', 'vencimento', 'fgts', 'guia', 'recolher', 'pix', 'empregador', 'pagamento', 'comprovante', 'transferencia', 'beneficiario'].filter((w) => n.includes(w)).length + (g.cents ? 2 : 0) + (g.dueLabeled ? 3 : g.due ? 1 : 0) + (good && good(t) ? 10 : 0); };
  let best = firstText, bestScore = score(firstText);
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => createImageBitmap(file)); const k = Math.min(2, 2600 / Math.max(bmp.width, bmp.height));
  for (const ang of [90, -90, 180]) {
    const side = ang !== 180;
    const cv = document.createElement('canvas'); cv.width = Math.round((side ? bmp.height : bmp.width) * k); cv.height = Math.round((side ? bmp.width : bmp.height) * k);
    const ctx = cv.getContext('2d'); ctx.translate(cv.width / 2, cv.height / 2); ctx.rotate((ang * Math.PI) / 180);
    ctx.drawImage(bmp, (-bmp.width * k) / 2, (-bmp.height * k) / 2, bmp.width * k, bmp.height * k);
    const t = await ocrImage(cv).catch(() => ''); const s = score(t);
    if (s > bestScore) { best = t; bestScore = s; }
    const g = parsePixGuide(best); if ((g.cents && g.due && g.dueLabeled) || (good && good(best))) break;
  }
  return best;
}

/** Preenche o formulário de conta com a guia Pix lida. */
function applyPixGuide(q, g, text) {
  const f = modalForm; const filled = [];
  const radio = $('[name="method"][value="pix"]', f); if (radio && !radio.checked) { radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); }
  const payload = q?.payload || g.copia; const key = q?.key || '';
  const pk = $('[name="pix_key"]', f); if (pk && (key || payload)) { pk.value = key || payload; filled.push(key ? 'chave Pix' : 'Pix copia e cola'); }
  const cents = q?.cents || g.cents;
  if (cents > 0) { const a = $('[name="amount"]', f); a.value = centsToInput(cents); a.dispatchEvent(new Event('input', { bubbles: true })); filled.push(`valor ${money(cents)}`); }
  if (g.due) {
    const c = $('[name="term"][value="custom"]', f); if (c) c.checked = true;
    const due = $('[name="due_date"]', f); if (due) { due.value = g.due; due.dispatchEvent(new Event('change', { bubbles: true })); filled.push(`vencimento ${fmtDate(g.due)}`); }
  }
  const sup = $('[name="supplier"]', f); const who = g.payee || q?.name || (text ? extractPayee(text) : '');
  if (sup && !sup.value && who) { sup.value = who; sup.dispatchEvent(new Event('change', { bubbles: true })); filled.push(`quem recebe ${who}`); }
  // o copia e cola completo vai nas observações, para copiar na hora de pagar
  if (payload && key) { const n = $('[name="notes"]', f); if (n && !n.value.includes(payload)) n.value = (n.value ? n.value + '\n' : '') + 'Pix copia e cola: ' + payload; }
  return filled;
}

function boletoScanField() {
  return `<div class="field full bol-scan"><button type="button" class="btn" id="bolScan">📷 Ler boleto ou Pix (foto ou PDF)</button><input type="file" id="bolFile" accept="image/*,application/pdf" hidden>
    <small class="calc-hint" id="bolHint">Boleto ou guia com QR Code Pix (ex.: FGTS): preenche valor, vencimento, quem recebe e o código/Pix. A foto já fica anexada.</small></div>`;
}
function bindBoletoScan() {
  const btn = $('#bolScan', modalForm); if (!btn) return;
  const hint = $('#bolHint', modalForm);
  btn.addEventListener('click', () => $('#bolFile', modalForm).click());
  $('#bolFile', modalForm).addEventListener('change', (e) => { const file = e.target.files[0]; e.target.value = ''; if (file) scanBillFile(file); });
  // código colado ou digitado
  bindBoletoCode(hint);
}

/** Lê o boleto/guia/nota do arquivo e preenche o formulário de conta aberto (botão "Ler boleto" ou documento compartilhado). */
async function scanBillFile(file, opts = {}) {
  const btn = $('#bolScan', modalForm); const hint = $('#bolHint', modalForm); if (!btn || !hint) return;
    btn.disabled = true; btn.textContent = '⏳ Lendo…'; window.__scanErr = '';
    let kind = 'boleto'; let lastText = opts.text || '';
    try {
      const qrP = readQrPix(file).catch(() => null); // QR Code Pix (guia FGTS etc.), em paralelo
      // QR Code da nota fiscal (se houver): não é de pagamento; a chave vai para as observações
      const nfInfo = async () => { await qrP; const nf = (window.__qrTexts || []).map(parseNfQr).find(Boolean);
        if (nf?.chave) { const n = $('[name="notes"]', modalForm); if (n && !n.value.includes(nf.chave)) n.value = (n.value ? n.value + '\n' : '') + `Nota fiscal (chave): ${nf.chave}`; }
        return nf; };
      const nfTxt = (nf) => (nf ? ` · 🧾 também achei o <b>QR Code da nota fiscal</b> (não é de pagamento${nf.cnpj ? ` — CNPJ ${fmtCnpj(nf.cnpj)}` : ''})` : '');
      let { info, text } = await readBoletoFile(file);
      if (text) lastText = text;
      if (!info && /^image\//.test(file.type) && !parsePixGuide(text).dueLabeled && !findBoletoInText(text)) {
        // iPad/celular de lado: gira a foto e lê de novo (boleto ou guia)
        hint.textContent = '⏳ A foto parece deitada — girando para ler…';
        const rt = await readRotated(file, text, (t) => !!findBoletoInText(t));
        if (rt && rt !== text) { text = rt; info = findBoletoInText(rt); }
      }
      if (info) {
        const printed = printedBill(text, info); if (printed.note) info = { ...info, ...printed.fix };
        const filled = applyBoleto(info, text); if (printed.note) filled.push(printed.note);
        // quem recebe: se não saiu no texto, usa o nome do QR Code Pix impresso no boleto (boleto híbrido)
        const sup = $('[name="supplier"]', modalForm);
        if (sup && !sup.value) { const q = await qrP; if (q?.name) { sup.value = q.name; sup.dispatchEvent(new Event('change', { bubbles: true })); filled.push(`beneficiário ${q.name}`); } }
        const q2 = await qrP; const nf = await nfInfo();
        const qrTxt = (q2 ? ' · 🔳 o QR Code do boleto é de <b>Pix</b>' : '') + nfTxt(nf);
        hint.innerHTML = info.partial ? `✅ Boleto lido: ${filled.map(esc).join(' · ')}. <b>Confira.</b> O código completo não saiu nítido na foto — a foto fica anexada (se for pagar pelo código, cole ou digite).${qrTxt}`
          : `✅ Boleto lido: ${filled.map(esc).join(' · ')}${info.ok ? '' : ' — <b>confira os números</b>, a foto pode ter saído com erro'}.${qrTxt}`;
        return;
      }
      const q = await qrP; let g = parsePixGuide(text);
      if (/^image\//.test(file.type) && !(g.cents && g.due && g.dueLabeled) && !file._rotTried) { // foto deitada: gira e lê de novo
        hint.textContent = '⏳ A foto parece deitada — girando para ler…';
        const best = await readRotated(file, text); if (best) { text = best; g = parsePixGuide(text); }
      }
      if (q || g.copia || (g.cents && (/\bpix\b/.test(normR(text)) || g.payee))) {
        kind = 'pix';
        const filled = applyPixGuide(q, g, text);
        const nf = await nfInfo();
        hint.innerHTML = `✅ ${q ? '🔳 QR Code de <b>Pix</b> lido' : 'Guia Pix lida'}: ${filled.map(esc).join(' · ')}. <b>Confira</b> antes de salvar.${q ? '' : ' (não consegui ler o QR Code — o Pix fica na foto anexada)'}${nfTxt(nf)}`;
        return;
      }
      // só o QR Code da nota fiscal: não serve para pagar, mas guarda a nota e o valor
      const nf = await nfInfo();
      if (nf) {
        kind = 'nf';
        const a = $('[name="amount"]', modalForm); if (nf.cents && a && !parseMoney(a.value)) { a.value = centsToInput(nf.cents); a.dispatchEvent(new Event('input', { bubbles: true })); }
        hint.innerHTML = `🧾 Esse QR Code é da <b>nota fiscal</b> — não é de pagamento (não é Pix nem boleto).${nf.cents ? ` Valor da nota: <b>${money(nf.cents)}</b>.` : ''}${nf.cnpj ? ` CNPJ de quem vendeu: ${fmtCnpj(nf.cnpj)}.` : ''} A foto fica anexada como <b>Nota fiscal</b>. Para pagar, leia o boleto ou o QR Code do Pix.`;
        return;
      }
      hint.innerHTML = '⚠️ Não achei código de boleto nem QR Code Pix. Tente uma foto mais nítida, o PDF, ou cole o código.' + (window.__scanErr ? `<br><small class="muted">Detalhe técnico (me mande um print): ${esc(window.__scanErr)} · versão ${APP_VERSION}</small>` : `<br><small class="muted">versão ${APP_VERSION}</small>`);
    } catch (err) { hint.textContent = '⚠️ ' + err.message; }
    finally {
      fillFromText(lastText, hint);
      modalForm._addPending?.(file, kind); btn.disabled = false; btn.textContent = '📷 Ler boleto ou Pix (foto ou PDF)';
    }
}
function bindBoletoCode(hint) {
  const code = $('[name="boleto_code"]', modalForm);
  code?.addEventListener('change', () => {
    const info = parseBoleto(code.value); if (!info) return;
    const amt = $('[name="amount"]', modalForm); const keepAmount = parseMoney(amt.value) > 0;
    if (keepAmount) info.cents = 0;
    const filled = applyBoleto(info);
    hint.innerHTML = `✅ Código reconhecido: ${filled.map(esc).join(' · ')}${info.ok ? '' : ' — confira os números'}.`;
  });
}

/* ---------- Fornecedor e descrição pelo texto (fatura de luz, água, telefone…) ---------- */
const KNOWN_PAYEES = [[/\benel\b/, 'Enel'], [/\bcagece\b/, 'Cagece'], [/\bagespisa\b/, 'Agespisa'], [/aguas de teresina/, 'Águas de Teresina'], [/\bequatorial\b/, 'Equatorial Energia'],
  [/\bclaro\b/, 'Claro'], [/\bvivo\b|telefonica/, 'Vivo'], [/\btim\s?s\.?a\b|\btim\b celular/, 'TIM'], [/\boi\s?s\.?a\b|\boi fibra\b/, 'Oi'], [/\bbrisanet\b/, 'Brisanet'], [/\bcegas\b/, 'Cegás']];
/** Quem recebe, pelo texto: empresa conhecida (Enel, Cagece…) ou um fornecedor já usado no sistema cujo nome aparece no documento. */
function guessSupplier(text) {
  const t = normR(text);
  for (const [re, name] of KNOWN_PAYEES) if (re.test(t)) return name;
  const seen = {};
  for (const b of state.bills) {
    const words = normR(b.supplier).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w));
    if (words.length && words.slice(0, 2).every((w) => new RegExp(`\\b${w}\\b`).test(t))) seen[b.supplier] = (seen[b.supplier] || 0) + 1;
  }
  return Object.entries(seen).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
}
/** Completa o que o boleto não traz: fornecedor, descrição da fatura (mês de referência), nº da nota. */
function fillFromText(text, hint) {
  if (!text || !modalForm) return;
  const t = normR(text).replace(/\s+/g, ' '); const f = modalForm;
  const sup = $('[name="supplier"]', f);
  if (sup && !sup.value) { const g = guessSupplier(text) || extractPayee(text); if (g) { sup.value = g; sup.dispatchEvent(new Event('change', { bubbles: true })); if (hint) hint.innerHTML += ` · fornecedor <b>${esc(g)}</b>`; } }
  const desc = $('[name="description"]', f);
  if (desc && !desc.value) {
    const ref = t.match(/(?:mes|m[eê]s)?\s*(?:de\s+)?refer[eê]ncia\s*:?\s*(\d{2}\/\d{4}|(?:jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*\.?\s*\/?\s*(?:de\s+)?\d{4})/);
    const nf = t.match(/(?:nota fiscal|nf-?e?|danfe)[^0-9]{0,25}(?:n[ºo°.]?\s*)?(\d{3,9})/);
    const kind = /energia|kwh|enel|equatorial/.test(t) ? 'Energia' : /agua|esgoto|cagece|agespisa/.test(t) ? 'Água' : /telefon|internet|fibra|banda larga/.test(t) ? 'Telefone/internet' : '';
    const parts = [kind && `Conta de ${kind.toLowerCase()}`, ref && `ref. ${ref[1].replace(/\s+/g, ' ')}`, !kind && nf && `NF ${nf[1]}`].filter(Boolean);
    if (parts.length) desc.value = parts.join(' · ');
  }
}

/** Boleto reemitido (ex.: com multa): o código traz a data/valor antigos e o papel mostra os novos. Usa o que está impresso. */
function printedBill(text, info) {
  if (!text || info.kind !== 'bancario') return {};
  const t = normR(text).replace(/\s+/g, ' '); const br = (iso) => iso.split('-').reverse().join('/');
  const count = (s) => (s ? t.split(s).length - 1 : 0);
  const fix = {}; const notes = [];
  const g = parsePixGuide(text);
  if (info.due && g.dueLabeled && g.due !== info.due && count(br(g.due)) >= 2 && !count(br(info.due))) { fix.due = g.due; notes.push(`no código o vencimento era ${fmtDate(info.due)}`); }
  const r = parseReceipt(text); const rep = {};
  for (const m of t.matchAll(/r\$\s*(\d{1,3}(?:\.\d{3})*,\d{2})/g)) { const c = parseMoney(m[1]); rep[c] = (rep[c] || 0) + 1; }
  const twice = Object.entries(rep).filter(([, n]) => n >= 2).map(([c]) => Number(c)).sort((a, b) => b - a)[0];
  const val = r.origCents || twice;
  if (info.cents && val && val !== info.cents && !t.includes(centsToInput(info.cents))) { fix.cents = val; notes.push(`no código o valor era ${money(info.cents)}`); }
  return notes.length ? { fix, note: `usei o que está impresso no boleto (${notes.join(', ')})` } : {};
}
