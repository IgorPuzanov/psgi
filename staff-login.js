// Вход по табельному номеру и паролю (вариант без сервера).
// Список сотрудников («табельный → ФИО → должность») не хранится в коде сайта:
// его загружают на телефон файлом «ПСГИ_сотрудники.json». Пароль каждый придумывает сам
// при первом входе; на телефоне хранится только его хеш (PBKDF2-SHA-256 с солью).
// Это защита от входа под чужим табельным на этом телефоне, а не серверная авторизация.
(() => {
  const STAFF_KEY = 'psgiStaffList', AUTH_KEY = 'psgiStaffAuth', SESSION_KEY = 'psgiSession';
  const ROLE_BY_POSITION = { 'Начальник ПСГИ': 'b', 'Мастер ПСГИ': 'm', 'Электромонтёр': 'e' };
  const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || '') ?? d; } catch { return d; } };
  const write = (k, v) => lsSet(k, JSON.stringify(v));
  const staffList = () => read(STAFF_KEY, []);
  const auths = () => read(AUTH_KEY, {});
  const person = tab => staffList().find(p => p.tab === String(tab).trim());
  const shortName = p => `${p.family} ${p.name[0]}. ${p.patronymic[0]}.`;
  const roleOf = p => ROLE_BY_POSITION[p.position] || 'e';
  const current = () => { const tab = lsGet(SESSION_KEY); return tab ? person(tab) : null; };
  window.psgiCurrentUser = current;

  // Вход по табельному номеру пока выключен (25.24): вместо него переключатель «Монтёр / Начальник».
  // Механизм входа ниже сохранён целиком; включается на телефоне через localStorage.psgiForceLogin = '1'
  // (позже — сменой LOGIN_ENABLED). В локальной тестовой копии на порту 8091 переключатель
  // подставляет вымышленных сотрудников, на сайте — только роль, без ФИО.
  const LOGIN_ENABLED = lsGet('psgiForceLogin') === '1';
  const TEST_MODE = !LOGIN_ENABLED && ['127.0.0.1', 'localhost'].includes(location.hostname) && location.port === '8091';
  const ROLE_KEY = 'psgiSwitchRole';
  const TEST_STAFF = [
    { tab: '9001', family: 'Тестов', name: 'Монтёр', patronymic: 'Вымышленович', position: 'Электромонтёр' },
    { tab: '9002', family: 'Пробный', name: 'Начальник', patronymic: 'Условнович', position: 'Начальник ПСГИ' }
  ];

  const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  async function hashPassword(password, saltHex) {
    if (!crypto?.subtle) throw new Error('Вход работает только по защищённому адресу (https). Откройте приложение по основной ссылке.');
    const salt = new Uint8Array(saltHex.match(/../g).map(h => parseInt(h, 16)));
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    return toHex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 150000 }, key, 256));
  }

  function importStaff(text) {
    let data; try { data = JSON.parse(text); } catch { throw new Error('Файл не читается. Нужен файл «ПСГИ_сотрудники.json».'); }
    const list = Array.isArray(data?.staff) && data.format === 'psgi-staff' ? data.staff : null;
    if (!list?.length) throw new Error('Это не список сотрудников ПСГИ.');
    const clean = list.map(p => ({ tab: String(p.tab || '').trim(), family: String(p.family || '').trim(), name: String(p.name || '').trim(), patronymic: String(p.patronymic || '').trim(), position: String(p.position || 'Электромонтёр').trim() }))
      .filter(p => /^\d{3,10}$/.test(p.tab) && p.family && p.name && p.patronymic);
    if (!clean.length) throw new Error('В файле нет сотрудников с табельными номерами.');
    write(STAFF_KEY, clean);
    // Сотрудники сразу появляются в бригадах и подписях протоколов.
    addStaff(clean.map(shortName));
    clean.forEach(p => setStaffPos(shortName(p), p.position));
    return clean.length;
  }

  function startSession(p) {
    lsSet(SESSION_KEY, p.tab);
    lsSet('me', shortName(p));
    const role = roleOf(p);
    lsSet('role', role);
    if (role !== 'e') lsSet('workspaceDesk', role);
    gate?.remove(); gate = null;
    document.body.classList.remove('login-locked');
    location.hash = role === 'e' ? '#/e' : '#/';
    decorate();
  }

  let gate = null;
  function showLogin(message = '') {
    document.body.classList.add('login-locked');
    gate?.remove();
    gate = document.createElement('div');
    gate.className = 'login-gate';
    gate.setAttribute('role', 'dialog'); gate.setAttribute('aria-modal', 'true'); gate.setAttribute('aria-label', 'Вход в ПСГИ');
    const hasStaff = staffList().length > 0;
    gate.innerHTML = `<div class="login-box">
      <img src="psgi-logo-approved.png" alt="ПСГИ — Производственная служба грозоизоляции и защиты" width="791" height="290">
      <h2>Вход</h2>
      ${hasStaff ? `<form id="loginForm" autocomplete="on">
        <label>Табельный номер<input id="loginTab" name="username" inputmode="numeric" autocomplete="username" required></label>
        <label id="loginPassWrap">Пароль<input id="loginPass" name="password" type="password" autocomplete="current-password" required></label>
        <label id="loginPass2Wrap" hidden>Повторите пароль<input id="loginPass2" type="password" autocomplete="new-password"></label>
        <p class="login-hint" id="loginHint"></p>
        <button class="btn accent" type="submit" id="loginSubmit">Войти</button>
      </form>` : `<p class="login-hint">На этом телефоне ещё нет списка сотрудников. Загрузите файл «ПСГИ_сотрудники.json» — его выдаёт начальник или мастер.</p>`}
      <p class="login-error" role="alert" id="loginError">${message}</p>
      <label class="btn ghost small login-file">${hasStaff ? 'Обновить список сотрудников' : 'Загрузить список сотрудников'}<input type="file" accept=".json,application/json" id="staffFile" hidden></label>
      <p class="login-hint small">Забыли пароль? Начальник может сбросить его на этом телефоне в «Разделах».</p>
    </div>`;
    document.body.append(gate);
    const err = t => { gate.querySelector('#loginError').textContent = t; };
    gate.querySelector('#staffFile').onchange = async e => {
      const file = e.target.files[0]; if (!file) return;
      try { const n = importStaff(await file.text()); showLogin(''); gate.querySelector('#loginHint') && (gate.querySelector('#loginHint').textContent = `Загружено сотрудников: ${n}.`); }
      catch (x) { err(x.message); }
    };
    const form = gate.querySelector('#loginForm'); if (!form) return;
    const tabInput = form.querySelector('#loginTab'), pass2 = form.querySelector('#loginPass2Wrap'), hint = form.querySelector('#loginHint'), submit = form.querySelector('#loginSubmit');
    const refresh = () => {
      const p = person(tabInput.value), isNew = p && !auths()[p.tab];
      pass2.hidden = !isNew;
      form.querySelector('#loginPass').autocomplete = isNew ? 'new-password' : 'current-password';
      hint.textContent = p ? `${p.family} ${p.name} ${p.patronymic} · ${p.position}${isNew ? '. Первый вход: придумайте пароль не короче 6 символов.' : ''}` : '';
      submit.textContent = isNew ? 'Задать пароль и войти' : 'Войти';
    };
    tabInput.oninput = refresh;
    form.onsubmit = async e => {
      e.preventDefault(); err('');
      const p = person(tabInput.value);
      const pass = form.querySelector('#loginPass').value;
      if (!p) return err('Табельный номер не найден в списке сотрудников.');
      const all = auths(), rec = all[p.tab];
      submit.disabled = true;
      try {
        if (!rec) {
          if (pass.length < 6) return err('Пароль должен быть не короче 6 символов.');
          if (pass !== form.querySelector('#loginPass2').value) return err('Пароли не совпадают.');
          const salt = toHex(crypto.getRandomValues(new Uint8Array(16)));
          all[p.tab] = { salt, hash: await hashPassword(pass, salt), at: Date.now() };
          write(AUTH_KEY, all);
          return startSession(p);
        }
        // Пауза после неудачных попыток, чтобы пароль нельзя было быстро подобрать.
        const wait = (rec.lockUntil || 0) - Date.now();
        if (wait > 0) return err(`Слишком много попыток. Подождите ${Math.ceil(wait / 1000)} с.`);
        if (await hashPassword(pass, rec.salt) === rec.hash) { rec.fails = 0; rec.lockUntil = 0; write(AUTH_KEY, all); return startSession(p); }
        rec.fails = (rec.fails || 0) + 1;
        if (rec.fails >= 5) rec.lockUntil = Date.now() + 30000 * 2 ** Math.min(rec.fails - 5, 5);
        write(AUTH_KEY, all);
        err('Неверный пароль.');
      } catch (x) { err(x.message); }
      finally { submit.disabled = false; }
    };
    tabInput.focus();
  }

  function logout() {
    try { localStorage.removeItem(SESSION_KEY); localStorage.removeItem('me'); } catch {}
    location.hash = '#/';
    showLogin('');
  }

  const hello = () => { const h = new Date().getHours(); return h < 5 ? 'Доброй ночи' : h < 12 ? 'Доброе утро' : h < 18 ? 'Добрый день' : 'Добрый вечер'; };

  // Подстраивает уже отрисованный экран под вошедшего сотрудника.
  function decorate() {
    const p = current(); if (!p) return;
    const role = roleOf(p), app = document.getElementById('app'), route = location.hash.split('/');
    const greeting = document.getElementById('homeGreeting');
    const text = `${hello()}, ${p.name} ${p.patronymic}`;
    if (greeting && greeting.textContent !== text) greeting.textContent = text;
    // Электромонтёр не переключается на столы мастера и начальника, мастер — на стол начальника.
    const desk = app.querySelector('.desk-select');
    if (desk && role !== 'b') desk.hidden = true;
    if (role === 'e' && (route.length <= 1 || route[1] === '' || route[1] === 'm' || route[1] === 'b')) { location.replace('#/e'); return; }
    if (route[1] === 'e' && route.length === 2 && !app.querySelector('.staff-hello')) {
      const card = document.createElement('section'); card.className = 'home-hello staff-hello';
      card.innerHTML = `<div><h2>${esc(text)}</h2><p class="meta">${esc(p.position)} · таб. № ${esc(p.tab)}</p></div>`;
      app.prepend(card);
    }
    const select = document.getElementById('currentPerson');
    if (select && !select.disabled) { select.value = shortName(p); select.disabled = true; }
    if (route[2] === 'more' && !app.querySelector('.staff-account')) {
      const box = document.createElement('section'); box.className = 'card staff-account';
      const accounts = Object.keys(auths()).map(person).filter(Boolean);
      box.innerHTML = `<h3>Вы вошли</h3><p>${esc(p.family)} ${esc(p.name)} ${esc(p.patronymic)} · ${esc(p.position)} · таб. № ${esc(p.tab)}</p>
        <button type="button" class="btn ghost small" id="staffLogout">Выйти</button>
        ${role === 'b' && accounts.length ? `<h3 class="mt">Пароли на этом телефоне</h3>${accounts.map(a => `<div class="staff-acc-row"><span>${esc(shortName(a))}</span><button type="button" class="btn ghost small danger" data-staff-reset="${esc(a.tab)}">Сбросить пароль</button></div>`).join('')}` : ''}`;
      app.append(box);
      box.querySelector('#staffLogout').onclick = logout;
      box.querySelectorAll('[data-staff-reset]').forEach(b => b.onclick = () => {
        const a = person(b.dataset.staffReset);
        if (!confirm(`Сбросить пароль: ${shortName(a)}? При следующем входе сотрудник задаст новый.`)) return;
        const all = auths(); delete all[a.tab]; write(AUTH_KEY, all);
        if (a.tab === p.tab) return logout();
        b.closest('.staff-acc-row').remove();
      });
    }
  }

  function testSwitch() {
    write(STAFF_KEY, TEST_STAFF);
    addStaff(TEST_STAFF.map(shortName));
    TEST_STAFF.forEach(p => setStaffPos(shortName(p), p.position));
    const bar = document.createElement('div');
    bar.className = 'test-role-switch';
    bar.innerHTML = `<span>Тест</span><div role="group" aria-label="Тестовая роль">${TEST_STAFF.map(p => `<button type="button" data-test-tab="${p.tab}">${p.position === 'Электромонтёр' ? 'Монтёр' : 'Начальник'}</button>`).join('')}</div>`;
    document.body.prepend(bar);
    const paint = () => bar.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(lsGet(SESSION_KEY) === b.dataset.testTab)));
    bar.onclick = e => { const b = e.target.closest('[data-test-tab]'); if (!b) return; startSession(person(b.dataset.testTab)); paint(); };
    if (!current() || !TEST_STAFF.some(p => p.tab === current().tab)) startSession(TEST_STAFF[0]);
    paint();
  }

  // Переключатель роли без входа (сайт, пока вход выключен).
  function roleSwitch() {
    try { localStorage.removeItem(SESSION_KEY); } catch {}
    const bar = document.createElement('div');
    bar.className = 'test-role-switch';
    bar.innerHTML = `<span>Роль</span><div role="group" aria-label="Роль"><button type="button" data-switch-role="e">Монтёр</button><button type="button" data-switch-role="b">Начальник</button></div>`;
    document.body.prepend(bar);
    const role = () => lsGet(ROLE_KEY) === 'b' ? 'b' : 'e';
    const paint = () => bar.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(role() === b.dataset.switchRole)));
    const guard = () => {
      const r = location.hash.split('/')[1] || '';
      if (role() === 'e' && (r === '' || r === 'm' || r === 'b')) { location.replace('#/e'); return; }
      const desk = document.querySelector('#app .desk-select'); if (desk && role() === 'e') desk.hidden = true;
    };
    bar.onclick = e => {
      const b = e.target.closest('[data-switch-role]'); if (!b) return;
      const r = b.dataset.switchRole;
      // У каждой роли свой сотрудник: монтёр выбирает себя в поле «Сотрудник», у начальника — начальник из списка.
      if (r !== role()) {
        lsSet('psgiMe:' + role(), lsGet('me') || '');
        const saved = lsGet('psgiMe:' + r);
        const boss = getStaff().find(n => /начальник/i.test(staffPos(n))) || '';
        lsSet('me', saved !== null ? saved : r === 'b' ? boss : '');
      }
      lsSet(ROLE_KEY, r); lsSet('role', r); if (r === 'b') lsSet('workspaceDesk', 'b');
      paint(); location.hash = r === 'e' ? '#/e' : '#/';
    };
    window.addEventListener('hashchange', guard);
    new MutationObserver(guard).observe(document.getElementById('app'), { childList: true });
    paint(); guard();
  }

  // Фамилия исправлена: «Родопский» → «Родопски» во всех списках на телефоне.
  function renameStaff() {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!/^(staff|staffPos|me|psgiMe:.*|psgiStaffList)$/.test(k)) continue;
        const v = localStorage.getItem(k);
        if (v && v.includes('Родопский')) localStorage.setItem(k, v.replaceAll('Родопский', 'Родопски'));
      }
    } catch {}
  }

  function init() {
    renameStaff();
    if (TEST_MODE) testSwitch();
    else if (!LOGIN_ENABLED) return roleSwitch();
    else if (!current()) showLogin('');
    new MutationObserver(() => { if (current()) decorate(); }).observe(document.getElementById('app'), { childList: true });
    decorate();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
