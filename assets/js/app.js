import { getSupabaseClient, subscribeBookingsRealtime, teardownRealtime } from "../../realtime.js";
import {
  deleteCacheByPrefix,
  clearExpiredCache
} from "../../idb-cache.js";
import { abortMigrationOperations } from "../../migration.js";
import {
  $,
  formatMonthLabel,
  createEl,
  clearElementChildren,
  modalAlert,
  modalClose,
  setUiLockGuard,
  toastErr,
  toastInfo,
  toastOk
} from "./modules/ui-modal.js";
import {
  state,
  isAdminUser,
  initAuthSession,
  restoreSession,
  setupAuthStateListener,
  showLoginModal,
  showUserProfile
} from "./modules/auth-session.js";
import {
  ROOM_OPTIONS,
  CATEGORY_OPTIONS,
  initBookingCalendar,
  abortBookingCalendarOperations,
  toggleCalendarHint,
  toggleBookingForm,
  resetBookingForm,
  onRoomSelectChange,
  refreshCalendar,
  onGridClick,
  setRangeMode,
  onDateChange,
  onRangeChange,
  onBook
} from "./modules/booking-calendar.js";
import {
  ov,
  initOverviewAndMyBookings,
  abortOverviewOperations,
  loadOverview,
  populateUserFilter,
  switchOverviewView,
  renderOvTable,
  loadMyBookings
} from "./modules/overview-mybookings.js";
import {
  adminState,
  initAdminPanel,
  abortAdminOperations,
  adminAddUser,
  loadAdminUserList,
  loadAdminBookingList,
  executeBulkCancel,
  executeAdminSearch,
  renderAdminSearchTable,
  handleAdminExportJson,
  handleAdminImportJson,
  filterAdminUserList
} from "./modules/admin-panel.js";

const DB_CONNECT_TIMEOUT_MS = 8000;
const MAINTENANCE_PRIMARY_MESSAGE = 'Sistem sedang diselenggara dan akan kembali beroperasi secepat mungkin. Semua aktiviti tempahan dan capaian pengguna disekat buat sementara waktu sehingga sambungan pangkalan data pulih.';

let supaClient = null;
let isBootstrapped = false;
let isDropdownsInitialized = false;
let isRetryingConnection = false;

function registerModuleHooks() {
  setUiLockGuard(() => state.isDatabaseUnavailable);

  initAuthSession({
    getClient: () => supaClient,
    onDatabaseError: activateMaintenanceMode,
    teardownRealtime,
    switchTab,
    onSessionAuthenticated: async () => {
      populateUserFilter();
      if (isAdminUser()) {
        const tabAdmin = $('tabAdmin');
        if (tabAdmin && tabAdmin.classList.contains('active')) {
          loadAdminUserList();
        }
      }
      toggleBookingForm(true);
      loadMyBookings(false);
      if (ov.view === 'table') {
        clearElementChildren($('ovTableBody'));
        renderOvTable();
      }
    },
    onSessionCleared: async () => {
      abortAdminOperations();
      abortMigrationOperations();
      adminState.users = [];
      adminState.bookings = [];
      adminState.searchData = [];
      const adminUserSearchInput = $('adminUserSearchInput');
      if (adminUserSearchInput) adminUserSearchInput.value = '';
      const adminUserCountLabel = $('adminUserCountLabel');
      if (adminUserCountLabel) adminUserCountLabel.textContent = '';
      ov.filterUser = '';
      toggleBookingForm(false);
      if (ov.view === 'table') {
        clearElementChildren($('ovTableBody'));
        renderOvTable();
      }
      if (supaClient && !state.isDatabaseUnavailable) {
        setupRealtimeSubscription();
      }
    }
  });

  initBookingCalendar({
    getClient: () => supaClient,
    onDatabaseError: activateMaintenanceMode,
    onBookingMutated: async () => {
      loadOverview(false);
      loadMyBookings(false);
    }
  });

  initOverviewAndMyBookings({
    getClient: () => supaClient,
    onDatabaseError: activateMaintenanceMode,
    onBookingMutated: async (affectedRoom) => {
      if (state.room && (!affectedRoom || state.room === affectedRoom)) {
        refreshCalendar(false);
      }
      const tabAdminSearch = $('tabAdminSearch');
      if (tabAdminSearch && tabAdminSearch.classList.contains('active')) {
        executeAdminSearch();
      }
    }
  });

  initAdminPanel({
    getClient: () => supaClient,
    onDatabaseError: activateMaintenanceMode,
    onSyncAllViews: syncAllActiveViews,
    onRefreshCalendar: async (affectedRoom) => {
      if (state.room && (!affectedRoom || state.room === affectedRoom)) {
        refreshCalendar(false);
      }
    }
  });
}

