import { register, authenticate } from '/passkey/client.js';

const info = document.querySelector('#login-info');
const signIn = document.querySelector('#sign-in');
const enroll = document.querySelector('#enroll');
const key = 'tracker-session';
let current;
async function api(path, body) {
  const response = await fetch('/api/auth/' + path, {
    cache: 'no-store',
    ...(body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Сервер недоступен.');
  return data;
}
async function openLedger(session) {
  current = session;
  localStorage.setItem(key, JSON.stringify(session));
  await import('./app.mjs');
  document.body.classList.remove('locked');
}
async function act(operation) {
  signIn.disabled = enroll.querySelector('button').disabled = true;
  info.textContent = '';
  try {
    await operation();
  } catch (error) {
    info.textContent =
      error.name === 'NotAllowedError'
        ? 'Подтверждение отменено. Можно повторить.'
        : error.message;
  } finally {
    signIn.disabled = enroll.querySelector('button').disabled = false;
  }
}
signIn.onclick = () =>
  act(async () => {
    const options = await api('login/options', {});
    const credential = await authenticate(options);
    const { session } = await api('login/finish', { credential });
    await openLedger(session);
  });
enroll.onsubmit = (event) => {
  event.preventDefault();
  act(async () => {
    const options = await api('register/options', {
      code: enroll.elements.code.value.trim(),
    });
    const credential = await register(options);
    await api('register/finish', { credential });
    enroll.reset();
    document.querySelector('#setup').open = false;
    info.textContent = 'Passkey создан. Нажмите «Войти с Passkey».';
  });
};
document.addEventListener('click', async (event) => {
  const path = event.target.closest('[data-signout]')?.dataset.signout;
  if (!path) return;
  try {
    await api(path, {});
    localStorage.removeItem(key);
    location.replace('/');
  } catch {
    document.querySelector('#status').textContent =
      'Для выхода требуется подключение к серверу.';
  }
});
window.addEventListener('storage', (event) => {
  if (
    event.key === key &&
    current &&
    JSON.parse(event.newValue || 'null')?.account !== current.account
  )
    location.reload();
});
async function resume() {
  let session;
  try {
    ({ session } = await api('session'));
  } catch (error) {
    const cached = JSON.parse(localStorage.getItem(key) || 'null');
    if (error instanceof TypeError && cached?.expires > Date.now())
      return openLedger(cached);
    throw Error('Для входа требуется подключение к серверу.');
  }
  if (session) return openLedger(session);
  localStorage.removeItem(key);
  info.textContent = '';
}
async function checkOnReturn() {
  if (!current || document.hidden) return;
  let fresh;
  try {
    ({ session: fresh } = await api('session'));
  } catch {
    if (current.expires > Date.now()) return;
  }
  if (!fresh || fresh.account !== current.account) {
    current = null;
    localStorage.removeItem(key);
    location.reload();
  }
}
document.addEventListener('visibilitychange', checkOnReturn);
window.addEventListener('online', checkOnReturn);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) checkOnReturn();
});
await act(resume);
