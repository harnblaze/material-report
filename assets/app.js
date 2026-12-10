/* Материальный отчёт РСЦ — статическое приложение (GitHub Pages). */
'use strict';

/* ------------------------------------------------------------------ utils */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь',
  'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const MONTHS_NOM = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];

const STORAGE_KEY = 'rc-material-report.v1';

const DEFAULT_SETTINGS = {
  month: new Date().getMonth() + 1,
  year: new Date().getFullYear(),
  dept: 'РСЦ',
  company: 'ООО "РК-Гранд"',
  approverRole: 'Начальник РСЦ',
  approver: '',
  foreman: '',
  storekeeper: '',
};

// До версии 2 в настройках по умолчанию были ФИО — при обновлении очищаем их из сохранённых данных.
const SETTINGS_VERSION = 2;

const DEFAULT_WORKSHOPS = [
  'Заводоуправление',
  'ТЭЦ',
  'Химический цех',
  'Сушильный цех',
  'Варочный цех',
  'Лесной цех',
];

const state = {
  settings: { ...DEFAULT_SETTINGS },
  workshops: [],
  materials: [],
  allocations: {},   // materialId -> [{workshopId, qty}]
  filter: 'all',
  search: '',
  openId: null,
  sourceName: '',
};

let workshopSeq = 1;
let materialSeq = 1;

/* --------------------------------------------------------------- helpers */
function uid(prefix) { return prefix + (Date.now().toString(36)) + Math.random().toString(36).slice(2, 7); }

function num(v) {
  if (typeof v === 'number') return v;
  if (v == null) return 0;
  const s = String(v).replace(/\s/g, '').replace(',', '.');
  const n = parseFloat(s);
  return isFinite(n) ? n : 0;
}

function fmtQty(v) {
  const n = Math.round((v + Number.EPSILON) * 1000) / 1000;
  return n.toLocaleString('ru-RU', { maximumFractionDigits: 3 });
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let toastTimer = null;
function toast(msg, isError) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('err', !!isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

/* ------------------------------------------------------------- persistence */
function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      settings: state.settings,
      workshops: state.workshops,
      materials: state.materials,
      allocations: state.allocations,
      sourceName: state.sourceName,
      workshopSeq,
      materialSeq,
      version: SETTINGS_VERSION,
    }));
  } catch (e) {
    console.warn('save failed', e);
  }
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const d = JSON.parse(raw);
    state.settings = { ...DEFAULT_SETTINGS, ...(d.settings || {}) };
    if ((d.version || 1) < SETTINGS_VERSION) {
      state.settings.approver = '';
      state.settings.foreman = '';
      state.settings.storekeeper = '';
    }
    state.workshops = d.workshops || [];
    state.materials = d.materials || [];
    state.allocations = d.allocations || {};
    state.sourceName = d.sourceName || '';
    workshopSeq = d.workshopSeq || state.workshops.length + 1;
    materialSeq = d.materialSeq || state.materials.length + 1;
    return state.materials.length > 0;
  } catch (e) {
    console.warn('load failed', e);
    return false;
  }
}

function ensureWorkshops() {
  if (!state.workshops.length) {
    state.workshops = DEFAULT_WORKSHOPS.map(name => ({ id: uid('w'), name }));
  }
}

