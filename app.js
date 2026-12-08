'use strict';
// ЭлектроПротокол — прототип. Все данные хранятся в памяти телефона (IndexedDB).
// В рабочей версии «Отправить» будет передавать протоколы на сервер, а начальник увидит их у себя.

const $ = s => document.querySelector(s);
const app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = d => d ? new Date(d).toLocaleDateString('ru-RU') : '';
const fmtDT = d => d ? new Date(d).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { throw new Error('Не удалось сохранить данные. Проверь свободное место и сделай резервную копию.'); } };

// Полное ФИО по короткому «Кондин С. О.», если сотрудник есть в загруженном списке; иначе инициалы
// с неразрывными пробелами, чтобы они не разрывались по строкам (ПСГИ-025).
// Обращение в приветствии: имя и отчество того, под кем вошли; если полного ФИО нет — как записан сотрудник.
function greetName() {
  const short = me(); if (!short) return '';
  const w = personFullName(short).split(/\s+/);
  return w.length >= 3 && !/\.$/.test(w[1]) ? `${w[1]} ${w[2]}` : short;
}
function personFullName(short) {
  try {
    const list = JSON.parse(localStorage.getItem('psgiStaffList') || '[]');
    const p = list.find(x => `${x.family} ${x.name[0]}. ${x.patronymic[0]}.` === short);
    if (p) return `${p.family} ${p.name} ${p.patronymic}`;
  } catch {}
  return String(short || '').replace(/ (?=[А-ЯЁA-Z]\.)/g, ' ');
}
const HIDDEN_WORK_TYPES = ['technical_survey'];
const STATUS = {
  new: ['Новая', 'st-new'],
  briefed: ['Инструктаж пройден', 'st-brief'],
  draft: ['Заполняется', 'st-draft'],
  pending: ['Ждёт отправки', 'st-pending'],
  sent: ['На проверке', 'st-sent']
};
STATUS.accepted = ['Принято', 'st-sent'];
STATUS.returned = ['На доработке', 'st-not'];
// Статус с учётом «Работа не выполнялась»
function stOf(t) {
  if (t.status === 'sent' && t.outcome === 'notdone') return ['Работа не выполнялась', 'st-not'];
  if (t.status === 'sent' && t.acceptedAt) return STATUS.accepted;
  return STATUS[t.status] || STATUS.new;
}

// Роли в бригаде (как в наряде-допуске)
const ROLES = [
  ['respHead', 'Ответственный руководитель работ'],
  ['foreman', 'Производитель работ']
];
function crewNames(t) {
  const c = t.crew || {};
  return [...ROLES.map(([k]) => c[k]), ...(c.members || [])].filter(Boolean);
}
function crewHTML(t) {
  const c = t.crew || {};
  const rows = ROLES.filter(([k]) => c[k]).map(([k, l]) => `${l}: <b>${esc(c[k])}</b>`);
  const m = (c.members || []).filter(Boolean);
  if (m.length) rows.push(`Члены бригады: <b>${esc(m.join(', '))}</b>`);
  return rows.length ? rows.join('<br>') : 'Исполнители не назначены';
}

// ---------- Хранилище на телефоне ----------
let db;
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('electro', 2);
    // tasks — заявки, docs — наряды и информация для ознакомления
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('tasks')) d.createObjectStore('tasks', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('docs')) d.createObjectStore('docs', { keyPath: 'id' });
    };
    r.onsuccess = () => { db = r.result; res(); };
    r.onerror = () => rej(r.error);
  });
}
const req = (mode, fn, store = 'tasks') => new Promise((res, rej) => {
  const tx = db.transaction(store, mode), r = fn(tx.objectStore(store));
  let result;
  r.onsuccess = () => { result = r.result; };
  tx.oncomplete = () => res(result);
  tx.onerror = () => rej(tx.error || r.error);
  tx.onabort = () => rej(tx.error || new Error('Данные не сохранены'));
});
const docsAll = () => req('readonly', s => s.getAll(), 'docs');
const docGet = id => req('readonly', s => s.get(id), 'docs');
const docPut = d => req('readwrite', s => s.put(d), 'docs');
const docDel = id => req('readwrite', s => s.delete(id), 'docs');
// Переводит заявки старого вида (одно испытание, один исполнитель) в новый
function normalize(t) {
  if (!t) return t;
  if (!t.items) {
    t.items = [{ type: t.workType, values: t.protocol?.values || {}, photos: t.protocol?.photos || [] }];
    delete t.workType; delete t.protocol;
  }
  t.items = t.items.filter(i => WORK_TYPES[i.type]);
  if (!t.crew) {
    t.crew = { respExec: '', respHead: '', foreman: '', members: t.executors || (t.executor ? [t.executor] : []) };
    delete t.executor; delete t.executors;
  }
  if(!t.location){const v=t.items.find(item=>Number.isFinite(Number(item.values?.latitude))&&Number.isFinite(Number(item.values?.longitude))&&item.values?.latitude!==''&&item.values?.longitude!==''&&item.values?.latitude!=null&&item.values?.longitude!=null)?.values;if(v)t.location={latitude:+v.latitude,longitude:+v.longitude,accuracy:null,at:null};}
  if(!t.siteId)t.siteId=t.items.find(item=>item.values?.kust_id)?.values.kust_id||'';
  t.items.forEach(item=>{item.values ||= {};if(t.location&&!item.values.latitude&&!item.values.longitude){item.values.latitude=String(t.location.latitude);item.values.longitude=String(t.location.longitude);}if(t.siteId&&!item.values.kust_id)item.values.kust_id=t.siteId;});
  t.items.forEach((item, index) => { item.id ||= t.id + '-item-' + index; for (const key of Object.keys(item.values?._units || {})) if (item.values._units[key] === 'ГОм') item.values._units[key] = 'МОм'; });
  t.briefing = t.briefing || { checked: [] };
  return t;
}
const dbAll = async () => (await req('readonly', s => s.getAll())).map(normalize);
const dbGet = async id => normalize(await req('readonly', s => s.get(id)));
const dbPut = async t => { await req('readwrite', s => s.put(t)); if (t.status === 'sent') await rememberEquipment(t); };
const dbDel = id => req('readwrite', s => s.delete(id));
const dbClear = () => req('readwrite', s => s.clear());

// Пополняемые списки, которые запоминаются на телефоне: люди, приборы, объекты ЗУ, щиты
// Подсказки под полем ввода: сначала то, что начинается с набранных букв, потом остальное, где они встречаются
function attachSuggest(inp, getItems, onPick, onDel) {
  const box = document.createElement('div');
  box.className = 'sugg'; box.hidden = true;
  inp.after(box);
  const show = () => {
    const q = inp.value.trim().toLowerCase(), items = getItems();
    const starts = items.filter(x => x.toLowerCase().startsWith(q)), has = items.filter(x => !x.toLowerCase().startsWith(q) && x.toLowerCase().includes(q));
    const list = [...starts, ...has].filter(x => x.toLowerCase() !== q).slice(0, 8);
    box.innerHTML = list.map(x => `<div class="sg-i"><button type="button" class="sg-pick" data-v="${esc(x)}">${esc(x)}</button>${onDel ? `<button type="button" class="sg-del" data-d="${esc(x)}" aria-label="Убрать из списка">×</button>` : ''}</div>`).join('');
    box.hidden = !list.length;
  };
  inp.addEventListener('input', show);
  inp.addEventListener('focus', show);
  inp.addEventListener('blur', () => setTimeout(() => { box.hidden = true; }, 200));
  box.addEventListener('mousedown', e => e.preventDefault());
  box.addEventListener('click', e => {
    const p = e.target.closest('.sg-pick'), d = e.target.closest('.sg-del');
    if (p) { inp.value = p.dataset.v; box.hidden = true; onPick?.(p.dataset.v); }
    if (d && confirm(`Убрать «${d.dataset.d}» из подсказок?`)) { onDel(d.dataset.d); show(); }
  });
}
// Справочник объектов: название → адрес и оборудование (пополняется при сохранении заявки)
const objBook = () => jget('objBook', {});
function getList(key) { try { return JSON.parse(lsGet(key) || '[]'); } catch (e) { return []; } }
function addToList(key, names) {
  const s = new Set(getList(key));
  names.filter(Boolean).forEach(n => s.add(n));
  lsSet(key, JSON.stringify([...s].sort((a, b) => a.localeCompare(b, 'ru'))));
}
const getStaff = () => {
  const names = getList('staff');
  const available = new Set(names);
  const ordered = getList('staffOrder').filter(name => available.has(name));
  return [...new Set([...ordered, ...names])];
};
const removeFromList = (key, name) => lsSet(key, JSON.stringify(getList(key).filter(x => x !== name)));
// Должности людей (для подписей в протоколе)
const POSITIONS = ['Электромонтёр', 'Мастер ПСГИ', 'Начальник ПСГИ', 'Инженер'];
function staffPos(name) { try { return JSON.parse(lsGet('staffPos') || '{}')[name] || ''; } catch (e) { return ''; } }
function setStaffPos(name, pos) { let m = {}; try { m = JSON.parse(lsGet('staffPos') || '{}'); } catch (e) {} m[name] = pos; lsSet('staffPos', JSON.stringify(m)); }
const addStaff = names => addToList('staff', names);
function staffForCrewField(field, selected) {
  const staff = getStaff();
  const hasCrewRoles = staff.some(name => /^(начальник|мастер|электромонт[её]р)(?:\s|$)/i.test(staffPos(name).trim()));
  const options = field === 'respHead' && hasCrewRoles
    ? staff.filter(name => /^(начальник|мастер)(?:\s|$)/i.test(staffPos(name).trim()))
    : staff;
  if (selected && !options.includes(selected)) options.push(selected);
  return options;
}
// Запомненные значения (например, норма переходного сопротивления для типа выключателя и тока)
function memoGet(id, key) { try { return JSON.parse(lsGet('memo:' + id) || '{}')[key]; } catch (e) { return undefined; } }
function memoSet(id, key, val) {
  let m = {}; try { m = JSON.parse(lsGet('memo:' + id) || '{}'); } catch (e) {}
  m[key] = val; lsSet('memo:' + id, JSON.stringify(m));
}

// Примеры заявок для показа
async function seed() {
  if ((await dbAll()).length) { lsSet('psgiSeeded', '1'); return; }
  if (lsGet('psgiSeeded') || getStaff().length) return;
  const today = new Date().toISOString().slice(0, 10);
  const crew = { respHead: 'Сидоров В. Н.', foreman: 'Иванов С. П.', members: ['Петров А. В.'] };
  const base = { status: 'new', briefing: { checked: [] }, date: today, crew };
  const item = type => ({ type, values: {}, photos: [] });
  await dbPut({ ...base, id: 't1', number: 'З-101', created: Date.now() - 2000,
    object: 'ТП-12', address: 'п. Лесной, ул. Садовая, 3', equipment: '', comment: 'Испытания после ремонта.',
    items: [item('transformer'), item('p1_8_24'), item('grounding')] });
  await dbPut({ ...base, id: 't2', number: 'З-102', created: Date.now() - 1000,
    object: 'КТП-5', address: 'д. Берёзовка', equipment: '', comment: '', items: [item('grounding')] });
  addStaff(['Сидоров В. Н.', 'Иванов С. П.', 'Петров А. В.']);
  addToList('grObjects', ['КТПН', 'Скважина № 1', 'Скважина № 2', 'Станция управления', 'Шкаф КИПиА']);
  addToList('panels', ['ЩР-1', 'Шкаф управления', 'Шкаф освещения']);
  lsSet('psgiSeeded', '1');
}

// ---------- Связь ----------
let demoOffline = lsGet('demoOffline') === '1';
const isOnline = () => navigator.onLine && !demoOffline;
const netBtn = $('#netBtn');
function renderNet() {
  const on = isOnline();
  netBtn.textContent = on ? '● В сети' : '● Нет связи';
  netBtn.className = 'net ' + (on ? 'on' : 'off');
}
netBtn.onclick = () => {
  demoOffline = !demoOffline;
  lsSet('demoOffline', demoOffline ? '1' : '0');
  renderNet();
  toast(demoOffline ? 'Показываем работу без интернета' : 'Связь появилась');
  if (isOnline()) syncPending();
};
window.addEventListener('online', () => { renderNet(); syncPending(); });
window.addEventListener('offline', renderNet);