async function clearActiveCaches() {
  await Promise.all([
    deleteCacheByPrefix('cal_'),
    deleteCacheByPrefix('ov_'),
    deleteCacheByPrefix('my_')
  ]).catch(() => {});
}

async function verifyDatabaseConnection(timeoutMs = DB_CONNECT_TIMEOUT_MS) {
  if (!supaClient) {
    return { ok: false, reason: 'Klien pangkalan data gagal dimulakan.' };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    let query = supaClient
      .from('v_bookings_active')
      .select('*', { head: true, count: 'exact' })
      .limit(1);

    if (controller && typeof query.abortSignal === 'function') {
      query = query.abortSignal(controller.signal);
    }

    const { error } = await query;
    if (error) {
      return {
        ok: false,
        reason: error.message || 'Sambungan ke pangkalan data gagal disahkan.'
      };
    }

    return { ok: true };
  } catch (err) {
    const reason = err && err.name === 'AbortError'
      ? 'Sambungan ke pelayan pangkalan data tamat masa.'
      : ((err && err.message) || 'Tidak dapat menghubungi pelayan pangkalan data.');
    return { ok: false, reason };
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
}

function ensureMaintenanceOverlay() {
  if (typeof document === 'undefined' || !document.body) return null;

  let overlay = $('maintenanceOverlay');
  if (!overlay) {
    overlay = createEl('div', 'maintenance-overlay');
    overlay.id = 'maintenanceOverlay';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'maintenanceTitle');
    overlay.setAttribute('aria-describedby', 'maintenanceMessage');

    const card = createEl('div', 'maintenance-card');

    const logo = document.createElement('img');
    logo.src = 'assets/img/logo-kpm.png';
    logo.alt = 'Logo KPM';
    logo.className = 'maintenance-logo';
    card.appendChild(logo);

    const badge = createEl('div', 'maintenance-badge');
    badge.textContent = 'PENYELENGGARAAN SISTEM';
    card.appendChild(badge);

    const title = createEl('h2', 'maintenance-title');
    title.id = 'maintenanceTitle';
    title.textContent = 'Sistem Sedang Diselenggara';
    card.appendChild(title);

    const msg = createEl('p', 'maintenance-message');
    msg.id = 'maintenanceMessage';
    msg.textContent = MAINTENANCE_PRIMARY_MESSAGE;
    card.appendChild(msg);

    const detail = createEl('p', 'maintenance-detail');
    detail.id = 'maintenanceDetail';
    detail.style.display = 'none';
    card.appendChild(detail);

    const actions = createEl('div', 'maintenance-actions');
    const retryBtn = createEl('button', 'btn');
    retryBtn.id = 'btnRetryDbConnection';
    retryBtn.type = 'button';
    retryBtn.textContent = 'Cuba Semula Sambungan';
    actions.appendChild(retryBtn);
    card.appendChild(actions);

    overlay.appendChild(card);
    document.body.appendChild(overlay);
  }

  const retryButton = $('btnRetryDbConnection');
  if (retryButton && retryButton.dataset.bound !== '1') {
    retryButton.dataset.bound = '1';
    retryButton.addEventListener('click', retryDatabaseConnection);
  }

  return overlay;
}