/* ------------------------------------------------------------ оборотка parse */
function parseOborotka(rows) {
  // rows: array of arrays (SheetJS header:1)
  let headerRow = -1, colName = 0, colUnit = 1;
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const r = rows[i].map(x => String(x == null ? '' : x).trim());
    const ni = r.indexOf('Номенклатура');
    if (ni >= 0) {
      headerRow = i; colName = ni;
      const ui = r.indexOf('Единица');
      colUnit = ui >= 0 ? ui : ni + 1;
      break;
    }
  }
  if (headerRow < 0) throw new Error('Не найден заголовок «Номенклатура». Это точно оборотно-сальдовая ведомость по счету 10?');

  // колонки количеств: ищем строку с «Показатели» и секции сальдо/обороты
  let qStart = 4, qIn = 6, qOut = 7, qEnd = 8;
  for (let i = 0; i < headerRow; i++) {
    const r = rows[i].map(x => String(x == null ? '' : x).trim());
    const pi = r.findIndex(x => x.startsWith('Показател'));
    if (pi < 0) continue;
    const find = (re) => r.findIndex(x => re.test(x));
    const sStart = find(/Сальдо на начало/i);
    const sTurn = find(/Обороты за период/i);
    const sEnd = find(/Сальдо на конец/i);
    if (sStart >= 0) qStart = sStart;
    if (sTurn >= 0) { qIn = sTurn; qOut = sTurn + 1; }
    if (sEnd >= 0) qEnd = sEnd;
    break;
  }

  // месяц/год из заголовка
  let month = null, year = null;
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const line = rows[i].map(x => String(x == null ? '' : x)).join(' ');
    const m = line.match(/за\s+([А-Яа-яЁё]+)\s+(\d{4})/);
    if (m) {
      const idx = MONTHS.indexOf(m[1].toLowerCase());
      if (idx >= 0) { month = idx + 1; year = parseInt(m[2], 10); }
      break;
    }
  }

  const materials = [];
  let acc = '';
  let order = 0;
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i].map(x => String(x == null ? '' : x).trim());
    const c0 = r[colName] || '';
    const unit = r[colUnit] || '';
    if (/^\d{2}(\.\d+)*$/.test(c0)) { acc = c0; continue; }
    if (!c0 || !unit) continue;
    if (/^(Итого|Номенклатура|Склад)/i.test(c0)) continue;
    // следующая строка — «Кол.» с количествами
    let qty = null;
    const nxt = rows[i + 1] || [];
    const labels = nxt.map(x => String(x == null ? '' : x).trim().toLowerCase());
    const qi = labels.findIndex(x => x === 'кол.' || x === 'кол' || x.startsWith('кол.'));
    if (qi >= 0) {
      qty = {
        start: num(nxt[qStart]),
        income: num(nxt[qIn]),
        outcome: num(nxt[qOut]),
        end: num(nxt[qEnd]),
      };
      i++; // пропускаем строку количеств
    }
    const available = qty ? (qty.end || (qty.start + qty.income - qty.outcome)) : 0;
    materials.push({
      id: 'm' + (++materialSeq),
      acc,
      name: c0.replace(/\s+/g, ' ').trim(),
      unit,
      start: qty ? qty.start : 0,
      income: qty ? qty.income : 0,
      outcome: qty ? qty.outcome : 0,
      end: qty ? qty.end : 0,
      available: Math.max(0, Math.round(available * 1000) / 1000),
      order: order++,
    });
  }
  return { materials, month, year };
}

function importWorkbook(arrayBuffer, fileName) {
  const wb = XLSX.read(arrayBuffer, { type: 'array', cellDates: false });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
  const { materials, month, year } = parseOborotka(rows);
  const withStock = materials.filter(m => m.available > 0);
  if (!withStock.length) throw new Error('В файле не найдено материалов с остатком больше нуля.');
  if (Object.keys(state.allocations).length &&
      !confirm('Текущее распределение будет очищено. Продолжить загрузку новой оборотки?')) {
    return;
  }

  state.materials = withStock;
  state.allocations = {};
  state.openId = null;
  state.sourceName = fileName || '';
  if (month) state.settings.month = month;
  if (year) state.settings.year = year;
  if (!state.workshops.length) ensureWorkshops();
  save();
  renderAll();
  toast('Загружено материалов: ' + withStock.length);
}

/* ------------------------------------------------------------- allocations */
function allocationsOf(id) { return state.allocations[id] || []; }

function allocatedTotal(id) {
  return allocationsOf(id).reduce((s, a) => s + num(a.qty), 0);
}

function remaining(m) {
  return Math.max(0, Math.round((m.available - allocatedTotal(m.id)) * 1000) / 1000);
}

function addAllocation(materialId, workshopId, qty) {
  const m = state.materials.find(x => x.id === materialId);
  if (!m) return false;
  if (!workshopId) { toast('Выберите цех', true); return false; }
  if (!(qty > 0)) { toast('Количество должно быть больше нуля', true); return false; }
  const left = remaining(m);
  if (qty > left + 1e-9) {
    toast('Больше остатка: доступно ' + fmtQty(left) + ' ' + m.unit, true);
    return false;
  }
  const list = state.allocations[materialId] || (state.allocations[materialId] = []);
  const same = list.find(a => a.workshopId === workshopId);
  if (same) same.qty = Math.round((num(same.qty) + qty) * 1000) / 1000;
  else list.push({ workshopId, qty });
  save();
  renderAll();
  return true;
}

function setAllocation(materialId, idx, qty) {
  const m = state.materials.find(x => x.id === materialId);
  const list = allocationsOf(materialId);
  const other = list.reduce((s, a, i) => i === idx ? s : s + num(a.qty), 0);
  const max = Math.max(0, m.available - other);
  list[idx].qty = Math.min(Math.max(0, qty), max);
  if (list[idx].qty <= 0) list.splice(idx, 1);
  save();
  renderAll();
}

function removeAllocation(materialId, idx) {
  const list = allocationsOf(materialId);
  list.splice(idx, 1);
  if (!list.length) delete state.allocations[materialId];
  save();
  renderAll();
}

