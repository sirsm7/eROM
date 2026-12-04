import { deleteCacheByPrefix } from '../../../idb-cache.js';
import {
  exportDatabaseJSON,
  importDatabaseJSON,
  renderMigrationStatus
} from '../../../migration.js';
import {
  $,
  toHHMM,
  clearElementChildren,
  modalAlert,
  modalClose,
  modalConfirm,
  modalForm,
  modalLoading,
  toastErr,
  toastOk,
  toastWarn
} from './ui-modal.js';
import {
  state,
  isAdminUser,
  getSessionToken,
  isDatabaseConnectionError,
  verifySuperAdminServer
} from './auth-session.js';
import {
  openUnifiedBookingEditModal,
  cancelBooking,
  loadOverview,
  loadMyBookings
} from './overview-mybookings.js';

export const adminState = {
  users: [],
  bookings: [],
  searchData: []
};

const PRIORITY_SEKTOR = 'pengurusan tertinggi';

function normalizeSektorKey(sektor) {
  return String(sektor || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function sortUsersBySektorAndName(users) {
  return [...users].sort((a, b) => {
    const sekA = String(a && a.sektor ? a.sektor : '').trim();
    const sekB = String(b && b.sektor ? b.sektor : '').trim();
    const normA = normalizeSektorKey(sekA);
    const normB = normalizeSektorKey(sekB);
    const isTopA = normA === PRIORITY_SEKTOR || normA.startsWith(PRIORITY_SEKTOR);
    const isTopB = normB === PRIORITY_SEKTOR || normB.startsWith(PRIORITY_SEKTOR);

    if (isTopA && !isTopB) return -1;
    if (!isTopA && isTopB) return 1;

    const sekCmp = sekA.localeCompare(sekB, 'ms', { sensitivity: 'base' });
    if (sekCmp !== 0) return sekCmp;

    const namaA = String(a && a.nama ? a.nama : '').trim();
    const namaB = String(b && b.nama ? b.nama : '').trim();
    return namaA.localeCompare(namaB, 'ms', { sensitivity: 'base' });
  });
}

let adminHooks = {
  getClient: () => null,
  onDatabaseError: () => {},
  onSyncAllViews: async () => {},
  onRefreshCalendar: async () => {}
};

let adminSearchAbortController = null;
let adminBookingListAbortController = null;
let adminUserListAbortController = null;

export function initAdminPanel(hooks = {}) {
  adminHooks = {
    ...adminHooks,
    ...hooks
  };
}

export function abortAdminOperations() {
  if (adminSearchAbortController) {
    adminSearchAbortController.abort();
    adminSearchAbortController = null;
  }
  if (adminBookingListAbortController) {
    adminBookingListAbortController.abort();
    adminBookingListAbortController = null;
  }
  if (adminUserListAbortController) {
    adminUserListAbortController.abort();
    adminUserListAbortController = null;
  }
}

async function ensureAdminAccess() {
  if (!isAdminUser()) {
    return { ok: false, error: 'Akses ditolak. Hanya Pentadbir dibenarkan.' };
  }
  const verified = await verifySuperAdminServer();
  if (!verified || !verified.ok) {
    return {
      ok: false,
      error: (verified && verified.error) || 'Sesi pentadbir tidak sah atau telah tamat tempoh.'
    };
  }
  return {
    ok: true,
    email: verified.email || state.user.email,
    token: verified.token || getSessionToken()
  };
}

export async function handleAdminExportJson() {
  if (state.isDatabaseUnavailable) return;
  const statusEl = $('migrationStatusArea');

  const authCheck = await ensureAdminAccess();
  if (!authCheck.ok) {
    renderMigrationStatus(statusEl, { type: 'error', title: 'Akses Ditolak', message: authCheck.error });
    return toastErr(authCheck.error);
  }

  const btnExportJson = $('btnExportJson');
  const btnImportJson = $('btnImportJson');
  if (btnExportJson) btnExportJson.disabled = true;
  if (btnImportJson) btnImportJson.disabled = true;

  renderMigrationStatus(statusEl, {
    type: 'info',
    title: 'Memulakan Eksport Sandaran JSON...',
    message: 'Sedang menghubungi pelayan pangkalan data, sila tunggu sebentar.'
  });

  try {
    const result = await exportDatabaseJSON({
      statusEl,
      adminEmail: authCheck.email,
      sessionToken: authCheck.token
    });

    if (result && result.ok) {
      toastOk('Fail sandaran JSON berjaya dijana.');
    } else {
      const errMsg = (result && result.error) || 'Gagal menjana sandaran JSON.';
      if (isDatabaseConnectionError(errMsg)) {
        adminHooks.onDatabaseError(errMsg);
        return;
      }
      toastErr(errMsg);
    }
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      adminHooks.onDatabaseError(err.message);
      return;
    }
    const msg = err && err.message ? err.message : 'Ralat tidak dijangka semasa mengeksport JSON.';
    renderMigrationStatus(statusEl, { type: 'error', title: 'Eksport Sandaran Gagal', message: msg });
    toastErr(msg);
  } finally {
    if (btnExportJson) btnExportJson.disabled = false;
    if (btnImportJson) btnImportJson.disabled = false;
  }
}

export async function handleAdminImportJson() {
  if (state.isDatabaseUnavailable) return;
  const statusEl = $('migrationStatusArea');

  const authCheck = await ensureAdminAccess();
  if (!authCheck.ok) {
    renderMigrationStatus(statusEl, { type: 'error', title: 'Akses Ditolak', message: authCheck.error });
    return toastErr(authCheck.error);
  }

  const fileInput = $('importJsonFile');
  const btnExportJson = $('btnExportJson');
  const btnImportJson = $('btnImportJson');
  const file = fileInput && fileInput.files ? fileInput.files[0] : null;

  if (!file) {
    const msg = 'Sila pilih fail sandaran .json terlebih dahulu.';
    renderMigrationStatus(statusEl, { type: 'warning', title: 'Tiada Fail Dipilih', message: msg });
    return toastWarn(msg);
  }

  const isConfirmed = await modalConfirm(
    'Pulihkan Data 1-to-1 JSON?',
    'Rekod sedia ada dengan kunci utama yang sama akan dikemaskini dan rekod baharu akan ditambah mengikut susunan jadual sistem. Teruskan?',
    'Ya, Pulihkan Data'
  );

  if (!isConfirmed || state.isDatabaseUnavailable) return;

  if (btnExportJson) btnExportJson.disabled = true;
  if (btnImportJson) btnImportJson.disabled = true;

  renderMigrationStatus(statusEl, {
    type: 'info',
    title: 'Memulakan Pemulihan Data JSON...',
    message: 'Sedang mengesahkan fail dan menghantar transaksi ke pangkalan data.'
  });

  try {
    const result = await importDatabaseJSON(file, {
      statusEl,
      adminEmail: authCheck.email,
      sessionToken: authCheck.token,
      onComplete: async () => {
        if (fileInput) fileInput.value = '';
        await adminHooks.onSyncAllViews();
        await loadAdminUserList();
        const adminRoom = $('adminRoom');
        if (adminRoom && adminRoom.value) {
          await loadAdminBookingList();
        }
      }
    });

    if (result && result.ok) {
      toastOk('Pemulihan data 1-to-1 selesai dan paparan telah disegarkan.');
    } else {
      const errMsg = (result && result.error) || 'Gagal mengimport fail JSON.';
      if (isDatabaseConnectionError(errMsg)) {
        adminHooks.onDatabaseError(errMsg);
        return;
      }
      toastErr(errMsg);
    }
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      adminHooks.onDatabaseError(err.message);
      return;
    }
    const msg = err && err.message ? err.message : 'Ralat tidak dijangka semasa mengimport JSON.';
    renderMigrationStatus(statusEl, { type: 'error', title: 'Import / Pemulihan Gagal', message: msg });
    toastErr(msg);
  } finally {
    if (btnExportJson) btnExportJson.disabled = false;
    if (btnImportJson) btnImportJson.disabled = false;
  }
}

