import { deleteCacheByPrefix } from '../../../idb-cache.js';
import {
  $,
  clearElementChildren,
  createEl,
  modalAlert,
  modalClose,
  modalForm,
  modalLoading,
  showCustomDialog,
  toastInfo,
  toastOk
} from './ui-modal.js';

const LEGACY_BLOCKED_ADMIN_EMAIL = 'admin@moe.gov.my';
const SESSION_KEYS = Object.freeze(['erom_user', 'erom_session_token', 'erom_session_expires_at']);
const memorySessionStore = new Map();

const DEFAULT_USER_STATE = Object.freeze({
  user: null,
  isAdmin: false,
  isSuperAdmin: false,
  authMode: null,
  sessionToken: null,
  sessionExpiresAt: null
});

export const state = {
  ...DEFAULT_USER_STATE,
  isDatabaseUnavailable: false,
  year: new Date().getFullYear(),
  month: new Date().getMonth() + 1,
  room: '',
  days: [],
  selectedDate: null,
  range: { from: null, to: null },
  rangeMode: false,
  myBookings: []
};

let authHooks = {
  getClient: () => null,
  onDatabaseError: () => {},
  onSessionAuthenticated: async () => {},
  onSessionCleared: async () => {},
  teardownRealtime: async () => {},
  switchTab: () => {}
};

let authStateSubscription = null;

function readSessionStore(key) {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const val = window.sessionStorage.getItem(key);
      if (val !== null) return val;
    }
  } catch {}
  return memorySessionStore.has(key) ? memorySessionStore.get(key) : null;
}

function writeSessionStore(key, value) {
  const strVal = String(value);
  memorySessionStore.set(key, strVal);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(key, strVal);
    }
  } catch {}
}

function removeSessionStore(key) {
  memorySessionStore.delete(key);
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(key);
    }
  } catch {}
}

function clearSessionStore() {
  for (let i = 0; i < SESSION_KEYS.length; i++) {
    removeSessionStore(SESSION_KEYS[i]);
  }
}

export function purgeLegacyLocalStorage() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    for (let i = 0; i < SESSION_KEYS.length; i++) {
      window.localStorage.removeItem(SESSION_KEYS[i]);
    }
    const keysToRemove = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && (k.startsWith('sb-') || k.includes('supabase.auth.token'))) {
        keysToRemove.push(k);
      }
    }
    for (let i = 0; i < keysToRemove.length; i++) {
      window.localStorage.removeItem(keysToRemove[i]);
    }
  } catch {}
}

export function initAuthSession(hooks = {}) {
  authHooks = {
    ...authHooks,
    ...hooks
  };
  purgeLegacyLocalStorage();
  if (typeof window !== 'undefined') {
    window.verifySuperAdminServer = verifySuperAdminServer;
    window.getAuthenticatedAdmin = verifySuperAdminServer;
  }
}

export function isLegacyBlockedEmail(email) {
  return String(email || '').trim().toLowerCase() === LEGACY_BLOCKED_ADMIN_EMAIL;
}

export function isAdminUser(user = state.user) {
  return Boolean(user && (user.role === 'ADMIN' || user.role === 'SUPER ADMIN'));
}

export function isSuperAdminUser(user = state.user) {
  return Boolean(user && user.role === 'SUPER ADMIN');
}

export function getSessionToken() {
  return state.sessionToken || readSessionStore('erom_session_token') || '';
}