function workshopName(id) {
  const w = state.workshops.find(x => x.id === id);
  return w ? w.name : '—';
}

/* ---------------------------------------------------------------- rendering */
function filteredMaterials() {
  const q = state.search.trim().toLowerCase();
  return state.materials.filter(m => {
    if (q && !m.name.toLowerCase().includes(q)) return false;
    const done = allocatedTotal(m.id) > 0;
    if (state.filter === 'todo' && done) return false;
    if (state.filter === 'done' && !done) return false;
    return true;
  });
}

function renderAll() {
  const hasData = state.materials.length > 0;
  $('#emptyState').hidden = hasData;
  $('#tableWrap').hidden = !hasData;
  $('#monthLabel').textContent = MONTHS_NOM[state.settings.month - 1] + ' ' + state.settings.year;
  $('#btnReport').disabled = !hasData || doneCount() === 0;

  if (hasData) renderTable();
  renderSummary();
  renderProgress();
}

function doneCount() {
  return state.materials.filter(m => allocatedTotal(m.id) > 0).length;
}

function renderProgress() {
  const total = state.materials.length || 0;
  const done = doneCount();
  const pct = total ? Math.round(done / total * 100) : 0;
  $('#progressFill').style.width = pct + '%';
  $('#progress .progress-text').textContent = total ? `Распределено ${done} из ${total}` : 'нет данных';
}

function renderTable() {
  const list = filteredMaterials();
  const tbody = $('#tbody');
  $('#tableEmpty').hidden = list.length > 0;

  const html = [];
  for (const m of list) {
    const allocs = allocationsOf(m.id);
    const allocated = allocatedTotal(m.id);
    const left = remaining(m);
    const chips = allocs.map((a, i) =>
      `<span class="chip" title="${escapeHtml(workshopName(a.workshopId))}">
         ${escapeHtml(workshopName(a.workshopId))} <b>${fmtQty(a.qty)}</b>
         <button class="x" data-act="rm" data-id="${m.id}" data-i="${i}" title="Убрать">×</button>
       </span>`).join('');

    html.push(`
      <tr class="mat${state.openId === m.id ? ' open' : ''}" data-id="${m.id}">
        <td class="col-name"><span class="mat-name">${escapeHtml(m.name)}</span><span class="mat-acc">${escapeHtml(m.acc)}</span></td>
        <td class="col-unit unit">${escapeHtml(m.unit)}</td>
        <td class="col-num">${fmtQty(m.available)}</td>
        <td class="col-dist"><div class="chips">${chips || '<span class="muted">—</span>'}
          <button class="chip-add" data-act="add" data-id="${m.id}">+ цех</button></div></td>
        <td class="col-num ${left === 0 ? 'muted' : ''}">${fmtQty(left)}</td>
      </tr>`);

    if (state.openId === m.id) {
      const rows = allocs.map((a, i) => `
        <div class="alloc-item">
          <span class="w-name">${escapeHtml(workshopName(a.workshopId))}</span>
          <input type="number" min="0" step="0.001" value="${a.qty}" data-act="edit" data-id="${m.id}" data-i="${i}">
          <span class="unit">${escapeHtml(m.unit)}</span>
          <button class="rm" data-act="rm" data-id="${m.id}" data-i="${i}" title="Убрать">×</button>
        </div>`).join('');

      const options = state.workshops
        .map(w => `<option value="${w.id}">${escapeHtml(w.name)}</option>`).join('');

      html.push(`
        <tr class="editor-row"><td colspan="5">
          <div class="editor">
            <div class="alloc-list">${rows || '<span class="muted">Пока ничего не распределено</span>'}</div>
            <div class="add-alloc">
              <select id="ws-${m.id}">${options}</select>
              <input id="qty-${m.id}" type="number" min="0" step="0.001" placeholder="Кол-во" value="${left > 0 ? left : ''}">
              <span class="unit">${escapeHtml(m.unit)}</span>
              <button class="btn primary small" data-act="confirm" data-id="${m.id}">Добавить</button>
              <span class="editor-note">Остаток: ${fmtQty(left)} ${escapeHtml(m.unit)}</span>
            </div>
          </div>
        </td></tr>`);
    }
  }
  tbody.innerHTML = html.join('');
}

