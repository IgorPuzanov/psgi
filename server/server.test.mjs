// Регрессионные проверки сервера ПСГИ. Запуск: node --test server/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createChatServer } from './server.mjs';

async function start(config = {}) {
  const server = await createChatServer({ databaseFile: ':memory:', adminPassword: 'admin-password-123', ...config });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (path, { token, body, method = body ? 'POST' : 'GET', headers = {} } = {}) => {
    const response = await fetch(base + path, { method, headers: { ...headers, ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const login = async (login, password) => (await call('/login', { body: { login, password } })).data;
  return { server, call, login };
}

test('вход, сообщения и выход работают', async t => {
  const { server, call, login } = await start(); t.after(() => server.close());
  const { token, user } = await login('admin', 'admin-password-123');
  assert.equal(user.admin, true);
  const sent = await call('/messages', { token, body: { id: crypto.randomUUID(), text: '<b>проверка</b>' } });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.message.text, '<b>проверка</b>');
  assert.equal((await call('/logout', { token, method: 'POST' })).status, 200);
  assert.equal((await call('/messages', { token })).status, 401);
});

test('неверный пароль и чужой адрес приложения отклоняются', async t => {
  const { server, call } = await start(); t.after(() => server.close());
  assert.equal((await call('/login', { body: { login: 'admin', password: 'wrong-password-1' } })).status, 401);
  assert.equal((await call('/health', { headers: { Origin: 'https://example.com' } })).status, 403);
});

test('учётные записи создаёт только главный администратор', async t => {
  const { server, call, login } = await start(); t.after(() => server.close());
  const admin = (await login('admin', 'admin-password-123')).token;
  assert.equal((await call('/users', { token: admin, body: { login: 'boss2', name: 'Второй начальник', role: 'b', password: 'boss-password-12' } })).status, 201);
  const boss = (await login('boss2', 'boss-password-12')).token;
  assert.equal((await call('/users', { token: boss })).status, 200, 'начальник видит список сотрудников');
  assert.equal((await call('/users', { token: boss, body: { login: 'x', name: 'X', role: 'b', password: 'xxxxxxxxxxxxxx' } })).status, 403);
});

test('лимит входа считается по клиенту за доверенным прокси', async t => {
  const { server, call } = await start({ trustProxy: true }); t.after(() => server.close());
  const attempt = ip => call('/login', { body: { login: 'admin', password: 'wrong-password-1' }, headers: { 'X-Forwarded-For': ip } });
  for (let i = 0; i < 8; i++) assert.equal((await attempt('10.0.0.1')).status, 401);
  assert.equal((await attempt('10.0.0.1')).status, 429);
  assert.equal((await attempt('10.0.0.2')).status, 401, 'другой сотрудник не заблокирован');
});

test('без доверенного прокси заголовок X-Forwarded-For игнорируется', async t => {
  const { server, call } = await start(); t.after(() => server.close());
  for (let i = 0; i < 8; i++) await call('/login', { body: { login: 'admin', password: 'wrong-password-1' }, headers: { 'X-Forwarded-For': '10.0.0.' + i } });
  assert.equal((await call('/login', { body: { login: 'admin', password: 'wrong-password-1' }, headers: { 'X-Forwarded-For': '10.9.9.9' } })).status, 429);
});