export async function ensureValidSessionToken() {
  if (state.isDatabaseUnavailable || !state.user) {
    return { ok: false, error: 'Sila log masuk dahulu.' };
  }

  const client = authHooks.getClient();
  if (!client) {
    return { ok: false, error: 'Perkhidmatan pangkalan data tidak tersedia.' };
  }

  if (state.authMode === 'SUPABASE_AUTH') {
    if (client.auth && typeof client.auth.getSession === 'function') {
      try {
        const { data, error } = await client.auth.getSession();
        if (error) {
          if (isDatabaseConnectionError(error)) {
            authHooks.onDatabaseError(error.message);
            return { ok: false, error: error.message, isDbError: true };
          }
          await onLogout(true);
          return { ok: false, error: 'Sesi tidak sah. Sila log masuk semula.' };
        }
        const session = data && data.session;
        if (!session || !session.access_token) {
          await onLogout(true);
          return { ok: false, error: 'Sesi tamat tempoh. Sila log masuk semula.' };
        }
        state.sessionToken = session.access_token;
        writeSessionStore('erom_session_token', session.access_token);
        if (session.expires_at) {
          state.sessionExpiresAt = new Date(session.expires_at * 1000).toISOString();
          writeSessionStore('erom_session_expires_at', state.sessionExpiresAt);
        }
        return { ok: true, token: session.access_token };
      } catch (err) {
        if (isDatabaseConnectionError(err)) {
          authHooks.onDatabaseError(err.message);
          return { ok: false, error: err.message, isDbError: true };
        }
        await onLogout(true);
        return { ok: false, error: 'Sesi tidak sah. Sila log masuk semula.' };
      }
    }
  }

  const token = getSessionToken();
  const expiresAtRaw = state.sessionExpiresAt || readSessionStore('erom_session_expires_at');
  const isExpired = expiresAtRaw ? Date.parse(expiresAtRaw) <= Date.now() : false;

  if (!token || isExpired) {
    await onLogout(true);
    return { ok: false, error: 'Sesi tamat tempoh. Sila log masuk semula.' };
  }

  return { ok: true, token };
}

export async function handleInvalidSessionError(errorMessage) {
  const msg = String(errorMessage || '').toLowerCase();
  if (
    msg.includes('sesi tidak sah') ||
    msg.includes('tamat tempoh') ||
    msg.includes('akses pentadbir tidak sah')
  ) {
    await onLogout(true);
    return true;
  }
  return false;
}

export function isDatabaseConnectionError(err) {
  if (!err) return false;
  const status = Number(err.status || err.statusCode || 0);
  if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 520 ||
    status === 521 ||
    status === 522 ||
    status === 523 ||
    status === 524
  ) {
    return true;
  }

  const code = String(err.code || '').trim().toUpperCase();
  if (
    code === 'PGRST000' ||
    code === 'PGRST001' ||
    code === 'PGRST002' ||
    code === 'PGRST003' ||
    code === '08000' ||
    code === '08001' ||
    code === '08003' ||
    code === '08004' ||
    code === '08006' ||
    code === '57P01' ||
    code === '57P02' ||
    code === '57P03'
  ) {
    return true;
  }

  const rawText = [
    err.message,
    err.details,
    err.hint,
    typeof err === 'string' ? err : ''
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  return (
    rawText.includes('failed to fetch') ||
    rawText.includes('networkerror') ||
    rawText.includes('network request failed') ||
    rawText.includes('load failed') ||
    rawText.includes('econnrefused') ||
    rawText.includes('enotfound') ||
    rawText.includes('connection refused') ||
    rawText.includes('could not connect') ||
    rawText.includes('database connection') ||
    rawText.includes('service unavailable') ||
    rawText.includes('bad gateway') ||
    rawText.includes('gateway timeout') ||
    rawText.includes('timed out') ||
    rawText.includes('timeout')
  );
}

function buildSuperAdminProfile(authUser) {
  const email = String((authUser && authUser.email) || '').trim();
  const meta = (authUser && authUser.user_metadata) || {};
  const rawName = meta.nama || meta.full_name || meta.name || (email ? email.split('@')[0] : 'SUPER ADMIN');
  const rawSektor = meta.sektor || 'PENTADBIR SISTEM';
  return {
    id: authUser.id,
    nama: String(rawName).trim(),
    sektor: String(rawSektor).trim(),
    email,
    role: 'SUPER ADMIN'
  };
}

function resetUserState() {
  Object.assign(state, DEFAULT_USER_STATE);
  state.myBookings = [];
}