function renderSummary() {
  const by = state.workshops.map(w => {
    const items = state.materials.filter(m => allocationsOf(m.id).some(a => a.workshopId === w.id && num(a.qty) > 0));
    return { w, count: items.length };
  }).filter(x => x.count > 0);

  const totalItems = by.reduce((s, x) => s + x.count, 0);
  const rows = by.map(x => `<div class="sum-row"><span>${escapeHtml(x.w.name)}</span><span class="n">${x.count}</span></div>`).join('');
  $('#summary').innerHTML = rows ||
    '<div class="sum-row"><span class="n">Ничего не распределено</span></div>';
  if (by.length) {
    $('#summary').innerHTML += `<div class="sum-row sum-total"><span>Всего строк в отчёте</span><span>${totalItems}</span></div>`;
  }
}

/* ------------------------------------------------------------------- report */
function splitWorkshopName(name) {
  const s = String(name).trim();
  if (s.includes('-')) {
    const i = s.indexOf('-');
    return [s.slice(0, i + 1), s.slice(i + 1).trim()].filter(Boolean);
  }
  const parts = s.split(/\s+/);
  if (parts.length >= 2) return [parts[0], parts.slice(1).join(' ')];
  return [s];
}

function buildReport() {
  const sections = [];
  for (const w of state.workshops) {
    const items = state.materials
      .filter(m => allocationsOf(m.id).some(a => a.workshopId === w.id && num(a.qty) > 0))
      .sort((a, b) => a.order - b.order)
      .map(m => {
        const qty = allocationsOf(m.id)
          .filter(a => a.workshopId === w.id)
          .reduce((s, a) => s + num(a.qty), 0);
        return { name: m.name, unit: m.unit, qty: Math.round(qty * 1000) / 1000 };
      })
      .filter(x => x.qty > 0);
    if (items.length) sections.push({ name: w.name, items });
  }
  return sections;
}

/* ------------------------------------------------------------ report -> HTML */
function reportHtml() {
  const sections = buildReport();
  const s = state.settings;
  const period = MONTHS[s.month - 1] + ' ' + s.year + 'г.';
  const approve = `
    <div class="approve">
      <span class="line">"УТВЕРЖДАЮ"</span>
      <span class="line left">${escapeHtml(s.approverRole)}</span>
      <span class="line left">${escapeHtml(s.company)}</span>
      <span class="line">__________${escapeHtml(s.approver)}</span>
      <span class="line">"__"_______${s.year} года.</span>
    </div>`;

  const rows = [];
  sections.forEach((sec, si) => {
    const parts = splitWorkshopName(sec.name);
    sec.items.forEach((it, ii) => {
      const isFirst = ii === 0;
      rows.push(`<tr>
        <td class="c">${isFirst ? (si + 1) + '.' : ''}</td>
        <td class="c">${isFirst ? escapeHtml(parts[0]) : (ii === 1 && parts[1] ? escapeHtml(parts[1]) : '')}</td>
        <td></td>
        <td>${escapeHtml(it.name)}</td>
        <td class="c">${escapeHtml(it.unit)}</td>
        <td class="r">${fmtQty(it.qty)}</td>
        <td></td><td></td>
      </tr>`);
    });
    if (sec.items.length === 1 && parts[1]) {
      rows.push(`<tr><td></td><td class="c">${escapeHtml(parts[1])}</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>`);
    }
  });

  return `
    ${approve}
    <h1>ОТЧЕТ</h1>
    <p class="subtitle">о расходе материалов по ${escapeHtml(s.dept)}</p>
    <p class="period">за ${period}</p>
    <table>
      <colgroup>
        <col style="width:6%"><col style="width:19%"><col style="width:9%"><col style="width:38%">
        <col style="width:8%"><col style="width:8%"><col style="width:6%"><col style="width:6%">
      </colgroup>
      <thead>
        <tr>
          <th>№<br>п/п</th>
          <th>Наименование цеха, отдела, объекта</th>
          <th>Шифр затрат</th>
          <th>Наименование материалов</th>
          <th>ед-ца измер</th>
          <th>коли-чество</th>
          <th>цена</th>
          <th>сумма</th>
        </tr>
      </thead>
      <tbody>${rows.join('')}</tbody>
    </table>
    <div class="sign">
      <div class="left">Прораб ${escapeHtml(s.dept)}:<br><br>_______________________ ${escapeHtml(s.foreman)}</div>
      <div class="right">Кладовщик ${escapeHtml(s.dept)}:<br><br>_______________________ ${escapeHtml(s.storekeeper)}</div>
    </div>`;
}

/* ----------------------------------------------------------- report -> XLSX */
function xmlSafe(s) { return String(s == null ? '' : s); }