function activateMaintenanceMode(detailReason = '') {
  state.isDatabaseUnavailable = true;
  modalClose();

  abortAdminOperations();
  abortBookingCalendarOperations();
  abortOverviewOperations();
  abortMigrationOperations();

  if (supaClient) {
    teardownRealtime(supaClient).catch(() => {});
  }

  const mainWrap = document.querySelector('main.wrap') || document.querySelector('.wrap');
  if (mainWrap) {
    mainWrap.classList.add('maintenance-locked');
    mainWrap.setAttribute('aria-hidden', 'true');
    mainWrap.setAttribute('inert', '');
  }

  const overlay = ensureMaintenanceOverlay();
  if (!overlay) return;

  const messageEl = $('maintenanceMessage');
  if (messageEl) {
    messageEl.textContent = MAINTENANCE_PRIMARY_MESSAGE;
  }

  const detailEl = $('maintenanceDetail');
  if (detailEl) {
    const cleanReason = String(detailReason || '').trim();
    if (cleanReason) {
      detailEl.textContent = `Butiran Sambungan: ${cleanReason}`;
      detailEl.style.display = 'block';
    } else {
      detailEl.textContent = '';
      detailEl.style.display = 'none';
    }
  }

  overlay.removeAttribute('hidden');
  overlay.style.display = 'flex';

  const retryBtn = $('btnRetryDbConnection');
  if (retryBtn) {
    retryBtn.disabled = false;
    retryBtn.textContent = 'Cuba Semula Sambungan';
    retryBtn.focus();
  }
}

function deactivateMaintenanceMode() {
  state.isDatabaseUnavailable = false;

  const mainWrap = document.querySelector('main.wrap') || document.querySelector('.wrap');
  if (mainWrap) {
    mainWrap.classList.remove('maintenance-locked');
    mainWrap.removeAttribute('aria-hidden');
    mainWrap.removeAttribute('inert');
  }

  const overlay = $('maintenanceOverlay');
  if (overlay) {
    overlay.setAttribute('hidden', '');
    overlay.style.display = 'none';
  }
}

async function refreshServerEnvironmentConfig() {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), DB_CONNECT_TIMEOUT_MS) : null;

  try {
    const opts = {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    };
    if (controller) opts.signal = controller.signal;

    const response = await fetch('/api/config', opts);
    const data = await response.json().catch(() => null);

    if (!response.ok || !data || typeof data !== 'object' || Array.isArray(data)) {
      const errMsg = data && typeof data.error === 'string' && data.error.trim()
        ? data.error.trim()
        : 'Konfigurasi pelayan tidak tersedia.';
      throw new Error(errMsg);
    }

    const resolvedConfig = {
      SUPABASE_URL: String(data.SUPABASE_URL || '').trim(),
      SUPABASE_ANON_KEY: String(data.SUPABASE_ANON_KEY || '').trim(),
      SUPABASE_SCHEMA: String(data.SUPABASE_SCHEMA || 'erom_ag').trim() || 'erom_ag',
      GAS_ENDPOINT_URL: String(data.GAS_ENDPOINT_URL || '').trim()
    };

    if (!resolvedConfig.SUPABASE_URL || !resolvedConfig.SUPABASE_ANON_KEY) {
      throw new Error('Konfigurasi sambungan pangkalan data tidak lengkap.');
    }

    window.__ENV = Object.freeze(resolvedConfig);
    window.ENV_READY = Promise.resolve(window.__ENV);
    return window.__ENV;
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
}

async function retryDatabaseConnection() {
  if (isRetryingConnection) return;
  isRetryingConnection = true;

  const retryBtn = $('btnRetryDbConnection');
  if (retryBtn) {
    retryBtn.disabled = true;
    retryBtn.textContent = 'Menyemak Sambungan...';
  }

  try {
    const currentEnv = typeof window !== 'undefined' && window.__ENV ? window.__ENV : {};
    if (!currentEnv.SUPABASE_URL || !currentEnv.SUPABASE_ANON_KEY) {
      await refreshServerEnvironmentConfig();
    }

    if (!supaClient) {
      supaClient = await getSupabaseClient();
    }

    const health = await verifyDatabaseConnection(DB_CONNECT_TIMEOUT_MS);
    if (!health.ok) {
      activateMaintenanceMode(health.reason);
      toastErr('Pangkalan data masih belum dapat disambung.');
      return;
    }

    deactivateMaintenanceMode();
    await initializeAppData();
    toastOk('Sambungan pangkalan data berjaya dipulihkan.');
  } catch (err) {
    const reason = err && err.message ? err.message : 'Gagal menyambung ke pangkalan data.';
    activateMaintenanceMode(reason);
    toastErr('Pangkalan data masih belum dapat disambung.');
  } finally {
    isRetryingConnection = false;
    if (retryBtn && state.isDatabaseUnavailable) {
      retryBtn.disabled = false;
      retryBtn.textContent = 'Cuba Semula Sambungan';
    }
  }
}