export async function verifySuperAdminServer() {
  if (state.isDatabaseUnavailable || !state.user) {
    return { ok: false, error: 'Tiada sesi aktif.' };
  }

  const client = authHooks.getClient();
  if (!client) {
    return { ok: false, error: 'Klien pangkalan data tidak tersedia.' };
  }

  if (state.authMode === 'SUPABASE_AUTH') {
    try {
      if (!client.auth || typeof client.auth.getSession !== 'function') {
        await onLogout(true);
        return { ok: false, error: 'Perkhidmatan pengesahan tidak tersedia.' };
      }

      const { data: sessionData, error: sessionErr } = await client.auth.getSession();
      if (sessionErr) {
        if (isDatabaseConnectionError(sessionErr)) {
          authHooks.onDatabaseError(sessionErr.message);
          return { ok: false, error: sessionErr.message };
        }
        await onLogout(true);
        return { ok: false, error: 'Sesi Super Admin tidak sah.' };
      }

      const session = sessionData && sessionData.session;
      if (!session || !session.user || isLegacyBlockedEmail(session.user.email)) {
        await onLogout(true);
        return { ok: false, error: 'Sesi Super Admin telah tamat.' };
      }

      const { data: isSuper, error: rpcErr } = await client.rpc('fn_is_super_admin');
      if (rpcErr) {
        if (isDatabaseConnectionError(rpcErr)) {
          authHooks.onDatabaseError(rpcErr.message);
          return { ok: false, error: rpcErr.message };
        }
        await onLogout(true);
        return { ok: false, error: 'Pengesahan Super Admin di pelayan gagal.' };
      }

      if (isSuper !== true) {
        await onLogout(true);
        return { ok: false, error: 'Akses Super Admin ditolak oleh pelayan.' };
      }

      const activeToken = session.access_token || getSessionToken();
      state.sessionToken = activeToken || null;
      if (activeToken) {
        writeSessionStore('erom_session_token', activeToken);
      }

      return {
        ok: true,
        user: state.user,
        email: state.user.email,
        token: activeToken,
        role: 'SUPER ADMIN'
      };
    } catch (err) {
      if (isDatabaseConnectionError(err)) {
        authHooks.onDatabaseError(err.message);
        return { ok: false, error: err.message };
      }
      await onLogout(true);
      return { ok: false, error: 'Ralat pengesahan sesi Super Admin.' };
    }
  }

  if (state.authMode === 'LEGACY_RPC') {
    const token = getSessionToken();
    if (!isAdminUser(state.user) || !token) {
      return { ok: false, error: 'Akses pentadbir tidak sah.' };
    }

    try {
      const { data, error } = await client.rpc('fn_get_all_users_secure_v2', {
        p_email: state.user.email,
        p_session_token: token
      });

      if (error) {
        if (isDatabaseConnectionError(error)) {
          authHooks.onDatabaseError(error.message);
          return { ok: false, error: error.message };
        }
        await onLogout(true);
        return { ok: false, error: 'Pengesahan sesi pentadbir gagal.' };
      }

      if (!data || !data.ok) {
        await onLogout(true);
        return { ok: false, error: (data && data.error) || 'Sesi pentadbir tamat tempoh.' };
      }

      return {
        ok: true,
        user: state.user,
        email: state.user.email,
        token,
        role: state.user.role
      };
    } catch (err) {
      if (isDatabaseConnectionError(err)) {
        authHooks.onDatabaseError(err.message);
        return { ok: false, error: err.message };
      }
      await onLogout(true);
      return { ok: false, error: 'Ralat pengesahan sesi pentadbir.' };
    }
  }

  return { ok: false, error: 'Mod pengesahan tidak dikenali.' };
}

export async function restoreSession() {
  if (state.isDatabaseUnavailable) return;

  purgeLegacyLocalStorage();
  const client = authHooks.getClient();

  if (client && client.auth && typeof client.auth.getSession === 'function') {
    try {
      const { data: sessionData } = await client.auth.getSession();
      const session = sessionData && sessionData.session;
      if (session && session.user) {
        if (isLegacyBlockedEmail(session.user.email)) {
          await onLogout(true);
          return;
        }

        const { data: isSuper, error: roleErr } = await client.rpc('fn_is_super_admin');
        if (roleErr) {
          if (isDatabaseConnectionError(roleErr)) {
            authHooks.onDatabaseError(roleErr.message);
            return;
          }
          await onLogout(true);
          return;
        }

        if (isSuper !== true) {
          await onLogout(true);
          return;
        }

        state.user = buildSuperAdminProfile(session.user);
        state.authMode = 'SUPABASE_AUTH';
        state.sessionToken = session.access_token || null;
        state.sessionExpiresAt = session.expires_at ? new Date(session.expires_at * 1000).toISOString() : null;

        writeSessionStore('erom_user', JSON.stringify(state.user));
        if (state.sessionToken) writeSessionStore('erom_session_token', state.sessionToken);
        if (state.sessionExpiresAt) writeSessionStore('erom_session_expires_at', state.sessionExpiresAt);

        await onLoginSuccess();
        return;
      }
    } catch {}
  }

  const saved = readSessionStore('erom_user');
  const savedToken = readSessionStore('erom_session_token');
  const savedExpiresAt = readSessionStore('erom_session_expires_at');

  if (saved && savedToken) {
    try {
      const parsedUser = JSON.parse(saved);
      if (isLegacyBlockedEmail(parsedUser.email)) {
        await onLogout(true);
        return;
      }

      state.user = parsedUser;
      state.authMode = 'LEGACY_RPC';
      state.sessionToken = savedToken;
      state.sessionExpiresAt = savedExpiresAt;

      if (isAdminUser(state.user)) {
        const verified = await verifySuperAdminServer();
        if (!verified.ok) {
          return;
        }
      }

      await onLoginSuccess();
    } catch {
      await onLogout(true);
    }
  } else {
    await onLogout(true);
  }
}