async function buildWorkbook() {
  const sections = buildReport();
  if (!sections.length) throw new Error('Сначала распределите материалы');

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Материальный отчёт РСЦ';
  const ws = wb.addWorksheet('Лист1');

  const widths = [14.7109375, 63.140625, 26.7109375, 165.5703125, 29.140625, 35.5703125, 26.85546875, 25.5703125];
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });

  const heights = [30.75, 56.25, 50.25, 51.75, 48.75, 50.25, 47.25, 47.25, 47.25, 47.25, 47.25, 47.25, 30.75];
  heights.forEach((h, i) => { ws.getRow(i + 1).height = h; });
  ws.getRow(14).height = 9.75;
  ws.getRow(15).height = 162.75;

  const TNR = 'Times New Roman';
  const s = state.settings;

  function put(row, col, value, opts = {}) {
    const c = ws.getCell(row, col);
    if (value !== undefined && value !== null && value !== '') c.value = value;
    c.font = { name: TNR, size: opts.size || 48, bold: !!opts.bold, italic: !!opts.italic };
    if (opts.align || opts.valign || opts.wrap) {
      c.alignment = { horizontal: opts.align, vertical: opts.valign, wrapText: !!opts.wrap };
    }
    if (opts.numFmt) c.numberFormat = opts.numFmt;
    if (opts.border) c.border = opts.border;
    return c;
  }

  // ---- шапка
  put(2, 5, '     "УТВЕРЖДАЮ"', { align: 'center' });
  put(3, 5, ' ' + s.approverRole, { align: 'left' });
  put(4, 5, ' ' + s.company);
  put(5, 5, '__________' + s.approver, { align: 'center' });
  put(6, 5, '"__"_______' + s.year + ' года.', { align: 'center' });

  put(8, 1, 'ОТЧЕТ', { size: 72, bold: true, align: 'center', valign: 'middle' });
  put(11, 2, 'о расходе материалов по ' + s.dept, { align: 'center' });
  put(12, 4, '                за ' + MONTHS[s.month - 1] + ' ' + s.year + 'г.', { align: 'center' });

  ws.mergeCells('E2:H2');
  ws.mergeCells('E3:H3');
  ws.mergeCells('E5:H5');
  ws.mergeCells('E6:G6');
  ws.mergeCells('A8:H9');
  ws.mergeCells('B11:H11');

  // ---- таблица: заголовок
  const head = ['№ п/п', 'Наименование цеха, отдела, объекта', 'Шифр затрат', 'Наименование  материалов',
    'ед-ца измер', 'коли-чество', 'цена', 'сумма'];
  const headerBorder = (i) => ({
    left: { style: i === 0 ? 'thin' : 'hair' },
    right: { style: i === 7 ? 'thin' : 'hair' },
    top: { style: 'thin' },
    bottom: { style: 'hair' },
  });
  head.forEach((text, i) => {
    put(14, i + 1, text, { size: 36, bold: true, align: 'center', valign: 'middle', wrap: true, border: headerBorder(i) });
    const c15 = ws.getCell(15, i + 1);
    c15.font = { name: TNR, size: 36, bold: true };
    c15.border = {
      left: { style: i === 0 ? 'thin' : 'hair' },
      right: { style: i === 7 ? 'thin' : 'hair' },
      bottom: { style: 'hair' },
    };
    ws.mergeCells(14, i + 1, 15, i + 1);
  });

  // ---- строки отчёта
  let r = 16;
  let lastFilled = r;
  for (let si = 0; si < sections.length; si++) {
    const sec = sections[si];
    const parts = splitWorkshopName(sec.name);
    for (let ii = 0; ii < sec.items.length; ii++) {
      const it = sec.items[ii];
      const estLines = Math.max(1, Math.ceil(it.name.length / 40));
      ws.getRow(r).height = 48.75 * estLines;

      put(r, 1, ii === 0 ? (si + 1) + '.' : '', { italic: true, align: 'center' });
      const wsName = ii === 0 ? parts[0] : (ii === 1 && parts[1] ? parts[1] : '');
      put(r, 2, wsName, { italic: true, align: 'center' });
      put(r, 3, '', { italic: true, numFmt: '@' });
      put(r, 4, it.name, { italic: true, wrap: true, valign: 'middle' });
      put(r, 5, it.unit, { italic: true, align: 'center' });
      const fmt = Number.isInteger(it.qty) ? '0' : '0.000';
      put(r, 6, it.qty, { italic: true, align: 'center', numFmt: fmt });
      put(r, 7, '', { italic: true });
      put(r, 8, '', { italic: true });
      lastFilled = r;
      r++;
    }
    if (sec.items.length === 1 && parts[1]) {
      ws.getRow(r).height = 48.75;
      put(r, 1, '', { italic: true, align: 'center' });
      put(r, 2, parts[1], { italic: true, align: 'center' });
      put(r, 3, '', { italic: true, numFmt: '@' });
      put(r, 4, '', { italic: true });
      put(r, 5, '', { italic: true });
      put(r, 6, '', { italic: true });
      put(r, 7, '', { italic: true });
      put(r, 8, '', { italic: true });
      lastFilled = r;
      r++;
    }
  }

  // границы всех строк таблицы
  for (let row = 16; row <= lastFilled; row++) {
    for (let col = 1; col <= 8; col++) {
      const c = ws.getCell(row, col);
      c.border = {
        left: { style: col === 1 ? 'thin' : 'hair' },
        right: { style: col === 8 ? 'thin' : 'hair' },
        top: { style: 'hair' },
        bottom: { style: row === lastFilled ? 'thin' : 'hair' },
      };
    }
  }

  // ---- подписи
  const footRow = lastFilled + 1;
  ws.getRow(footRow).height = 66.75;
  ws.getRow(footRow + 1).height = 68.25;
  put(footRow, 2, ' Прораб  ' + s.dept + ':', { italic: true, align: 'center' });
  put(footRow, 5, s.foreman ? '                  ' + s.foreman : '_______________________', { italic: true, align: 'center' });
  put(footRow + 1, 2, 'Кладовщик ' + s.dept + ':', { italic: true, align: 'center' });
  put(footRow + 1, 5, s.storekeeper ? '                  ' + s.storekeeper : '_______________________', { italic: true, align: 'center' });

  // ---- печать
  ws.pageSetup = {
    paperSize: 9,
    orientation: 'portrait',
    scale: 20,
    fitToHeight: 0,
    margins: { left: 0.7, right: 0.7, top: 0.75, bottom: 0.75, header: 0.3, footer: 0.3 },
    printArea: `A1:H${footRow + 1}`,
  };

  return wb;
}