export async function adminAddUser() {
  if (state.isDatabaseUnavailable) return;

  const authCheck = await ensureAdminAccess();
  if (!authCheck.ok) {
    return modalAlert('Akses Ditolak', authCheck.error);
  }

  const formValues = await modalForm(
    'Tambah Pegawai Baharu',
    [
      {
        name: 'nama',
        type: 'text',
        label: 'Nama Penuh',
        placeholder: 'Contoh: Ahmad bin Ali',
        required: true,
        errorMessage: 'Sila lengkapkan semua ruang.'
      },
      {
        name: 'sektor',
        type: 'text',
        label: 'Sektor / Unit',
        placeholder: 'Contoh: Sektor Pengurusan',
        required: true,
        errorMessage: 'Sila lengkapkan semua ruang.'
      },
      {
        name: 'email',
        type: 'email',
        label: 'Emel Rasmi (ID Log Masuk)',
        placeholder: 'Contoh: ahmad@moe.gov.my',
        required: true,
        errorMessage: 'Sila lengkapkan semua ruang.'
      },
      {
        name: 'pass',
        type: 'text',
        label: 'Kata Laluan Sementara',
        value: 'ppdag@12345',
        required: true,
        errorMessage: 'Sila lengkapkan semua ruang.'
      }
    ],
    'Daftar Pegawai',
    'Batal'
  );

  if (!formValues || state.isDatabaseUnavailable) return;

  const client = adminHooks.getClient();
  if (!client) {
    adminHooks.onDatabaseError('Perkhidmatan pangkalan data tidak tersedia.');
    return;
  }

  modalLoading('Mendaftar Pegawai...');

  try {
    const { data, error } = await client.rpc('fn_admin_create_user_v2', {
      p_admin_email: authCheck.email,
      p_session_token: authCheck.token,
      p_new_email: formValues.email,
      p_new_password: formValues.pass,
      p_new_name: formValues.nama,
      p_new_sektor: formValues.sektor
    });

    modalClose();

    if (error && isDatabaseConnectionError(error)) {
      adminHooks.onDatabaseError(error.message);
      return;
    }

    if (data && data.ok) {
      await modalAlert('Berjaya', 'Pegawai baharu telah didaftarkan.');
      loadAdminUserList();
    } else {
      await modalAlert('Gagal', (data && data.error) || (error && error.message) || 'Ralat semasa mendaftar pegawai');
    }
  } catch (err) {
    modalClose();
    if (isDatabaseConnectionError(err)) {
      adminHooks.onDatabaseError(err.message);
      return;
    }
    await modalAlert('Gagal', (err && err.message) || 'Ralat semasa mendaftar pegawai');
  }
}