let syncing = false, currentFormId = null;
// Отправляет всё, что ждёт интернета
async function syncPending() {
  if (!isOnline() || syncing) return;
  syncing = true;
  try {
    const list = (await dbAll()).filter(t => t.status === 'pending');
    for (const t of list) { t.status = 'sent'; t.sentAt = Date.now(); await dbPut(t); try { kustMark(t); } catch (e) {} }
    if (list.length) {
      toast(list.length === 1 ? 'Готово к проверке на этом устройстве' : `Готово к проверке: ${list.length}`);
      // В прототипе начальник и монтёр на одном телефоне; в рабочей версии уведомление придёт начальнику через сервер
      for (const t of list) notify(`Получен протокол: заявка ${t.number}`, `${t.object}. ${t.outcome === 'notdone' ? 'Работа не выполнялась' : 'Протоколов: ' + t.items.length}`, `/b/task/${t.id}`);
      if (!location.hash.includes('/form') || list.some(t => t.id === currentFormId)) router();
    }
  } finally { syncing = false; }
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.tm); toast.tm = setTimeout(() => t.classList.remove('show'), 2800);
}
function header(title, back) {
  const brand=$('#topBrand'),heading=$('#title');
  if(brand)brand.hidden=true;
  heading.hidden=false;heading.textContent=title;
  const b = $('#backBtn');
  // Разделы нижнего меню (Главная, Заявки, Чат, Разделы) — верхний уровень, стрелка «Назад» на них не нужна.
  const topLevel = /^#?\/?(\w+)?(\/(chat|more))?$/.test(location.hash || '#/');
  b.hidden = !back || topLevel;
  b.onclick = () => navigateBack(back);
}
// «Назад» работает как в обычных приложениях (ТЗ, раздел 5): стрелка в шапке и системная кнопка
// Android идут по одной истории браузера, каждое нажатие — на шаг назад, вплоть до главной.
// Номер шага хранится в history.state, адреса шагов — в sessionStorage.
// Формы редактирования при возврате пропускаются, чтобы не вернуться в уже закрытую форму.
// Если раньше шагов нет (прямая ссылка, уведомление), используется прежний адрес возврата экрана.
const NAV_KEY = 'psgiNavHistory', NAV_INDEX_KEY = 'psgiNavIndex';
const isFormRoute = hash => /\/(new|edit|docnew|docedit|form|phoneimport|kustimport)(\/|$)/.test(hash);
let navReplacing = false;
function navList() { try { return JSON.parse(sessionStorage.getItem(NAV_KEY) || '[]'); } catch { return []; } }
function navIndex() { const i = history.state?.psgiNav; return Number.isInteger(i) ? i : null; }
function replaceHash(path) { navReplacing = true; location.replace('#' + String(path).replace(/^#/, '')); }
// 25.34: переходы внутри приложения не копят историю — системная «Назад» закрывает приложение,
// как в обычных приложениях. Между разделами — нижнее меню, внутри экрана — стрелка вверху (к родительскому экрану).
const goHash = path => replaceHash(path);
document.addEventListener('click', e => {
  const a = e.target.closest?.('a[href^="#"]');
  if (!a || e.defaultPrevented || a.target || e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
  e.preventDefault(); goHash(a.getAttribute('href'));
});
function recordNavigation() {
  const current = location.hash || '#/';
  const list = navList();
  const last = Number.parseInt(sessionStorage.getItem(NAV_INDEX_KEY), 10);
  let i = navIndex();
  if (i === null) {
    // Новый шаг: переход по ссылке — следующий номер; замена адреса — тот же номер.
    i = Number.isInteger(last) ? (navReplacing ? last : last + 1) : 0;
    list.length = Math.min(list.length, i);
    try { history.replaceState({ ...(history.state || {}), psgiNav: i }, '', location.href); } catch {}
  }
  navReplacing = false;
  list[i] = current;
  try { sessionStorage.setItem(NAV_KEY, JSON.stringify(list)); sessionStorage.setItem(NAV_INDEX_KEY, String(i)); } catch {}
  // Системной кнопкой «Назад» попали в форму — шагаем дальше назад.
  if (Number.isInteger(last) && i < last && i > 0 && isFormRoute(current)) history.back();
}
function navigateBack(fallback) {
  const list = navList(), i = navIndex();
  if (i !== null) {
    for (let j = i - 1; j >= 0; j--) if (list[j] && !isFormRoute(list[j])) { history.go(j - i); return; }
  }
  replaceHash(fallback);
}
// Название испытания (номер пункта ПУЭ — отдельно, мелко)
const typeName = type => WORK_TYPES[type]?.short || '—';
const typeCode = type => WORK_TYPES[type]?.code ? `ПУЭ п. ${WORK_TYPES[type].code}` : 'По утверждённой программе';

async function deleteTask(t, back) {
  if (!confirm(`Удалить заявку ${t.number} «${t.object}»?\nПротоколы этой заявки тоже удалятся. Отменить нельзя.`)) return;
  await dbDel(t.id);
  toast('Заявка удалена');
  goHash(back);
}

// ---------- Поля формы ----------
function optText(f, val) {
  const o = (f.options || []).find(o => (typeof o === 'string' ? o : o.v) === val);
  return o ? (typeof o === 'string' ? o : o.t) : val;
}
// Раскрывает повторяющиеся блоки (например, строки по числу положений переключателя)
function expand(fields, v) {
  return fields.flatMap(f => f.type === 'repeat'
    ? Array.from({ length: Math.max(1, parseInt(v[f.count]) || 1) }, (_, i) => f.make(i + 1)).flat()
    : f.type === 'dyn' ? f.make(v) : [f]);
}
// Поля строки с полным названием: «ВН — положение 1: AB», единица — из конца названия строки
function rowChildren(f) {
  const i = f.label.lastIndexOf(', ');
  const name = i > 0 ? f.label.slice(0, i) : f.label, unit = i > 0 ? f.label.slice(i + 2) : '';
  return f.fields.map(c => ({ ...c, label: `${name}: ${c.label}`, unit: c.unit || unit }));
}
// Раздел виден, если подходит к выбранному оборудованию
const secVisible = (sec, v) => !sec.show || sec.show(v);
// Все поля протокола одним списком
function flatFields(wt, v) {
  return wt.form.filter(sec => secVisible(sec, v)).flatMap(sec => expand(sec.fields, v).flatMap(f => f.type === 'row' ? rowChildren(f) : [f]));
}
// Есть ли в протоколе хоть одно измерение: число, строка таблицы или результат проверки.
function hasMeasurements(wt, v) {
  const fields = flatFields(wt, v);
  const measurable = f => f.type === 'number' || f.type === 'table' || f.type === 'checklist' || (f.type === 'select' && f.options?.includes?.(NOT_DONE));
  if (!fields.some(measurable)) return true;
  return fields.some(f => {
    const x = v[f.id];
    if (f.type === 'number') return String(x ?? '').trim() !== '';
    if (f.type === 'table' || f.type === 'checklist') return Array.isArray(x) && x.some(r => Object.entries(r || {}).some(([c, y]) => c !== 'name' && String(y ?? '').trim()));
    if (f.type === 'select' && f.options?.includes?.(NOT_DONE)) return String(x ?? '').trim() !== '' && x !== NOT_DONE;
    return false;
  });
}
const missingOf = (wt, v) => flatFields(wt, v).filter(f => f.required && !String(v[f.id] ?? '').trim());
// Тексты норм ПУЭ и РД к пункту испытаний (раскрываются по нажатию)
// Строки «¦ a ¦ b» — строки таблицы, «⟦p⟧…» — текст с выравниванием пробелами (как в документе)
function paras(s) {
  const out = []; let tbl = [], pre = [];
  const flush = () => {
    if (tbl.length) { out.push(`<div class="ntbl"><table>${tbl.map((r, i) => `<tr>${r.map(c => i ? `<td>${esc(c)}</td>` : `<th>${esc(c)}</th>`).join('')}</tr>`).join('')}</table></div>`); tbl = []; }
    if (pre.length) {
      // Строки с числами, выровненные пробелами, — в таблицу; короткие подстрочные индексы («обм», «60») пропускаем
      const rows = pre.filter(l => l.trim().length > 5).map(l => l.trim().replace(/\s+,/g, ',').split(/\s{2,}/));
      out.push(rows.length && rows.every(r => r.length >= 3)
        ? `<div class="ntbl"><table>${rows.map(r => `<tr>${r.map((c, i) => i ? `<td>${esc(c)}</td>` : `<th>${esc(c)}</th>`).join('')}</tr>`).join('')}</table></div>`
        : pre.map(l => `<p>${esc(l.trim().replace(/\s+/g, ' '))}</p>`).join(''));
      pre = [];
    }
  };
  for (const line of String(s).split('\n')) {
    if (line.startsWith('¦')) { if (pre.length) flush(); tbl.push(line.slice(1).split('¦').map(c => c.trim())); }
    else if (line.startsWith('⟦p⟧')) { if (tbl.length) flush(); pre.push(line.slice(3).replace(/\uE000/g, ' ')); }
    else { flush(); out.push(`<p>${esc(line)}</p>`); }
  }
  flush();
  return out.join('');
}
function normsHTML(wt, sec, v) {
  const N = wt && sec.ref && typeof NORMS !== 'undefined' ? NORMS[wt.code] : null;
  if (!N) return '';
  const pue = N.pue[sec.ref - 1], ri = N.map[sec.ref - 1], rd = ri >= 0 ? N.rd[ri] : null;
  if (!pue && !rd) return '';
  // Выбран вид испытаний — показываем нормы только для него
  const showP = !isRD(v), showR = isRD(v);
  const blocks = [
    pue && showP ? `<h4>ПУЭ п. ${wt.code}, пункт ${sec.ref} — приёмо-сдаточные</h4>${paras(pue)}` : '',
    rd && showR ? `<h4>РД 34.45-51.300-97, п. ${rd.n} — в эксплуатации</h4>${paras(wt.code==='1.8.16'&&sec.ref===3?rd.t+'\n'+(N.rd[7]?.t||''):rd.t)}` : ''
  ].filter(Boolean);
  if (!blocks.length) return v.mode === 'M' ? '<p class="hint">В РД этого пункта нет.</p>' : '';
  const rdText=rd&&wt.code==='1.8.16'&&sec.ref===3?rd.t+'\n'+(N.rd[7]?.t||''):rd?.t||'';
  const name = showR ? 'Нормы РД' : 'Нормы ПУЭ';
  return `<details class="norms"><summary>📖 ${name}</summary>${blocks.join('')}${showR?normReferencesHTML(wt, rdText, sec):''}</details>`;
}
function sectionInner(sec, v, ro, wt, noTitle) {
  return `${noTitle ? '' : `<h3>${esc(sec.title)}</h3>`}${sec.note && !ro ? `<p class="note">${esc(sec.note)}</p>` : ''}
    ${ro ? '' : normsHTML(wt, sec, v)}
    ${expand(sec.fields, v).map(f => fieldHTML(f, v, ro)).join('')}`;
}
const showVal = (f, val) => f.type === 'date' && val ? fmtDate(val) : optText(f, val);
const rowsOf = (v, id) => Array.isArray(v[id]) ? v[id] : [];

// Пополняемый список с галочками (приборы, объекты ЗУ) и, если нужно, колонками для значений
function checklistHTML(f, v, ro) {
  const sel = rowsOf(v, f.id), cols = f.cols || [];
  if (ro) {
    return `<div class="field"><span class="lbl">${esc(f.label)}</span>${sel.length ? sel.map((x, i) => `<div class="ro-val">${esc(x.name)}${
      cols.map(c => x[c.id] ? ` — ${esc(c.label)} ${esc(x[c.id])}` : '').join('')}</div>`).join('') : '<div class="ro-val">—</div>'}</div>`;
  }
  const names = [...new Set([...getList(f.store), ...sel.map(x => x.name)])];
  return `<div class="field cl" data-field="${f.id}"><span class="lbl">${esc(f.label)}</span>
    ${names.length ? '' : '<p class="hint">Список пока пуст. Добавьте первый пункт.</p>'}
    ${names.map(name => {
      const i = sel.findIndex(x => x.name === name);
      return `<div class="cl-row ${i >= 0 ? 'on' : ''}"><label class="cl-check"><input type="checkbox" data-cl="${f.id}" data-name="${esc(name)}" ${i >= 0 ? 'checked' : ''}><span>${esc(name)}</span></label>
        ${i >= 0 ? cols.map(c => `<div class="cl-col"><div class="inp-wrap has-unit"><input data-clv="${f.id}" data-i="${i}" data-col="${c.id}" inputmode="decimal" autocomplete="off"
          value="${esc(sel[i][c.id] ?? '')}"><span class="unit">${esc(c.label)}</span></div><span class="msg" data-msg="${f.id}|${i}|${c.id}"></span></div>`).join('') : ''}</div>`;
    }).join('')}
    <button type="button" class="btn ghost small" data-cladd="${f.id}">${esc(f.add || '+ Добавить')}</button></div>`;
}
// Таблица со строками, которые добавляют сами (щиты и автоматы для петли фаза-нуль)
function tableHTML(f, v, ro) {
  const rows = rowsOf(v, f.id);
  if (ro) {
    return `<div class="field"><span class="lbl">${esc(f.label)}</span>${rows.length ? rows.map(row => `<div class="ro-val">${
      f.cols.filter(c => c.type !== 'calc' && row[c.id]).map(c => `${esc(c.label)}: ${esc(row[c.id])}`).join(' · ')}</div>`).join('') : '<div class="ro-val">—</div>'}</div>`;
  }
  const cell = (c, row, i) => {
    const val = row[c.id] ?? '', data = `data-tv="${f.id}" data-i="${i}" data-col="${c.id}"`;
    let inp;
    if (c.type === 'calc') return `<div class="tcell calc-cell" data-calc="${f.id}|${i}|${c.id}"><span class="tl">${esc(c.label)}</span><span class="calc-val">—</span></div>`;
    if (c.type === 'pick') {
      const list = [...new Set([...getList(c.store), ...(val ? [val] : [])])];
      inp = `<select ${data}><option value="">—</option>${list.map(n => `<option ${n === val ? 'selected' : ''}>${esc(n)}</option>`).join('')}<option value="__new">+ Новый…</option></select>`;
    } else if (c.type === 'select') {
      inp = `<select ${data}><option value="">—</option>${c.options.map(o => `<option ${o === val ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    } else inp = `<input ${data} ${c.type === 'number' ? 'inputmode="decimal"' : ''} value="${esc(val)}" autocomplete="off">`;
    return `<div class="tcell"><span class="tl">${esc(c.label)}</span>${inp}</div>`;
  };
  return `<div class="field tbl" data-field="${f.id}"><span class="lbl">${esc(f.label)}</span>
    ${rows.map((row, i) => `<div class="trow"><div class="tgrid">${f.cols.map(c => cell(c, row, i)).join('')}</div>
      <span class="msg" data-msg="${f.id}|${i}|ik"></span>
      <button type="button" class="btn ghost small danger" data-trdel="${f.id}" data-i="${i}">Убрать строку</button></div>`).join('')}
    <button type="button" class="btn ghost small" data-tradd="${f.id}">${esc(f.add || '+ Добавить строку')}</button></div>`;
}

function fieldHTML(f, v, ro) {
  if (f.type === 'location') return `<div class="location-field"><p class="meta">${positionHTML(v.latitude,v.longitude,v.locationAccuracy) || 'Координаты ещё не сохранены'}</p>${ro || !location.hash.startsWith('#/e') ? '' : '<button type="button" class="btn ghost" data-geolocate>Где я нахожусь</button>'}</div>`;
  if (f.type === 'row') {
    const resistance = /МОм/.test(f.label);
    return `<div class="row-wrap"><span class="lbl">${esc(resistance ? f.label.replace(/,\s*МОм$/, '') : f.label)}</span>
      <div class="row" style="--n:${f.fields.length}">${f.fields.map(c => fieldHTML(resistance ? { ...c, unit: 'МОм' } : c, v, ro)).join('')}</div></div>`;
  }
  if (f.type === 'checklist') return checklistHTML(f, v, ro);
  if (f.type === 'table') return tableHTML(f, v, ro);
  if (f.type === 'reasons') return '<div class="reasons" data-reasons></div>';
  if (f.type === 'weather') {
    return '<p class="hint" data-weather-status role="status">Условия берутся из заявки или по координатам испытаний. Их можно уточнить вручную.</p>';
  }
  if (f.type === 'calc') {
    return `<div class="calc" data-calc="${f.id}"><span class="calc-label">${esc(f.label)}</span>
      <span class="calc-val">—</span><span class="msg" data-msg="${f.id}"></span></div>`;
  }
  const resistance = f.unit === 'МОм' || /(?:,|\s)МОм$/.test(f.label);
  const unit = resistance ? (v._units?.[f.id] === 'кОм' ? 'кОм' : 'МОм') : f.unit;
  const val = resistance ? resistanceDisplay(v[f.id], unit) : v[f.id] ?? '';
  let input;
  if (ro) {
    input = `<div class="ro-val">${val !== '' ? esc(showVal(f, val)) + (unit ? ' ' + esc(unit) : '') : '—'}</div>`;
  } else if (f.type === 'select') {
    input = `<select data-f="${f.id}"><option value="">— выберите —</option>${f.options.map(o => {
      const ov = typeof o === 'string' ? o : o.v, ot = typeof o === 'string' ? o : o.t;
      return `<option value="${esc(ov)}" ${String(val) === ov ? 'selected' : ''}>${esc(ot)}</option>`;
    }).join('')}</select>`;
  } else if (f.type === 'textarea') {
    input = `<textarea data-f="${f.id}" rows="3">${esc(val)}</textarea>`;
  } else if (f.type === 'date') {
    input = `<input type="date" data-f="${f.id}" value="${esc(val)}">`;
  } else if (f.id === 'tap_position' && v.tap) {
    input = `<input data-f="${f.id}" list="transformer-tap-positions" value="${esc(val)}"><datalist id="transformer-tap-positions"><option value="${esc(v.tap)}"></datalist>`;
  } else {
    // signed — обычная клавиатура: на цифровой клавиатуре iPhone нет минуса, а здесь «+» и «−» есть
    input = `<div class="inp-wrap ${f.unit ? 'has-unit' : ''}">${''}<input data-f="${f.id}" ${f.type === 'number' && !f.signed ? 'inputmode="decimal"' : ''} ${f.signed ? 'placeholder="например, -5 или +12"' : ''}
      value="${esc(val)}" autocomplete="off">${resistance ? `<select class="unit-select" data-runit="${f.id}" aria-label="Единица сопротивления">${['кОм', 'МОм'].map(u => `<option ${u === unit ? 'selected' : ''}>${u}</option>`).join('')}</select>` : unit ? `<span class="unit">${esc(unit)}</span>` : ''}</div>`;
  }
  const tag = 'label';
  return `<${tag} class="field" data-field="${f.id}"><span class="lbl">${esc(f.label)}${f.required && !ro ? ' <b class="req">*</b>' : ''}</span>
    ${input}${f.hint && !ro ? `<span class="hint">${esc(f.hint)}</span>` : ''}<span class="msg" data-msg="${f.id}"></span></${tag}>`;
}

// Где лежит поле: название раздела, пункт ПУЭ и подпись — для причин в заключении
function fieldIndex(wt, v) {
  const idx = {};
  for (const sec of wt.form) for (const f of expand(sec.fields, v)) {
    const list = f.type === 'row' ? rowChildren(f) : [f];
    for (const x of list) if (x.id) idx[x.id] = { sec, label: x.label || '' };
  }
  return idx;
}
// Причины, по которым установка не годна: что не в норме, пункт ПУЭ/РД, возможные причины, что требуется
function reasonsOf(wt, v, r = wt.check(v)) {
  const idx = fieldIndex(wt, v);
  return Object.entries(r).filter(([, x]) => x.ok === false).map(([id, x]) => {
    const where = idx[id.split('|')[0]] || {}, sec = where.sec;
    const ref = sec?.ref ? `${isRD(v) ? 'РД 34.45-51.300-97 / ' : ''}ПУЭ п. ${wt.code}, пункт ${sec.ref}` : `ПУЭ п. ${wt.code}`;
    const label = id.includes('|') ? '' : where.label;
    return { what: `${sec ? sec.title.replace(/^\d+\.\s*/, '') + ': ' : ''}${label ? label + ' — ' : ''}${x.value ? x.value + ', ' : ''}${x.msg}`, ref, why: x.why, need: x.need };
  });
}
function reasonsHTML(list) {
  if (!list.length) return '';
  return `<div class="reasons-box"><b>Установка не годна. Причины:</b><ol>${list.map(x => `<li>${esc(x.what)} <span class="ref">(${esc(x.ref)})</span>${
    x.why ? `<br><span class="why">Возможная причина: ${esc(x.why)}.</span>` : ''}${x.need ? `<br><span class="need">Требуется: ${esc(x.need)}.</span>` : ''}</li>`).join('')}</ol></div>`;
}

// Подсвечивает значения: зелёным — в норме, красным — вне нормы
// Оглавление протокола: пункты с отметкой — норма, не норма, заполнено или пусто
function secState(sec, v, r) {
  const ids = expand(sec.fields, v).flatMap(f => f.type === 'row' ? f.fields.map(c => c.id) : [f.id]).filter(Boolean);
  const res = Object.entries(r).filter(([k]) => ids.includes(k) || ids.includes(k.split('|')[0])).map(([, x]) => x.ok);
  if (res.includes(false)) return ['bad', '✗'];
  if (res.includes(true)) return ['ok', '✓'];
  const filled = ids.some(id => Array.isArray(v[id]) ? v[id].length : String(v[id] ?? '').trim());
  return filled ? ['fill', '•'] : ['empty', ''];
}
function applyChecks(box, wt, v) {
  const r = wt.check(v);
  box.querySelectorAll('[data-secmark]').forEach(m => { const [c, x] = secState(wt.form[+m.dataset.secmark], v, r); m.className = 'sec-m ' + c; m.textContent = x; });
  const rb = box.querySelector('[data-reasons]');
  if (rb) rb.innerHTML = reasonsHTML(reasonsOf(wt, v, r));
  box.querySelectorAll('[data-msg]').forEach(m => { m.textContent = ''; m.className = 'msg'; });
  box.querySelectorAll('.field').forEach(f => f.classList.remove('bad', 'good'));
  box.querySelectorAll('[data-calc] .calc-val').forEach(c => { c.textContent = '—'; });
  for (const [id, res] of Object.entries(r)) {
    const m = box.querySelector(`[data-msg="${id}"]`);
    // ok: true — норма, false — не норма, null — просто справка
    const cls = res.ok === true ? 'ok' : res.ok === false ? 'bad' : 'info';
    if (m && res.msg) { m.textContent = ({ ok: '✓ ', bad: '✗ ', info: 'ℹ ' })[cls] + res.msg; m.classList.add(cls); }
    const f = box.querySelector(`[data-field="${id}"]`);
    if (f && cls !== 'info') f.classList.add(cls === 'ok' ? 'good' : 'bad');
    const c = box.querySelector(`[data-calc="${id}"] .calc-val`);
    if (c && res.value != null) c.textContent = res.value;
  }
}

// Сжимает фото, чтобы не забить память телефона
function compressPhoto(file) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, 1280 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      res(c.toDataURL('image/jpeg', 0.7));
    };
    img.onerror = rej; img.src = url;
  });
}
function photosHTML(photos, ro) {
  if (!photos.length) return ro ? '<p class="meta">Фото нет.</p>' : '';
  return `<div class="photos">${photos.map((p, i) => `<div class="ph"><img src="${p}" alt="Фото ${i + 1}">${ro ? '' : `<button data-del="${i}" aria-label="Удалить">×</button>`}</div>`).join('')}</div>`;
}

// ---------- Экраны ----------
// Рисованные иконки (линии, цвет берут от текста)
const ICONS = {
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  helmet: '<path d="M2.5 17.5h19v2.5h-19z"/><path d="M4.5 17.5V16a7.5 7.5 0 0 1 15 0v1.5"/><path d="M10 9.5V5.5h4v4"/><path d="M7.6 11.5 7 17.5M16.4 11.5l.6 6"/>',
  clipboard: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3"/>',
  permit: '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="m9 14 2 2 4-4"/>',
  meter: '<rect x="6" y="2.5" width="12" height="19" rx="2"/><rect x="8.5" y="5" width="7" height="4" rx="1"/><circle cx="12" cy="14" r="2.5"/><path d="M9 19h.01M15 19h.01"/>',
  game: '<path d="M7 8h10a4 4 0 0 1 4 4v1a3 3 0 0 1-5.4 1.8L15 14H9l-.6.8A3 3 0 0 1 3 13v-1a4 4 0 0 1 4-4z"/><path d="M7.5 11v3M6 12.5h3M15.5 11.5h.01M17.5 13h.01"/>',
  info: '<path d="M18 9a6 6 0 0 0-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M10.3 20a2 2 0 0 0 3.4 0"/>',
  book: '<path d="M4 4.5A1.5 1.5 0 0 1 5.5 3H20v15H5.5A1.5 1.5 0 0 0 4 19.5z"/><path d="M4 19.5A1.5 1.5 0 0 0 5.5 21H20v-3"/><path d="m11 7-2 4h4l-2 4"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9 7 7M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  cloud: '<path d="M7 18a4.5 4.5 0 1 1 .9-8.9A6 6 0 0 1 19 11a3.5 3.5 0 0 1 0 7z"/>',
  snow: '<path d="M7 15a4.5 4.5 0 1 1 .9-8.9A6 6 0 0 1 19 8a3.5 3.5 0 0 1 0 7"/><path d="M8 19h.01M12 18h.01M16 19h.01M10 22h.01M14 22h.01"/>',
  rain: '<path d="M7 15a4.5 4.5 0 1 1 .9-8.9A6 6 0 0 1 19 8a3.5 3.5 0 0 1 0 7"/><path d="m8 18-1 3M12 18l-1 3M16 18l-1 3"/>',
  send: '<path d="M21 3 3 10.5l7 2.5 2.5 7z"/><path d="m21 3-11 10"/>',
  people: '<circle cx="9" cy="8" r="3.2"/><path d="M3 20a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 14.2A5 5 0 0 1 21.5 19"/>',
  rig: '<path d="M12 2 7 21M12 2l5 19M8.6 15h6.8M9.8 10h4.4M4 21h16"/><path d="M12 2v3"/>',
  phone: '<path d="M5 3h3.5l1.5 5-2.2 1.4a11 11 0 0 0 6.8 6.8L16 14l5 1.5V19a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2z"/>',
  edit: '<path d="M15 5l4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z"/>',
  chat: '<path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H8l-4 2v-4.2a7.5 7.5 0 0 1 5-12.8h3.5a7.5 7.5 0 0 1 7.5 7.5Z"/><path d="M8 11h8M8 14h5"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  pin: '<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>'
};
const icon = (n, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n] || ''}</svg>`;
const DAYS = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
// Saved coordinates are used before GPS. Requests include JSON reading in the deadline.
const WEATHER_TIMEOUT = 7000;
const weatherRequests = new Map();
async function weatherJSON(url, timeout=WEATHER_TIMEOUT) {
  const controller=new AbortController();let timer;
  try {
    return await Promise.race([
      (async()=>{const response=await fetch(url,{signal:controller.signal});if(!response.ok)throw new Error('HTTP '+response.status);return response.json();})(),
      new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error('Сервис погоды не ответил за 7 секунд. Нажми «Обновить» или попробуй другую сеть.'));},timeout);})
    ]);
  } catch(error) {
    if (/7 секунд|HTTP/.test(error.message)) throw error;
    throw new Error('Нет связи с сервисом погоды. Проверь интернет, VPN или другую сеть и нажми «Обновить».');
  } finally {clearTimeout(timer);}
}
const validWeatherLocation=c=>c&&Number.isFinite(c.latitude)&&Number.isFinite(c.longitude)&&Math.abs(c.latitude)<=90&&Math.abs(c.longitude)<=180;
function positionHTML(latitude, longitude, accuracy) {
  if ([latitude,longitude].some(value=>value==null||String(value).trim()==='')) return '';
  const coords={latitude:Number(latitude),longitude:Number(longitude)};
  if (!validWeatherLocation(coords)) return '';
  const lat=coords.latitude.toFixed(5), lon=coords.longitude.toFixed(5);
  const precision=accuracy!=null&&Number.isFinite(Number(accuracy))?' · точность около '+Math.round(accuracy)+' м':'';
  return `<span>Координаты: ${lat}, ${lon}${precision}</span> <a href="${esc(yandexPositionUrl(coords))}" target="_blank" rel="noopener noreferrer">Посмотреть на карте</a>`;
}
const yandexPositionUrl=({latitude,longitude})=>`https://yandex.ru/maps/?pt=${longitude.toFixed(5)},${latitude.toFixed(5)}&z=15&l=map`;
async function weatherPosition() {
  const coords=await getPos();
  return {latitude:coords.latitude,longitude:coords.longitude,accuracy:coords.accuracy,place:coords.latitude.toFixed(3)+', '+coords.longitude.toFixed(3),city:''};
}
async function homeWeather(mode) {
  const old=jget('homeW',null),saved=jget('weatherLocation',null);
  const complete=old&&['t','pressure','humidity'].every(k=>Number.isFinite(old[k]));
  const samePlace=!saved||(validWeatherLocation(saved)&&(old?.locationKey?old.locationKey===saved.latitude.toFixed(3)+','+saved.longitude.toFixed(3):old?.place===(saved.place||'')));
  if(!mode&&complete&&samePlace&&Date.now()-old.at<30*60e3)return old;
  if(!isOnline()&&mode!=='locate'){if(mode)throw new Error('Нет интернета. Показаны последние сохранённые данные.');return old;}
  let c=validWeatherLocation(saved)?saved:null;
  if(mode==='city')c=await cityCoords(true,false);
  else if(mode==='locate')c=await weatherPosition();
  else if(!c&&lsGet('weatherCity'))c=await cityCoords(false,true);
  else if(!c){
    let granted=false;try{granted=(await navigator.permissions?.query({name:'geolocation'}))?.state==='granted';}catch{}
    if(granted)c=await weatherPosition();
  }
  if(!validWeatherLocation(c))throw new Error('Укажи город в блоке погоды.');
  const key=c.latitude.toFixed(3)+','+c.longitude.toFixed(3);
  lsSet('weatherLocation',JSON.stringify(c));
  if(!isOnline()) throw new Error('Местоположение сохранено. Для загрузки погоды нужен интернет.');
  const res=await weatherAtLocation(c);
  // A slower response for the previous place must not replace the newly selected city.
  const active=jget('weatherLocation',null);
  if(validWeatherLocation(active)&&active.latitude.toFixed(3)+','+active.longitude.toFixed(3)===key)lsSet('homeW',JSON.stringify(res));
  return res;
}
async function weatherAtLocation(c) {
  const key=c.latitude.toFixed(3)+','+c.longitude.toFixed(3);
  if(!weatherRequests.has(key)){
    const pending=(async()=>{
      const data=await weatherJSON('https://api.open-meteo.com/v1/forecast?latitude='+c.latitude.toFixed(3)+'&longitude='+c.longitude.toFixed(3)+'&current=temperature_2m,relative_humidity_2m,surface_pressure,weather_code');
      const w=data.current;
      if(!w||['temperature_2m','relative_humidity_2m','surface_pressure'].some(k=>w[k]==null||!Number.isFinite(w[k])))throw new Error('Сервис не вернул температуру, давление и влажность. Повтори загрузку.');
      return {t:Math.round(w.temperature_2m),humidity:Math.round(w.relative_humidity_2m),pressure:Math.round(w.surface_pressure*0.750062),code:w.weather_code,at:Date.now(),observedAt:w.time||'',source:'Open-Meteo'};
    })();
    weatherRequests.set(key,pending);pending.finally(()=>{if(weatherRequests.get(key)===pending)weatherRequests.delete(key);}).catch(()=>{});
  }
  return {...await weatherRequests.get(key),place:c.place||'',locationKey:key};
}
const wIcon = code => code >= 71 && code <= 86 ? 'snow' : code >= 51 ? 'rain' : code >= 2 ? 'cloud' : 'sun';
function weatherHTML(w,notice='') {
  const position=jget('weatherLocation',null);
  if (validWeatherLocation(position)&&w?.locationKey&&w.locationKey!==position.latitude.toFixed(3)+','+position.longitude.toFixed(3)) w=null;
  const valid=w&&Number.isFinite(w.t),stale=valid&&Date.now()-w.at>=30*60e3;
  const body=valid?`${icon(wIcon(w.code))}<span><b>${w.t>0?'+':''}${w.t}°</b><small>${esc(!w.place||/^-?\d+\.\d+, *-?\d+\.\d+$/.test(w.place)?'Рядом с вами':w.place)}</small><small>${Number.isFinite(w.pressure)?w.pressure+' мм рт. ст.':'Давление —'}</small><small>${Number.isFinite(w.humidity)?'Влажность '+w.humidity+'%':'Влажность —'}</small></span>`:`${icon('pin')}<span>Погода —<small>Давление —</small><small>Влажность —</small><small>Указать город</small></span>`;
  return `<button type="button" class="hw hw-set" data-hw="city" title="Выбрать город">${body}</button><small class="weather-time">${valid?`${stale?'Сохранено':'Загружено'} ${esc(new Date(w.at).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}))}`:'Выбери город один раз'}</small><div class="weather-actions"><button type="button" data-hw="refresh">Обновить погоду</button></div><p class="weather-status" role="status">${esc(notice)}</p>`;
}
function viewRoles() {
  header('ПСГИ', null);
  $('#topBrand').hidden=false;$('#title').hidden=true;
  const role = lsGet('workspaceDesk')==='b'?'b':'m';
  lsSet('role',role);
  const d = new Date(), h = d.getHours();
  const hello = h < 5 ? 'Доброй ночи' : h < 12 ? 'Доброе утро' : h < 18 ? 'Добрый день' : 'Добрый вечер';
  const link = (href, ic, title, caption = '', primary = false) =>
    `<a class="dashboard-link${primary ? ' primary' : ''}" href="#${href}">
      ${icon(ic)}<strong>${title}</strong>${caption ? `<small>${caption}</small>` : ''}</a>`;
  app.innerHTML = `
    <div class="desk-select"><span>Рабочий стол</span><div role="group" aria-label="Рабочий стол">
      <button type="button" data-workspace-desk="m" aria-pressed="${role==='m'}">Мастер</button>
      <button type="button" data-workspace-desk="b" aria-pressed="${role==='b'}">Начальник</button>
    </div></div>
    <section class="home-hello"><div><p class="hh-day">${DAYS[d.getDay()]}, ${d.getDate()} ${MONTHS_GEN[d.getMonth()]} ${d.getFullYear()}</p>
      <h2 id="homeGreeting">${hello}${greetName() ? ', ' + esc(greetName()) : ''}</h2></div>
      <div id="homeW">${weatherHTML(jget('homeW', null))}</div></section>
    <section id="dailyNotes" class="card daily-notes" aria-label="Ежедневник"></section>
    <nav class="dashboard-grid home-actions" aria-label="Задания">
      ${link('/'+role+'/new','clipboard','Выдать задание','Работы, бригада и инструктаж',true)}
      ${link('/'+role+'/instructions','book','Инструктирование','Инструкции и инструктажи')}
    </nav>
    <nav class="dashboard-grid home-directories" aria-label="Рабочие разделы">
      ${link('/'+role+'/docs/permit','permit','Наряд-допуск')}
      ${link('/h/phones','phone','Телефонный справочник')}
      ${link('/'+role+'/registers','clipboard','Журналы')}
      ${link('/'+role+'/documents','book','Документация')}
      ${link('/' + role + '/docs/info', 'info', 'Информация для ознакомления')}
      ${link('/h/local-schedules','meter','Графики')}
      ${link('/'+role,'permit','Журнал заявок')}
      ${link('/h/route','pin','Карта','Маршрут до объекта')}
    </nav>
    <div id="homeWorkspace"></div>
    ${bdayBannerHTML()}
    <p class="home-note">Заявки и протоколы этого устройства доступны в «Разделы → Данные и копии» для переноса.</p>`;
  populateHomeWorkspace(hello);
  bindDailyNotes($('#dailyNotes'));
  app.querySelectorAll('[data-workspace-desk]').forEach(button=>button.onclick=()=>{
    lsSet('workspaceDesk',button.dataset.workspaceDesk);
    router();
  });
  bindHomeWeather($('#homeW'));
}
// Погода на главном экране: показ, выбор города, обновление (общая для столов начальника и монтёра).
function bindHomeWeather(weatherBox) {
  if (!weatherBox) return;
  let weatherPaint=0;
  const paintWeather=async mode=>{
    const sequence=++weatherPaint;
    weatherBox.innerHTML=weatherHTML(jget('homeW',null),mode==='city'?'Выбор города…':'Обновляем погоду…');
    try{const w=await homeWeather(mode);if(weatherBox.isConnected&&sequence===weatherPaint)weatherBox.innerHTML=weatherHTML(w,!isOnline()?'Нет интернета. Последние сохранённые данные.':mode&&w?'Погода обновлена.':'');}
    catch(error){if(weatherBox.isConnected&&sequence===weatherPaint)weatherBox.innerHTML=weatherHTML(jget('homeW',null),error.message);}
  };
  weatherBox.onclick=e=>{const button=e.target.closest('[data-hw]');if(button)paintWeather(button.dataset.hw);};
  paintWeather();
}