async function exportXlsx() {
  let wb;
  try { wb = await buildWorkbook(); }
  catch (e) { toast(e.message, true); return; }

  const s = state.settings;
  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'Материальный отчет за ' + MONTHS[s.month - 1] + ' ' + s.year + 'г.xlsx';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  toast('Файл отчёта сформирован');
}

/* ------------------------------------------------------------------ project */
function downloadJson() {
  const payload = {
    app: 'rc-material-report', version: 1,
    savedAt: new Date().toISOString(),
    settings: state.settings,
    workshops: state.workshops,
    materials: state.materials,
    allocations: state.allocations,
    sourceName: state.sourceName,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'материальный-отчет-' + state.settings.year + '-' + String(state.settings.month).padStart(2, '0') + '.json';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

function openProject(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const d = JSON.parse(reader.result);
      if (d.app !== 'rc-material-report') throw new Error('Это не файл проекта');
      state.settings = { ...DEFAULT_SETTINGS, ...(d.settings || {}) };
      state.workshops = d.workshops || [];
      state.materials = d.materials || [];
      state.allocations = d.allocations || {};
      state.sourceName = d.sourceName || '';
      ensureWorkshops();
      save();
      renderAll();
      toast('Проект загружен');
    } catch (e) {
      toast('Не удалось открыть проект: ' + e.message, true);
    }
  };
  reader.readAsText(file);
}

/* ----------------------------------------------------------------- settings */
function openSettings() {
  const s = state.settings;
  $('#setMonth').innerHTML = MONTHS_NOM.map((m, i) =>
    `<option value="${i + 1}" ${i + 1 === s.month ? 'selected' : ''}>${m}</option>`).join('');
  $('#setYear').value = s.year;
  $('#setDept').value = s.dept;
  $('#setCompany').value = s.company;
  $('#setApproverRole').value = s.approverRole;
  $('#setApprover').value = s.approver;
  $('#setForeman').value = s.foreman;
  $('#setStorekeeper').value = s.storekeeper;
  renderWorkshopList();
  $('#settingsModal').hidden = false;
}

function renderWorkshopList(focusId) {
  const box = $('#workshopList');
  box.innerHTML = state.workshops.map((w, i) => `
    <div class="workshop-item">
      <input type="text" value="${escapeHtml(w.name)}" data-ws="${w.id}" data-i="${i}" autocomplete="off">
      <button class="rm" data-wsrm="${w.id}" title="Удалить">×</button>
    </div>`).join('');
  if (focusId) {
    const inp = box.querySelector(`input[data-ws="${focusId}"]`);
    if (inp) { inp.focus(); inp.select(); }
  }
}