export async function loadAdminUserList() {
  if (state.isDatabaseUnavailable) return;

  const tbody = $('adminUserListBody');
  const client = adminHooks.getClient();
  if (!tbody || !client || !state.user) return;

  if (adminUserListAbortController) {
    adminUserListAbortController.abort();
  }
  const controller = new AbortController();
  adminUserListAbortController = controller;

  clearElementChildren(tbody);

  const loadingTr = document.createElement('tr');
  const loadingTd = document.createElement('td');
  loadingTd.colSpan = 4;
  loadingTd.style.cssText = 'text-align:center;padding:15px';
  loadingTd.textContent = 'Memuatkan...';
  loadingTr.appendChild(loadingTd);
  tbody.appendChild(loadingTr);

  try {
    const { data, error } = await client.rpc('fn_get_all_users_secure_v2', {
      p_email: state.user.email,
      p_session_token: getSessionToken()
    });

    if (controller.signal.aborted || state.isDatabaseUnavailable) return;

    if (error && isDatabaseConnectionError(error)) {
      adminHooks.onDatabaseError(error.message);
      return;
    }

    clearElementChildren(tbody);

    if (error || !data || !data.ok) {
      adminState.users = [];
      const countEl = $('adminUserCountLabel');
      if (countEl) countEl.textContent = '';
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 4;
      td.style.cssText = 'text-align:center;color:red';
      td.textContent = 'Gagal akses data pengguna.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    const rawUsers = Array.isArray(data.data) ? data.data : [];
    adminState.users = sortUsersBySektorAndName(rawUsers);
    renderAdminUserTable();
  } catch (err) {
    if (controller.signal.aborted) return;
    if (isDatabaseConnectionError(err)) {
      adminHooks.onDatabaseError(err.message);
    }
  }
}

export function filterAdminUserList() {
  if (state.isDatabaseUnavailable) return;
  renderAdminUserTable();
}

export function renderAdminUserTable() {
  const tbody = $('adminUserListBody');
  if (!tbody) return;

  clearElementChildren(tbody);

  const searchInput = $('adminUserSearchInput');
  const keyword = searchInput ? String(searchInput.value || '').trim().toLowerCase() : '';
  const allUsers = Array.isArray(adminState.users) ? adminState.users : [];

  const filteredUsers = keyword
    ? allUsers.filter((u) => {
        const nama = String(u && u.nama ? u.nama : '').toLowerCase();
        const sektor = String(u && u.sektor ? u.sektor : '').toLowerCase();
        const email = String(u && u.email ? u.email : '').toLowerCase();
        return nama.includes(keyword) || sektor.includes(keyword) || email.includes(keyword);
      })
    : allUsers;

  const countEl = $('adminUserCountLabel');
  if (countEl) {
    if (allUsers.length === 0) {
      countEl.textContent = '0 pegawai';
    } else if (keyword) {
      countEl.textContent = `Menunjukkan ${filteredUsers.length} daripada ${allUsers.length} pegawai`;
    } else {
      countEl.textContent = `Jumlah: ${allUsers.length} pegawai`;
    }
  }

  if (allUsers.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 4;
    td.style.cssText = 'text-align:center;padding:15px';
    td.textContent = 'Tiada pengguna ditemui.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  if (filteredUsers.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 4;
    td.style.cssText = 'text-align:center;padding:15px';
    td.textContent = 'Tiada pegawai sepadan dengan carian.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  const docFrag = document.createDocumentFragment();

  filteredUsers.forEach((u) => {
    const tr = document.createElement('tr');
    tr.style.borderBottom = '1px solid #f1f5f9';

    const tdNama = document.createElement('td');
    tdNama.style.padding = '10px';
    tdNama.textContent = u.nama;
    tr.appendChild(tdNama);

    const tdSektor = document.createElement('td');
    tdSektor.style.padding = '10px';
    const normSektor = normalizeSektorKey(u.sektor);
    if (normSektor === PRIORITY_SEKTOR || normSektor.startsWith(PRIORITY_SEKTOR)) {
      tdSektor.style.fontWeight = '600';
    }
    tdSektor.textContent = u.sektor;
    tr.appendChild(tdSektor);

    const tdEmail = document.createElement('td');
    tdEmail.style.padding = '10px';
    tdEmail.textContent = u.email;
    tr.appendChild(tdEmail);

    const tdAction = document.createElement('td');
    tdAction.style.cssText = 'padding:10px; text-align:center; white-space:nowrap;';

    const btnEdit = document.createElement('button');
    btnEdit.type = 'button';
    btnEdit.className = 'btn-reset btn-edit-user';
    btnEdit.dataset.id = u.id;
    btnEdit.textContent = 'Edit';
    btnEdit.style.cssText = 'color:var(--primary); border-color:var(--primary);';
    btnEdit.onclick = () => adminEditUser(u);
    tdAction.appendChild(btnEdit);

    const btnReset = document.createElement('button');
    btnReset.type = 'button';
    btnReset.className = 'btn-reset';
    btnReset.dataset.id = u.id;
    btnReset.dataset.email = u.email;
    btnReset.textContent = 'Reset';
    btnReset.style.marginLeft = '5px';
    btnReset.onclick = () => adminResetPassword(btnReset.dataset.id, btnReset.dataset.email);
    tdAction.appendChild(btnReset);

    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'btn-reset btn-delete-user';
    btnDel.dataset.id = u.id;
    btnDel.dataset.email = u.email;
    btnDel.textContent = 'Buang';
    btnDel.style.cssText = 'color:var(--bad); border-color:var(--bad); margin-left:5px;';
    btnDel.onclick = () => adminDeleteUser(btnDel.dataset.id, btnDel.dataset.email);
    tdAction.appendChild(btnDel);

    tr.appendChild(tdAction);
    docFrag.appendChild(tr);
  });

  tbody.appendChild(docFrag);
}

export async function adminEditUser(userRecord) {
  if (state.isDatabaseUnavailable || !userRecord) return;

  const authCheck = await ensureAdminAccess();
  if (!authCheck.ok) {
    return modalAlert('Akses Ditolak', authCheck.error);
  }

  const formValues = await modalForm(
    'Edit Maklumat Pegawai',
    [
      {
        name: 'nama',
        type: 'text',
        label: 'Nama Penuh',
        value: userRecord.nama || '',
        placeholder: 'Contoh: Ahmad bin Ali',
        required: true,
        errorMessage: 'Sila masukkan nama penuh pegawai.'
      },
      {
        name: 'sektor',
        type: 'text',
        label: 'Sektor / Unit',
        value: userRecord.sektor || '',
        placeholder: 'Contoh: Pengurusan Tertinggi',
        required: true,
        errorMessage: 'Sila masukkan sektor atau unit pegawai.'
      },
      {
        name: 'email',
        type: 'email',
        label: 'Emel Rasmi (ID Log Masuk)',
        value: userRecord.email || '',
        placeholder: 'Contoh: ahmad@moe.gov.my',
        required: true,
        errorMessage: 'Sila masukkan emel rasmi pegawai.'
      }
    ],
    'Simpan Perubahan',
    'Batal'
  );

  if (!formValues || state.isDatabaseUnavailable) return;

  const newNama = String(formValues.nama || '').trim();
  const newSektor = String(formValues.sektor || '').trim();
  const newEmail = String(formValues.email || '').trim().toLowerCase();
  const oldNama = String(userRecord.nama || '').trim();
  const oldSektor = String(userRecord.sektor || '').trim();
  const oldEmail = String(userRecord.email || '').trim().toLowerCase();

  if (newNama === oldNama && newSektor === oldSektor && newEmail === oldEmail) {
    toastOk('Tiada perubahan dikesan.');
    return;
  }

  const isConfirmed = await modalConfirm(
    'Sahkan Kemaskini Pegawai?',
    `Simpan perubahan maklumat bagi ${oldNama} (${oldEmail})?`,
    'Ya, Simpan'
  );

  if (!isConfirmed || state.isDatabaseUnavailable) return;

  const client = adminHooks.getClient();
  if (!client) {
    adminHooks.onDatabaseError('Perkhidmatan pangkalan data tidak tersedia.');
    return;
  }

  modalLoading('Mengemaskini maklumat pegawai...');

  try {
    const { data, error } = await client.rpc('fn_admin_update_user_v2', {
      p_admin_email: authCheck.email,
      p_session_token: authCheck.token,
      p_target_id: userRecord.id,
      p_new_name: newNama,
      p_new_sektor: newSektor,
      p_new_email: newEmail
    });

    modalClose();

    if (error && isDatabaseConnectionError(error)) {
      adminHooks.onDatabaseError(error.message);
      return;
    }

    if (data && data.ok) {
      if (
        state.user &&
        (String(state.user.id) === String(userRecord.id) ||
          String(state.user.email || '').trim().toLowerCase() === oldEmail)
      ) {
        state.user.nama = newNama;
        state.user.sektor = newSektor;
        state.user.email = newEmail;
        const userDisplayName = $('userDisplayName');
        if (userDisplayName && newNama) {
          userDisplayName.textContent = newNama.split(' ')[0];
        }
        try {
          if (typeof window !== 'undefined' && window.sessionStorage) {
            window.sessionStorage.setItem('erom_user', JSON.stringify(state.user));
          }
        } catch {}
      }

      await Promise.all([
        deleteCacheByPrefix('cal_'),
        deleteCacheByPrefix('ov_'),
        deleteCacheByPrefix('my_')
      ]).catch(() => {});

      toastOk('Maklumat pegawai berjaya dikemaskini.');
      await loadAdminUserList();
      await adminHooks.onSyncAllViews();
    } else {
      await modalAlert('Gagal', (data && data.error) || (error && error.message) || 'Ralat semasa mengemaskini maklumat pegawai');
    }
  } catch (err) {
    modalClose();
    if (isDatabaseConnectionError(err)) {
      adminHooks.onDatabaseError(err.message);
      return;
    }
    await modalAlert('Gagal', (err && err.message) || 'Ralat semasa mengemaskini maklumat pegawai');
  }
}

export async function adminResetPassword(id, email) {
  if (state.isDatabaseUnavailable) return;

  const authCheck = await ensureAdminAccess();
  if (!authCheck.ok) {
    return modalAlert('Akses Ditolak', authCheck.error);
  }

  const isConfirmed = await modalConfirm(
    'Reset Kata Laluan?',
    `Reset password ${email} kepada 'ppdag@12345'?`,
    'Ya, Reset'
  );

  if (isConfirmed && !state.isDatabaseUnavailable) {
    const client = adminHooks.getClient();
    if (!client) {
      adminHooks.onDatabaseError('Perkhidmatan pangkalan data tidak tersedia.');
      return;
    }
    modalLoading('Memproses...');
    try {
      const { data, error } = await client.rpc('fn_admin_reset_password_v2', {
        p_admin_email: authCheck.email,
        p_target_id: id,
        p_session_token: authCheck.token
      });
      modalClose();

      if (error && isDatabaseConnectionError(error)) {
        adminHooks.onDatabaseError(error.message);
        return;
      }

      if (data && data.ok) {
        await modalAlert('Berjaya', 'Kata laluan telah ditetapkan semula.');
      } else {
        await modalAlert('Gagal', (data && data.error) || (error && error.message) || 'Ralat tidak diketahui');
      }
    } catch (err) {
      modalClose();
      if (isDatabaseConnectionError(err)) {
        adminHooks.onDatabaseError(err.message);
        return;
      }
      await modalAlert('Gagal', (err && err.message) || 'Ralat tidak diketahui');
    }
  }
}

export async function adminDeleteUser(id, email) {
  if (state.isDatabaseUnavailable) return;

  const authCheck = await ensureAdminAccess();
  if (!authCheck.ok) {
    return modalAlert('Akses Ditolak', authCheck.error);
  }

  if (email === state.user.email) {
    return modalAlert('Tidak Dibenarkan', 'Anda tidak boleh membuang akaun anda sendiri.');
  }

  const isConfirmed = await modalConfirm(
    'Buang Pegawai?',
    `Anda pasti mahu memadam akaun pegawai ${email}? Semua rekod login berkaitan akan terhapus. (Sila pastikan anda juga menguruskan tempahan bilik mereka jika perlu).`,
    'Ya, Padam',
    'Batal',
    true
  );

  if (isConfirmed && !state.isDatabaseUnavailable) {
    const client = adminHooks.getClient();
    if (!client) {
      adminHooks.onDatabaseError('Perkhidmatan pangkalan data tidak tersedia.');
      return;
    }
    modalLoading('Memadam akaun...');

    try {
      const { data, error } = await client.rpc('fn_admin_delete_user_v2', {
        p_admin_email: authCheck.email,
        p_session_token: authCheck.token,
        p_target_id: id
      });

      modalClose();

      if (error && isDatabaseConnectionError(error)) {
        adminHooks.onDatabaseError(error.message);
        return;
      }

      if (data && data.ok) {
        toastOk('Akaun pegawai telah dipadam.');
        loadAdminUserList();
      } else {
        await modalAlert('Gagal', (data && data.error) || (error && error.message) || 'Ralat semasa memadam pegawai');
      }
    } catch (err) {
      modalClose();
      if (isDatabaseConnectionError(err)) {
        adminHooks.onDatabaseError(err.message);
        return;
      }
      await modalAlert('Gagal', (err && err.message) || 'Ralat semasa memadam pegawai');
    }
  }
}

export async function loadAdminBookingList() {
  if (state.isDatabaseUnavailable) return;

  const adminRoom = $('adminRoom');
  const room = adminRoom ? adminRoom.value : '';
  if (!room) return toastWarn('Sila pilih bilik dahulu');

  const listDiv = $('adminList');
  const client = adminHooks.getClient();
  if (!listDiv || !client || !state.user) return;

  const authCheck = await ensureAdminAccess();
  if (!authCheck.ok) {
    return modalAlert('Akses Ditolak', authCheck.error);
  }

  if (adminBookingListAbortController) {
    adminBookingListAbortController.abort();
  }
  const controller = new AbortController();
  adminBookingListAbortController = controller;

  clearElementChildren(listDiv);

  const loadingDiv = document.createElement('div');
  loadingDiv.style.cssText = 'padding:10px;text-align:center';
  loadingDiv.textContent = 'Memuatkan...';
  listDiv.appendChild(loadingDiv);

  try {
    const { data, error } = await client.rpc('fn_admin_list_bookings_v2', {
      p_email: authCheck.email,
      p_bilik: room,
      p_session_token: authCheck.token
    });

    if (controller.signal.aborted || state.isDatabaseUnavailable) return;

    if (error && isDatabaseConnectionError(error)) {
      adminHooks.onDatabaseError(error.message);
      return;
    }

    clearElementChildren(listDiv);

    if (!data || !data.ok) {
      const errorDiv = document.createElement('div');
      errorDiv.style.color = 'red';
      errorDiv.textContent = 'Ralat memuatkan data.';
      listDiv.appendChild(errorDiv);
      return;
    }

    const bookings = data.data;
    adminState.bookings = bookings;

    if (bookings.length === 0) {
      const emptyDiv = document.createElement('div');
      emptyDiv.style.cssText = 'padding:10px;text-align:center';
      emptyDiv.textContent = 'Tiada tempahan akan datang.';
      listDiv.appendChild(emptyDiv);
      return;
    }

    const table = document.createElement('table');
    table.style.cssText = 'width:100%; border-collapse:collapse; font-size:0.85rem;';

    const thead = document.createElement('thead');
    const trHead = document.createElement('tr');
    trHead.style.cssText = 'background:#f8fafc; text-align:left;';

    const thChk = document.createElement('th');
    thChk.style.cssText = 'padding:8px;width:30px';
    const chkAll = document.createElement('input');
    chkAll.type = 'checkbox';
    chkAll.id = 'chkAllDynamic';
    thChk.appendChild(chkAll);
    trHead.appendChild(thChk);

    ['Tarikh', 'Masa', 'Tujuan', 'Penempah', 'Edit'].forEach((text, i) => {
      const th = document.createElement('th');
      th.style.padding = '8px';
      if (i === 4) th.style.textAlign = 'center';
      th.textContent = text;
      trHead.appendChild(th);
    });

    thead.appendChild(trHead);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');

    bookings.forEach((b) => {
      const tr = document.createElement('tr');
      tr.style.borderBottom = '1px solid #eee';

      const tdChk = document.createElement('td');
      tdChk.style.cssText = 'padding:8px;text-align:center';
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.className = 'chk-item';
      chk.value = b.id;
      tdChk.appendChild(chk);
      tr.appendChild(tdChk);

      const tdTarikh = document.createElement('td');
      tdTarikh.style.padding = '8px';
      tdTarikh.textContent = b.tarikh;
      tr.appendChild(tdTarikh);

      const tdMasa = document.createElement('td');
      tdMasa.style.padding = '8px';
      tdMasa.textContent = `${toHHMM(b.masa_mula)}-${toHHMM(b.masa_tamat)}`;
      tr.appendChild(tdMasa);

      const tdTujuan = document.createElement('td');
      tdTujuan.style.padding = '8px';
      tdTujuan.textContent = b.tujuan;
      tr.appendChild(tdTujuan);

      const tdPenempah = document.createElement('td');
      tdPenempah.style.padding = '8px';
      tdPenempah.textContent = b.nama_penempah;
      tr.appendChild(tdPenempah);

      const tdAction = document.createElement('td');
      tdAction.style.cssText = 'padding:8px;text-align:center';
      const btnEdit = document.createElement('button');
      btnEdit.type = 'button';
      btnEdit.className = 'btn-edit';
      btnEdit.dataset.id = b.id;
      btnEdit.style.cssText = 'border:none;background:none;cursor:pointer;min-height:36px;';
      btnEdit.textContent = '✏️';
      btnEdit.onclick = () => openEditModal(btnEdit.dataset.id);
      tdAction.appendChild(btnEdit);
      tr.appendChild(tdAction);

      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    listDiv.appendChild(table);

    const chkAllDynamic = $('chkAllDynamic');
    if (chkAllDynamic) {
      chkAllDynamic.addEventListener('change', (e) => {
        document.querySelectorAll('.chk-item').forEach((c) => {
          c.checked = e.target.checked;
        });
      });
    }
  } catch (err) {
    if (controller.signal.aborted) return;
    if (isDatabaseConnectionError(err)) {
      adminHooks.onDatabaseError(err.message);
    }
  }
}

export async function executeBulkCancel() {
  if (state.isDatabaseUnavailable) return;

  const authCheck = await ensureAdminAccess();
  if (!authCheck.ok) {
    return modalAlert('Akses Ditolak', authCheck.error);
  }

  const checked = document.querySelectorAll('.chk-item:checked');
  if (checked.length === 0) return toastWarn('Pilih sekurang-kurangnya satu tempahan.');

  const ids = Array.from(checked).map((c) => c.value);

  const form = await modalForm(
    'Sebab Pembatalan?',
    [
      {
        name: 'reason',
        type: 'text',
        label: 'Nyatakan Sebab',
        placeholder: 'Cth: Penyelenggaraan Bilik',
        required: true,
        errorMessage: 'Sila nyatakan sebab pembatalan.'
      }
    ],
    'Teruskan',
    'Batal'
  );

  if (!form || !form.reason || state.isDatabaseUnavailable) return;

  const client = adminHooks.getClient();
  if (!client) {
    adminHooks.onDatabaseError('Perkhidmatan pangkalan data tidak tersedia.');
    return;
  }

  const isConfirmed = await modalConfirm(
    'Sahkan Pembatalan Pukal?',
    `Anda akan membatalkan ${ids.length} tempahan terpilih dengan sebab: "${form.reason}".`,
    'Ya, Batalkan Pukal',
    'Batal',
    true
  );

  if (!isConfirmed || state.isDatabaseUnavailable) return;

  modalLoading('Membatalkan...');
  try {
    const { data, error } = await client.rpc('fn_delete_booking_bulk_secure_v2', {
      p_ids: ids,
      p_email: authCheck.email,
      p_reason: form.reason,
      p_session_token: authCheck.token
    });
    modalClose();

    if (error && isDatabaseConnectionError(error)) {
      adminHooks.onDatabaseError(error.message);
      return;
    }

    if (data && data.ok) {
      toastOk(`${data.updated} tempahan dibatalkan.`);
      await Promise.all([
        deleteCacheByPrefix('cal_'),
        deleteCacheByPrefix('ov_'),
        deleteCacheByPrefix('my_')
      ]).catch(() => {});
      loadAdminBookingList();
      loadMyBookings(false);
      await adminHooks.onRefreshCalendar();
      loadOverview(false);
    } else {
      await modalAlert('Ralat', (data && data.error) || (error && error.message) || 'Gagal melaksanakan pembatalan pukal.');
    }
  } catch (err) {
    modalClose();
    if (isDatabaseConnectionError(err)) {
      adminHooks.onDatabaseError(err.message);
      return;
    }
    await modalAlert('Ralat', (err && err.message) || 'Gagal melaksanakan pembatalan pukal.');
  }
}

export async function openEditModal(id) {
  if (state.isDatabaseUnavailable) return;

  const b = adminState.bookings.find((x) => x.id === id);
  if (!b) return;

  await openUnifiedBookingEditModal(b, 'Edit Tempahan', id, async () => {
    loadAdminBookingList();
    loadMyBookings(false);
    await adminHooks.onRefreshCalendar();
    loadOverview(false);
    const tabAdminSearch = $('tabAdminSearch');
    if (tabAdminSearch && tabAdminSearch.classList.contains('active')) executeAdminSearch();
  });
}

export async function executeAdminSearch() {
  if (state.isDatabaseUnavailable) return;

  const authCheck = await ensureAdminAccess();
  if (!authCheck.ok) {
    return modalAlert('Akses Ditolak', authCheck.error);
  }

  const startDateEl = $('adminSearchStartDate');
  const endDateEl = $('adminSearchEndDate');
  const roomEl = $('adminSearchRoom');
  const startDate = startDateEl ? startDateEl.value : '';
  const endDate = endDateEl ? endDateEl.value : '';
  const room = roomEl ? roomEl.value : '';
  const tbody = $('adminSearchTableBody');

  if (!tbody) return;

  if (!startDate || !endDate) {
    return toastWarn('Sila pilih tarikh mula dan akhir');
  }
  if (startDate > endDate) {
    return toastWarn('Tarikh mula mesti sebelum atau sama dengan tarikh akhir');
  }

  const client = adminHooks.getClient();
  if (!client) {
    adminHooks.onDatabaseError('Perkhidmatan pangkalan data tidak tersedia.');
    return;
  }

  if (adminSearchAbortController) {
    adminSearchAbortController.abort();
  }
  const controller = new AbortController();
  adminSearchAbortController = controller;

  clearElementChildren(tbody);

  const loadingTr = document.createElement('tr');
  const loadingTd = document.createElement('td');
  loadingTd.colSpan = 7;
  loadingTd.style.cssText = 'text-align:center;padding:15px';
  loadingTd.textContent = 'Memuatkan...';
  loadingTr.appendChild(loadingTd);
  tbody.appendChild(loadingTr);

  const adminSearchStats = $('adminSearchStats');
  if (adminSearchStats) adminSearchStats.style.display = 'none';

  const btnAdminPrintSearch = $('btnAdminPrintSearch');
  if (btnAdminPrintSearch) btnAdminPrintSearch.style.display = 'none';

  modalLoading('Mencari rekod...');

  try {
    let query = client
      .from('v_bookings_active')
      .select('*')
      .gte('tarikh', startDate)
      .lte('tarikh', endDate)
      .order('tarikh', { ascending: true })
      .order('masa_mula', { ascending: true });

    if (room) {
      query = query.eq('bilik', room);
    }

    if (typeof query.abortSignal === 'function') {
      query = query.abortSignal(controller.signal);
    }

    const { data, error } = await query;

    if (controller.signal.aborted || state.isDatabaseUnavailable) return;

    modalClose();
    clearElementChildren(tbody);

    if (error) {
      if (isDatabaseConnectionError(error)) {
        adminHooks.onDatabaseError(error.message);
        return;
      }
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.style.cssText = 'text-align:center;color:red';
      td.textContent = 'Ralat memuatkan carian.';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return toastErr('Gagal membuat carian');
    }

    adminState.searchData = data || [];

    populateAdminSearchUserFilter();
    renderAdminSearchTable();
  } catch (err) {
    if (controller.signal.aborted) return;
    modalClose();
    if (isDatabaseConnectionError(err)) {
      adminHooks.onDatabaseError(err.message);
      return;
    }
    toastErr('Gagal membuat carian');
  }
}

function populateAdminSearchUserFilter() {
  const filterEl = $('adminSearchUserFilter');
  if (!filterEl) return;

  clearElementChildren(filterEl);

  const defaultOpt = document.createElement('option');
  defaultOpt.value = '';
  defaultOpt.textContent = '— Semua Penempah —';
  filterEl.appendChild(defaultOpt);

  if (!adminState.searchData || adminState.searchData.length === 0) {
    filterEl.disabled = true;
    return;
  }

  const uniqueNames = [...new Set(adminState.searchData.map((b) => b.nama_penempah))].sort();

  uniqueNames.forEach((name) => {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    filterEl.appendChild(opt);
  });

  filterEl.disabled = false;
  filterEl.value = '';
}

export function renderAdminSearchTable() {
  const tbody = $('adminSearchTableBody');
  if (!tbody) return;

  let data = adminState.searchData;
  const filterUserEl = $('adminSearchUserFilter');
  const filterUser = filterUserEl ? filterUserEl.value : '';

  if (filterUser) {
    data = data.filter((b) => b.nama_penempah === filterUser);
  }

  clearElementChildren(tbody);

  const adminSearchStats = $('adminSearchStats');
  const btnAdminPrintSearch = $('btnAdminPrintSearch');

  if (!data || data.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 7;
    td.style.cssText = 'text-align:center;padding:15px';
    td.textContent = 'Tiada tempahan ditemui untuk kriteria ini.';
    tr.appendChild(td);
    tbody.appendChild(tr);

    if (adminSearchStats) adminSearchStats.style.display = 'none';
    if (btnAdminPrintSearch) btnAdminPrintSearch.style.display = 'none';
    return;
  }

  const totalBookings = data.length;
  const uniqueUsers = new Set(data.map((b) => b.nama_penempah)).size;

  const sektorCounts = {};
  data.forEach((b) => {
    const sek = b.sektor || 'Tiada Sektor';
    sektorCounts[sek] = (sektorCounts[sek] || 0) + 1;
  });

  let topSektor = '-';
  let maxSektorCount = 0;
  for (const sek in sektorCounts) {
    if (sektorCounts[sek] > maxSektorCount) {
      maxSektorCount = sektorCounts[sek];
      topSektor = `${sek} (${maxSektorCount})`;
    }
  }

  const statTotalBookings = $('statTotalBookings');
  if (statTotalBookings) statTotalBookings.textContent = totalBookings;
  const statUniqueUsers = $('statUniqueUsers');
  if (statUniqueUsers) statUniqueUsers.textContent = uniqueUsers;
  const statTopSektor = $('statTopSektor');
  if (statTopSektor) statTopSektor.textContent = topSektor;
  if (adminSearchStats) adminSearchStats.style.display = 'block';
  if (btnAdminPrintSearch) btnAdminPrintSearch.style.display = 'inline-block';

  const docFrag = document.createDocumentFragment();

  data.forEach((b) => {
    const tr = document.createElement('tr');

    const tdTarikh = document.createElement('td');
    tdTarikh.textContent = b.tarikh;
    tr.appendChild(tdTarikh);

    const tdMasa = document.createElement('td');
    tdMasa.style.fontFamily = 'monospace';
    tdMasa.textContent = `${toHHMM(b.masa_mula)}-${toHHMM(b.masa_tamat)}`;
    tr.appendChild(tdMasa);

    const tdBilik = document.createElement('td');
    tdBilik.textContent = b.bilik;
    tr.appendChild(tdBilik);

    const tdTujuan = document.createElement('td');
    tdTujuan.textContent = b.tujuan;
    tr.appendChild(tdTujuan);

    const tdSektor = document.createElement('td');
    tdSektor.textContent = b.sektor || '-';
    tr.appendChild(tdSektor);

    const tdPenempah = document.createElement('td');
    const strongPenempah = document.createElement('strong');
    strongPenempah.textContent = b.nama_penempah;
    tdPenempah.appendChild(strongPenempah);
    tr.appendChild(tdPenempah);

    const tdAction = document.createElement('td');
    tdAction.style.textAlign = 'center';

    const divWrap = document.createElement('div');
    divWrap.style.cssText = 'display:flex; gap:8px; justify-content:center;';

    const btnEdit = document.createElement('button');
    btnEdit.type = 'button';
    btnEdit.className = 'btn-icon-edit-search';
    btnEdit.dataset.id = b.booking_id;
    btnEdit.title = 'Kemaskini Tempahan';
    btnEdit.textContent = '✏️';
    btnEdit.style.cssText = 'background:none; border:none; cursor:pointer; font-size:1.1rem; min-height:36px;';
    btnEdit.addEventListener('click', () => openAdminSearchEditModal(btnEdit.dataset.id, adminState.searchData));
    divWrap.appendChild(btnEdit);

    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'btn-icon-del-search';
    btnDel.dataset.id = b.booking_id;
    btnDel.title = 'Batal Tempahan';
    btnDel.textContent = '🗑️';
    btnDel.style.cssText = 'background:none; border:none; cursor:pointer; font-size:1.1rem; min-height:36px;';
    btnDel.addEventListener('click', async () => {
      await cancelBooking(btnDel.dataset.id);
    });
    divWrap.appendChild(btnDel);

    tdAction.appendChild(divWrap);
    tr.appendChild(tdAction);

    docFrag.appendChild(tr);
  });

  tbody.appendChild(docFrag);
}

export async function openAdminSearchEditModal(id, searchData) {
  if (state.isDatabaseUnavailable) return;

  const b = searchData.find((x) => x.booking_id === id);
  if (!b) return;

  await openUnifiedBookingEditModal(b, 'Edit Tempahan (Admin)', id, async () => {
    executeAdminSearch();
    loadOverview(false);
    loadMyBookings(false);
    await adminHooks.onRefreshCalendar(b.bilik);
  });
}