export function setupAuthStateListener() {
  const client = authHooks.getClient();
  if (!client || !client.auth || typeof client.auth.onAuthStateChange !== 'function') {
    return;
  }

  if (authStateSubscription && typeof authStateSubscription.unsubscribe === 'function') {
    authStateSubscription.unsubscribe();
    authStateSubscription = null;
  }

  const { data } = client.auth.onAuthStateChange((event, session) => {
    if (state.isDatabaseUnavailable) return;

    if (event === 'SIGNED_OUT' && state.authMode === 'SUPABASE_AUTH') {
      onLogout(true);
      return;
    }

    if (session && session.user && !isLegacyBlockedEmail(session.user.email)) {
      if (
        state.authMode === 'SUPABASE_AUTH' &&
        (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN' || event === 'USER_UPDATED')
      ) {
        state.user = buildSuperAdminProfile(session.user);
        state.sessionToken = session.access_token || null;
        state.sessionExpiresAt = session.expires_at ? new Date(session.expires_at * 1000).toISOString() : null;
        writeSessionStore('erom_user', JSON.stringify(state.user));
        if (state.sessionToken) writeSessionStore('erom_session_token', state.sessionToken);
        if (state.sessionExpiresAt) writeSessionStore('erom_session_expires_at', state.sessionExpiresAt);
      }
    }
  });

  if (data && data.subscription) {
    authStateSubscription = data.subscription;
  }
}

export async function showLoginModal() {
  if (state.isDatabaseUnavailable) return;

  const formValues = await modalForm(
    'Log Masuk Pegawai',
    [
      {
        name: 'email',
        type: 'email',
        label: 'Emel Rasmi',
        placeholder: 'Emel Rasmi (moe.gov.my)',
        required: true,
        errorMessage: 'Sila masukkan emel rasmi anda.'
      },
      {
        name: 'pass',
        type: 'password',
        label: 'Kata Laluan',
        placeholder: 'Kata Laluan',
        required: true,
        errorMessage: 'Sila masukkan kata laluan.'
      }
    ],
    'Log Masuk',
    'Batal'
  );

  if (!formValues || state.isDatabaseUnavailable) return;

  const { email, pass } = formValues;
  const client = authHooks.getClient();
  if (!client) {
    authHooks.onDatabaseError('Perkhidmatan pangkalan data tidak tersedia.');
    return;
  }

  if (isLegacyBlockedEmail(email)) {
    return modalAlert('Akses Ditolak', 'Akaun admin@moe.gov.my telah dinyahaktifkan.');
  }

  modalLoading('Mengesahkan...');

  try {
    if (client.auth && typeof client.auth.signInWithPassword === 'function') {
      const { data: authData, error: authError } = await client.auth.signInWithPassword({
        email: email.trim(),
        password: pass
      });

      if (authError && isDatabaseConnectionError(authError)) {
        modalClose();
        authHooks.onDatabaseError(authError.message);
        return;
      }

      if (!authError && authData && authData.session && authData.user) {
        const { data: isSuper, error: roleErr } = await client.rpc('fn_is_super_admin');
        if (roleErr) {
          modalClose();
          if (isDatabaseConnectionError(roleErr)) {
            authHooks.onDatabaseError(roleErr.message);
            return;
          }
          await client.auth.signOut().catch(() => {});
          return modalAlert('Akses Ditolak', 'Pengesahan tahap pentadbir di pelayan gagal.');
        }

        if (isSuper !== true) {
          await client.auth.signOut().catch(() => {});
          modalClose();
          return modalAlert('Akses Ditolak', 'Akaun ini tidak mempunyai kebenaran SUPER ADMIN yang sah.');
        }

        modalClose();
        purgeLegacyLocalStorage();
        state.user = buildSuperAdminProfile(authData.user);
        state.authMode = 'SUPABASE_AUTH';
        state.sessionToken = authData.session.access_token || null;
        state.sessionExpiresAt = authData.session.expires_at
          ? new Date(authData.session.expires_at * 1000).toISOString()
          : null;

        writeSessionStore('erom_user', JSON.stringify(state.user));
        if (state.sessionToken) writeSessionStore('erom_session_token', state.sessionToken);
        if (state.sessionExpiresAt) writeSessionStore('erom_session_expires_at', state.sessionExpiresAt);

        await onLoginSuccess();
        toastOk(`Selamat datang, ${state.user.nama} (SUPER ADMIN)`);
        return;
      }
    }

    const { data, error } = await client.rpc('fn_login_secure', { p_email: email, p_password: pass });
    modalClose();

    if (error) {
      if (isDatabaseConnectionError(error)) {
        authHooks.onDatabaseError(error.message);
        return;
      }
      return modalAlert('Ralat Sistem', error.message);
    }

    if (!data || !data.ok) {
      return modalAlert('Gagal', (data && data.error) || 'Log masuk gagal.');
    }

    if (!data.session_token) {
      return modalAlert('Ralat Sistem', 'Token sesi tidak diterima. Sila hubungi pentadbir.');
    }

    purgeLegacyLocalStorage();
    state.user = data.user;
    state.authMode = 'LEGACY_RPC';
    state.sessionToken = data.session_token;
    state.sessionExpiresAt = data.session_expires_at || null;

    writeSessionStore('erom_user', JSON.stringify(state.user));
    writeSessionStore('erom_session_token', state.sessionToken);
    if (state.sessionExpiresAt) writeSessionStore('erom_session_expires_at', state.sessionExpiresAt);

    await onLoginSuccess();
    toastOk(`Selamat datang, ${state.user.nama}`);
  } catch (err) {
    modalClose();
    if (isDatabaseConnectionError(err)) {
      authHooks.onDatabaseError(err.message);
      return;
    }
    await modalAlert('Ralat Sistem', (err && err.message) || 'Ralat tidak dijangka.');
  }
}

export async function onLoginSuccess() {
  const mainLoginBtn = $('mainLoginBtn');
  if (mainLoginBtn) mainLoginBtn.style.display = 'none';

  const userProfileBadge = $('userProfileBadge');
  if (userProfileBadge) userProfileBadge.classList.add('active');

  const userDisplayName = $('userDisplayName');
  if (userDisplayName && state.user && state.user.nama) {
    userDisplayName.textContent = state.user.nama.split(' ')[0];
  }

  const roleTag = $('userRoleTag');
  if (roleTag && state.user) {
    roleTag.textContent = state.user.role;
    roleTag.className = `user-role ${isAdminUser() ? 'admin' : ''}`;
  }

  state.isAdmin = isAdminUser();
  state.isSuperAdmin = isSuperAdminUser();

  const btnMyBookings = $('tabTempahanSayaBtn');
  if (btnMyBookings) btnMyBookings.style.display = 'inline-block';

  const ovUserWrap = $('ovUserFilterWrap');
  if (ovUserWrap) ovUserWrap.style.display = 'block';

  if (state.isAdmin) {
    const tabAdminBtn = $('tabAdminBtn');
    if (tabAdminBtn) tabAdminBtn.style.display = 'inline-block';
    const tabAdminSearchBtn = $('tabAdminSearchBtn');
    if (tabAdminSearchBtn) tabAdminSearchBtn.style.display = 'inline-block';

    const tabAdmin = $('tabAdmin');
    if (tabAdmin && tabAdmin.classList.contains('active')) {
      const adminLoginBox = $('adminLoginBox');
      if (adminLoginBox) adminLoginBox.style.display = 'none';
      const adminPanel = $('adminPanel');
      if (adminPanel) adminPanel.style.display = 'block';
    }
  }

  await authHooks.onSessionAuthenticated(state.user);
}

export async function onLogout(silent = false) {
  const currentSessionToken = getSessionToken();
  const previousAuthMode = state.authMode;
  const client = authHooks.getClient();

  if (client && client.auth && typeof client.auth.signOut === 'function') {
    try {
      await client.auth.signOut();
    } catch {}
  }

  if (previousAuthMode !== 'SUPABASE_AUTH' && currentSessionToken && client && !state.isDatabaseUnavailable) {
    try {
      await client.rpc('fn_logout_secure', { p_session_token: currentSessionToken });
    } catch {}
  }

  await authHooks.teardownRealtime(client);
  deleteCacheByPrefix('my_').catch(() => {});

  resetUserState();
  clearSessionStore();
  purgeLegacyLocalStorage();

  const mainLoginBtn = $('mainLoginBtn');
  if (mainLoginBtn) mainLoginBtn.style.display = 'block';

  const userProfileBadge = $('userProfileBadge');
  if (userProfileBadge) userProfileBadge.classList.remove('active');

  const tabAdminBtn = $('tabAdminBtn');
  if (tabAdminBtn) tabAdminBtn.style.display = 'none';

  const tabAdminSearchBtn = $('tabAdminSearchBtn');
  if (tabAdminSearchBtn) tabAdminSearchBtn.style.display = 'none';

  const adminLoginBox = $('adminLoginBox');
  if (adminLoginBox) adminLoginBox.style.display = 'block';

  const adminPanel = $('adminPanel');
  if (adminPanel) adminPanel.style.display = 'none';

  const migrationStatusArea = $('migrationStatusArea');
  if (migrationStatusArea) clearElementChildren(migrationStatusArea);

  const btnMyBookings = $('tabTempahanSayaBtn');
  if (btnMyBookings) btnMyBookings.style.display = 'none';

  const ovUserWrap = $('ovUserFilterWrap');
  if (ovUserWrap) ovUserWrap.style.display = 'none';
  const ovUserFilter = $('ovUserFilter');
  if (ovUserFilter) ovUserFilter.value = '';

  const tabAdmin = $('tabAdmin');
  const tabTempahanSaya = $('tabTempahanSaya');
  const tabAdminSearch = $('tabAdminSearch');
  if (
    (tabAdmin && tabAdmin.classList.contains('active')) ||
    (tabTempahanSaya && tabTempahanSaya.classList.contains('active')) ||
    (tabAdminSearch && tabAdminSearch.classList.contains('active'))
  ) {
    authHooks.switchTab('tempahan');
  }

  const myBookingsTbody = $('myBookingsTableBody');
  if (myBookingsTbody) {
    clearElementChildren(myBookingsTbody);
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.style.textAlign = 'center';
    td.style.padding = '15px';
    td.textContent = 'Sila log masuk untuk melihat rekod.';
    tr.appendChild(td);
    myBookingsTbody.appendChild(tr);
  }

  await authHooks.onSessionCleared();

  if (!silent && !state.isDatabaseUnavailable) {
    toastInfo('Log keluar berjaya');
  }
}

export function showUserProfile() {
  if (state.isDatabaseUnavailable || !state.user) return;

  showCustomDialog(false, (box, close) => {
    const titleEl = createEl('h3', 'erom-modal-title');
    titleEl.textContent = state.user.nama;
    box.appendChild(titleEl);

    const infoWrap = createEl('div', 'erom-modal-fields');

    const pSektor = createEl('p', 'erom-modal-text');
    const strongSektor = document.createElement('strong');
    strongSektor.textContent = 'Sektor: ';
    pSektor.appendChild(strongSektor);
    pSektor.appendChild(document.createTextNode(state.user.sektor || '-'));
    infoWrap.appendChild(pSektor);

    const pEmail = createEl('p', 'erom-modal-text');
    const strongEmail = document.createElement('strong');
    strongEmail.textContent = 'Emel: ';
    pEmail.appendChild(strongEmail);
    pEmail.appendChild(document.createTextNode(state.user.email || '-'));
    infoWrap.appendChild(pEmail);

    box.appendChild(infoWrap);

    const actions = createEl('div', 'erom-modal-actions');

    const btnClose = createEl('button', 'btn ghost');
    btnClose.type = 'button';
    btnClose.textContent = 'Tutup';
    actions.appendChild(btnClose);

    const btnChangePass = createEl('button', 'btn secondary');
    btnChangePass.type = 'button';
    btnChangePass.textContent = 'Tukar Password';
    actions.appendChild(btnChangePass);

    const btnLogout = createEl('button', 'btn bad');
    btnLogout.type = 'button';
    btnLogout.textContent = 'Log Keluar';
    actions.appendChild(btnLogout);

    box.appendChild(actions);

    btnClose.addEventListener('click', close);
    btnChangePass.addEventListener('click', () => {
      close();
      changeOwnPassword();
    });
    btnLogout.addEventListener('click', () => {
      close();
      onLogout(false);
    });
  });
}

export async function changeOwnPassword() {
  if (state.isDatabaseUnavailable || !state.user) return;

  const form = await modalForm(
    'Tukar Kata Laluan',
    [
      {
        name: 'oldP',
        type: 'password',
        label: 'Kata Laluan Lama',
        placeholder: 'Kata Laluan Lama',
        required: true,
        errorMessage: 'Sila masukkan kata laluan lama.'
      },
      {
        name: 'newP',
        type: 'password',
        label: 'Kata Laluan Baru',
        placeholder: 'Kata Laluan Baru',
        required: true,
        errorMessage: 'Sila masukkan kata laluan baharu.'
      }
    ],
    'Kemaskini',
    'Batal'
  );

  if (!form || state.isDatabaseUnavailable) return;

  const client = authHooks.getClient();
  if (!client) {
    authHooks.onDatabaseError('Perkhidmatan pangkalan data tidak tersedia.');
    return;
  }

  try {
    if (state.authMode === 'SUPABASE_AUTH' && client.auth) {
      if (!form.newP || form.newP.trim().length < 6) {
        return modalAlert('Gagal', 'Kata laluan baharu mesti sekurang-kurangnya 6 aksara.');
      }

      modalLoading('Mengemaskini...');
      const { error: verifyErr } = await client.auth.signInWithPassword({
        email: state.user.email,
        password: form.oldP
      });

      if (verifyErr) {
        modalClose();
        if (isDatabaseConnectionError(verifyErr)) {
          authHooks.onDatabaseError(verifyErr.message);
          return;
        }
        return modalAlert('Gagal', 'Kata laluan lama tidak tepat.');
      }

      const { data: updatedData, error: updateErr } = await client.auth.updateUser({
        password: form.newP
      });
      modalClose();

      if (updateErr) {
        if (isDatabaseConnectionError(updateErr)) {
          authHooks.onDatabaseError(updateErr.message);
          return;
        }
        return modalAlert('Gagal', updateErr.message || 'Gagal menukar kata laluan.');
      }

      if (updatedData && updatedData.user) {
        const { data: latestSession } = await client.auth.getSession();
        if (latestSession && latestSession.session) {
          state.sessionToken = latestSession.session.access_token || state.sessionToken;
          if (state.sessionToken) writeSessionStore('erom_session_token', state.sessionToken);
        }
      }

      await modalAlert('Berjaya', 'Kata laluan Super Admin ditukar.');
      return;
    }

    modalLoading('Mengemaskini...');
    const { data, error } = await client.rpc('fn_change_own_password_v2', {
      p_email: state.user.email,
      p_old_pass: form.oldP,
      p_new_pass: form.newP,
      p_session_token: getSessionToken()
    });
    modalClose();

    if (error && isDatabaseConnectionError(error)) {
      authHooks.onDatabaseError(error.message);
      return;
    }

    if (data && data.ok) {
      await modalAlert('Berjaya', 'Kata laluan ditukar.');
    } else {
      await modalAlert('Gagal', (data && data.error) || 'Ralat');
    }
  } catch (err) {
    modalClose();
    if (isDatabaseConnectionError(err)) {
      authHooks.onDatabaseError(err.message);
      return;
    }
    await modalAlert('Ralat', (err && err.message) || 'Ralat');
  }
}