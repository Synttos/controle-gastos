/*
 * Camada de autenticação para o frontend legado.
 * Inclua este arquivo no <head> de index.html, antes do script principal.
 * Os dados no navegador são separados por usuário; o PostgreSQL é a fonte oficial.
 */
(() => {
  'use strict';

  const DATA_KEY = 'gastos_v1';
  const ACTIVE_USER_KEY = 'gastos_active_user';
  const rawGet = Storage.prototype.getItem;
  const rawSet = Storage.prototype.setItem;
  const rawRemove = Storage.prototype.removeItem;
  let csrfToken = null;
  let syncTimer = null;
  let syncQueue = Promise.resolve();
  let lastPendingPayload = null;
  let lastSyncUserId = null;
  let authScreen;
  let statusElement;
  let currentUser = null;
  let mode = 'login';

  document.documentElement.classList.add('auth-loading');

  const style = document.createElement('style');
  style.textContent = `
    html.auth-loading #app, html.auth-loading #fab, html.auth-loading #ov { display:none !important; }
    .auth-screen { position:fixed; inset:0; z-index:1000; display:flex; align-items:center; justify-content:center; padding:20px; background:#080b12; color:#eef1f8; font-family:Inter,system-ui,sans-serif; }
    .auth-card { width:min(100%,440px); padding:28px; border:1px solid #1f2637; border-radius:22px; background:#111622; box-shadow:0 18px 55px rgba(0,0,0,.42); }
    .auth-brand { margin-bottom:8px; color:#aab4ff; font-size:13px; font-weight:700; letter-spacing:.08em; text-transform:uppercase; }
    .auth-card h1 { margin:0 0 8px; font-size:27px; }
    .auth-copy { margin:0 0 22px; color:#9ba5ba; font-size:14px; line-height:1.5; }
    .auth-field { display:block; margin:14px 0; color:#aeb7cb; font-size:13px; font-weight:600; }
    .auth-field input { display:block; width:100%; box-sizing:border-box; margin-top:6px; padding:12px; border:1px solid #31394d; border-radius:11px; background:#090e18; color:#eef1f8; font:inherit; }
    .auth-submit { width:100%; min-height:46px; margin-top:8px; border:0; border-radius:11px; background:#5969f5; color:white; font:inherit; font-weight:700; cursor:pointer; }
    .auth-toggle { width:100%; margin-top:14px; padding:9px; border:0; background:transparent; color:#b9c1ff; font:inherit; cursor:pointer; }
    .auth-import { display:flex; gap:9px; align-items:flex-start; margin:16px 0 4px; color:#aab3c6; font-size:12px; line-height:1.45; }
    .auth-import input { margin-top:2px; }
    .auth-error { min-height:20px; margin:12px 0 0; color:#ff8892; font-size:13px; }
    .auth-submit:disabled { cursor:wait; opacity:.65; }
    .account-bar { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; padding:8px 2px; color:#aab3c6; font-size:12px; }
    .account-bar strong { color:#eef1f8; }
    .account-tools { display:flex; align-items:center; gap:10px; }
    .account-sync { color:#76dcae; }
    .account-sync.error { color:#ff8892; }
    .account-logout { padding:7px 11px; border:1px solid #30384c; border-radius:9px; background:#111622; color:#eef1f8; cursor:pointer; }
    @media(max-width:520px) { .auth-card { padding:22px; } }
  `;
  document.head.appendChild(style);

  function userDataKey(userId) {
    return `${DATA_KEY}::${userId}`;
  }

  function pendingSyncKey(userId) {
    return `gastos_pending_sync::${userId}`;
  }

  // Compatibilidade com o código antigo: cada usuário lê e grava sua própria chave.
  Storage.prototype.getItem = function (key) {
    if (key === DATA_KEY) {
      const userId = rawGet.call(this, ACTIVE_USER_KEY);
      return userId ? rawGet.call(this, userDataKey(userId)) : null;
    }
    return rawGet.call(this, key);
  };

  Storage.prototype.setItem = function (key, value) {
    if (key === DATA_KEY) {
      const userId = rawGet.call(this, ACTIVE_USER_KEY);
      if (!userId) return;
      rawSet.call(this, userDataKey(userId), String(value));
      queueSync(String(value), userId);
      return;
    }
    rawSet.call(this, key, value);
  };

  Storage.prototype.removeItem = function (key) {
    if (key === DATA_KEY) {
      const userId = rawGet.call(this, ACTIVE_USER_KEY);
      if (userId) rawRemove.call(this, userDataKey(userId));
      return;
    }
    rawRemove.call(this, key);
  };

  async function getCsrfToken() {
    if (csrfToken) return csrfToken;
    const response = await fetch('/api/csrf', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.csrfToken) throw new Error(result.error || 'Não foi possível iniciar a sessão segura.');
    csrfToken = result.csrfToken;
    return csrfToken;
  }

  async function api(path, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      headers['X-CSRF-Token'] = await getCsrfToken();
    }
    const response = await fetch(path, {
      ...options,
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (response.status === 204) return null;
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401) throw new Error('Sua sessão expirou. Entre novamente.');
      throw new Error(result.error || 'Não foi possível concluir a operação.');
    }
    return result;
  }

  function showStatus(message, isError = false) {
    if (!statusElement) return;
    statusElement.textContent = message;
    statusElement.classList.toggle('error', isError);
  }

  function queueSync(serialized, userId) {
    rawSet.call(localStorage, pendingSyncKey(userId), '1');
    lastPendingPayload = serialized;
    lastSyncUserId = userId;
    showStatus('Salvando na nuvem…');
    clearTimeout(syncTimer);
    syncTimer = setTimeout(flushSync, 450);
  }

  function flushSync() {
    if (!lastPendingPayload || !lastSyncUserId) return syncQueue;
    const userId = lastSyncUserId;
    const payload = lastPendingPayload;
    lastPendingPayload = null;

    syncQueue = syncQueue.then(async () => {
      const active = rawGet.call(localStorage, ACTIVE_USER_KEY);
      if (active !== userId) return;
      let succeeded = false;
      try {
        await api('/api/data', { method: 'PUT', body: payload });
        succeeded = true;
        if (!lastPendingPayload && rawGet.call(localStorage, userDataKey(userId)) === payload) {
          rawRemove.call(localStorage, pendingSyncKey(userId));
        }
        showStatus('Sincronizado');
      } catch (error) {
        if (!lastPendingPayload) {
          lastPendingPayload = payload;
          lastSyncUserId = userId;
        }
        showStatus(error.message || 'Falha ao sincronizar. Confira sua conexão.', true);
      }

      // Mantém gravações serializadas. Se houve nova edição enquanto uma gravação
      // estava em andamento, envia o estado mais recente logo depois.
      if (succeeded && lastPendingPayload && rawGet.call(localStorage, ACTIVE_USER_KEY) === lastSyncUserId) {
        clearTimeout(syncTimer);
        syncTimer = setTimeout(flushSync, 100);
      }
    });
    return syncQueue;
  }

  window.addEventListener('online', () => {
    if (lastPendingPayload) {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(flushSync, 50);
    }
  });

  function showLogin(message = '') {
    document.documentElement.classList.add('auth-loading');
    if (authScreen) authScreen.hidden = false;
    const error = document.getElementById('authError');
    if (error) error.textContent = message;
  }

  function isEmptyFinanceData(data) {
    if (!data || typeof data !== 'object') return true;
    return !(data.tx?.length || Object.keys(data.lim || {}).length || Object.keys(data.cb || {}).length ||
      data.cats?.length || data.acc?.length || data.pat?.length || data.snap?.length);
  }

  async function activateUser(user, shouldImportLegacy = false) {
    currentUser = user;
    csrfToken = null; // O servidor rotaciona o token CSRF ao criar a nova sessão.
    rawSet.call(localStorage, ACTIVE_USER_KEY, user.id);

    const remote = await api('/api/data');
    let financeData = remote.data;

    const pendingKey = pendingSyncKey(user.id);
    const cachedPending = rawGet.call(localStorage, userDataKey(user.id));
    if (rawGet.call(localStorage, pendingKey) === '1' && cachedPending) {
      // Uma gravação local falhou anteriormente. Reenvie esse snapshot ao servidor
      // para não descartá-lo durante a próxima abertura do aplicativo.
      await api('/api/data', { method: 'PUT', body: cachedPending });
      rawRemove.call(localStorage, pendingKey);
      financeData = JSON.parse(cachedPending);
    }

    if (shouldImportLegacy && isEmptyFinanceData(financeData)) {
      const legacyText = rawGet.call(localStorage, DATA_KEY);
      if (legacyText) {
        try {
          const legacyData = JSON.parse(legacyText);
          if (legacyData && Array.isArray(legacyData.tx)) {
            await api('/api/data', { method: 'PUT', body: JSON.stringify(legacyData) });
            financeData = legacyData;
          }
        } catch (error) {
          // O backup antigo permanece no navegador; o usuário ainda pode restaurá-lo
          // pela seção Backup depois de entrar.
          console.warn('Não foi possível importar automaticamente os dados antigos:', error.message);
        }
      }
    }

    const serialized = JSON.stringify(financeData);
    const cacheKey = userDataKey(user.id);
    const currentCache = rawGet.call(localStorage, cacheKey);
    if (currentCache !== serialized) {
      rawSet.call(localStorage, cacheKey, serialized);
      // Recarrega para que o código legado inicialize o estado com a conta autenticada.
      window.location.reload();
      return;
    }

    buildAccountBar(user);
    authScreen.hidden = true;
    document.documentElement.classList.remove('auth-loading');
  }

  function buildAccountBar(user) {
    const app = document.getElementById('app');
    if (!app) return;
    let bar = document.getElementById('accountBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'accountBar';
      bar.className = 'account-bar';
      bar.innerHTML = `
        <span>Conta: <strong id="accountEmail"></strong></span>
        <div class="account-tools">
          <span id="accountSync" class="account-sync">Sincronizado</span>
          <button id="accountLogout" class="account-logout" type="button">Sair</button>
        </div>`;
      app.insertBefore(bar, app.firstChild);
      statusElement = document.getElementById('accountSync');
      document.getElementById('accountLogout').addEventListener('click', async () => {
        const button = document.getElementById('accountLogout');
        button.disabled = true;
        try {
          clearTimeout(syncTimer);
          await flushSync();
          if (lastPendingPayload) throw new Error('Há alterações que ainda não foram sincronizadas. Verifique a conexão antes de sair.');
          await api('/api/auth/logout', { method: 'POST' });
        } catch (error) {
          showStatus(error.message, true);
          button.disabled = false;
          return;
        }
        rawRemove.call(localStorage, ACTIVE_USER_KEY);
        currentUser = null;
        csrfToken = null;
        window.location.reload();
      });
    }
    document.getElementById('accountEmail').textContent = user.email;
  }

  function renderAuthScreen() {
    authScreen = document.createElement('main');
    authScreen.id = 'authScreen';
    authScreen.className = 'auth-screen';
    authScreen.innerHTML = `
      <section class="auth-card" aria-labelledby="authTitle">
        <div class="auth-brand">Controle de Gastos</div>
        <h1 id="authTitle">Entrar na sua conta</h1>
        <p class="auth-copy">Acesse seus dados financeiros com segurança em qualquer dispositivo.</p>
        <form id="authForm" autocomplete="on">
          <label class="auth-field" for="authEmail">E-mail
            <input id="authEmail" name="email" type="email" autocomplete="email" maxlength="254" required>
          </label>
          <label class="auth-field" for="authPassword">Senha
            <input id="authPassword" name="password" type="password" autocomplete="current-password" minlength="12" maxlength="128" required>
          </label>
          <label class="auth-import" for="authImport">
            <input id="authImport" type="checkbox">
            <span>Importar os dados antigos deste navegador, somente se esta conta ainda estiver vazia.</span>
          </label>
          <button id="authSubmit" class="auth-submit" type="submit">Entrar</button>
        </form>
        <button id="authToggle" class="auth-toggle" type="button">Ainda não tem conta? Criar conta</button>
        <p id="authError" class="auth-error" role="alert"></p>
      </section>`;
    document.body.prepend(authScreen);

    const form = document.getElementById('authForm');
    const toggle = document.getElementById('authToggle');
    const password = document.getElementById('authPassword');
    const title = document.getElementById('authTitle');
    const submit = document.getElementById('authSubmit');
    const error = document.getElementById('authError');

    toggle.addEventListener('click', () => {
      mode = mode === 'login' ? 'register' : 'login';
      const registering = mode === 'register';
      title.textContent = registering ? 'Criar sua conta' : 'Entrar na sua conta';
      submit.textContent = registering ? 'Criar conta' : 'Entrar';
      toggle.textContent = registering ? 'Já tem conta? Entrar' : 'Ainda não tem conta? Criar conta';
      password.autocomplete = registering ? 'new-password' : 'current-password';
      password.setCustomValidity('');
      error.textContent = registering ? 'Use uma senha com pelo menos 12 caracteres.' : '';
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.textContent = '';
      submit.disabled = true;
      submit.textContent = mode === 'register' ? 'Criando conta…' : 'Entrando…';
      const body = {
        email: document.getElementById('authEmail').value.trim(),
        password: password.value,
      };
      try {
        const result = await api(`/api/auth/${mode}`, { method: 'POST', body: JSON.stringify(body) });
        await activateUser(result.user, document.getElementById('authImport').checked);
      } catch (requestError) {
        error.textContent = requestError.message || 'Não foi possível entrar. Tente novamente.';
      } finally {
        submit.disabled = false;
        submit.textContent = mode === 'register' ? 'Criar conta' : 'Entrar';
      }
    });
  }

  async function boot() {
    renderAuthScreen();
    try {
      const result = await api('/api/auth/me');
      await activateUser(result.user, false);
    } catch (error) {
      rawRemove.call(localStorage, ACTIVE_USER_KEY);
      showLogin(error.message.includes('Sessão') || error.message.includes('login') ? '' : error.message);
    }
  }

  document.addEventListener('DOMContentLoaded', boot, { once: true });
})();