function registerServiceWorker() {
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        reg.update().catch(() => {});
      })
      .catch(() => {});
  }
}

window.addEventListener('load', bootstrap);

async function initializeAppData() {
  await restoreSession();
  if (state.isDatabaseUnavailable) return;

  setupAuthStateListener();
  clearExpiredCache().catch(() => {});

  if (!isDropdownsInitialized) {
    const roomSel = $('roomSelect');
    const adminRoomSel = $('adminRoom');
    const adminSearchRoomSel = $('adminSearchRoom');
    ROOM_OPTIONS.forEach((r) => {
      if (roomSel) roomSel.appendChild(new Option(r, r));
      if (adminRoomSel) adminRoomSel.appendChild(new Option(r, r));
      if (adminSearchRoomSel) adminSearchRoomSel.appendChild(new Option(r, r));
    });

    const catSel = $('category');
    if (catSel) {
      CATEGORY_OPTIONS.forEach((c) => catSel.appendChild(new Option(c, c)));
    }

    const ovRoomFilter = $('ovRoomFilter');
    if (ovRoomFilter) {
      ROOM_OPTIONS.forEach((r) => ovRoomFilter.appendChild(new Option(r, r)));
    }

    isDropdownsInitialized = true;
  }

  toggleCalendarHint();
  setupRealtimeSubscription();
  await loadOverview(true);
}

async function bootstrap() {
  if (isBootstrapped) return;
  isBootstrapped = true;

  registerModuleHooks();
  registerServiceWorker();
  ensureMaintenanceOverlay();
  setupUI();

  if (window.ENV_READY) {
    try {
      await window.ENV_READY;
    } catch (err) {
      const reason = err && err.message ? err.message : 'Konfigurasi pelayan tidak lengkap.';
      activateMaintenanceMode(reason);
      return;
    }
  }

  try {
    supaClient = await getSupabaseClient();
  } catch (err) {
    const reason = err && err.message ? err.message : 'Gagal memulakan klien pangkalan data.';
    activateMaintenanceMode(reason);
    return;
  }

  const dbHealth = await verifyDatabaseConnection(DB_CONNECT_TIMEOUT_MS);
  if (!dbHealth.ok) {
    activateMaintenanceMode(dbHealth.reason);
    return;
  }

  deactivateMaintenanceMode();
  await initializeAppData();
}

async function syncAllActiveViews() {
  if (state.isDatabaseUnavailable) return;

  await clearActiveCaches();

  if (state.room) {
    await refreshCalendar(false);
  }
  if (state.isDatabaseUnavailable) return;

  await loadOverview(false);
  if (state.isDatabaseUnavailable) return;

  if (state.user) {
    await loadMyBookings(false);
  }
  if (state.isDatabaseUnavailable) return;

  if ($('tabAdminSearch') && $('tabAdminSearch').classList.contains('active')) {
    const startVal = $('adminSearchStartDate') ? $('adminSearchStartDate').value : '';
    const endVal = $('adminSearchEndDate') ? $('adminSearchEndDate').value : '';
    if (startVal && endVal) {
      await executeAdminSearch();
    }
  }
}

function setupRealtimeSubscription() {
  if (!supaClient || state.isDatabaseUnavailable) return;
  subscribeBookingsRealtime(
    supaClient,
    async (payload) => {
      await handleRealtimePayload(payload);
    },
    async () => {
      if (state.isDatabaseUnavailable) return;
      const health = await verifyDatabaseConnection(DB_CONNECT_TIMEOUT_MS);
      if (!health.ok) {
        activateMaintenanceMode(health.reason);
        return;
      }
      await syncAllActiveViews();
    }
  );
}