function saveSettings() {
  state.settings.month = parseInt($('#setMonth').value, 10);
  state.settings.year = parseInt($('#setYear').value, 10) || DEFAULT_SETTINGS.year;
  state.settings.dept = $('#setDept').value.trim() || 'РСЦ';
  state.settings.company = $('#setCompany').value.trim();
  state.settings.approverRole = $('#setApproverRole').value.trim();
  state.settings.approver = $('#setApprover').value.trim();
  state.settings.foreman = $('#setForeman').value.trim();
  state.settings.storekeeper = $('#setStorekeeper').value.trim();
  // мастерские из полей
  $$('#workshopList input').forEach(inp => {
    const w = state.workshops.find(x => x.id === inp.dataset.ws);
    if (w) w.name = inp.value.trim() || w.name;
  });
  // чистим распределения на удалённые цеха
  Object.keys(state.allocations).forEach(mid => {
    state.allocations[mid] = state.allocations[mid].filter(a => state.workshops.some(w => w.id === a.workshopId));
    if (!state.allocations[mid].length) delete state.allocations[mid];
  });
  save();
  renderAll();
  $('#settingsModal').hidden = true;
  toast('Настройки сохранены');
}

/* --------------------------------------------------------------------- demo */
function loadDemo() {
  const ws = state.workshops.length ? state.workshops : DEFAULT_WORKSHOPS.map(name => ({ id: uid('w'), name }));
  state.workshops = ws;
  const demo = [
    ['Гвозди 4*120 (5кг)', 'кг', 19, '10.06'],
    ['Поликарбонат', 'шт', 1, '10.06'],
    ['Железо оцинкованное', 'шт', 6, '10.08'],
    ['Пиломатериалы еловые 40*100', 'м3', 5.04, '10.08'],
    ['Пиломатериалы сосновый  25*100', 'м3', 2.955, '10.08'],
    ['Цемент ЦЕМ I 42.5 H 25кг', 'шт', 30, '10.08'],
    ['Валик 180 мм', 'шт', 8, '10.09'],
    ['Пена монтажная', 'шт', 30, '10.08'],
  ];
  state.materials = demo.map(([name, unit, available, acc], i) => ({
    id: uid('m'), acc, name, unit, start: available, income: 0, outcome: 0, end: available, available, order: i,
  }));
  state.allocations = {};
  const by = (n) => state.materials.find(m => m.name.startsWith(n));
  const add = (n, wi, qty) => {
    const m = by(n); if (!m) return;
    (state.allocations[m.id] = state.allocations[m.id] || []).push({ workshopId: state.workshops[wi].id, qty });
  };
  add('Гвозди', 1, 5); add('Гвозди', 2, 5); add('Гвозди', 3, 4); add('Гвозди', 4, 5);
  add('Поликарбонат', 1, 1);
  add('Железо', 1, 2); add('Железо', 2, 1); add('Железо', 3, 1);
  add('Пиломатериалы еловые', 1, 2); add('Пиломатериалы еловые', 3, 1.04);
  add('Пиломатериалы сосновый', 1, 1); add('Пиломатериалы сосновый', 4, 1.955);
  add('Цемент', 2, 3); add('Цемент', 4, 2);
  add('Валик', 5, 1);
  save();
  renderAll();
  toast('Демо-данные загружены');
}