function viewMapLocation(role) {
  header('Карты и геолокация',role==='h'?'/':`/${role}/more`);
  app.innerHTML=`<section class="card"><h2>Моё местоположение</h2>
    <button class="btn accent" type="button" id="mapLocate">Где я нахожусь</button>
    <p class="meta" id="mapLocationStatus" role="status">После разрешения откроется точка в Яндекс Картах.</p>
    <a class="btn ghost small" href="https://yandex.ru/maps/" target="_blank" rel="noopener noreferrer">Открыть Яндекс Карты</a></section>
    <a class="btn ghost" href="#/h/kusty">Карты месторождений</a>`;
  const button=$('#mapLocate'),status=$('#mapLocationStatus');
  button.onclick=async()=>{
    button.disabled=true;status.textContent='Определяю местоположение…';
    try{
      const position=await getPos();
      if(button.isConnected)window.location.assign(yandexPositionUrl(position));
    }catch(error){if(status.isConnected)status.textContent=error.message;}
    finally{button.disabled=false;}
  };
}

const byNew = (a, b) => (b.created || 0) - (a.created || 0);
// Список испытаний заявки с номерами протоколов
const testsHTML = t => `<ul class="tests">${t.items.map(i => `<li>${esc(typeName(i.type))}${
  i.skip ? ' — <b class="txt-warn">не проводилось</b>' : i.values.proto_no ? ` — протокол № <b>${esc(i.values.proto_no)}</b>` : ''}</li>`).join('')}</ul>`;
// Номер наряда вписывает монтёр в протоколе
const permitOf = t => t.permit || t.items.map(i => i.values.permit).find(Boolean) || '';
const permitHTML = t => permitOf(t) ? `Наряд-допуск / распоряжение № <b>${esc(permitOf(t))}</b><br>` : '';