async function handleRealtimePayload(payload) {
  if (state.isDatabaseUnavailable) return;

  await syncAllActiveViews();
  if (state.isDatabaseUnavailable) return;

  const rec = payload.new || payload.old;
  if (!rec) return;

  const isSelf = state.user && (rec.nama_penempah === state.user.nama || rec.email === state.user.email);
  if (!isSelf) {
    const roomLabel = rec.bilik || 'Bilik';
    if (payload.eventType === 'INSERT') {
      toastInfo(`Tempahan baharu diterima: ${roomLabel}`);
    } else if (payload.eventType === 'UPDATE') {
      if (rec.status === 'DIBATALKAN') {
        toastInfo(`Tempahan dibatalkan: ${roomLabel}`);
      } else {
        toastInfo(`Jadual tempahan dikemaskini: ${roomLabel}`);
      }
    } else if (payload.eventType === 'DELETE') {
      toastInfo('Rekod tempahan dikeluarkan.');
    }
  }
}

function setupUI() {
  const retryBtn = $('btnRetryDbConnection');
  if (retryBtn && retryBtn.dataset.bound !== '1') {
    retryBtn.dataset.bound = '1';
    retryBtn.addEventListener('click', retryDatabaseConnection);
  }

  const mainLoginBtn = $('mainLoginBtn');
  if (mainLoginBtn) mainLoginBtn.addEventListener('click', showLoginModal);

  const userProfileBadge = $('userProfileBadge');
  if (userProfileBadge) {
    userProfileBadge.addEventListener('click', showUserProfile);
    userProfileBadge.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        showUserProfile();
      }
    });
  }

  const tabTempahanBtn = $('tabTempahanBtn');
  if (tabTempahanBtn) tabTempahanBtn.addEventListener('click', () => switchTab('tempahan'));

  const tabKalendarBtn = $('tabKalendarBtn');
  if (tabKalendarBtn) tabKalendarBtn.addEventListener('click', () => switchTab('kalendar'));

  const tabTempahanSayaBtn = $('tabTempahanSayaBtn');
  if (tabTempahanSayaBtn) tabTempahanSayaBtn.addEventListener('click', () => switchTab('tempahanSaya'));

  const tabAdminBtn = $('tabAdminBtn');
  if (tabAdminBtn) tabAdminBtn.addEventListener('click', () => switchTab('admin'));

  const tabAdminSearchBtn = $('tabAdminSearchBtn');
  if (tabAdminSearchBtn) tabAdminSearchBtn.addEventListener('click', () => switchTab('adminSearch'));

  const roomSelect = $('roomSelect');
  if (roomSelect) roomSelect.addEventListener('change', onRoomSelectChange);

  const btnRefresh = $('btnRefresh');
  if (btnRefresh) {
    btnRefresh.addEventListener('click', async () => {
      if (state.isDatabaseUnavailable) return;
      await clearActiveCaches();
      resetUI();
      toastInfo('Antara muka & cache telah ditetapkan semula');
    });
  }

  const btnPrev = $('btnPrev');
  if (btnPrev) btnPrev.addEventListener('click', () => changeMonth(state, -1, true));

  const btnNext = $('btnNext');
  if (btnNext) btnNext.addEventListener('click', () => changeMonth(state, 1, true));

  const ovPrev = $('ovPrev');
  if (ovPrev) ovPrev.addEventListener('click', () => changeMonth(ov, -1, false));

  const ovNext = $('ovNext');
  if (ovNext) ovNext.addEventListener('click', () => changeMonth(ov, 1, false));

  const monthLabel = $('monthLabel');
  if (monthLabel) monthLabel.textContent = formatMonthLabel(state.year, state.month);

  const ovMonthLabel = $('ovMonthLabel');
  if (ovMonthLabel) ovMonthLabel.textContent = formatMonthLabel(ov.year, ov.month);

  const toggleRangeOff = $('toggleRangeOff');
  if (toggleRangeOff) toggleRangeOff.addEventListener('click', () => setRangeMode(false));

  const toggleRangeOn = $('toggleRangeOn');
  if (toggleRangeOn) toggleRangeOn.addEventListener('click', () => setRangeMode(true));

  const pickedDate = $('pickedDate');
  if (pickedDate) pickedDate.addEventListener('change', onDateChange);

  const fromDate = $('fromDate');
  if (fromDate) fromDate.addEventListener('change', onRangeChange);

  const toDate = $('toDate');
  if (toDate) toDate.addEventListener('change', onRangeChange);

  const grid = $('grid');
  if (grid) grid.addEventListener('click', onGridClick);

  const btnBook = $('btnBook');
  if (btnBook) btnBook.addEventListener('click', onBook);

  const btnViewCalendar = $('btnViewCalendar');
  if (btnViewCalendar) btnViewCalendar.addEventListener('click', () => switchOverviewView('calendar'));

  const btnViewTable = $('btnViewTable');
  if (btnViewTable) btnViewTable.addEventListener('click', () => switchOverviewView('table'));

  const ovRoomFilter = $('ovRoomFilter');
  if (ovRoomFilter) {
    ovRoomFilter.addEventListener('change', () => {
      if (state.isDatabaseUnavailable) return;
      ov.filterRoom = ovRoomFilter.value;
      ov.filterUser = '';
      const userFilterEl = $('ovUserFilter');
      if (userFilterEl) userFilterEl.value = '';

      populateUserFilter();
      renderOvTable();
    });
  }

  const userFilterEl = $('ovUserFilter');
  if (userFilterEl) {
    userFilterEl.addEventListener('change', () => {
      if (state.isDatabaseUnavailable) return;
      ov.filterUser = userFilterEl.value;
      renderOvTable();
    });
  }

  const btnRefreshMyBookings = $('btnRefreshMyBookings');
  if (btnRefreshMyBookings) {
    btnRefreshMyBookings.addEventListener('click', async () => {
      if (state.isDatabaseUnavailable) return;
      await deleteCacheByPrefix('my_');
      loadMyBookings(true);
    });
  }

  const adminAddUserBtn = $('adminAddUserBtn');
  if (adminAddUserBtn) adminAddUserBtn.addEventListener('click', adminAddUser);

  const adminRefreshUsers = $('adminRefreshUsers');
  if (adminRefreshUsers) adminRefreshUsers.addEventListener('click', loadAdminUserList);

  const adminUserSearchInput = $('adminUserSearchInput');
  if (adminUserSearchInput) {
    adminUserSearchInput.addEventListener('input', filterAdminUserList);
  }

  const btnClearAdminUserSearch = $('btnClearAdminUserSearch');
  if (btnClearAdminUserSearch) {
    btnClearAdminUserSearch.addEventListener('click', () => {
      if (state.isDatabaseUnavailable) return;
      const searchEl = $('adminUserSearchInput');
      if (searchEl) {
        searchEl.value = '';
        searchEl.focus();
      }
      filterAdminUserList();
    });
  }

  const btnAdminLoad = $('btnAdminLoad');
  if (btnAdminLoad) btnAdminLoad.addEventListener('click', loadAdminBookingList);

  const btnBulkCancel = $('btnBulkCancel');
  if (btnBulkCancel) btnBulkCancel.addEventListener('click', executeBulkCancel);

  const btnExportJson = $('btnExportJson');
  if (btnExportJson) {
    btnExportJson.addEventListener('click', handleAdminExportJson);
  }

  const btnImportJson = $('btnImportJson');
  if (btnImportJson) {
    btnImportJson.addEventListener('click', handleAdminImportJson);
  }

  const btnAdminExecuteSearch = $('btnAdminExecuteSearch');
  if (btnAdminExecuteSearch) btnAdminExecuteSearch.addEventListener('click', executeAdminSearch);

  const btnAdminPrintSearch = $('btnAdminPrintSearch');
  if (btnAdminPrintSearch) {
    btnAdminPrintSearch.addEventListener('click', () => {
      if (state.isDatabaseUnavailable) return;
      window.print();
    });
  }

  const adminSearchUserFilter = $('adminSearchUserFilter');
  if (adminSearchUserFilter) {
    adminSearchUserFilter.addEventListener('change', () => {
      if (state.isDatabaseUnavailable) return;
      renderAdminSearchTable();
    });
  }
}