/* --------------------------------------------------------------------- wire */
function bind() {
  const fileInput = $('#fileInput');

  const pickFile = () => fileInput.click();
  $('#btnImport').addEventListener('click', pickFile);
  $('#btnImport2').addEventListener('click', pickFile);

  fileInput.addEventListener('change', () => {
    const f = fileInput.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try { importWorkbook(reader.result, f.name); }
      catch (e) { toast('Ошибка разбора файла: ' + e.message, true); }
      fileInput.value = '';
    };
    reader.readAsArrayBuffer(f);
  });

  // drag & drop
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;
    if (/\.(xls|xlsx)$/i.test(f.name)) {
      const reader = new FileReader();
      reader.onload = () => {
        try { importWorkbook(reader.result, f.name); }
        catch (err) { toast('Ошибка разбора файла: ' + err.message, true); }
      };
      reader.readAsArrayBuffer(f);
    } else if (/\.json$/i.test(f.name)) {
      openProject(f);
    }
  });

  $('#search').addEventListener('input', (e) => { state.search = e.target.value; renderTable(); });

  $('#filters').addEventListener('click', (e) => {
    const b = e.target.closest('.seg-item');
    if (!b) return;
    state.filter = b.dataset.filter;
    $$('#filters .seg-item').forEach(x => x.classList.toggle('active', x === b));
    renderTable();
  });

  $('#tbody').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (btn) {
      e.stopPropagation();
      const id = btn.dataset.id;
      const act = btn.dataset.act;
      if (act === 'rm') { removeAllocation(id, parseInt(btn.dataset.i, 10)); return; }
      if (act === 'add') { state.openId = state.openId === id ? null : id; renderTable(); return; }
      if (act === 'confirm') {
        const sel = document.getElementById('ws-' + id);
        const qty = document.getElementById('qty-' + id);
        if (addAllocation(id, sel.value, num(qty.value))) {
          state.openId = id;
        }
        return;
      }
    }
    const row = e.target.closest('tr.mat');
    if (row) { state.openId = state.openId === row.dataset.id ? null : row.dataset.id; renderTable(); }
  });

  $('#tbody').addEventListener('change', (e) => {
    const inp = e.target.closest('input[data-act="edit"]');
    if (!inp) return;
    setAllocation(inp.dataset.id, parseInt(inp.dataset.i, 10), num(inp.value));
  });

  $('#tbody').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const inp = e.target;
    if (inp.matches('input[data-act="edit"]')) { inp.blur(); return; }
    const confirm = inp.parentElement && inp.parentElement.querySelector('button[data-act="confirm"]');
    if (confirm) confirm.click();
  });

  $('#btnReport').addEventListener('click', () => {
    $('#reportPaper').innerHTML = reportHtml();
    $('#reportModal').hidden = false;
  });
  $('#btnCloseReport').addEventListener('click', () => { $('#reportModal').hidden = true; });
  $('#btnPrint').addEventListener('click', () => window.print());
  $('#btnExport').addEventListener('click', exportXlsx);

  $('#btnSettings').addEventListener('click', openSettings);
  $('#btnCloseSettings').addEventListener('click', () => { $('#settingsModal').hidden = true; });
  $('#btnSaveSettings').addEventListener('click', saveSettings);
  $('#btnAddWorkshop').addEventListener('click', () => {
    const w = { id: uid('w'), name: 'Новый цех' };
    state.workshops.push(w);
    save();
    renderWorkshopList(w.id);
  });

  const wsBox = $('#workshopList');
  // имя сохраняется сразу при вводе, чтобы перерисовка списка не теряла правки
  wsBox.addEventListener('input', (e) => {
    const inp = e.target.closest('input[data-ws]');
    if (!inp) return;
    const w = state.workshops.find(x => x.id === inp.dataset.ws);
    if (w) { w.name = inp.value; save(); }
  });
  wsBox.addEventListener('focusin', (e) => {
    if (e.target.matches('input[data-ws]')) e.target.select();
  });
  wsBox.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('input[data-ws]')) {
      e.preventDefault();
      e.target.blur();
    }
  });
  wsBox.addEventListener('focusout', (e) => {
    if (!e.target.matches('input[data-ws]')) return;
    const inp = e.target;
    const w = state.workshops.find(x => x.id === inp.dataset.ws);
    if (w) {
      const v = inp.value.trim();
      if (v) w.name = v;
      else inp.value = w.name;   // пустое имя не принимаем
    }
    save();
    renderTable();
    renderSummary();
  });
  wsBox.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-wsrm]');
    if (!b) return;
    const w = state.workshops.find(x => x.id === b.dataset.wsrm);
    if (w && !confirm('Удалить цех «' + w.name + '»?')) return;
    state.workshops = state.workshops.filter(w => w.id !== b.dataset.wsrm);
    save();
    renderWorkshopList();
    renderTable();
    renderSummary();
  });

  // меню «Проект»
  const projectMenu = $('#projectMenu');
  $('#btnProject').addEventListener('click', (e) => {
    e.stopPropagation();
    projectMenu.hidden = !projectMenu.hidden;
  });
  projectMenu.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-proj]');
    if (!b) return;
    projectMenu.hidden = true;
    if (b.dataset.proj === 'save') downloadJson();
    else {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = '.json';
      inp.onchange = () => { if (inp.files[0]) openProject(inp.files[0]); };
      inp.click();
    }
  });
  document.addEventListener('click', () => { projectMenu.hidden = true; });

  $('#btnSaveProject').addEventListener('click', downloadJson);
  $('#btnOpenProject').addEventListener('click', () => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.json';
    inp.onchange = () => { if (inp.files[0]) openProject(inp.files[0]); };
    inp.click();
  });
  $('#btnReset').addEventListener('click', () => {
    if (!confirm('Очистить все данные и настройки?')) return;
    localStorage.removeItem(STORAGE_KEY);
    location.reload();
  });
  $('#btnDemo').addEventListener('click', loadDemo);
}

/* --------------------------------------------------------------------- init */
(function init() {
  const restored = load();
  ensureWorkshops();
  bind();
  renderAll();
  if (!restored) {
    // пустой старт: показываем подсказку
    $('#monthLabel').textContent = MONTHS_NOM[state.settings.month - 1] + ' ' + state.settings.year;
  }
})();