// ---------- Фильтр заявок ----------
// По умолчанию — новые (не отправленные): открыл и сразу видишь, что делать
const FILTERS = [
  ['work', 'Новые', t => t.status !== 'sent'],
  ['done', 'Выполнены', t => t.status === 'sent' && t.outcome !== 'notdone'],
  ['notdone', 'Не выполн.', t => t.status === 'sent' && t.outcome === 'notdone'],
  ['all', 'Все', t => true]
];
let filterE = 'work', filterB = 'all';
function filterHTML(cur, tasks, archive) {
  const list = archive ? [...FILTERS, ['archive', 'Архив', t => t.archived]] : FILTERS;
  return `<div class="seg" style="--n:${list.length}">${list.map(([k, l, fn]) => {
    const n = tasks.filter(t => k === 'archive' ? t.archived : (!t.archived || (!archive && t.status === 'sent')) && fn(t)).length;
    return `<button class="seg-b ${k === cur ? 'on' : ''}" data-filter="${k}"><b>${n}</b><span>${l}</span></button>`;
  }).join('')}</div>`;
}
const applyFilter = (tasks, k, includeCompletedArchive=false) => tasks.filter(t => (!t.archived || (includeCompletedArchive && t.status==='sent')) && (FILTERS.find(f => f[0] === k) || FILTERS[0])[2](t));
// Кто сейчас пользуется телефоном как монтёр (для отметки «Ознакомлен»)
const me = () => lsGet('me') || '';
// Старые документы с одной отметкой ackAt → список отметок
const acksOf = d => d.acks || (d.ackAt ? [{ name: '', at: d.ackAt }] : []);
const ackedBy = (d, name) => acksOf(d).some(a => !name || !a.name || a.name === name);
const today = () => new Date().toISOString().slice(0, 10);
// Поверка прибора: просрочена, скоро (30 дней) или в порядке
function verState(d) {
  if (!d.next) return ['', ''];
  const days = (new Date(d.next) - new Date(today())) / 864e5;
  return days < 0 ? ['bad', 'Поверка просрочена'] : days <= 30 ? ['warn', 'Скоро поверка'] : ['ok', 'Поверен'];
}
// Счётчики для напоминаний: непрочитанное, документы без отметок всех людей, приборы с поверкой
async function counts() {
  const docs = await docsAll();
  const info = docs.filter(d => d.kind === 'info' && docForPerson(d, me()));
  const readingItems=workerReadingItems(docs,me()),unread=readingItems.length;
  const people = getStaff().filter(n => !/начальник/i.test(staffPos(n)));
  const waiting = info.filter(d => people.some(n => !acksOf(d).some(a => a.name === n))).length;
  const dev = docs.filter(d => d.kind === 'device' && verState(d)[0] && verState(d)[0] !== 'ok').length;
  let badge = unread; try { badge += await dailyBadgeCount(me(), !location.hash.startsWith('#/e')); } catch (e) {}
  try { if (navigator.setAppBadge) badge ? navigator.setAppBadge(badge) : navigator.clearAppBadge(); } catch (e) {}
  return { unread, readingItems, waiting: managerUnread(docs), awaitingAcknowledgment: waiting, dev };
}
const tile = (href, ic, text, n) => `<a class="tile" href="${href}"><span class="t-ic">${ICONS[ic] ? icon(ic) : ic}</span>${text}${n ? `<b class="tbadge">${n}</b>` : ''}</a>`;
// Куда «Назад» из общих разделов: с главного экрана (h) — на главный
const homeOf = role => role === 'h' ? '/' : '/' + role;
// Плитки разделов: информация, ТБ или бланк протокола
async function sectionsHTML(role) {
  const c = await counts();
  return `<div class="tiles">${tile(`#/${role}/docs/info`, 'info', 'Информация', role === 'e' ? c.unread : c.waiting)}
    ${role === 'e' ? tile('#/e/tb', 'book', 'Техника безопасности') : tile('#/b/settings', 'gear', 'Бланк протокола')}</div>`;
}

// ---------- Уведомления ----------
// Прототип показывает уведомления на этом же телефоне. Чтобы они приходили на другой телефон, нужен сервер.
const canNotify = () => 'Notification' in window;
async function notify(title, body, hash) {
  if (!canNotify() || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(title, { body, icon: 'psgi-approved-icon-192.png', badge: 'psgi-badge-96.png', data: { hash }, tag: title });
    else new Notification(title, { body, icon: 'psgi-approved-icon-192.png' });
  } catch (e) {}
}
function notifyBtnHTML() {
  if (!canNotify()) return '';
  if (Notification.permission === 'granted') return '';
  if (Notification.permission === 'denied') return '<p class="small">Уведомления запрещены в настройках браузера.</p>';
  return '<button class="btn ghost" id="notifBtn">🔔 Включить уведомления</button><div class="gap"></div>';
}
function bindNotifyBtn() {
  const b = $('#notifBtn');
  if (b) b.onclick = async () => {
    const p = await Notification.requestPermission();
    toast(p === 'granted' ? 'Уведомления включены' : 'Уведомления не разрешены');
    router();
  };
}

async function viewElList() {
  header('Рабочий стол', '/');
  // Как у начальника: сверху логотип ПСГИ (компактный), без стрелки «Назад».
  $('#topBrand').hidden=false;$('#title').hidden=true;$('#backBtn').hidden=true;
  const all = (await dbAll()).filter(t => t.status === 'sent' || isTaskAssignedTo(t, me())).sort(byNew);
  const tasks = applyFilter(all, filterE, true);
  const pending = all.filter(t => t.status === 'pending').length;
  const secHTML = await sectionsHTML('e');
  // Рабочий стол монтёра: приветствие с погодой, ежедневник и задачи от руководителя — как у начальника.
  const d = new Date(), h = d.getHours();
  const hello = h < 5 ? 'Доброй ночи' : h < 12 ? 'Доброе утро' : h < 18 ? 'Добрый день' : 'Добрый вечер';
  app.innerHTML = `
    <section class="home-hello staff-hello"><div><p class="hh-day">${DAYS[d.getDay()]}, ${d.getDate()} ${MONTHS_GEN[d.getMonth()]} ${d.getFullYear()}</p>
      <h2 id="homeGreeting">${hello}${greetName() ? ', ' + esc(greetName()) : ''}</h2></div><div id="homeW">${weatherHTML(jget('homeW', null))}</div></section>
    <section id="dailyNotes" class="card daily-notes" aria-label="Ежедневник"></section>
    <h2 class="el-tasks-title">Мои заявки</h2>
    ${secHTML}
    ${notifyBtnHTML()}
    <div class="el-main-acts"><a class="btn accent" href="#/e/new">+ Новая заявка</a><a class="btn ghost" href="#/e/route">${icon('pin')} Карта</a></div><div class="gap"></div>
    ${pending ? `<div class="banner warn">Не отправлено: <b>${pending}</b>. Уйдёт само, когда появится интернет.</div>` : ''}
    ${filterHTML(filterE, all)}
    ${tasks.length ? tasks.map(t => {
      const [sl, sc] = stOf(t);
      const open = t.status !== 'sent' && t.status !== 'pending';
      return `<div class="card task-c"><a class="task" href="#/e/task/${t.id}">
        <div class="top-line"><span>${esc(t.number)} · ${fmtDate(t.date)}</span><span class="badge ${sc}">${sl}</span></div>
        <div class="obj">${esc(t.object)}</div>
        <p class="meta">${t.address ? esc(t.address) + '<br>' : ''}${permitHTML(t)}</p>${testsHTML(t)}</a>
        <a class="route-btn" href="${esc(taskRouteUrl(t))}" target="_blank" rel="noopener">${icon('pin')} Как проехать</a>
        ${open ? `<div class="task-acts"><button type="button" class="btn ghost small" data-nd="${t.id}">Не выполнялась</button>
          <a class="btn accent small" href="#/e/task/${t.id}">${t.status === 'new' ? 'Приступить к работе' : 'Продолжить'}</a></div>` : ''}</div>`;
    }).join('') : `<div class="card meta">${filterE === 'work' ? 'Новых заявок нет.' : 'Здесь заявок нет.'}</div>`}`;
  bindNotifyBtn();
  bindHomeWeather($('#homeW'));
  bindDailyNotes($('#dailyNotes'));
  app.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => { filterE = b.dataset.filter; router(); });
  // «Не выполнялась» прямо из списка, не открывая заявку
  app.querySelectorAll('[data-nd]').forEach(b => b.onclick = async () => {
    const t = all.find(x => x.id === b.dataset.nd);
    const reason = await askText(`Заявка ${t.number} не выполнялась. Почему?`, t.object, '', 'Причина');
    if (reason === null) return;
    t.outcome = 'notdone'; t.reason = reason.trim() || 'не указана';
    await submit(t);
    viewElList();
  });
}

async function viewTask(id, tab, k) {
  const t = await dbGet(id);
  if (!t) { goHash('/e'); return; }
  const [sl, sc] = stOf(t);
  header(`Заявка ${t.number}`, '/e');
  const tabs = [['brief', '1. Инструктаж'], ['steps', '2. Инструкция'], ['form', '3. Протоколы']];
  app.innerHTML = `
    <div class="card task-summary">
      <div class="top-line"><span>${fmtDate(t.date)}</span><span class="badge ${sc}">${sl}</span></div>
      <div class="obj">${esc(t.object)}</div>
      <p class="meta">${t.address ? esc(t.address) + '<br>' : ''}${permitHTML(t)}${t.equipment ? 'Оборудование: <b>' + esc(t.equipment) + '</b><br>' : ''}${crewHTML(t)}${t.comment ? '<br>' + esc(t.comment) : ''}</p>

      ${t.outcome === 'notdone' ? `<div class="banner warn mt">Работа не выполнялась. Причина: ${esc(t.reason)}</div>` : ''}
      <div class="actions">
        <a class="btn ghost small" href="#/e/edit/${id}">✎ Изменить</a>
        <button class="btn ghost small danger" id="delBtn">Удалить</button>
        ${t.status !== 'new' ? `<button class="btn ghost small wide share-btn" data-share>${icon('send')} Отправить в мессенджер</button>` : ''}
        ${t.status === 'sent' ? `<button class="btn ghost small wide" id="reopenBtn">Вернуть в работу</button>` : ''}
      </div>
    </div>
    <nav class="tabs">${tabs.map(([key, l]) => `<a href="#/e/task/${id}/${key}" class="${key === tab ? 'active' : ''}">${l}</a>`).join('')}</nav>
    <div id="tab"></div>`;
  $('#delBtn').onclick = () => deleteTask(t, '/e');
  const sh = app.querySelector('[data-share]'); if (sh) sh.onclick = () => shareProtocol(t);
  app.querySelectorAll('[data-skip]').forEach(b => b.onclick = async () => {
    const it = t.items[+b.dataset.skip];
    if (!it.skip) {
      const reason = await askText(`Почему не выполнялось «${typeName(it.type)}»?`, '', '', 'Причина');
      if (reason === null) return;
      it.skip = true; it.reason = reason.trim() || 'не указана';
    } else { it.skip = false; it.reason = ''; }
    if (t.status === 'briefed') t.status = 'draft';
    await dbPut(t); router();
  });
  const ro = $('#reopenBtn');
  if (ro) ro.onclick = async () => {
    if (!confirm('Вернуть заявку в работу? Протоколы можно будет исправить и отправить заново.')) return;
    t.status = t.briefing.at ? 'draft' : 'new'; t.outcome = null; t.reason = '';
    await dbPut(t); router();
  };
  const box = $('#tab');
  if (tab === 'brief') renderBrief(box, t);
  else if (tab === 'steps') renderSteps(box, t);
  else renderForm(box, t, +k || 0);
}

// Ставит заявку в очередь отправки и отправляет, если есть связь
async function submit(t) {
  t.submittedBy = me() || t.assignedElectrician || ''; t.registrationShared = '';
  t.protocolBlank ||= blank();
  for (const item of t.items) item.values=protocolValues(t,item.values);
  t.status = 'pending'; t.submittedAt = Date.now();
  await dbPut(t);
  if (isOnline()) {
    toast('Сохраняем для проверки…');
    await new Promise(r => setTimeout(r, 700));
    await syncPending();
  } else {
    toast('Нет связи. Сохранено, отправится само');
    router();
  }
}

const taskTypes = t => [...new Set(t.items.map(i => i.type))].map(k => WORK_TYPES[k]);

function renderBrief(box, t) {
  const wts = taskTypes(t);
  const items = [...new Set([...COMMON_BRIEFING, ...wts.flatMap(w => w.briefing)])];
  const done = t.status !== 'new';
  const chapters = [...new Set(wts.flatMap(w => w.potee || []))]
    .map(n => POTEE.chapters.findIndex(c => c.n === n)).filter(i => i >= 0).sort((a, b) => a - b);
  box.innerHTML = `
    <div class="card"><h3>Прочитать в ПОТЭЭ перед работой</h3>
      ${chapters.map(i => `<a class="tb-row" href="#/e/tb/${i}"><b>${POTEE.chapters[i].n}.</b> ${esc(POTEE.chapters[i].t)}</a>`).join('')}</div>
    ${safetyTaskHTML(t)}
    <div class="card"><h3>Инструктаж перед работой</h3>
      <p class="meta">Основание: ПОТЭЭ (приказ Минтруда № 903н). Отметьте каждый пункт.</p>
      ${items.map((s, i) => `<label class="check"><input type="checkbox" data-i="${i}"
        ${done || t.briefing.checked.includes(i) ? 'checked' : ''} ${done ? 'disabled' : ''}><span>${esc(s)}</span></label>`).join('')}
    </div>
    ${done
      ? `<div class="banner ok">Инструктаж пройден ${fmtDT(t.briefing.at)}.</div><a class="btn" href="#/e/task/${t.id}/steps">Дальше: инструкция</a>`
      : `<button class="btn accent" id="okBrief" disabled>Подтверждаю: инструктаж пройден</button>`}`;
  bindSafetyPrint(t);
  if (done) return;
  const btn = $('#okBrief');
  const upd = () => {
    t.briefing.checked = [...box.querySelectorAll('input[type=checkbox]')].filter(c => c.checked).map(c => +c.dataset.i);
    btn.disabled = t.briefing.checked.length !== items.length;
  };
  box.addEventListener('change', () => { upd(); dbPut(t); });
  upd();
  btn.onclick = async () => {
    t.status = 'briefed'; t.briefing.at = Date.now();
    await dbPut(t);
    toast('Инструктаж пройден');
    goHash(`/e/task/${t.id}/steps`);
  };
}

function renderSteps(box, t) {
  box.innerHTML = taskTypes(t).map(wt => `
    <div class="card"><h3>${esc(wt.title)}</h3><p class="meta" style="margin-bottom:14px">${esc(wt.docs)}</p>
      <ol class="steps">${wt.steps.map(s => `<li><b>${esc(s.title)}</b>${s.text ? '<br>' + esc(s.text) : ''}</li>`).join('')}</ol></div>`).join('') +
    `<p class="small">${esc(DISCLAIMER)}</p><div class="gap"></div>
    <a class="btn" href="#/e/task/${t.id}/form">Дальше: заполнить протоколы</a>`;
}

let highlightMissing = false;
function markMissing(box, wt, v) {
  const miss = missingOf(wt, v);
  box.querySelectorAll('.field.missing').forEach(f => f.classList.remove('missing'));
  miss.forEach(f => { const el = box.querySelector(`[data-field="${f.id}"]`); if (el) { el.classList.add('missing'); const d = el.closest('details.sec'); if (d) d.open = true; } });
  if (miss.length) setTimeout(() => box.querySelector(`[data-field="${miss[0].id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
  return miss.length;
}

// Следующий номер протокола: «15» → «16», «П-15» → «П-16»
function shiftNo(val, d) {
  const m = String(val).match(/^(.*?)(\d+)(\D*)$/);
  if (!m) return val;
  const n = +m[2] + d;
  return n > 0 ? m[1] + String(n).padStart(m[2].length, '0') + m[3] : val;
}
// Переносит номер протокола, дату, наряд, вид испытаний и погоду из протокола k в остальные (если там пусто или стоит прежнее перенесённое значение)
function shareValues(t, k, id, oldVal) {
  const val = t.items[k].values[id];
  // Номера идут подряд, невыполненные испытания пропускаем
  const pos = i => t.items.slice(0, i).filter(x => !x.skip).length;
  t.items.forEach((x, j) => {
    if (j === k || x.skip) return;
    const d = pos(j) - pos(k);
    const auto = id === 'proto_no' ? (oldVal ? shiftNo(oldVal, d) : '') : oldVal;
    const cur = x.values[id];
    if (cur === undefined || cur === '' || cur === auto) x.values[id] = id === 'proto_no' ? shiftNo(val, d) : val;
  });
}
const isShared = id => id === 'proto_no' || SHARED_FIELDS.includes(id);
// Заключение ставится само по проверкам, пока его не поменяли вручную
// Значения вне нормы всегда дают «Не годна»: ручной выбор «Годна» их не перекрывает (аудит 25.24, P0).
function autoConclusion(wt, v) {
  const r = wt.check(v), bad = Object.values(r).some(x => x.ok === false), good = Object.values(r).some(x => x.ok === true);
  if (bad) { v.conclusion = 'Не годна к эксплуатации'; return; }
  if (v.concl_manual) return;
  if (good) v.conclusion = 'Годна к эксплуатации';
}
// Единый источник заключения для всех видов: карточка, просмотр начальника, бумага, PDF.
function syncConclusions(t) { for (const x of t.items || []) if (!x.skip && WORK_TYPES[x.type]) autoConclusion(WORK_TYPES[x.type], x.values); }
// Подставляет запомненные значения (норма выключателя по типу и току)
function applyMemo(wt, v) {
  for (const f of flatFields(wt, v)) {
    if (!f.memo || String(v[f.id] ?? '').trim()) continue;
    const key = f.memo.map(m => v[m] || '').join('|');
    const val = f.memo.every(m => v[m]) && memoGet(f.id, key);
    if (val) v[f.id] = val;
  }
}

const openSecs = {};
// Изначально развёрнуты: «Протокол», заполненные пункты и заключение
function isSecOpen(t, k, i, wt, v) {
  const key = t.id + '|' + k;
  if (openSecs[key]) return openSecs[key].has(i);
  const r = wt.check(v);
  return i === 0 || i === wt.form.length - 1 || secState(wt.form[i], v, r)[0] !== 'empty';
}
function secCardHTML(t, k, i, sec, v, ro, wt) {
  return `<details class="card sec" data-sec="${i}" ${isSecOpen(t, k, i, wt, v) ? 'open' : ''}><summary><span class="sec-m" data-secmark="${i}"></span><span class="sec-t">${esc(sec.title)}</span></summary>
    <div class="sec-body">${sectionInner(sec, v, ro, wt, true)}</div></details>`;
}
const draftKey = id => 'psgiDraft:' + id;
function draftPut(t) { try { localStorage.setItem(draftKey(t.id), JSON.stringify({ at: t.savedAt, items: t.items.map(x => ({ values: x.values, skip: !!x.skip, reason: x.reason || '' })) })); } catch {} }
function draftDone(id, at) { try { const d = JSON.parse(localStorage.getItem(draftKey(id)) || 'null'); if (d && d.at === at) localStorage.removeItem(draftKey(id)); } catch {} }
// Если остался более новый черновик, чем запись в базе, — возвращаем его значения.
function draftRestore(t) {
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(t.id)) || 'null');
    if (!d || !(d.at > (t.savedAt || 0)) || d.items.length !== t.items.length) return false;
    d.items.forEach((x, i) => { t.items[i].values = x.values; t.items[i].skip = x.skip; t.items[i].reason = x.reason; });
    t.savedAt = d.at; dbPut(t).then(() => draftDone(t.id, d.at));
    return true;
  } catch { return false; }
}
function renderForm(box, t, k) {
  if (t.status !== 'pending' && t.status !== 'sent') draftRestore(t);
  if (!t.items.length) { box.innerHTML = '<div class="card meta">В заявке нет испытаний. Нажмите «Изменить», чтобы добавить.</div>'; return; }
  k = Math.min(Math.max(0, k), t.items.length - 1);
  const it = t.items[k], wt = WORK_TYPES[it.type], v = it.values;
  Object.assign(v,protocolValues(t,v));
  currentFormId = t.id;
  const ro = t.status === 'pending' || t.status === 'sent';
  const n = t.items.length;
  if (!ro) { applyMemo(wt, v); autoConclusion(wt, v); }
  let html = '';
  if (n > 1) html += `<div class="subtabs">${t.items.map((x, j) => {
    const mark = x.skip ? '— ' : !missingOf(WORK_TYPES[x.type], x.values).length ? '✓ ' : '';
    return `<a href="#/e/task/${t.id}/form/${j}" class="${j === k ? 'active' : ''}">${mark}${j + 1}. ${esc(typeName(x.type))}</a>`;
  }).join('')}</div>`;
  if (n > 1) swipeNav = { prev: k > 0 ? `/e/task/${t.id}/form/${k - 1}` : null, next: k < n - 1 ? `/e/task/${t.id}/form/${k + 1}` : null };
  if (t.status === 'new') html += `<div class="banner warn">Сначала пройдите инструктаж. Без него протоколы не отправятся.</div>`;
  if (t.status === 'pending') html += `<div class="banner warn">Сохранено на телефоне и ждёт интернета. Отправится само.</div>`;
  if (t.status === 'sent') html += `<div class="banner ok">Готово к проверке ${fmtDT(t.sentAt)}. Доступно в роли начальника на этом устройстве.</div>` +
    // Исправить результаты можно, пока начальник не принял работу; после правки протоколы сдаются заново (ПСГИ-037).
    (!t.acceptedAt && t.outcome !== 'notdone' ? '<button class="btn ghost small" id="reopenBtn">Исправить результаты</button>' : t.acceptedAt ? `<p class="meta">Работа принята ${fmtDT(t.acceptedAt)}. Для исправлений начальник возвращает заявку на доработку.</p>` : '');
  html += `<div class="card proto-head"><span class="meta">Протокол ${k + 1} из ${n} · ${esc(typeCode(it.type))}</span><h3>${esc(typeName(it.type))}</h3>
    ${ro ? '' : it.skip ? `<button class="btn ghost small mt" id="unskipBtn">Вернуть испытание</button>`
      : `<button class="btn ghost small mt" id="skipBtn">Это испытание не выполнялось</button>`}</div>`;
  if (it.skip) {
    html += `<div class="banner warn">Испытание не проводилось. Причина: ${esc(it.reason)}</div>`;
  } else {
    html += '<p class="meta sec-tip">Нажмите на пункт, чтобы развернуть или свернуть.</p>';
    html += wt.form.map((sec, i) => secVisible(sec, v) ? secCardHTML(t, k, i, sec, v, ro, wt) : '').join('');
    html += `<div class="card" data-sec="photos"><h3>Фото с объекта</h3><div id="photos">${photosHTML(it.photos, ro)}</div>
      ${ro ? '' : `<div class="actions">
        <label class="btn ghost file-btn">📷 Сфотографировать<input type="file" accept="image/*" capture="environment" class="photoInp"></label>
        <label class="btn ghost file-btn">🖼 Из галереи<input type="file" accept="image/*" multiple class="photoInp"></label></div>`}</div>`;
  }
  if (!it.skip) html += `<a class="btn ghost" href="#/e/paper/${t.id}/${k}">👁 Как будет выглядеть протокол</a>`;

  if (!ro) html += `<div class="sticky-actions"><div class="inner"><button class="btn accent" id="sendBtn">Завершить — подготовить к проверке${n > 1 ? ` (${n})` : ''}</button></div></div>`;
  box.innerHTML = html;
  const reopen = box.querySelector('#reopenBtn');
  if (reopen) reopen.onclick = async () => {
    if (!confirm('Открыть протоколы для исправления? После правки нажмите «Завершить», чтобы сдать заново.')) return;
    t.status = 'draft'; t.reopenedAt = Date.now(); await dbPut(t); router();
  };
  if (!it.skip) applyChecks(box, wt, v);
  // Запоминаем, какие пункты развёрнуты
  box.addEventListener('toggle', e => {
    if (!e.target.classList?.contains('sec')) return;
    const key = t.id + '|' + k;
    if (!openSecs[key]) openSecs[key] = new Set(wt.form.map((_, i) => i).filter(i => isSecOpen(t, k, i, wt, v)));
    openSecs[key][e.target.open ? 'add' : 'delete'](+e.target.dataset.sec);
  }, true);
  if (ro) return;
  if (highlightMissing) { highlightMissing = false; markMissing(box, wt, v); }

  const save = () => {
    if (t.status === 'briefed') t.status = 'draft';
    t.savedAt = Date.now();
    // Сначала мгновенный черновик в localStorage: значение не теряется при быстрой перезагрузке,
    // пока IndexedDB ещё не записала заявку (аудит 25.24, P1).
    const at = t.savedAt; draftPut(t);
    return dbPut(t).then(r => { draftDone(t.id, at); return r; });
  };
  // Испытание не проводилось — с причиной
  const skipBtn = $('#skipBtn'), unskipBtn = $('#unskipBtn');
  if (skipBtn) skipBtn.onclick = async () => {
    const reason = await askText('Почему испытание не проводилось?', '', '', 'Причина');
    if (reason === null) return;
    it.skip = true; it.reason = reason.trim() || 'не указана';
    await save(); router();
  };
  if (unskipBtn) unskipBtn.onclick = async () => {
    it.skip = false; it.reason = '';
    await save(); router();
  };
  const secIndexOf = id => wt.form.findIndex(sec => expand(sec.fields, v).some(f => f.id === id || (f.type === 'row' && f.fields.some(c => c.id === id))));
  const redrawSec = i => {
    const card = box.querySelector(`[data-sec="${i}"]`);
    const body = card?.querySelector('.sec-body');
    if (body) { const open = body.querySelector('details.norms')?.open; body.innerHTML = sectionInner(wt.form[i], v, false, wt, true); if (open) body.querySelector('details.norms').open = true; }
  };
  const redrawSecOf = id => redrawSec(secIndexOf(id));
  // Обновить проверки и заключение после любого изменения
  const refresh = () => {
    const before = v.conclusion;
    autoConclusion(wt, v);
    if (v.conclusion !== before) { const s = box.querySelector('[data-f="conclusion"]'); if (s) s.value = v.conclusion; }
    applyChecks(box, wt, v);
    save();
  };
  const setVal = (id, val) => {
    const old = v[id];
    v[id] = v._units?.[id] ? resistanceCanonical(val, v._units[id]) : val;
    if (isShared(id)) shareValues(t, k, id, old);
    if (id === 'conclusion') v.concl_manual = '1';
    // Запомнить значение (норма выключателя по типу и току)
    const f = flatFields(wt, v).find(x => x.id === id);
    if (f?.memo && f.memo.every(m => v[m])) memoSet(id, f.memo.map(m => v[m]).join('|'), v[id]);
    // Сменили тип или ток — подставить запомненную норму
    const dep = flatFields(wt, v).filter(x => x.memo?.includes(id));
    if (dep.length) { dep.forEach(d => { v[d.id] = ''; }); applyMemo(wt, v); dep.forEach(d => { const el = box.querySelector(`[data-f="${d.id}"]`); if (el) el.value = v[d.id] ?? ''; }); }
  };
  const onInput = async e => {
    const el = e.target, id = el.dataset.f;
    if (el.dataset.runit) {
      v._units ||= {}; v._units[el.dataset.runit] = el.value;
      redrawSecOf(el.dataset.runit); refresh(); return;
    }
    // Значения в списке с галочками
    if (el.dataset.clv) {
      const row = rowsOf(v, el.dataset.clv)[+el.dataset.i];
      if (row) { row[el.dataset.col] = el.value; refresh(); }
      return;
    }
    // Ячейки таблицы
    if (el.dataset.tv) {
      const row = rowsOf(v, el.dataset.tv)[+el.dataset.i];
      if (!row) return;
      if (el.value === '__new') {
        const c = flatFields(wt, v).find(x => x.id === el.dataset.tv).cols.find(c => c.id === el.dataset.col);
        const name = (await askText(c.ask || 'Название') || '').trim();
        if (name) { addToList(c.store, [name]); row[el.dataset.col] = name; }
        redrawSecOf(el.dataset.tv);
      } else row[el.dataset.col] = el.value;
      refresh();
      return;
    }
    if (!id) return;
    setVal(id, el.value);
    if (flatFields(wt, v).some(x => x.id === id && x.reform) || wt.form.some(sec => sec.fields.some(x => x.id === id && x.reform))) {
      const y = scrollY;
      save().then(() => router()).then(() => scrollTo(0, y));
      return;
    }
    el.closest('.field')?.classList.remove('missing');
    // Поменяли число строк, вид испытаний или знак — перерисовываем раздел
    const card = el.closest('[data-sec]');
    const sec = card && wt.form[+card.dataset.sec];
    if (sec && sec.fields.some(f => f.id === id && f.rerender)) redrawSec(+card.dataset.sec);
    if (id === 'mode') wt.form.forEach((s, i) => s.ref && redrawSec(i));
    if (/^[+-]?$/.test(el.value) || el.closest('.has-sign')) {
      const w = el.closest('.has-sign');
      if (w) { const neg = el.value.trim().startsWith('-'); w.querySelectorAll('.sign').forEach(b => b.classList.toggle('on', el.value !== '' && (b.dataset.s === '-') === neg)); }
    }
    refresh();
  };
  box.addEventListener('input', onInput);
  box.addEventListener('change', e => {
    const el = e.target;
    // Выпадающие списки: на старых iPhone приходит только change, без input
    if (el.isConnected && el.tagName === 'SELECT') {
      if (el.dataset.runit && v._units?.[el.dataset.runit] !== el.value) return onInput(e);
      if (el.dataset.f && String(v[el.dataset.f] ?? '') !== el.value) return onInput(e);
      if (el.dataset.tv && String(rowsOf(v, el.dataset.tv)[+el.dataset.i]?.[el.dataset.col] ?? '') !== el.value) return onInput(e);
    }
    // Галочка в списке: отметить или снять
    if (el.dataset.cl) {
      const id = el.dataset.cl, name = el.dataset.name;
      const rows = rowsOf(v, id).slice();
      const i = rows.findIndex(x => x.name === name);
      if (el.checked && i < 0) rows.push({ name });
      if (!el.checked && i >= 0) rows.splice(i, 1);
      v[id] = rows;
      redrawSecOf(id); refresh();
    }
  });
  box.addEventListener('click', async e => {
    // Кнопки «+» и «−» перед числом
    const sb = e.target.closest('[data-sign]');
    if (sb) {
      e.preventDefault();
      const id = sb.dataset.sign, inp = box.querySelector(`[data-f="${id}"]`);
      const body = String(v[id] ?? '').trim().replace(/^[+-]/, '');
      setVal(id, sb.dataset.s + body);
      inp.value = v[id];
      sb.parentNode.querySelectorAll('.sign').forEach(b => b.classList.toggle('on', b === sb));
      if (!body) inp.focus();
      refresh();
      return;
    }
    // Добавить пункт в пополняемый список
    const ca = e.target.closest('[data-cladd]');
    if (ca) {
      const f = flatFields(wt, v).find(x => x.id === ca.dataset.cladd);
      const name = (await askText(f.ask || 'Что добавить?') || '').trim();
      if (!name) return;
      addToList(f.store, [name]);
      const rows = rowsOf(v, f.id).slice();
      if (!rows.some(x => x.name === name)) rows.push({ name });
      v[f.id] = rows;
      redrawSecOf(f.id); refresh();
      return;
    }
    // Строки таблицы
    const ta = e.target.closest('[data-tradd]'), td = e.target.closest('[data-trdel]');
    if (ta || td) {
      const id = (ta || td).dataset[ta ? 'tradd' : 'trdel'];
      const rows = rowsOf(v, id).slice();
      if (ta) { const last = rows[rows.length - 1]; rows.push(last ? { panel: last.panel } : {}); }
      else rows.splice(+td.dataset.i, 1);
      v[id] = rows;
      redrawSecOf(id); refresh();
      return;
    }
    if (e.target.closest('[data-weather]')) {
      const btn = e.target.closest('[data-weather]');
      btn.disabled = true; btn.textContent = 'Определяем место и погоду…';
      try {
        const w = await protocolWeather(t,v);
        for (const [id, val] of Object.entries(w.values)) if (!String(v[id]??'').trim()) setVal(id, val);
        redrawSecOf('temp_air'); refresh();
        toast(`Погода заполнена${w.place ? ': ' + w.place : ''}`);
      } catch (err) {
        toast(err.message || 'Не удалось получить погоду. Введите вручную');
        btn.disabled = false; btn.textContent = '🌤 Подтянуть погоду из интернета';
      }
    }
  });

  if ((v.proto_date||t.date)===today() && ['temp_air','humidity','pressure'].some(id=>!String(v[id]??'').trim()) && !autoWeatherDone.has(t.id + '|' + k)) {
    autoWeatherDone.add(t.id + '|' + k);
    const heading=box.querySelector('.proto-head');
    protocolWeather(t,v).then(w => {
      if (currentFormId !== t.id || !heading?.isConnected) { autoWeatherDone.delete(t.id + '|' + k); return; }
      for (const [id, val] of Object.entries(w.values)) if (!String(v[id]??'').trim()) setVal(id, val);
      redrawSecOf('temp_air'); refresh();
      const status=box.querySelector('[data-weather-status]');if(status)status.textContent='Условия погоды заполнены автоматически.';
    }).catch(error => { autoWeatherDone.delete(t.id + '|' + k); const status=box.querySelector('[data-weather-status]');if(status)status.textContent=error.message; });
  }
  const photoBox = $('#photos');
  box.querySelectorAll('.photoInp').forEach(inp => inp.onchange = async e => {
    for (const file of e.target.files) {
      try { it.photos.push(await compressPhoto(file)); } catch (err) { toast('Не удалось открыть фото'); }
    }
    e.target.value = '';
    photoBox.innerHTML = photosHTML(it.photos, false);
    save();
  });
  if (photoBox) photoBox.onclick = e => {
    const i = e.target.dataset.del;
    if (i === undefined) return;
    it.photos.splice(+i, 1);
    photoBox.innerHTML = photosHTML(it.photos, false);
    save();
  };

  $('#sendBtn').onclick = async () => {
    if (t.status === 'new') { toast('Сначала пройдите инструктаж'); goHash(`/e/task/${t.id}/brief`); return; }
    // Проверяем все протоколы заявки (кроме тех, что не проводились)
    for (let j = 0; j < n; j++) {
      const x = t.items[j];
      if (x.skip) continue;
      const w = WORK_TYPES[x.type], miss = missingOf(w, x.values), cnt = miss.length;
      if (!cnt) continue;
      // Называем пропущенные поля, а не только их количество (аудит 25.24, P1).
      const names = miss.slice(0, 3).map(f => `«${f.label}»`).join(', ') + (cnt > 3 ? ` и ещё ${cnt - 3}` : '');
      toast(`Протокол ${j + 1} (${typeName(x.type)}): не заполнено ${names}`);
      if (j === k) markMissing(box, wt, v);
      else { highlightMissing = true; goHash(`/e/task/${t.id}/form/${j}`); }
      return;
    }
    // Протокол без единого измерения: нужно заполнить или отметить «Это испытание не выполнялось».
    const empty = t.items.findIndex(x => !x.skip && !hasMeasurements(WORK_TYPES[x.type], x.values));
    if (empty >= 0) {
      toast(`Протокол ${empty + 1} (${typeName(t.items[empty].type)}): нет ни одного измерения. Заполните результаты или нажмите «Это испытание не выполнялось» с причиной.`);
      if (empty !== k) goHash(`/e/task/${t.id}/form/${empty}`);
      return;
    }
    const warn = t.items.map((x, j) => {
      if (x.skip) return '';
      const bad = Object.values(WORK_TYPES[x.type].check(x.values)).filter(r => r.ok === false).length;
      return bad && isFit(x.values) ? `протокол ${j + 1}: вне нормы ${bad}` : '';
    }).filter(Boolean);
    if (warn.length && !confirm(`Есть значения вне нормы при выводе «Годна» (${warn.join('; ')}). Всё равно отправить?`)) return;
    // Пустые «Оценка» и «Результат» автоматически становятся «Не проводилось»
    for (const x of t.items) {
      if (x.skip) continue;
      flatFields(WORK_TYPES[x.type], x.values)
        .filter(f => f.type === 'select' && f.options.includes(NOT_DONE) && !String(x.values[f.id] ?? '').trim())
        .forEach(f => { x.values[f.id] = NOT_DONE; });
    }
    // Если ни одно испытание не проводилось, заявка не считается выполненной.
    if (t.items.every(x => x.skip)) { t.outcome = 'notdone'; t.reason = [...new Set(t.items.map(x => x.reason).filter(Boolean))].join('; ') || 'испытания не проводились'; }
    else { t.outcome = 'done'; t.reason = ''; }
    t.acceptedAt = null;
    await submit(t);
  };
}