function resetUI() {
  if (state.isDatabaseUnavailable) return;

  const now = new Date();
  state.year = now.getFullYear();
  state.month = now.getMonth() + 1;
  const monthLabel = $('monthLabel');
  if (monthLabel) monthLabel.textContent = formatMonthLabel(state.year, state.month);

  state.days = [];
  clearElementChildren($('grid'));
  document.querySelectorAll('.tile.sel').forEach((el) => el.classList.remove('sel'));

  const roomSelect = $('roomSelect');
  if (roomSelect) roomSelect.value = '';
  state.room = '';
  toggleCalendarHint();

  resetBookingForm(true);

  const adminRoom = $('adminRoom');
  if (adminRoom) adminRoom.value = '';
  clearElementChildren($('adminList'));
  adminState.bookings = [];

  const adminUserSearchInput = $('adminUserSearchInput');
  if (adminUserSearchInput) adminUserSearchInput.value = '';
  filterAdminUserList();

  if (!isAdminUser()) {
    adminState.users = [];
    const adminUserCountLabel = $('adminUserCountLabel');
    if (adminUserCountLabel) adminUserCountLabel.textContent = '';
    const adminLoginBox = $('adminLoginBox');
    if (adminLoginBox) adminLoginBox.style.display = 'block';
    const adminPanel = $('adminPanel');
    if (adminPanel) adminPanel.style.display = 'none';
    const tabAdminSearchBtn = $('tabAdminSearchBtn');
    if (tabAdminSearchBtn) tabAdminSearchBtn.style.display = 'none';
  }

  switchTab('tempahan');
  window.scrollTo({ top: 0, behavior: 'smooth' });

  ov.year = now.getFullYear();
  ov.month = now.getMonth() + 1;
  ov.filterRoom = '';
  ov.filterUser = '';
  const ovRoomFilter = $('ovRoomFilter');
  if (ovRoomFilter) ovRoomFilter.value = '';
  const ovUserFilter = $('ovUserFilter');
  if (ovUserFilter) ovUserFilter.value = '';

  const ovMonthLabel = $('ovMonthLabel');
  if (ovMonthLabel) ovMonthLabel.textContent = formatMonthLabel(ov.year, ov.month);
  loadOverview(true);
}