const autoWeatherDone = new Set();
// Погода: место по телефону, а если не получилось — по населённому пункту (запоминается). Сервис Open-Meteo работает в России без VPN.
const GEO_ERR = { 1: 'сайту запрещён доступ к местоположению (разрешите в браузере: значок замка у адреса → Местоположение)', 2: 'телефон не смог определить место', 3: 'телефон долго определял место' };
async function getPos() {
  if (!navigator.geolocation) throw new Error('Геолокация недоступна. Откройте приложение по защищённой ссылке.');
  const permission=await navigator.permissions?.query({name:'geolocation'}).catch(()=>null);
  if (permission?.state==='denied') throw new Error(GEO_ERR[1]);
  return new Promise((res, rej) => {
    const timer=setTimeout(()=>rej(new Error(GEO_ERR[3]+'. Проверь геолокацию телефона и разрешение Chrome.')),26000);
    navigator.geolocation.getCurrentPosition(p => {clearTimeout(timer);res(p.coords);}, e => {clearTimeout(timer);rej(new Error(GEO_ERR[e.code] || 'место не определено'));}, { timeout: 25000, maximumAge: 300000, enableHighAccuracy: false });
  });
}
// Своё окошко для ввода города (системное окно на некоторых телефонах не появляется)
// Своё окошко ввода текста: вернёт строку или null (Отмена)
function askText(title, msg = '', value = '', placeholder = '') {
  return new Promise(res => {
    const d = document.createElement('div');
    d.className = 'sheet-bg';
    d.innerHTML = `<form class="sheet"><h3>${esc(title)}</h3>${msg ? `<p class="meta">${esc(msg)}</p>` : ''}
      <input type="text" autocomplete="off" placeholder="${esc(placeholder)}" value="${esc(value)}">
      <div class="actions"><button type="button" class="btn ghost" data-x>Отмена</button><button class="btn accent">Сохранить</button></div></form>`;
    document.body.append(d);
    const inp = d.querySelector('input');
    setTimeout(() => inp.focus(), 60);
    const done = v => { d.remove(); res(v); };
    d.querySelector('[data-x]').onclick = () => done(null);
    d.onclick = e => { if (e.target === d) done(null); };
    d.querySelector('form').onsubmit = e => { e.preventDefault(); done(inp.value.trim()); };
  });
}
async function cityCoords(askAgain,quiet,msg) {
  let city=lsGet('weatherCity')||'';
  if(askAgain||!city&&!quiet){const answer=await askText('Населённый пункт для погоды',msg||'Введите город или посёлок — он запомнится.',city,'Например, Сургут');if(answer===null)throw new Error('Выбор города отменён.');city=answer.trim();}
  if(!city)throw new Error('Укажи город в блоке погоды на главном экране.');
  const saved=jget('weatherLocation',null);
  if(validWeatherLocation(saved)&&(saved.city||saved.place||'').toLocaleLowerCase()===city.toLocaleLowerCase())return saved;
  const g=await weatherJSON('https://geocoding-api.open-meteo.com/v1/search?name='+encodeURIComponent(city)+'&count=1&language=ru&format=json');
  const p=g.results?.[0];if(!p)throw new Error('Не нашли «'+city+'». Проверь название города.');
  lsSet('weatherCity',city);
  const c={latitude:p.latitude,longitude:p.longitude,place:p.name,city};lsSet('weatherLocation',JSON.stringify(c));return c;
}
const protocolConditionFields=[['temp_air','Температура воздуха, °C'],['humidity','Влажность, %'],['pressure','Давление, мм рт. ст.']];
function protocolValues(task, values) {
  const result={...values};
  if (!String(result.place??'').trim()) result.place=task.testPlace||task.address||task.object||'';
  // Дата испытаний по умолчанию — дата задания; её можно изменить (ПСГИ-036).
  if (!String(result.proto_date??'').trim()&&task.date) result.proto_date=task.date;
  for (const [key] of protocolConditionFields) {
    if (!String(result[key]??'').trim()&&String(task[key]??'').trim()) result[key]=String(task[key]);
  }
  return result;
}
async function protocolWeather(task, values) {
  if ((values.proto_date||task.date)!==today()) throw new Error('Для другой даты внесите условия испытаний из заявки или журнала измерений.');
  const site=kusty().find(s=>s.id===(values.kust_id||task.siteId));
  const point=[
    [values.latitude,values.longitude],
    [task.location?.latitude,task.location?.longitude],
    [site?.lat,site?.lon]
  ].find(([lat,lon])=>[lat,lon].every(n=>n!=null&&String(n).trim()!=='')&&validWeatherLocation({latitude:Number(lat),longitude:Number(lon)}));
  if (!point) throw new Error('Укажите координаты объекта или введите условия испытаний вручную.');
  const w=await weatherAtLocation({latitude:Number(point[0]),longitude:Number(point[1]),place:protocolValues(task,values).place});
  return {place:w.place,values:{temp_air:String(w.t),humidity:String(w.humidity),pressure:String(w.pressure)}};
}

// ---------- Создание и изменение заявки (общее для обеих ролей) ----------
async function viewEdit(role, id) {
  const draftKey=editorDraftKey(role,id),editDraft=await docGet(draftKey);
  const old = id ? await dbGet(id) : null;
  if (id && !old) { goHash('/' + role); return; }
  const back = id ? `/${role}/task/${id}` : `/${role}`;
  const canEditSafety = role === 'b' || role === 'm';
  const staged = canEditSafety && !id;
  header(id ? `Изменить ${old.number}` : staged ? 'Выдать задание' : 'Новая заявка', back);
  const base = old || { date: new Date().toISOString().slice(0, 10), items: [{ type: '', values: {}, photos: [] }], crew: { respHead: '', foreman: '', members: [''] } };
  const t=editDraft?{...base,...editDraft.form,items:editDraft.items,crew:editDraft.crew,devices:editDraft.devices,devAuto:editDraft.devAuto,complex:editDraft.complex}:base;
  const items = t.items.map(i => structuredClone(i));
  const crew = { ...t.crew, members: [...(t.crew.members || [])] };
  const previousSafetyIds = (old?.safetyBrief || []).map(doc => doc.id);
  const safetyIds = editDraft?.safetyIds ?? previousSafetyIds;
  const snapshotSafety = (ids, existing) => safetySnapshot(ids).map(doc =>
    existing?.find(previous => previous.id === doc.id) || doc);
  if (!crew.members.length) crew.members.push('');

  // «Комплекс КТПН» и «Техосвидетельствование» убраны из выбора (журнал замечаний ПСГИ-007, ПСГИ-008); старые заявки с ними открываются.
  const pickable = ([key]) => !HIDDEN_WORK_TYPES.includes(key);
  const typeOpts = sel => `<option value="">— выберите испытание —</option>` +
    Object.entries(WORK_TYPES).filter(e => pickable(e) || e[0] === sel).map(([key, w]) => `<option value="${key}" ${key === sel ? 'selected' : ''}>${esc(w.short)}</option>`).join('');
  const personOpts = (field, selected) =>
    `<option value="">— не назначен —</option>` +
    staffForCrewField(field, selected).map(name => `<option ${name === selected ? 'selected' : ''}>${esc(name)}</option>`).join('') +
    `<option value="__new">+ Новый человек…</option>`;
  const stageNames = ['Работа', 'Инструкции', 'Инструктаж', 'Готово'];
  const next = number => `<button class="btn accent editor-next" type="button" data-editor-step="${number}">Далее <span aria-hidden="true">›</span></button>`;
  app.innerHTML = `
    ${staged ? `<ol class="editor-progress" aria-label="Этапы выдачи задания">${stageNames.map((name, index) =>
      `<li><button type="button" data-editor-step="${index}"><span>${index + 1}</span>${name}</button></li>`).join('')}</ol>` : ''}
    <form class="card ${staged ? 'staged-editor' : ''}" id="ef" novalidate>
    <p class="hint" id="editorDraftStatus" role="status">${editDraft?'Черновик восстановлен. Продолжи заполнение.':'Изменения сохраняются автоматически, даже если заявка ещё не создана.'}</p>
    <section data-editor-panel="0">
    <input type="hidden" id="workComplex" value="${esc(t.complex || '')}">
    ${staged ? '<h2>Выбери вид работы</h2>' : '<span class="lbl">Испытания <b class="req">*</b></span>'}
    <div id="tests"></div>
    ${staged ? `<div class="work-choices" aria-label="Виды работ">
      ${Object.entries(WORK_TYPES).filter(pickable).map(([id, type]) => [id, 'meter', type.short])
        .map(([id, glyph, name]) => `<button type="button" data-work-pick="${id}" aria-pressed="false">${icon(glyph)}<span>${esc(name)}</span></button>`).join('')}</div>` : ''}
    ${staged ? '<p class="hint" id="workPickCount"></p>' : '<button type="button" class="btn ghost small" id="addTest">+ Добавить испытание</button>'}
    <div class="gap"></div>
    ${staged ? '<details id="editorWorkFields" class="editor-work-fields"><summary>Объект и исполнители</summary>' : ''}
    <label class="field"><span class="lbl">Место работ (куст, КНС, РУ, подстанция)</span><select name="siteId" id="editorSite">${taskSiteOptions(t.siteId)}</select></label><button type="button" class="btn ghost small" id="editorAddSite">+ Новое место</button>
    <div class="gap"></div>
    <details class="editor-devices" ${staged ? '' : 'open'}><summary>Приборы</summary><p class="hint" id="devHint"></p><div id="devBox" class="dev-pick"></div></details>
    <div class="gap"></div>
    <label class="field"><span class="lbl">Объект <b class="req">*</b></span><input name="object" value="${esc(t.object)}" autocomplete="off" placeholder="Например: КТПН-12, куст 45 (начните вводить — будут подсказки)"></label>
    <input type="hidden" name="address" value="${esc(t.address)}">
    <label class="field"><span class="lbl">Место проведения испытаний</span><input name="testPlace" value="${esc(t.testPlace||'')}" placeholder="Например: КНС-3, РУ-0,4 кВ, ячейка 5"></label>
    <span class="lbl">Погода на объекте</span><div class="weather-line">${protocolConditionFields.map(([key,label])=>`<label class="field"><span class="lbl">${({temp_air:'Темп., °C',humidity:'Влажн., %',pressure:'Давл., мм'})[key]||label}</span><input type="number" name="${key}" step="any" ${key==='humidity'?'min="0" max="100"':key==='pressure'?'min="0"':''} value="${esc(t[key]??'')}"></label>`).join('')}</div>
    <label class="field"><span class="lbl">Испытуемое оборудование</span><input name="equipment" value="${esc(t.equipment)}" autocomplete="off" placeholder="Например: трансформатор ТМГ-400, двигатель насоса Н-2"><span class="hint">То, что испытывают. Измерительные приборы выбираются в блоке «Приборы».</span></label>
    <label class="field"><span class="lbl">Дата</span><input type="date" name="date" value="${esc(t.date)}"></label>
    <h3 class="mt">Исполнители</h3>
    <div id="crew"></div>
    <details class="people"><summary>👥 Список людей: должности, удалить ошибочного</summary><div id="ppl"></div></details>
    <label class="field"><span class="lbl">Комментарий</span><textarea name="comment" rows="2">${esc(t.comment)}</textarea></label>
    ${staged ? '</details>' : ''}
    ${staged ? next(1) : ''}</section>
    ${canEditSafety ? `<section data-editor-panel="1" ${staged ? 'hidden' : ''}>
      ${staged ? '<h2>Отметь нужные инструкции</h2>' : ''}${safetyPickerHTML(safetyIds, staged)}
      ${staged ? '<button class="btn accent editor-next" type="button" data-editor-step="2">Сформировать инструктаж <span aria-hidden="true">›</span></button>' : ''}</section>` : ''}
    ${staged ? `<section data-editor-panel="2" hidden><h2>Общий инструктаж</h2><div id="safetyPreviewBody"></div>${next(3)}</section>` : ''}
    <section data-editor-panel="3" ${staged ? 'hidden' : ''}>
      ${staged ? '<h2>Проверь задание</h2><div id="editorReview"></div>' : ''}
      <button class="btn accent" type="submit">${id ? 'Сохранить' : 'Создать заявку'}</button>
    </section></form>`;

  const editorForm = $('#ef');
  // Погода главного экрана (не старше 3 часов) подставляется в пустые поля задания; поправить можно вручную (ПСГИ-017).
  { const w = jget('homeW', null);
    if (w && Date.now() - w.at < 3 * 3600e3) for (const [key, src] of [['temp_air', 't'], ['humidity', 'humidity'], ['pressure', 'pressure']]) {
      const input = editorForm.elements[key];
      if (input && !String(input.value).trim() && Number.isFinite(w[src])) input.value = w[src];
    } }
  const selectedSafety = () => [...editorForm.querySelectorAll('[data-safety-id]:checked')].map(input => input.dataset.safetyId);
  const validateWork = () => {
    if (!items.some(item => item.type)) { toast('Выбери хотя бы одно испытание'); return false; }
    if (!editorForm.elements.object.value.trim()) {
      $('#editorWorkFields').open = true;
      toast('Укажи объект');
      editorForm.elements.object.focus();
      return false;
    }
    return true;
  };
  let editorStep = 0;
  const showEditorStep = (step, scroll = true) => {
    if (step > 0 && editorStep === 0 && !validateWork()) return;
    editorStep = step;
    if (staged) $('#title').textContent = ['Выдать задание', 'Выбор инструкций', 'Инструктаж', 'Проверка задания'][step];
    for (const panel of editorForm.querySelectorAll('[data-editor-panel]')) panel.hidden = Number(panel.dataset.editorPanel) !== step;
    for (const button of app.querySelectorAll('.editor-progress button')) {
      const index = Number(button.dataset.editorStep);
      if (index === step) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
      button.classList.toggle('complete', index < step);
    }
    if (step === 3) {
      const people = [...new Set([crew.respHead, crew.foreman, ...crew.members].filter(Boolean))];
      $('#editorReview').innerHTML = `<dl><dt>Объект</dt><dd>${esc(editorForm.elements.object.value.trim())}</dd>
        <dt>Виды работ</dt><dd>${items.filter(item => item.type).map(item => esc(typeName(item.type))).join('<br>')}</dd>
        <dt>Исполнители</dt><dd>${people.map(n => esc(personFullName(n))).join(', ') || 'Ещё не назначены'}</dd>
        <dt>Дополнительные инструкции</dt><dd>${safetySnapshot(selectedSafety()).map(doc => esc(doc.code)).join(', ') || 'Без дополнительных инструкций'}</dd></dl>`;
    }
    if (scroll) window.scrollTo(0, 0);
  };
  if (staged) {
    for (const button of app.querySelectorAll('[data-editor-step]')) button.onclick = () => showEditorStep(Number(button.dataset.editorStep));
    showEditorStep(0, false);
  }
  const safetyPreview = $('#safetyPreviewBody');
  if (safetyPreview) {
    const updatePreview = () => {
      safetyPreview.innerHTML = safetyBriefHTML(snapshotSafety(selectedSafety(), old?.safetyBrief));
    };
    editorForm.addEventListener('change', event => { if (event.target.matches('[data-safety-id]')) updatePreview(); });
    updatePreview();
  }

  const testsBox = $('#tests'), crewBox = $('#crew');
  const drawWorkChoices = () => {
    // Выбранные работы видны нажатыми кнопками; отдельные списки сверху не сжимают область выбора (ПСГИ-005, ПСГИ-006).
    if (staged) { testsBox.hidden = true; const c = items.filter(i => i.type).length; const h = $('#workPickCount'); if (h) h.textContent = c ? `Выбрано работ: ${c} — ${items.filter(i => i.type).map(i => typeName(i.type)).join(', ')}. Нажмите ещё раз, чтобы снять.` : 'Можно выбрать несколько работ.'; }
    for (const button of editorForm.querySelectorAll('[data-work-pick]')) {
      const type = button.dataset.workPick;
      const checked = type === '__ktpn' ? $('#workComplex').value === 'ktpn' : items.some(item => item.type === type);
      button.setAttribute('aria-pressed', String(checked));
    }
  };
  const drawTests = () => {
    testsBox.innerHTML = items.map((it, i) => `<div class="multi"><select data-ti="${i}">${typeOpts(it.type)}</select>
      ${items.length > 1 ? `<button type="button" class="x" data-tdel="${i}" aria-label="Убрать испытание">×</button>` : ''}</div>`).join('');
    drawWorkChoices();
  };
  const drawCrew = () => {
    crewBox.innerHTML = ROLES.map(([key, l]) => `<label class="field"><span class="lbl">${l}</span>
      <select data-role="${key}">${personOpts(key, crew[key])}</select></label>`).join('') +
      `<span class="lbl">Члены бригады</span>` +
      crew.members.map((m, i) => `<div class="multi"><select data-mi="${i}" aria-label="Член бригады ${i + 1}">${personOpts('member', m)}</select>
        ${crew.members.length > 1 ? `<button type="button" class="x" data-mdel="${i}" aria-label="Убрать">×</button>` : ''}</div>`).join('') +
      `<button type="button" class="btn ghost small" id="addMember">+ Добавить члена бригады</button><div class="gap"></div>`;
    $('#addMember').onclick = () => { crew.members.push(''); drawCrew(); };
  };
  const pplBox = $('#ppl');
  const drawPeople = () => {
    const staff = getStaff();
    pplBox.innerHTML = (staff.length ? staff.map(n => `<div class="person"><b>${esc(n)}</b>
      <select data-pos="${esc(n)}"><option value="">— должность —</option>${[...new Set([...POSITIONS, staffPos(n)].filter(Boolean))].map(p => `<option ${p === staffPos(n) ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
      <button type="button" class="x" data-pdel="${esc(n)}" aria-label="Удалить">×</button></div>`).join('') : '<p class="hint">Список пуст.</p>') +
      '<button type="button" class="btn ghost small" id="addPerson">+ Добавить человека</button>';
    $('#addPerson').onclick = async () => { const n = (await askText('Новый человек', '', '', 'Фамилия и инициалы') || '').trim(); if (n) { addStaff([n]); drawPeople(); drawCrew(); } };
  };
  pplBox.onchange = e => { if (e.target.dataset.pos !== undefined) { setStaffPos(e.target.dataset.pos, e.target.value); drawCrew(); toast('Должность сохранена'); } };
  pplBox.onclick = e => {
    const n = e.target.dataset.pdel;
    if (n === undefined || !confirm(`Удалить «${n}» из списка людей?`)) return;
    removeFromList('staff', n);
    ROLES.forEach(([k]) => { if (crew[k] === n) crew[k] = ''; });
    crew.members = crew.members.map(m => m === n ? '' : m);
    drawPeople(); drawCrew();
  };
  drawTests(); drawCrew(); drawPeople();
  const hasData = it => Object.values(it.values || {}).some(x => String(x).trim()) || it.photos?.length;

  // Приборы: отмечаются сами по видам испытаний, пока человек не поменял выбор вручную
  // Приборы по умолчанию не выбраны: исполнитель отмечает их сам (ПСГИ-022, ПСГИ-023). Подбор по испытаниям — только по кнопке.
  let allDevs = [], devAuto = false;
  const devSel = new Set(t.devices || []);
  const devBox = $('#devBox'), devHint = $('#devHint');
  const autoPick = () => devicesForTypes(allDevs, items.map(i => i.type).filter(Boolean)).map(devLabel);
  const drawDevs = () => {
    if (devAuto) { devSel.clear(); autoPick().forEach(n => devSel.add(n)); }
    const names = [...new Set([...allDevs.map(devLabel), ...devSel])];
    devHint.innerHTML = !allDevs.length ? 'Приборов нет. Добавьте их в разделе «Приборы».'
      : devAuto ? 'Отмечены сами по выбранным испытаниям. Можно поменять.'
      : `${devSel.size ? 'Выбраны вручную.' : 'Необязательно: монтёр выберет приборы сам.'} <button type="button" class="linkish" id="devReauto">Подобрать по испытаниям</button>`;
    devBox.innerHTML = names.map(n => {
      const d = allDevs.find(x => devLabel(x) === n), [c, st] = d ? verState(d) : [];
      return `<label class="cl-row ${devSel.has(n) ? 'on' : ''}"><span class="cl-check"><input type="checkbox" data-dev="${esc(n)}" ${devSel.has(n) ? 'checked' : ''}><span>${esc(n)}
        ${d?.roles?.length ? `<small class="dev-r">${d.roles.map(devRoleName).join(', ')}</small>` : ''}
        ${c === 'bad' || c === 'warn' ? `<small class="dev-bad ${c}">${esc(st)}</small>` : ''}</span></span></label>`;
    }).join('');
    const ra = $('#devReauto'); if (ra) ra.onclick = () => { devAuto = true; drawDevs(); };
  };
  devBox.onchange = e => {
    const n = e.target.dataset.dev; if (n === undefined) return;
    devAuto = false; e.target.checked ? devSel.add(n) : devSel.delete(n); drawDevs();
  };
  docsAll().then(all => { allDevs = all.filter(d => d.kind === 'device').sort((a, b) => a.name.localeCompare(b.name, 'ru')); drawDevs(); });

  if ($('#addTest')) $('#addTest').onclick = () => { items.push({ type: '', values: {}, photos: [] }); drawTests(); };
  $('#workComplex').onchange = () => {
    if ($('#workComplex').value !== 'ktpn') return;
    for (const type of KTPN_TYPES) if (!items.some(i => i.type === type)) items.push({ type, values: {}, photos: [] });
    for (let i = items.length - 1; i >= 0; i--) if (!items[i].type) items.splice(i, 1);
    drawTests(); drawDevs();
  };
  for (const button of editorForm.querySelectorAll('[data-work-pick]')) button.onclick = () => {
    const type = button.dataset.workPick;
    if (type === '__ktpn') {
      $('#workComplex').value = 'ktpn';
      $('#workComplex').onchange();
      return;
    }
    const picked = items.findIndex(item => item.type === type);
    if (picked >= 0) {
      // Повторное нажатие снимает выбор.
      if (hasData(items[picked]) && !confirm('В этом протоколе уже есть данные. Убрать эту работу вместе с ними?')) return;
      items.splice(picked, 1); drawTests(); drawDevs(); return;
    }
    const empty = items.find(item => !item.type);
    if (empty) empty.type = type;
    else items.push({ type, values: {}, photos: [] });
    drawTests();
    drawDevs();
  };
  testsBox.onclick = e => {
    const i = e.target.dataset.tdel;
    if (i === undefined) return;
    if (hasData(items[i]) && !confirm('В этом протоколе уже есть данные. Убрать испытание вместе с ними?')) return;
    items.splice(+i, 1); drawTests(); drawDevs();
  };
  testsBox.onchange = e => {
    const i = e.target.dataset.ti;
    if (i === undefined) return;
    if (e.target.value === '__ktpn') { $('#workComplex').value = 'ktpn'; $('#workComplex').onchange(); return; }
    if (e.target.value === items[i].type) return;
    if (hasData(items[i]) && !confirm('Сменить вид испытания? Заполненный вариант будет сохранён, его можно восстановить обратным выбором.')) { drawTests(); return; }
    items[i] = changeItemType(items[i], e.target.value);
    drawWorkChoices();
    drawDevs();
  };
  // Выбор человека; «+ Новый человек…» спрашивает фамилию и добавляет в список
  crewBox.onchange = async e => {
    const s = e.target;
    let val = s.value;
    if (val === '__new') {
      val = (await askText('Новый человек', '', '', 'Фамилия и инициалы') || '').trim();
      if (!val) { drawCrew(); return; }
      addStaff([val]);
      drawPeople();
      if (s.dataset.role === 'respHead' && !staffForCrewField('respHead').includes(val)) {
        toast('Укажи должность начальника или мастера в списке людей.');
        drawCrew();
        return;
      }
    }
    if (s.dataset.role) crew[s.dataset.role] = val;
    if (s.dataset.mi !== undefined) crew.members[+s.dataset.mi] = val;
    drawCrew();
  };
  crewBox.onclick = e => {
    const i = e.target.dataset.mdel;
    if (i === undefined) return;
    crew.members.splice(+i, 1); drawCrew();
  };

  // Заявка, открытая с карточки куста
  const pre = sessionStorage.getItem('prefillObject');
  if (pre && !id) { sessionStorage.removeItem('prefillObject'); const o = JSON.parse(pre), f = $('#ef'); f.object.value = o.object; if (!f.address.value) f.address.value = o.address; }
  // Объект: подсказки из справочника, кустов и прошлых заявок; выбор подставляет адрес
  dbAll().then(all => {
    const book = objBook();
    for (const k of kusty()) if (!book['Куст ' + k.name]) book['Куст ' + k.name] = { address: k.field || '', equipment: '' };
    for (const x of all) if (x.object && !book[x.object] && !(jget('objHidden', []).includes(x.object))) book[x.object] = { address: x.address || '', equipment: x.equipment || '' };
    const f = $('#ef'); if (!f) return;
    attachSuggest(f.object, () => Object.keys(book).filter(n => !jget('objHidden', []).includes(n)).sort((a, b) => a.localeCompare(b, 'ru', { numeric: true })), n => {
      const b = book[n] || {};
      if (b.address && !f.address.value) f.address.value = b.address;
      if (b.equipment && !f.equipment.value) f.equipment.value = b.equipment;
    }, n => { const bk = objBook(); delete bk[n]; lsSet('objBook', JSON.stringify(bk)); delete book[n]; lsSet('objHidden', JSON.stringify([...jget('objHidden', []), n])); });
  });
  $('#ef').onsubmit = async e => {
    e.preventDefault();
    if (staged && editorStep !== 3) return;
    const fd = Object.fromEntries(new FormData(e.target));
    const goodItems = items.filter(i => i.type);
    if (!goodItems.length) { toast('Выберите хотя бы одно испытание'); return; }
    if (!fd.object.trim()) { toast('Укажите объект'); e.target.object.focus(); return; }
    crew.members = crew.members.filter(Boolean);
    const all = await dbAll();
    const nextNo = 'З-' + (Math.max(100, ...all.map(x => parseInt(String(x.number).replace(/\D/g, '')) || 0)) + 1);
    const typesChanged = !old || old.items.map(i => i.type).join() !== goodItems.map(i => i.type).join();
    const latest = id ? await dbGet(id) : null;
    if (latest) mergeUnchangedItems(items, old, latest);
    const saved = {
      ...(latest || old || { id: 't' + Date.now(), number: nextNo, created: Date.now(), status: 'new', briefing: { checked: [] } }),
      object: fd.object.trim(), address: fd.address.trim(), equipment: fd.equipment.trim(), date: fd.date, comment: fd.comment.trim(),
      testPlace: fd.testPlace.trim(), ...Object.fromEntries(protocolConditionFields.map(([key])=>[key,fd[key]])),
      items: goodItems, crew, devices: [...devSel], devAuto, siteId: fd.siteId || ''
    };
    saved.complex = $('#workComplex').value;
    if (canEditSafety) {
      const selection = selectedSafety();
      if (selection.join() !== previousSafetyIds.join()) {
        saved.safetyBrief = snapshotSafety(selection, saved.safetyBrief);
      }
    }
    if (!old || JSON.stringify(crew) !== JSON.stringify(old.crew)) saved.assignedElectrician = crew.members[0] || crew.foreman || '';
    if (latest && typesChanged) await docPut({id: 'revision-' + crypto.randomUUID(), kind: 'task_revision', created: Date.now(), task: latest});
    saved.createdBy ||= me(); saved.createdByRole ||= role;
    // В каждый протокол — только подходящие этому испытанию приборы (если там ещё пусто)
    for (const it of goodItems) {
      it.values = it.values || {};
      if (rowsOf(it.values, 'devices').length) continue;
      const roles = rolesForType(WORK_TYPES[it.type]);
      const fit = [...devSel].filter(n => { const d = allDevs.find(x => devLabel(x) === n); return !d?.roles?.length || d.roles.some(r => roles.includes(r)); });
      if (fit.length) it.values.devices = fit.map(name => ({ name }));
    }
    if (typesChanged && saved.status === 'new') saved.briefing = { checked: [] };
    const book = objBook(); book[saved.object] = { address: saved.address, equipment: saved.equipment }; lsSet('objBook', JSON.stringify(book));
    addStaff(crewNames(saved));
    await dbPut(saved);
    draftClosed=true;await draftSaving;await docDel(draftKey);
    toast(id ? 'Заявка сохранена' : 'Заявка создана');
    if (!id) notify(`Новая заявка ${saved.number}`, `${saved.object}${saved.date ? ', ' + fmtDate(saved.date) : ''}`, `/e/task/${saved.id}`);
    goHash(id ? back : `/${role}`);
  };
  let draftSaving=Promise.resolve(),draftClosed=false,lastDraft='';
  const persistDraft=()=>{
    if(draftClosed)return;
    const form=$('#ef');if(!form)return;
    const fields=Object.fromEntries(new FormData(form));
    if(!items.some(item=>item.type)&&![fields.object,fields.address,fields.equipment,fields.comment,fields.testPlace,...protocolConditionFields.map(([key])=>fields[key])].some(Boolean)&&!crew.members.some(Boolean)&&!crew.respHead&&!crew.foreman&&!selectedSafety().length&&!editDraft&&!lastDraft)return;
    const snapshot={id:draftKey,role,owner:me()||'',taskId:id||null,form:fields,items:structuredClone(items),crew:structuredClone(crew),devices:[...devSel],devAuto,complex:$('#workComplex').value,safetyIds:selectedSafety()};
    const serialized=JSON.stringify(snapshot);if(serialized===lastDraft)return;lastDraft=serialized;
    const status=$('#editorDraftStatus');if(status)status.textContent='Сохраняем черновик…';
    draftSaving=draftSaving.catch(()=>{}).then(()=>saveEditorDraft(snapshot));
    draftSaving.then(()=>{if(status?.isConnected)status.textContent='Черновик сохранён · '+new Date().toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});}).catch(()=>{lastDraft='';if(status?.isConnected)status.textContent='Не удалось сохранить черновик. Проверь свободное место.';});
  };
  editorForm.addEventListener('input',persistDraft);
  editorForm.addEventListener('change',()=>queueMicrotask(persistDraft));
  editorForm.addEventListener('click',()=>queueMicrotask(persistDraft));
  $('#editorSite').onchange=()=>{const site=kusty().find(k=>k.id===$('#editorSite').value);if(site){editorForm.elements.object.value=site.name;editorForm.elements.address.value=site.field||editorForm.elements.address.value;}persistDraft();};
  $('#editorAddSite').onclick=async()=>{const site=await createSite();if(site){$('#editorSite').innerHTML=taskSiteOptions(site.id);editorForm.elements.object.value=site.name;persistDraft();}};
}

// ---------- Техника безопасности (ПОТЭЭ) ----------
let tbQuery = '';
function viewTB() {
  header('Техника безопасности', '/e');
  app.innerHTML = `
    <div class="card"><h2>Правила по охране труда при эксплуатации электроустановок</h2>
      <p class="meta">${esc(POTEE.source)}. Работает без интернета.</p></div>
    <input id="tbSearch" type="search" placeholder="Поиск по тексту Правил" value="${esc(tbQuery)}" autocomplete="off">
    <div class="gap"></div>
    <div id="tbList"></div>`;
  const list = $('#tbList'), inp = $('#tbSearch');
  const render = () => {
    tbQuery = inp.value.trim();
    if (tbQuery.length < 3) {
      list.innerHTML = `<div class="card">
        <a class="tb-row" href="#/e/tb/groups"><b>Прил. 1.</b> Группы по электробезопасности и условия их присвоения</a>
        ${POTEE.chapters.map((c, i) => `<a class="tb-row" href="#/e/tb/${i}"><b>${c.n}.</b> ${esc(c.t)}</a>`).join('')}</div>`;
      return;
    }
    const q = tbQuery.toLowerCase(), found = [];
    POTEE.chapters.forEach((c, ci) => c.p.forEach(p => { if (found.length < 60 && p.toLowerCase().includes(q)) found.push([ci, p]); }));
    list.innerHTML = found.length
      ? `<p class="meta">Найдено: ${found.length}${found.length === 60 ? '+ (уточните запрос)' : ''}</p><div class="gap"></div>` +
        found.map(([ci, p]) => `<a class="card task" href="#/e/tb/${ci}/${encodeURIComponent((p.match(/^(\d+\.\d+)\./) || [])[1] || '')}">
          <div class="top-line"><span>Глава ${POTEE.chapters[ci].n}</span></div><div class="tb-snip">${mark(p, tbQuery)}</div></a>`).join('')
      : '<div class="card meta">Ничего не найдено.</div>';
  };
  inp.addEventListener('input', render);
  render();
}
// Подсвечивает найденное слово в тексте
function mark(text, q) {
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return esc(text.slice(0, 300));
  const from = Math.max(0, i - 120), to = Math.min(text.length, i + q.length + 180);
  return (from ? '…' : '') + esc(text.slice(from, i)) + '<mark>' + esc(text.slice(i, i + q.length)) + '</mark>' +
    esc(text.slice(i + q.length, to)) + (to < text.length ? '…' : '');
}
function viewTBChapter(i, point) {
  const c = POTEE.chapters[i];
  if (!c) { goHash('/e/tb'); return; }
  header(`ПОТЭЭ, глава ${c.n}`, '/e/tb');
  const prev = POTEE.chapters[i - 1], next = POTEE.chapters[+i + 1];
  app.innerHTML = `<div class="card tb-text"><h2>${c.n}. ${esc(c.t)}</h2>
    ${c.p.map(p => {
      const m = p.match(/^(\d+\.\d+)\.\s/);
      return `<p ${m ? `id="pt-${m[1]}"` : ''}>${m ? `<b>${m[1]}.</b> ${esc(p.slice(m[0].length))}` : esc(p)}</p>`;
    }).join('')}</div>
    <div class="tb-nav">
      ${prev ? `<a class="btn ghost" href="#/e/tb/${+i - 1}">‹ Глава ${prev.n}</a>` : '<span></span>'}
      ${next ? `<a class="btn ghost" href="#/e/tb/${+i + 1}">Глава ${next.n} ›</a>` : '<span></span>'}
    </div>`;
  if (point) {
    const el = document.getElementById('pt-' + decodeURIComponent(point));
    if (el) { el.classList.add('hl'); setTimeout(() => { el.scrollIntoView({ block: 'center' }); }, 50); }
  }
}
function viewTBGroups() {
  header('Группы по электробезопасности', '/e/tb');
  const a = POTEE.app1;
  app.innerHTML = `<div class="card"><h2>${esc(a.t)}</h2>
    <p class="meta">Минимальный стаж работы в предыдущей группе, месяцев.</p></div>
    ${a.groups.map(g => `<div class="card tb-text"><h3>Группа ${g.g}</h3>
      ${g.g === 'II' ? '<p class="meta">Стаж не требуется.</p>' : `<table class="res">${a.cols.map((col, k) =>
        `<tr><td>${esc(col)}</td><td>${g.stazh[k] === '-' ? '—' : esc(g.stazh[k]) + ' мес.'}</td></tr>`).join('')}</table>`}
      <h3 style="margin-top:14px">Требования к персоналу</h3>
      ${g.req.map(r => `<p>${esc(r)}</p>`).join('')}</div>`).join('')}`;
}

// ---------- Начальник ----------
function bossStatus(t) {
  if (t.status === 'returned') return STATUS.returned;
  if (t.status === 'new') return ['Новая', 'st-new'];
  if (t.status === 'sent') return t.outcome === 'notdone' ? ['Работа не выполнялась', 'st-not'] : t.acceptedAt ? STATUS.accepted : ['На проверке', 'st-sent'];
  return ['В работе', 'st-draft'];
}

const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
function bossCard(t) {
  const [sl, sc] = bossStatus(t);
  const notOk = t.status === 'sent' && t.outcome !== 'notdone' && t.items.some(i => !i.skip && i.values.conclusion && !isFit(i.values));
  return `<a class="card task" href="#/b/task/${t.id}">
    <div class="top-line"><span>${esc(t.number)} · ${fmtDate(t.date)}</span>
      <span>${notOk ? '<span class="badge st-pending">Не годна</span> ' : ''}<span class="badge ${sc}">${sl}</span></span></div>
    <div class="obj">${esc(t.object)}</div>
    <p class="meta">${esc(crewNames(t).join(', ') || 'Исполнители не назначены')}</p>${testsHTML(t)}</a>`;
}
// Архив: папки по годам, внутри — по месяцам
function archiveHTML(tasks) {
  const list = tasks.filter(t => t.archived);
  if (!list.length) return '<div class="card meta">В архиве пока пусто. Выполненную заявку можно отправить в архив кнопкой «В архив».</div>';
  const when = t => new Date(t.sentAt || t.date || t.created);
  const years = {};
  for (const t of list) { const d = when(t); ((years[d.getFullYear()] ||= {})[d.getMonth()] ||= []).push(t); }
  return Object.keys(years).sort((a, b) => b - a).map((y, yi) => `<details class="folder" ${yi === 0 ? 'open' : ''}><summary>📁 ${y} <span>${Object.values(years[y]).flat().length}</span></summary>
    ${Object.keys(years[y]).sort((a, b) => b - a).map(m => `<details class="folder sub"><summary>📂 ${MONTHS[m]} <span>${years[y][m].length}</span></summary>
      ${years[y][m].map(bossCard).join('')}</details>`).join('')}</details>`).join('');
}

async function viewBossList() {
  header('Заявки и протоколы', '/');
  const all = (await dbAll()).sort(byNew);
  const secHTML = await sectionsHTML('b');
  app.innerHTML = `
    ${secHTML}
    <a class="btn accent" href="#/b/new">+ Новая заявка</a><div class="gap"></div>${notifyBtnHTML()}
    <div class="card"><h3>Журналы и СИЗ</h3><div class="tiles">${Object.entries(REGISTERS).map(([kind,title]) => tile('#/b/registers/' + kind, 'permit', title)).join('')}</div></div>
    ${filterHTML(filterB, all, true)}
    ${filterB === 'archive' ? archiveHTML(all) : (applyFilter(all, filterB).map(bossCard).join('') || '<div class="card meta">Здесь заявок нет.</div>')}`;
  bindNotifyBtn();
  app.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => { filterB = b.dataset.filter; router(); });
}

// Строки отчёта для списка с галочками и таблицы
function listRows(f, v, r) {
  const rows = rowsOf(v, f.id);
  if (f.type === 'checklist') return rows.map((x, i) => [x.name, (f.cols || []).map(c => x[c.id] ? `${c.label.replace(/,.*/, '')} = ${x[c.id]}${/,/.test(c.label) ? ' ' + c.label.split(', ')[1] : ''}` : '').filter(Boolean).join('; ') || '✓', `${f.id}|${i}|${(f.cols || [])[0]?.id}`]);
  return rows.map((x, i) => [[x.panel, x.qf].filter(Boolean).join(', ') || `Строка ${i + 1}`,
    [x.ch && x.in ? `${x.ch}${x.in} А` : '', r[`${f.id}|${i}|ireq`]?.value ? `Iкз треб. = ${r[`${f.id}|${i}|ireq`].value} А` : '', x.z ? `Z = ${x.z} Ом` : '', r[`${f.id}|${i}|ik`]?.value ? `Iкз = ${r[`${f.id}|${i}|ik`].value} А` : ''].filter(Boolean).join(', '), `${f.id}|${i}|ik`]);
}
function protocolHTML(it, k, n, inner) {
  if (it.skip) return `<div class="proto-block"><div class="card proto-head"><span class="meta">Протокол ${k + 1} из ${n} · ${esc(typeCode(it.type))}</span>
    <h3>${esc(typeName(it.type))}</h3></div><div class="banner warn">Испытание не проводилось. Причина: ${esc(it.reason)}</div></div>`;
  const wt = WORK_TYPES[it.type], v = it.values, r = wt.check(v);
  const markOk = id => r[id] && r[id].ok != null ? `<span class="${r[id].ok ? 'mark-ok' : 'mark-bad'}" title="${esc(r[id].msg)}">${r[id].ok ? '✓' : '✗'}</span>` : '';
  const secs = wt.form.filter(sec => secVisible(sec, v) && !(inner && (sec === wt.form[0] || sec.title === 'Заключение'))).map(sec => {
    const rows = expand(sec.fields, v).flatMap(f => {
      if (f.type === 'calc') return r[f.id]?.value ? [[f.label, r[f.id].value, f.id]] : [];
      if (f.type === 'location') return v.latitude && v.longitude ? [['Координаты', `${v.latitude}, ${v.longitude}`, 'latitude']] : [];
      if (f.type === 'checklist' || f.type === 'table') return listRows(f, v, r);
      if (!f.id && f.type !== 'row') return [];
      const list = f.type === 'row' ? rowChildren(f) : [f];
      return list.filter(x => String(v[x.id] ?? '').trim()).map(x => [x.label, measurementText(x, v), x.id]);
    });
    if (!rows.length) return '';
    return `<div class="${inner ? 'pres' : 'card'}"><h3>${esc(sec.title)}</h3><table class="res">${rows.map(([l, val, id]) =>
      `<tr><td>${esc(l)}</td><td>${esc(val)}</td><td>${markOk(id)}</td></tr>`).join('')}</table></div>`;
  }).join('');
  if (inner) return secs;
  const reasons = reasonsOf(wt, v, r);
  return `<div class="proto-block">
    <div class="card proto-head"><span class="meta">Протокол ${k + 1} из ${n} · ${esc(typeCode(it.type))}</span>
      <h2>Протокол № ${esc(v.proto_no || '—')}${v.proto_date ? ' от ' + fmtDate(v.proto_date) : ''}</h2>
      <p class="meta">${esc(typeName(it.type))}${v.mode ? ' · ' + esc(optText({ options: MODES }, v.mode)) : ''}</p></div>
    ${reasons.length ? reasonsHTML(reasons) : `<div class="banner ok">Все проверенные значения в норме.</div>`}
    ${secs}<div class="card"><h3>Фото с объекта</h3>${photosHTML(it.photos, true)}</div></div>`;
}

// ---------- Протокол как на бумаге (лист А4) ----------
// Шапка организации, методики и тексты пунктов хранятся только на этом телефоне (сайт открыт всем — в код их не пишем)
const BLANK_DEF = {
  org: '', lab: '', checkerPos: 'Начальник ПС ГИ', checker: '', approved: '',
  p2: 'Протокол распространяется только на испытанное (измеренное) оборудование.',
  p3: 'Протокол не может быть полностью или частично перепечатан без разрешения электролаборатории.',
  p7: 'На каждом листе протокола ставится печать.',
  methods: { '1.8.39': '№ 22', '1.8.16': '№ 4', '1.8.22': '№ 8', '1.8.19': '№ 7', '1.8.40': '№ 23', '1.8.31': '№ 15', '1.8.18': '№ 6', '1.8.17': '№ 5', '1.8.30': '№ 14', '1.8.15': '№ 3' }
};
function blank() { let b = {}; try { b = JSON.parse(lsGet('blank') || '{}'); } catch (e) {} return { ...BLANK_DEF, ...b, methods: { ...BLANK_DEF.methods, ...(b.methods || {}) } }; }
const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const longDate = d => { if (!d) return '«___» __________ 20__ г.'; const x = new Date(d); return `«${String(x.getDate()).padStart(2, '0')}» ${MONTHS_GEN[x.getMonth()]} ${x.getFullYear()} г.`; };
const blankOr = (val, hint) => val ? esc(val) : `<span class="empty-set">${hint}</span>`;
// Поля раздела (для норм в таблице «Показатели и нормативные данные»)
const secIds = (sec, v) => expand(sec.fields, v).flatMap(f => f.type === 'row' ? f.fields.map(c => c.id) : [f.id]).filter(Boolean);
function normText(sec, v, r) {
  const ids = secIds(sec, v), out = new Set();
  for (const [k, x] of Object.entries(r)) {
    if (!ids.includes(k) && !ids.includes(k.split('|')[0])) continue;
    const m = String(x.msg || '').match(/норм[аы]\s+([^;(]+)/i);
    if (m) out.add(m[1].replace(/^(не более|не менее)?\s*/, (a) => a).trim());
  }
  return [...out].slice(0, 3).join('; ');
}
function paperHTML(t, it, k) {
  if (!it.skip && WORK_TYPES[it.type]) autoConclusion(WORK_TYPES[it.type], it.values);
  const b = t.protocolBlank || blank(), wt = WORK_TYPES[it.type], v = protocolValues(t,it.values), r = wt.check(v);
  const N = typeof NORMS !== 'undefined' ? NORMS[wt.code] : null;
  // Пункт НД: по выбранному виду испытаний; если вид не выбран — оба документа
  const ndRef = sec => {
    if (!sec.ref) return '';
    const ri = N?.map[sec.ref - 1], rd = ri >= 0 ? `РД 34.45-51.300-97 п. ${N.rd[ri].n}` : '', pue = `ПУЭ п. ${wt.code}, пункт ${sec.ref}`;
    return isRD(v) ? rd || pue : pue;
  };
  const ndVal = sec => (typeof sec.nd === 'function' ? sec.nd(v) : sec.nd) || normText(sec, v, r) || 'по инструкции завода-изготовителя';
  const secs = wt.form.filter(sec => sec.ref && secVisible(sec, v));
  const ndRows = secs.map(sec => [sec.title.replace(/^\d+\.\s*/, ''), ndRef(sec), ndVal(sec)]);
  // Результаты — те же строки, что в кратком отчёте
  const results = protocolHTML({...it,values:v}, k, t.items.length, true);
  const devs = rowsOf(v, 'devices');
  const recs = paperDevices || [];
  const devRows = devs.map(x => { const d = recs.find(d => devLabel(d) === x.name) || {};
    return [d.name || x.name, d.no || '', d.range || '', d.acc || '', d.cert || '', [d.date && fmtDate(d.date), d.next && fmtDate(d.next)].filter(Boolean).join(' / ')]; });
  const people = crewNames(t);
  const climate = [
    ['temp_air','температура воздуха','°C'],
    ['humidity','влажность','%'],
    ['pressure','давление','мм рт. ст.']
  ].filter(([key])=>String(v[key]??'').trim()).map(([key,label,unit])=>`${label} ${v[key]} ${unit}`).join(', ');
  const eq = [v.tr_type, v.m_type, v.vb_type, v.cab_mark, v.eq_type].find(Boolean) || '';
  const reasons = reasonsOf(wt, v, r);
  return `<div class="paper">
    <div class="ph-top"><div class="ph-org">${b.org ? esc(b.org).replace(/\n/g, '<br>') : '<span class="empty-set">Шапка организации — заполните в разделе «Бланк протокола»</span>'}
      ${b.lab ? '<br>' + esc(b.lab).replace(/\n/g, '<br>') : ''}</div>
      <div class="ph-obj">Объект: <b>${esc(t.object)}</b>${t.address ? '<br>' + esc(t.address) : ''}</div></div>
    <p>Дата испытания (измерения): ${longDate(v.proto_date || t.date)}</p>
    <h2 class="pc">ПРОТОКОЛ № ${blankOr(v.proto_no, '____')}</h2>
    <p class="pc"><b>${esc(wt.title)}</b>${eq ? '<br>' + esc(eq) + (v.serial ? ', зав. № ' + esc(v.serial) : '') : ''}</p>
    <ol class="pp">
      <li>Место проведения испытаний: ${blankOr(v.place || t.address || t.object, '________')}</li>
      ${v.item_object ? `<li>Объект испытаний: ${esc(v.item_object)}</li>` : ''}
      <li>${esc(b.p2)}</li>
      <li>${esc(b.p3)}</li>
      <li>Цель испытаний: ${v.mode ? esc(optText({options: MODES}, v.mode)) : '<span class="empty-set">не выбрана</span>'}.</li>
      <li>Климатические условия: ${climate || '<span class="empty-set">не указаны</span>'}.</li>
      <li>Испытания выполнены в соответствии с Методикой ${blankOr(b.methods[wt.code], '№ __')}${b.approved ? ', ' + esc(b.approved) : ''}.</li>
      <li>${esc(b.p7)}</li>
    </ol>
    <h3 class="pc">Показатели и нормативные данные</h3>
    <div class="ptbl"><table><tr><th>Наименование показателя</th><th>№ пункта НД на требование</th><th>Значение показателя по НД</th></tr>
      ${ndRows.map(x => `<tr>${x.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table></div>
    <h3 class="pc">Результаты испытаний (измерений)</h3>
    ${results}
    <h3 class="pc">Перечень применяемых средств измерения и испытательного оборудования</h3>
    <div class="ptbl"><table><tr><th>Наименование</th><th>Зав. №</th><th>Диапазон</th><th>Точность</th><th>Свидетельство №</th><th>Поверка (послед. / очередн.)</th></tr>
      ${devRows.map(x => `<tr>${x.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('') || '<tr><td colspan="6">Приборы не отмечены</td></tr>'}</table></div>
    ${wt.form.includes(CONCLUSION) ? `<h3 class="pc">Заключение</h3>
    <p>${esc(eq ? eq + ': ' : '')}${v.conclusion ? esc(v.conclusion.toLowerCase().replace(/^./, c => c.toUpperCase())) : '<span class="empty-set">не указано</span>'}.</p>` : ''}
    ${reasons.length ? `<ol class="pr">${reasons.map(x => `<li>${esc(x.what)} (${esc(x.ref)}).${x.need ? ' Требуется: ' + esc(x.need) + '.' : ''}</li>`).join('')}</ol>` : ''}
    ${v.notes ? `<p>Замечания: ${esc(v.notes)}</p>` : ''}
    <div class="signs-block"><p><b>Испытания (измерения) производили:</b></p>
      ${people.map(n => `<div class="sg"><span>${esc(staffPos(n) || 'Электромонтёр')}</span><span class="sg-line"></span><span>${esc(n)}</span></div>`).join('') || '<div class="sg"><span>________</span><span class="sg-line"></span><span>________</span></div>'}
      <p class="mt"><b>Протокол проверил:</b></p>
      <div class="sg"><span>${esc(b.checkerPos)}</span><span class="sg-line"></span><span>${blankOr(b.checker, '________')}</span></div></div>
    <div class="pfoot">№ протокола: ${esc(v.proto_no || '____')} · Лист 1 · Всего листов 1</div>
  </div>`;
}
let paperDevices = [], bossView = lsGet('bossView') || 'paper';
async function loadPaperDevices() { paperDevices = (await docsAll()).filter(d => d.kind === 'device'); }
async function viewPaper(id, kk) {
  const t = await dbGet(id);
  if (!t) { goHash('/e'); return; }
  const k = Math.min(Math.max(0, +kk || 0), t.items.length - 1);
  header('Вид протокола', `/e/task/${id}/form/${k}`);
  await loadPaperDevices();
  const it = t.items[k];
  app.innerHTML = (it.skip ? '<div class="banner warn">Это испытание не выполнялось.</div>' : paperHTML(t, it, k)) +
    shareBtnHTML() + '<div class="gap"></div><button class="btn no-print" onclick="window.print()">Печать или сохранить в PDF</button>';
  app.querySelector('[data-share]').onclick = () => shareProtocol(t);
}
// Настройки бланка
function viewSettings() {
  header('Бланк протокола', '/b');
  const b = blank();
  const typeList = Object.values(WORK_TYPES).sort((a, b) => a.code.localeCompare(b.code, 'ru', { numeric: true }));
  app.innerHTML = `<form class="card" id="bf">
    <p class="meta">Эти данные хранятся только на этом телефоне и подставляются в шапку и подписи протокола.</p>
    <label class="field"><span class="lbl">Шапка организации (каждая строка — отдельно)</span><textarea name="org" rows="5">${esc(b.org)}</textarea>
      <span class="hint">Организация, управление, служба, адрес, телефон.</span></label>
    <label class="field"><span class="lbl">Свидетельство о регистрации электролаборатории</span><textarea name="lab" rows="2">${esc(b.lab)}</textarea></label>
    <label class="field"><span class="lbl">Кем утверждены методики</span><input name="approved" value="${esc(b.approved)}" autocomplete="off">
      <span class="hint">Например: утверждённой главным инженером … (ФИО)</span></label>
    <h3 class="mt">Протокол проверил</h3>
    <label class="field"><span class="lbl">Должность</span><input name="checkerPos" value="${esc(b.checkerPos)}" autocomplete="off"></label>
    <label class="field"><span class="lbl">Фамилия и инициалы</span><input name="checker" value="${esc(b.checker)}" autocomplete="off"></label>
    <h3 class="mt">Тексты пунктов</h3>
    <label class="field"><span class="lbl">Пункт 2</span><textarea name="p2" rows="2">${esc(b.p2)}</textarea></label>
    <label class="field"><span class="lbl">Пункт 3</span><textarea name="p3" rows="2">${esc(b.p3)}</textarea></label>
    <label class="field"><span class="lbl">Пункт 7</span><textarea name="p7" rows="2">${esc(b.p7)}</textarea></label>
    <h3 class="mt">Номера методик</h3>
    ${typeList.map(w => `<label class="field"><span class="lbl">${esc(w.short)}</span><input data-method="${w.code}" value="${esc(b.methods[w.code] || '')}" placeholder="№ … «название»" autocomplete="off"></label>`).join('')}
    <button class="btn accent" type="submit">Сохранить</button></form>`;
  $('#bf').onsubmit = e => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    const methods = {};
    app.querySelectorAll('[data-method]').forEach(i => { methods[i.dataset.method] = i.value.trim(); });
    lsSet('blank', JSON.stringify({ ...fd, methods }));
    toast('Бланк сохранён'); goHash('/b');
  };
}

async function viewBossTask(id, kk) {
  const t = await dbGet(id);
  if (!t) { goHash('/b'); return; }
  const n = t.items.length, k = Math.min(Math.max(0, +kk || 0), Math.max(0, n - 1));
  header(`Заявка ${t.number}`, '/b');
  const [sl, sc] = bossStatus(t);
  const info = `<div class="card task-summary">
    <div class="top-line"><span>Заявка ${esc(t.number)} от ${fmtDate(t.date)}</span><span class="badge ${sc}">${sl}</span></div>
    <div class="obj">${esc(t.object)}</div>
    <p class="meta">${t.address ? 'Адрес: ' + esc(t.address) + '<br>' : ''}${permitHTML(t)}${t.equipment ? 'Оборудование: ' + esc(t.equipment) + '<br>' : ''}
    ${crewHTML(t)}<br>Инструктаж: ${t.briefing.at ? fmtDT(t.briefing.at) : 'не пройден'}${t.sentAt ? '<br>Получено: ' + fmtDT(t.sentAt) : ''}
    ${t.comment ? '<br>' + esc(t.comment) : ''}</p>
    ${testsHTML(t)}
    ${t.archived ? '<div class="banner info mt">Заявка в архиве.</div>' : ''}
    <div class="actions no-print">
      <a class="btn ghost small" href="#/b/edit/${id}">✎ Изменить</a>
      <button class="btn ghost small danger" id="delBtn">Удалить</button>
      ${t.status === 'sent' ? `<button class="btn ghost small wide" id="archBtn">${t.archived ? 'Вернуть из архива' : '🗄 В архив'}</button>` : ''}
    </div></div>`;
  let body;
  if (t.status !== 'sent' && t.status !== 'returned') body = `<div class="banner info">Протоколы ещё не получены. Статус: ${sl.toLowerCase()}.</div>`;
  else if (t.outcome === 'notdone') body = `<div class="banner warn">Работа не выполнялась. Причина: ${esc(t.reason)}</div>`;
  else {
    await loadPaperDevices();
    syncConclusions(t);
    body = '';
    const mark = x => x.skip ? '— ' : x.values.conclusion ? (isFit(x.values) ? '✓ ' : '✗ ') : '';
    body = `<div class="chips no-print view-sw"><button class="chip ${bossView !== 'short' ? 'on' : ''}" data-view="paper">Как на бумаге</button><button class="chip ${bossView === 'short' ? 'on' : ''}" data-view="short">Кратко</button></div>` + (n > 1 ? `<div class="subtabs no-print">${t.items.map((x, j) => `<a href="#/b/task/${t.id}/${j}" class="${j === k ? 'active' : ''} ${x.skip ? '' : x.values.conclusion && !isFit(x.values) ? 'bad' : ''}">${mark(x)}${j + 1}. ${esc(typeName(x.type))}</a>`).join('')}</div>
      <p class="meta no-print swipe-tip">Листайте пальцем влево-вправо, чтобы перейти к другому протоколу.</p>` : '') +
      (bossView === 'short' ? protocolHTML(t.items[k], k, n) : (t.items[k].skip ? protocolHTML(t.items[k], k, n)
        : (reasonsOf(WORK_TYPES[t.items[k].type], t.items[k].values).length ? `<div class="no-print">${reasonsHTML(reasonsOf(WORK_TYPES[t.items[k].type], t.items[k].values))}</div>` : '') + paperHTML(t, t.items[k], k))) +
      (n > 1 ? `<div class="tb-nav no-print">${k > 0 ? `<a class="btn ghost" href="#/b/task/${t.id}/${k - 1}">‹ Протокол ${k}</a>` : '<span></span>'}${k < n - 1 ? `<a class="btn ghost" href="#/b/task/${t.id}/${k + 1}">Протокол ${k + 2} ›</a>` : '<span></span>'}</div>` : '') +
      `<button class="btn no-print" onclick="window.print()">Печать или сохранить в PDF</button>`;
    if (n > 1) swipeNav = { prev: k > 0 ? `/b/task/${t.id}/${k - 1}` : null, next: k < n - 1 ? `/b/task/${t.id}/${k + 1}` : null };
  }
  // Когда протоколы получены, инструктаж повторно не выводится (он был при выдаче задания) — ПСГИ-040.
  // Сводка по всем видам работ: что сделано, вывод, «Не проводилось» — ПСГИ-038, ПСГИ-039.
  const received = t.status === 'sent' || t.status === 'returned';
  const summary = received && t.outcome !== 'notdone' ? `<section class="card work-summary no-print"><h3>Выполненные работы</h3><ol>${t.items.map((x, j) => {
    const w = WORK_TYPES[x.type], res = x.skip ? `<b class="txt-warn">Не проводилось</b>${x.reason ? ' — ' + esc(x.reason) : ''}`
      : w?.form.includes(CONCLUSION) ? (x.values.conclusion ? `<b class="${isFit(x.values) ? 'txt-ok' : 'txt-bad'}">${esc(x.values.conclusion)}</b>` : 'заключение не указано') : 'выполнено';
    return `<li><a href="#/b/task/${t.id}/${j}">${esc(typeName(x.type))}</a>${x.values.item_object ? ` · ${esc(x.values.item_object)}` : ''}<br>${res}${x.values.notes ? `<br><small>Замечания: ${esc(x.values.notes)}</small>` : ''}</li>`;
  }).join('')}</ol></section>` : '';
  app.innerHTML = info + (received ? '' : safetyTaskHTML(t)) + summary + body;
  bindSafetyPrint(t);
  app.querySelectorAll('[data-view]').forEach(b => b.onclick = () => { bossView = b.dataset.view; lsSet('bossView', bossView); router(); });
  $('#delBtn').onclick = () => deleteTask(t, '/b');
  const ab = $('#archBtn');
  if (ab) ab.onclick = async () => {
    t.archived = !t.archived; t.archivedAt = t.archived ? Date.now() : null;
    await dbPut(t);
    toast(t.archived ? 'Заявка в архиве' : 'Заявка возвращена из архива');
    goHash('/b');
  };
}

// ---------- Наряды и информация для ознакомления ----------
// Добавляет начальник (текст и файлы), монтёр смотрит. Пока нет сервера, всё хранится на этом телефоне.
const DOC_KINDS = { permit: ['Наряды', 'наряд'], info: ['Информация для ознакомления', 'документ'] };
const readFile = file => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
async function viewDocs(role, kind) {
  const [title, one] = DOC_KINDS[kind] || DOC_KINDS.info;
  header(title, homeOf(role));
  const docs = (await docsAll()).filter(d => d.kind === kind && (role !== 'e' || docForPerson(d, me()))).sort((a, b) => b.created - a.created);
  const people = getStaff().filter(n => !/начальник/i.test(staffPos(n)));
  const infoBadge = d => {
    if (role === 'e') { const done = ackedBy(d, me()), late = !done && d.due && d.due < today();
      return `<span class="badge ${done ? 'st-sent' : late ? 'st-not' : 'st-new'}">${done ? 'Ознакомлен' : late ? 'Срок прошёл' : 'Не прочитано'}</span>`; }
    const n = acksOf(d).filter(a => a.name).length;
    const all = people.length && n >= people.length, late = !all && d.due && d.due < today();
    return `<span class="badge ${all ? 'st-sent' : late ? 'st-not' : 'st-new'}">${late ? 'Срок прошёл · ' : ''}Ознакомились: ${n}${people.length ? ' из ' + people.length : ''}</span>`;
  };
  app.innerHTML = `${role !== 'e' ? `<a class="btn accent" href="#/${role}/docnew/${kind}">+ Добавить ${one}</a><div class="gap"></div>` : ''}
    ${kind === 'info' ? `<div class="quick-directories tiles">${tile('#/'+role+'/instructions', 'book', 'Инструкции по охране труда')}${tile('#/'+role+'/phones', 'phone', 'Телефонный справочник')}</div><div id="quizCard"></div>` : ''}${kind === 'info' && role === 'e' ? '<p class="meta">Откройте каждый документ и нажмите «Ознакомлен».</p><div class="gap"></div>' : ''}
    ${docs.map(d => `<a class="card task" href="#/${role}/doc/${d.id}">
      <div class="top-line"><span>${fmtDate(d.created)}${d.due ? ' · до ' + fmtDate(d.due) : ''}</span>${kind === 'info' ? infoBadge(d) : ''}</div>
      <div class="obj">${esc(d.title)}</div>
      ${d.text ? `<p class="meta">${esc(d.text.slice(0, 140))}${d.text.length > 140 ? '…' : ''}</p>` : ''}
      ${d.files?.length ? `<p class="meta">📎 Файлов: ${d.files.length}</p>` : ''}</a>`).join('') || `<div class="card meta">Пока пусто.${role !== 'e' ? '' : ' Начальник добавит сюда документы.'}</div>`}`;
  const qc = $('#quizCard');
  if (qc) qc.innerHTML = quizCardHTML(role);
}
async function viewDocEdit(kind, id, role = 'b') {
  const old = id ? await docGet(id) : null;
  kind = old?.kind || kind;
  const [title, one] = DOC_KINDS[kind] || DOC_KINDS.info;
  header(old ? 'Изменить' : `Новый ${one}`, `/${role}/docs/${kind}`);
  const files = [...(old?.files || [])];
  app.innerHTML = `<form class="card" id="df" novalidate>
    <label class="field"><span class="lbl">Название <b class="req">*</b></span><input name="title" value="${esc(old?.title)}" autocomplete="off"></label>
    <label class="field"><span class="lbl">Текст</span><textarea name="text" rows="6">${esc(old?.text)}</textarea></label>
    ${kind === 'info' ? `<label class="field"><span class="lbl">Ознакомиться до</span><input type="date" name="due" value="${esc(old?.due)}"></label>` : ''}
    ${kind === 'info' ? `<label class="field"><span class="lbl">Для кого</span><select name="recipient"><option value="">Всем сотрудникам</option>${getStaff().map(n => `<option value="${esc(n)}" ${old?.recipients?.includes(n) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>` : ''}
    <span class="lbl">Файлы (фото, PDF, документы)</span><div id="fl"></div>
    <label class="btn ghost file-btn">📎 Прикрепить файл<input type="file" multiple id="fInp"></label>
    <div class="gap"></div><button class="btn accent" type="submit">Сохранить</button></form>`;
  const fl = $('#fl');
  const draw = () => { fl.innerHTML = files.map((f, i) => `<div class="multi"><span class="fname">📎 ${esc(f.name)}</span><button type="button" class="x" data-fdel="${i}">×</button></div>`).join(''); };
  draw();
  fl.onclick = e => { const i = e.target.dataset.fdel; if (i !== undefined) { files.splice(+i, 1); draw(); } };
  $('#fInp').onchange = async e => {
    for (const file of e.target.files) {
      if (file.size > 15 * 1024 * 1024) { toast(`«${file.name}» больше 15 МБ — слишком большой`); continue; }
      try { files.push({ name: file.name, type: file.type, data: file.type.startsWith('image/') ? await compressPhoto(file) : await readFile(file) }); }
      catch (err) { toast('Не удалось прочитать файл'); }
    }
    e.target.value = ''; draw();
  };
  $('#df').onsubmit = async e => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    if (!fd.title.trim()) { toast('Укажите название'); return; }
    const d = { ...(old || { id: 'd' + Date.now(), kind, created: Date.now() }), title: fd.title.trim(), text: fd.text.trim(), files, due: fd.due || '' };
    if (kind === 'info') d.recipients = fd.recipient ? [fd.recipient] : [];
    if (old && kind === 'info' && (old.text !== d.text || old.files?.length !== files.length)) { d.ackAt = null; d.acks = []; } // изменили — нужно ознакомиться заново
    await docPut(d);
    toast('Сохранено');
    if (!old) notify(kind === 'info' ? 'Новая информация для ознакомления' : 'Новый наряд', d.title, `/e/doc/${d.id}`);
    goHash(`/${role}/docs/${kind}`);
  };
}
// Открыть файл: картинки показываем сразу, остальное — кнопкой
function openFile(f) {
  const bin = atob(f.data.split(',')[1]), arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([arr], { type: f.type || 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url; a.target = '_blank'; a.rel = 'noopener';
  if (!/pdf|image|text/.test(f.type)) a.download = f.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function viewDoc(role, id) {
  const d = await docGet(id);
  if (!d) { goHash('/' + role); return; }
  header(DOC_KINDS[d.kind]?.[0] || 'Документ', `/${role}/docs/${d.kind}`);
  const acks = acksOf(d), staff = getStaff();
  const people = staff.filter(n => !/начальник/i.test(staffPos(n)) && docForPerson(d, n));
  const notYet = people.filter(n => !acks.some(a => a.name === n));
  const late = d.due && d.due < today();
  let ackHTML = '';
  if (d.kind === 'info') {
    // Ознакомился позже срока — помечаем
    const afterDue = a => d.due && new Date(a.at).toISOString().slice(0, 10) > d.due;
    const list = acks.length ? '<ul class="acks">' + acks.map(a => `<li class="${afterDue(a) ? 'txt-bad' : ''}">✓ ${esc(a.name || 'без фамилии')} — ${fmtDT(a.at)}${afterDue(a) ? ' (после срока)' : ''}</li>`).join('') + '</ul>' : '<p class="meta">Пока никто не ознакомился.</p>';
    if (role === 'b' || role === 'm') ackHTML = `<div class="card"><h3>Ознакомились</h3>${list}${notYet.length ? `<h3 class="mt ${late ? 'txt-bad' : ''}">${late ? 'Срок прошёл, не ознакомились' : 'Ещё не ознакомились'}</h3><p>${esc(notYet.join(', '))}</p>` : ''}</div>`;
    else ackHTML = ackedBy(d, me()) && me() ? `<div class="banner ok">${esc(me())}: ознакомлен ${fmtDT(acks.find(a => a.name === me())?.at)}.</div>`
      : `<div class="card"><label class="field"><span class="lbl">Кто ознакомился</span><select id="ackName"><option value="">— выберите себя —</option>${
        staff.map(n => `<option ${n === me() ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>
        <button class="btn accent" id="ackBtn">Ознакомлен</button></div>`;
  }
  app.innerHTML = `<div class="card tb-text"><h2>${esc(d.title)}</h2><p class="meta">${fmtDate(d.created)}${d.due ? ` · <b class="${late ? 'txt-bad' : ''}">ознакомиться до ${fmtDate(d.due)}</b>` : ''}</p>
    ${d.text ? paras(d.text) : ''}
    ${(d.files || []).map((f, i) => f.type?.startsWith('image/') ? `<img class="doc-img" src="${f.data}" alt="${esc(f.name)}">`
      : `<button class="btn ghost small" data-open="${i}">📎 Открыть «${esc(f.name)}»</button>`).join('')}</div>
    ${ackHTML}
    ${role !== 'e' ? `<div class="actions"><a class="btn ghost small" href="#/${role}/docedit/${d.id}">✎ Изменить</a><button class="btn ghost small danger" id="ddel">Удалить</button></div>` : ''}`;
  app.querySelectorAll('[data-open]').forEach(b => b.onclick = () => openFile(d.files[+b.dataset.open]));
  const ack = $('#ackBtn');
  if (ack) ack.onclick = async () => {
    const name = $('#ackName').value;
    if (!name) { toast('Выберите свою фамилию'); return; }
    lsSet('me', name);
    d.acks = [...acksOf(d).filter(a => a.name && a.name !== name), { name, at: Date.now() }]; d.ackAt = null;
    await docPut(d); await counts(); toast('Отмечено: ознакомлен');
    notify(`${name} ознакомился`, `«${d.title}»${d.due && today() > d.due ? ' — после срока' : ''}`, `/b/doc/${d.id}`);
    router();
  };
  const del = $('#ddel');
  if (del) del.onclick = async () => {
    if (!confirm(`Удалить «${d.title}»? Отменить нельзя.`)) return;
    await docDel(d.id); toast('Удалено'); goHash(`/${role}/docs/${d.kind}`);
  };
}

// ---------- Приборы ----------
// Хранятся в том же хранилище, что и документы (kind: 'device'); название попадает в список приборов протокола
const devLabel = d => [d.name, d.no ? '№ ' + d.no : ''].filter(Boolean).join(' ');
async function viewDevices(role) {
  header('Приборы', homeOf(role));
  // Один раз исправляем данные приборов по паспортам и описаниям типа
  if (lsGet('devPresetV') !== '2') {
    lsSet('devPresetV', '2');
    const r = await addPresetDevices();
    if (r.added + r.fixed) toast(`Данные приборов исправлены по паспортам: ${r.added + r.fixed}`);
  }
  const devs = (await docsAll()).filter(d => d.kind === 'device').sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  const known = new Set(devs.map(devLabel));
  const loose = getList('devices').filter(n => !known.has(n));
  const missing = DEVICE_PRESET.filter(p => !known.has(devLabel(p))).length;
  app.innerHTML = `<a class="btn accent" href="#/${role}/device/new">+ Добавить прибор</a><div class="gap"></div>
    ${missing ? `<button class="btn ghost" id="devPreset">Добавить приборы из наших протоколов (${missing})</button><div class="gap"></div>` : ''}
    ${devs.map(d => { const [c, t] = verState(d);
      return `<div class="card dev-c"><button type="button" class="del-x" data-ddel="${d.id}" aria-label="Удалить прибор">${icon('trash')}</button><a class="task" href="#/${role}/device/${d.id}"><div class="top-line"><span>${d.next ? 'Очередная поверка: ' + fmtDate(d.next) : 'Дата поверки не указана'}</span>
        ${c ? `<span class="badge ${c === 'ok' ? 'st-sent' : c === 'warn' ? 'st-pending' : 'st-over'}">${t}</span>` : ''}</div>
        <div class="obj">${esc(devLabel(d))}</div><p class="meta">${[d.range && 'Диапазон: ' + esc(d.range), d.acc && 'Точность: ' + esc(d.acc), d.cert && 'Свидетельство № ' + esc(d.cert)].filter(Boolean).join('<br>')}</p>
        ${d.roles?.length ? `<div class="dev-roles">${d.roles.map(r => `<span>${esc(devRoleName(r))}</span>`).join('')}</div>` : ''}
        ${d.src ? `<p class="meta dev-src">Источник: ${esc(d.src)}</p>` : ''}
        ${d.files?.length ? `<p class="meta">📎 Файлов: ${d.files.length}</p>` : ''}</a></div>`; }).join('') || '<div class="card meta">Приборов пока нет.</div>'}
    ${loose.length ? `<h3 class="mt">Есть в протоколах, но без данных поверки</h3>${loose.map((n, i) => `<div class="card dev-c"><button type="button" class="del-x" data-ldel="${i}" aria-label="Удалить из списка">${icon('trash')}</button><a class="task" href="#/${role}/device/new?${encodeURIComponent(n)}"><div class="obj">${esc(n)}</div><p class="meta">Нажмите, чтобы заполнить</p></a></div>`).join('')}` : ''}`;
  const dp = $('#devPreset');
  if (dp) dp.onclick = async () => { const n = (await addPresetDevices()).added; toast(`Добавлено приборов: ${n}`); counts(); viewDevices(role); };
  app.querySelectorAll('[data-ddel]').forEach(b => b.onclick = async () => {
    const d = devs.find(x => x.id === b.dataset.ddel);
    if (!confirm(`Удалить прибор «${devLabel(d)}»?`)) return;
    removeFromList('devices', devLabel(d)); await docDel(d.id); toast('Прибор удалён'); viewDevices(role);
  });
  app.querySelectorAll('[data-ldel]').forEach(b => b.onclick = () => {
    const n = loose[+b.dataset.ldel];
    if (!confirm(`Убрать «${n}» из списка приборов?`)) return;
    removeFromList('devices', n); toast('Убрано из списка'); viewDevices(role);
  });
}
async function viewDeviceEdit(role, id) {
  const [rid, preset] = String(id).split('?');
  const old = rid !== 'new' ? await docGet(rid) : null;
  header(old ? 'Прибор' : 'Новый прибор', `/${role}/devices`);
  const d = old || { name: preset ? decodeURIComponent(preset) : '', files: [] };
  const files = [...(d.files || [])];
  const fld = (name, label, val, type = 'text', hint = '') => `<label class="field"><span class="lbl">${label}</span><input name="${name}" type="${type}" value="${esc(val)}" autocomplete="off">${hint ? `<span class="hint">${hint}</span>` : ''}</label>`;
  app.innerHTML = `<form class="card" id="vf" novalidate>
    ${fld('name', 'Наименование и тип <b class="req">*</b>', d.name, 'text', 'Например: Мегаомметр Е6-24')}
    ${fld('no', 'Заводской номер', d.no)}
    ${fld('range', 'Диапазон измерений', d.range)}
    ${fld('acc', 'Класс точности, погрешность', d.acc)}
    <span class="lbl">Что измеряет (по этому прибор сам подбирается в заявку)</span>
    <div class="dev-rchk">${DEV_ROLES.map(([k, l]) => `<label class="cl-check"><input type="checkbox" data-droll="${k}" ${(d.roles || []).includes(k) ? 'checked' : ''}><span>${esc(l)}</span></label>`).join('')}</div>
    ${fld('src', 'Откуда данные (паспорт, руководство)', d.src)}
    ${fld('cert', '№ свидетельства о поверке', d.cert)}
    ${fld('date', 'Дата последней поверки', d.date, 'date')}
    ${fld('next', 'Дата очередной поверки', d.next, 'date')}
    <span class="lbl">Свидетельство о поверке (фото, PDF)</span><div id="fl"></div>
    <label class="btn ghost file-btn">📎 Прикрепить файл<input type="file" multiple id="fInp"></label>
    <div class="gap"></div><button class="btn accent" type="submit">Сохранить</button>
    ${old ? '<button type="button" class="btn ghost danger mt" id="vdel">Удалить прибор</button>' : ''}</form>`;
  const fl = $('#fl');
  const draw = () => { fl.innerHTML = files.map((f, i) => `<div class="multi"><button type="button" class="fname linkish" data-fopen="${i}">📎 ${esc(f.name)}</button><button type="button" class="x" data-fdel="${i}">×</button></div>`).join(''); };
  draw();
  fl.onclick = e => {
    const i = e.target.dataset.fdel, o = e.target.closest('[data-fopen]');
    if (i !== undefined) { files.splice(+i, 1); draw(); } else if (o) openFile(files[+o.dataset.fopen]);
  };
  $('#fInp').onchange = async e => {
    for (const file of e.target.files) {
      if (file.size > 15 * 1024 * 1024) { toast(`«${file.name}» больше 15 МБ — слишком большой`); continue; }
      try { files.push({ name: file.name, type: file.type, data: file.type.startsWith('image/') ? await compressPhoto(file) : await readFile(file) }); }
      catch (err) { toast('Не удалось прочитать файл'); }
    }
    e.target.value = ''; draw();
  };
  $('#vf').onsubmit = async e => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    if (!fd.name.trim()) { toast('Укажите наименование'); return; }
    const nd = { ...(old || { id: 'v' + Date.now(), kind: 'device', created: Date.now() }), ...Object.fromEntries(Object.entries(fd).map(([k, x]) => [k, x.trim()])), files,
      roles: [...e.target.querySelectorAll('[data-droll]:checked')].map(c => c.dataset.droll) };
    if (old && devLabel(old) !== devLabel(nd)) removeFromList('devices', devLabel(old));
    if (preset) removeFromList('devices', decodeURIComponent(preset));
    addToList('devices', [devLabel(nd)]);
    await docPut(nd); toast('Прибор сохранён'); goHash(`/${role}/devices`);
  };
  const del = $('#vdel');
  if (del) del.onclick = async () => {
    if (!confirm(`Удалить прибор «${devLabel(old)}»?`)) return;
    removeFromList('devices', devLabel(old));
    await docDel(old.id); toast('Удалено'); goHash(`/${role}/devices`);
  };
}

// ---------- Листание протоколов пальцем влево-вправо ----------
let swipeNav = null, touch0 = null;
document.addEventListener('touchstart', e => {
  const el = e.target;
  touch0 = swipeNav && !el.closest('input, select, textarea, table, .ptbl, .row-wrap, .tbl, .subtabs, .ntbl, pre, .chips, .swipe-row') ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
}, { passive: true });
document.addEventListener('touchend', e => {
  if (!touch0 || !swipeNav) return;
  const dx = e.changedTouches[0].clientX - touch0.x, dy = e.changedTouches[0].clientY - touch0.y;
  const endedInTable = e.target.closest('table, .ptbl, .ntbl, .tbl');
  touch0 = null;
  if (endedInTable) return;
  if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 2) return;
  const to = dx < 0 ? swipeNav.next : swipeNav.prev;
  if (to) goHash(to);
}, { passive: true });

// ---------- Переходы между экранами ----------
function routeCore() {
  const p = (location.hash.slice(1) || '/').split('/').filter(Boolean);
  window.scrollTo(0, 0);
  currentFormId = null; swipeNav = null; app.onchange = null; app.onclick = null;
  if (!p.length) return viewRoles();
  if (p[0] === 'h') {
    if (p[1] === 'docnew') return viewDocEdit(p[2], null, 'h');
    if (p[1] === 'docedit') return viewDocEdit(null, p[2], 'h');
  }
  if (p[0] === 'e' || p[0] === 'b' || p[0] === 'h') {
    if (p[0] !== 'h') lsSet('role', p[0]);
    if (p[1] === 'docs') return viewDocs(p[0], p[2]);
    if (p[1] === 'doc') return viewDoc(p[0], p[2]);
    if (p[1] === 'devices') return viewDevices(p[0]);
    if (p[1] === 'device') return viewDeviceEdit(p[0], p[2]);
    // Игры убраны из рабочего приложения (ТЗ, раздел 13); код extras.js сохранён, маршрут ведёт на главную.
    if (p[1] === 'games') { replaceHash('/' + p[0]); return; }
    if (p[1] === 'quiz') return viewQuiz(p[0]);
    if (p[1] === 'rating') return viewRating(p[0]);
    if (p[1] === 'people') return viewPeople(p[0]);
    if (p[1] === 'route') return viewRoute(p[0]);
    if (p[1] === 'phones') return viewPhones(p[0]);
    if (p[1] === 'phone') return viewPhone(p[0], p[2]);
    if (p[1] === 'phoneimport') return viewPhoneImport(p[0]);
    if (p[1] === 'kusty') return viewKusty(p[0]);
    if (p[1] === 'kust') return viewKust(p[0], p[2]);
    if (p[1] === 'kustimport') return viewKustImport(p[0]);
    if (p[1] === 'reglament') return viewReglament(p[0]);
  }
  if (p[0] === 'e') {
    if (p[1] === 'tb') return p[2] === 'groups' ? viewTBGroups() : p[2] !== undefined ? viewTBChapter(+p[2], p[3]) : viewTB();
    if (p[1] === 'new') return viewEdit('e');
    if (p[1] === 'paper') return viewPaper(p[2], p[3]);
    if (p[1] === 'edit') return viewEdit('e', p[2]);
    return p[1] === 'task' ? viewTask(p[2], p[3] || 'brief', p[4]) : viewElList();
  }
  if (p[0] === 'b') {
    if (p[1] === 'new') return viewEdit('b');
    if (p[1] === 'edit') return viewEdit('b', p[2]);
    if (p[1] === 'task') return viewBossTask(p[2], p[3]);
    if (p[1] === 'settings') return viewSettings();
    if (p[1] === 'docnew') return viewDocEdit(p[2], null, 'b');
    if (p[1] === 'docedit') return viewDocEdit(null, p[2], 'b');
    return viewBossList();
  }
  if (p[0] === 'h') return viewRoles();
  viewRoles();
}

const PSGI_SW_VERSION = '25.35';
// Номер версии мелким шрифтом внизу каждого экрана (theme-v25.css, #app::after).
document.getElementById('app')?.setAttribute('data-version', PSGI_SW_VERSION);

async function startApp() {
  const splashVisible = $('#launchSplash')?.hidden === false;
  const loadingSince = performance.now();
  await openDB();
  await seed();
  await loadLocalPhoneDirectory();
  await initializeRelease();
  if (splashVisible) {
    const remaining = 850 - (performance.now() - loadingSince);
    if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
  }
  renderNet();
  window.addEventListener('hashchange', recordNavigation);
  window.addEventListener('hashchange', router);
  recordNavigation();
  counts();
  router();
  syncPending();
  checkBirthdays();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register(`sw.js?v=${PSGI_SW_VERSION}`).catch(error => { console.error(error); toast('Автономная версия ещё не сохранена. Проверь сеть и обнови страницу.'); });
}