function changeMonth(obj, delta, refreshCal) {
  if (state.isDatabaseUnavailable) return;

  let m = obj.month + delta;
  let y = obj.year;
  if (m < 1) {
    m = 12;
    y--;
  } else if (m > 12) {
    m = 1;
    y++;
  }
  obj.month = m;
  obj.year = y;

  if (obj === state) {
    const monthLabel = $('monthLabel');
    if (monthLabel) monthLabel.textContent = formatMonthLabel(y, m);
  }
  if (obj === ov) {
    const ovMonthLabel = $('ovMonthLabel');
    if (ovMonthLabel) ovMonthLabel.textContent = formatMonthLabel(y, m);
    loadOverview(true);
  }

  if (refreshCal && state.room) refreshCalendar(true);
}

function switchTab(name) {
  if (state.isDatabaseUnavailable) return;

  const targetBtnId = `tab${name.charAt(0).toUpperCase() + name.slice(1)}Btn`;
  const targetPaneId = `tab${name.charAt(0).toUpperCase() + name.slice(1)}`;

  document.querySelectorAll('.tabbtn').forEach((b) => b.classList.toggle('active', b.id === targetBtnId));
  document.querySelectorAll('.tabpane').forEach((p) => p.classList.toggle('active', p.id === targetPaneId));

  if (name === 'admin' || name === 'adminSearch') {
    if (isAdminUser()) {
      if (name === 'admin') {
        const adminLoginBox = $('adminLoginBox');
        if (adminLoginBox) adminLoginBox.style.display = 'none';
        const adminPanel = $('adminPanel');
        if (adminPanel) adminPanel.style.display = 'block';
        const userBody = $('adminUserListBody');
        if (userBody && userBody.children.length <= 1) loadAdminUserList();
      }
    } else {
      const adminLoginBox = $('adminLoginBox');
      if (adminLoginBox) adminLoginBox.style.display = 'block';
      const adminPanel = $('adminPanel');
      if (adminPanel) adminPanel.style.display = 'none';
      if (state.user && !isAdminUser()) {
        modalAlert('Akses Ditolak', 'Hanya akaun PENTADBIR dibenarkan.');
        switchTab('tempahan');
      }
    }
  }
}