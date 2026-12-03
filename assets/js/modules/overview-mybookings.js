import {
  getCacheEntry,
  setCache,
  deleteCacheByPrefix
} from '../../../idb-cache.js';
import {
  $,
  pad2,
  firstDay,
  lastDay,
  todayYMD,
  toHHMM,
  toYMDNorm,
  toMinutes,
  createEl,
  clearElementChildren,
  modalAlert,
  modalClose,
  modalConfirm,
  modalForm,
  modalLoading,
  toastErr,
  toastOk
} from './ui-modal.js';
import {
  state,
  isAdminUser,
  ensureValidSessionToken,
  handleInvalidSessionError,
  isDatabaseConnectionError
} from './auth-session.js';
import { ROOM_OPTIONS } from './booking-calendar.js';

export const ov = {
  year: new Date().getFullYear(),
  month: new Date().getMonth() + 1,
  days: [],
  bookings: [],
  view: 'calendar',
  filterRoom: '',
  filterUser: ''
};

let overviewHooks = {
  getClient: () => null,
  onDatabaseError: () => {},
  onBookingMutated: async () => {}
};

let ovAbortController = null;
let myBookingsAbortController = null;

export function initOverviewAndMyBookings(hooks = {}) {
  overviewHooks = {
    ...overviewHooks,
    ...hooks
  };
}

export function abortOverviewOperations() {
  if (ovAbortController) {
    ovAbortController.abort();
    ovAbortController = null;
  }
  if (myBookingsAbortController) {
    myBookingsAbortController.abort();
    myBookingsAbortController = null;
  }
}

export async function loadOverview(loading) {
  const client = overviewHooks.getClient();
  if (state.isDatabaseUnavailable || !client) return;

  const start = firstDay(ov.year, ov.month);
  const end = lastDay(ov.year, ov.month);
  const cacheKey = `ov_${ov.year}_${pad2(ov.month)}`;

  let hasCachedData = false;
  try {
    const cached = await getCacheEntry(cacheKey);
    if (cached && Array.isArray(cached.data)) {
      hasCachedData = true;
      ov.bookings = cached.data;
      processOverviewData(ov.bookings);
      populateUserFilter();
      renderOvTable();
      renderOvCalendar();
    }
  } catch {}

  if (ovAbortController) {
    ovAbortController.abort();
  }
  const controller = new AbortController();
  ovAbortController = controller;

  if (loading && !hasCachedData) modalLoading('Mengemaskini...');

  try {
    let query = client
      .from('v_bookings_active')
      .select('*')
      .gte('tarikh', start)
      .lte('tarikh', end)
      .order('tarikh', { ascending: true })
      .order('masa_mula', { ascending: true });

    if (typeof query.abortSignal === 'function') {
      query = query.abortSignal(controller.signal);
    }

    const { data, error } = await query;

    if (controller.signal.aborted || state.isDatabaseUnavailable) return;
    if (loading && !hasCachedData) modalClose();

    if (error) {
      if (isDatabaseConnectionError(error)) {
        overviewHooks.onDatabaseError(error.message);
      }
      return;
    }

    const freshData = data || [];
    ov.bookings = freshData;
    processOverviewData(ov.bookings);
    populateUserFilter();
    renderOvTable();
    renderOvCalendar();

    setCache(cacheKey, freshData, 300).catch(() => {});
  } catch (err) {
    if (controller.signal.aborted) return;
    if (loading && !hasCachedData) modalClose();
    if (isDatabaseConnectionError(err)) {
      overviewHooks.onDatabaseError(err.message);
    }
  }
}

export function populateUserFilter() {
  const filterEl = $('ovUserFilter');
  if (!filterEl) return;

  clearElementChildren(filterEl);

  const defaultOpt = document.createElement('option');
  defaultOpt.value = '';
  defaultOpt.textContent = '— Semua Penempah —';
  filterEl.appendChild(defaultOpt);

  if (!state.user) return;

  const today = todayYMD();
  let validBookings = ov.bookings.filter((b) => toYMDNorm(b.tarikh) >= today);

  if (ov.filterRoom) {
    validBookings = validBookings.filter((b) => b.bilik === ov.filterRoom);
  }

  const uniqueNames = [...new Set(validBookings.map((b) => b.nama_penempah))].sort();

  uniqueNames.forEach((name) => {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    filterEl.appendChild(opt);
  });

  filterEl.value = ov.filterUser;
}

function processOverviewData(bookings) {
  const daysMap = new Map();
  const daysInMonth = new Date(ov.year, ov.month, 0).getDate();

  for (let d = 1; d <= daysInMonth; d++) {
    const ymd = `${ov.year}-${pad2(ov.month)}-${pad2(d)}`;
    daysMap.set(ymd, { date: ymd, rooms: [], counts: { red: 0, orange: 0 } });
  }

  const perRoomPerDay = new Map();
  bookings.forEach((b) => {
    const ymd = toYMDNorm(b.tarikh);
    const key = `${ymd}|${b.bilik}`;
    if (!perRoomPerDay.has(key)) {
      perRoomPerDay.set(key, { count: 0, totalMin: 0 });
    }
    const curr = perRoomPerDay.get(key);
    curr.count += 1;
    curr.totalMin += toMinutes(b.masa_tamat) - toMinutes(b.masa_mula);
  });

  perRoomPerDay.forEach((val, key) => {
    const [date, roomName] = key.split('|');
    const dayData = daysMap.get(date);
    if (dayData) {
      const isFull = val.totalMin >= 360 || val.count >= 6;
      const status = isFull ? 'red' : 'orange';
      dayData.rooms.push({ room: roomName, status: status });
      if (isFull) dayData.counts.red++;
      else dayData.counts.orange++;
    }
  });

  ov.days = Array.from(daysMap.values());
}

export function switchOverviewView(view) {
  if (state.isDatabaseUnavailable) return;

  ov.view = view;
  const btnViewCalendar = $('btnViewCalendar');
  const btnViewTable = $('btnViewTable');
  const ovCalendarWrap = $('ovCalendarWrap');
  const ovTableWrap = $('ovTableWrap');

  if (btnViewCalendar) btnViewCalendar.classList.toggle('active', view === 'calendar');
  if (btnViewTable) btnViewTable.classList.toggle('active', view === 'table');
  if (ovCalendarWrap) ovCalendarWrap.style.display = view === 'calendar' ? 'block' : 'none';
  if (ovTableWrap) ovTableWrap.style.display = view === 'table' ? 'block' : 'none';

  if (view === 'table') {
    renderOvTable();
  }
}

export function renderOvTable() {
  const tbody = $('ovTableBody');
  if (!tbody) return;

  clearElementChildren(tbody);

  let list = ov.bookings;
  const today = todayYMD();

  list = list.filter((b) => toYMDNorm(b.tarikh) >= today);

  if (ov.filterRoom) list = list.filter((b) => b.bilik === ov.filterRoom);
  if (ov.filterUser) list = list.filter((b) => b.nama_penempah === ov.filterUser);

  if (!list.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.style.cssText = 'text-align:center;padding:15px';
    td.textContent = 'Tiada tempahan semasa atau akan datang.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  const docFrag = document.createDocumentFragment();

  list.forEach((b) => {
    const tr = document.createElement('tr');

    let canAction = false;
    if (state.user && state.user.role) {
      if (isAdminUser()) {
        canAction = true;
      } else if (state.user.nama === b.nama_penempah) {
        canAction = true;
      }
    }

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

    const tdPenempah = document.createElement('td');
    const strongPenempah = document.createElement('strong');
    strongPenempah.textContent = b.nama_penempah;
    tdPenempah.appendChild(strongPenempah);
    tr.appendChild(tdPenempah);

    const tdAction = document.createElement('td');
    tdAction.style.textAlign = 'center';

    if (canAction) {
      const divWrap = document.createElement('div');
      divWrap.style.cssText = 'display:flex; gap:8px; justify-content:center;';

      const btnEdit = document.createElement('button');
      btnEdit.type = 'button';
      btnEdit.className = 'btn-icon-edit-user';
      btnEdit.dataset.id = b.booking_id;
      btnEdit.title = 'Kemaskini Tempahan';
      btnEdit.textContent = '✏️';
      btnEdit.style.cssText = 'background:none; border:none; cursor:pointer; font-size:1.1rem; min-height:36px;';
      btnEdit.addEventListener('click', () => openUserEditModal(btnEdit.dataset.id));
      divWrap.appendChild(btnEdit);

      const btnDel = document.createElement('button');
      btnDel.type = 'button';
      btnDel.className = 'btn-icon-del';
      btnDel.dataset.id = b.booking_id;
      btnDel.title = 'Batal Tempahan';
      btnDel.textContent = '🗑️';
      btnDel.style.cssText = 'background:none; border:none; cursor:pointer; font-size:1.1rem; min-height:36px;';
      btnDel.addEventListener('click', () => cancelBooking(btnDel.dataset.id));
      divWrap.appendChild(btnDel);

      tdAction.appendChild(divWrap);
    } else {
      const spanPlaceholder = document.createElement('span');
      spanPlaceholder.style.cssText = 'color:#ccc; font-size:0.8rem;';
      spanPlaceholder.textContent = '-';
      tdAction.appendChild(spanPlaceholder);
    }

    tr.appendChild(tdAction);
    docFrag.appendChild(tr);
  });

  tbody.appendChild(docFrag);
}

export function renderOvCalendar() {
  const grid = $('ovGrid');
  if (!grid) return;

  clearElementChildren(grid);

  const lastDayOfMonth = new Date(ov.year, ov.month, 0).getDate();
  const firstDow = (new Date(ov.year, ov.month - 1, 1).getDay() + 6) % 7;

  const docFrag = document.createDocumentFragment();

  for (let i = 0; i < firstDow; i++) {
    docFrag.appendChild(createEl('div', 'blank'));
  }

  const dayMap = new Map((ov.days || []).map((d) => [d.date, d]));

  for (let d = 1; d <= lastDayOfMonth; d++) {
    const ymd = `${ov.year}-${pad2(ov.month)}-${pad2(d)}`;
    const dayData = dayMap.get(ymd);

    const tile = createEl('div', 'tile');

    const top = createEl('div', 'date');
    top.textContent = d;

    if (dayData && (dayData.counts.red > 0 || dayData.counts.orange > 0)) {
      const div = createEl('div', 'cnt-group');
      if (dayData.counts.red > 0) {
        const spanRed = document.createElement('span');
        spanRed.className = 'cnt-pill red';
        spanRed.textContent = `P:${dayData.counts.red}`;
        div.appendChild(spanRed);
      }
      if (dayData.counts.orange > 0) {
        const spanOrange = document.createElement('span');
        spanOrange.className = 'cnt-pill orange';
        spanOrange.textContent = `S:${dayData.counts.orange}`;
        div.appendChild(spanOrange);
      }
      top.appendChild(div);
    }
    tile.appendChild(top);

    const body = createEl('div', 'body');
    if (dayData && dayData.rooms.length > 0) {
      const list = createEl('div', 'listRooms');
      dayData.rooms.forEach((it) => {
        const pill = createEl('span', `pill ${it.status}`);
        pill.textContent = it.room;
        list.appendChild(pill);
      });
      body.appendChild(list);
    }
    tile.appendChild(body);
    docFrag.appendChild(tile);
  }

  grid.appendChild(docFrag);
  renderOvSummary();
}

export function renderOvSummary() {
  const list = $('ovSummaryList');
  if (!list) return;
  clearElementChildren(list);

  const counter = new Map();
  ov.bookings.forEach((b) => {
    counter.set(b.bilik, (counter.get(b.bilik) || 0) + 1);
  });

  if (counter.size === 0) {
    list.textContent = 'Tiada data.';
    return;
  }

  const rows = ROOM_OPTIONS
    .map((room) => [room, counter.get(room) || 0])
    .filter((x) => x[1] > 0)
    .sort((a, b) => b[1] - a[1]);

  const docFrag = document.createDocumentFragment();

  rows.forEach(([room, c], index) => {
    const wrapper = document.createElement('span');
    wrapper.appendChild(document.createTextNode(`• ${room} (`));
    const strong = document.createElement('strong');
    strong.textContent = c;
    wrapper.appendChild(strong);
    wrapper.appendChild(document.createTextNode(' tempahan)'));
    docFrag.appendChild(wrapper);

    if (index < rows.length - 1) {
      docFrag.appendChild(document.createElement('br'));
    }
  });

  list.appendChild(docFrag);
  const ovSummaryWrap = $('ovSummaryWrap');
  if (ovSummaryWrap) ovSummaryWrap.style.display = 'block';
}

export async function cancelBooking(id) {
  if (state.isDatabaseUnavailable || !state.user) return;

  const isConfirmed = await modalConfirm(
    'HAPUSKAN TEMPAHAN?',
    'Tindakan ini akan memadam rekod anda secara kekal dan tidak boleh dikembalikan.',
    'Ya, Hapus Serta-merta',
    'Batal',
    true
  );

  if (isConfirmed && !state.isDatabaseUnavailable) {
    const client = overviewHooks.getClient();
    if (!client) {
      overviewHooks.onDatabaseError('Perkhidmatan pangkalan data tidak tersedia.');
      return;
    }
    modalLoading('Membatalkan...');
    try {
      const sessionCheck = await ensureValidSessionToken();
      if (!sessionCheck.ok) {
        modalClose();
        if (!sessionCheck.isDbError) {
          await modalAlert('Gagal', sessionCheck.error || 'Sesi tidak sah. Sila log masuk semula.');
        }
        return;
      }

      const { data, error } = await client.rpc('fn_cancel_booking_secure_v2', {
        p_booking_id: id,
        p_email: state.user.email,
        p_reason: 'Dibatalkan oleh pengguna',
        p_session_token: sessionCheck.token
      });
      modalClose();

      if (error && isDatabaseConnectionError(error)) {
        overviewHooks.onDatabaseError(error.message);
        return;
      }

      if (data && data.ok) {
        toastOk('Berjaya dibatalkan');
        await Promise.all([
          deleteCacheByPrefix('cal_'),
          deleteCacheByPrefix('ov_'),
          deleteCacheByPrefix('my_')
        ]).catch(() => {});
        loadOverview(false);
        loadMyBookings(false);
        await overviewHooks.onBookingMutated();
      } else {
        const errMsg = (data && data.error) || (error && error.message) || 'Ralat';
        await handleInvalidSessionError(errMsg);
        await modalAlert('Gagal', errMsg);
      }
    } catch (err) {
      modalClose();
      if (isDatabaseConnectionError(err)) {
        overviewHooks.onDatabaseError(err.message);
        return;
      }
      await modalAlert('Ralat', (err && err.message) || 'Ralat');
    }
  }
}

export async function openUnifiedBookingEditModal(booking, titleText, recordId, onAfterUpdate) {
  if (state.isDatabaseUnavailable || !booking || !state.user) return;

  const form = await modalForm(
    titleText,
    [
      {
        name: 'd',
        type: 'date',
        label: 'Tarikh',
        value: toYMDNorm(booking.tarikh),
        required: true
      },
      {
        name: 's',
        type: 'time',
        label: 'Masa Mula',
        value: toHHMM(booking.masa_mula),
        min: '08:00',
        max: '17:00',
        step: '1800',
        required: true
      },
      {
        name: 'e',
        type: 'time',
        label: 'Masa Tamat',
        value: toHHMM(booking.masa_tamat),
        min: '08:00',
        max: '17:00',
        step: '1800',
        required: true
      },
      {
        name: 'n',
        type: 'text',
        label: 'Tujuan',
        value: booking.tujuan,
        required: true
      }
    ],
    'Simpan',
    'Batal'
  );

  if (!form || state.isDatabaseUnavailable) return;

  const client = overviewHooks.getClient();
  if (!client) {
    overviewHooks.onDatabaseError('Perkhidmatan pangkalan data tidak tersedia.');
    return;
  }

  const isConfirmed = await modalConfirm(
    'Simpan Perubahan?',
    'Maklumat tempahan asal akan digantikan dengan data baharu.'
  );
  if (!isConfirmed || state.isDatabaseUnavailable) return;

  modalLoading('Menyimpan...');
  try {
    const sessionCheck = await ensureValidSessionToken();
    if (!sessionCheck.ok) {
      modalClose();
      if (!sessionCheck.isDbError) {
        await modalAlert('Gagal', sessionCheck.error || 'Sesi tidak sah. Sila log masuk semula.');
      }
      return;
    }

    const { data, error } = await client.rpc('fn_update_booking_secure_v2', {
      p_booking_id: recordId,
      p_email: state.user.email,
      p_date: form.d,
      p_start: form.s,
      p_end: form.e,
      p_category: booking.kategori,
      p_note: form.n,
      p_sektor: booking.sektor,
      p_nama: booking.nama_penempah,
      p_session_token: sessionCheck.token
    });
    modalClose();

    if (error && isDatabaseConnectionError(error)) {
      overviewHooks.onDatabaseError(error.message);
      return;
    }

    if (data && data.ok) {
      toastOk('Tempahan berjaya dikemaskini.');
      await Promise.all([
        deleteCacheByPrefix('cal_'),
        deleteCacheByPrefix('ov_'),
        deleteCacheByPrefix('my_')
      ]).catch(() => {});
      if (typeof onAfterUpdate === 'function') {
        await onAfterUpdate();
      }
    } else {
      const errMsg = (data && data.error) || (error && error.message) || 'Ralat tidak diketahui';
      await handleInvalidSessionError(errMsg);
      await modalAlert('Ralat', errMsg);
    }
  } catch (err) {
    modalClose();
    if (isDatabaseConnectionError(err)) {
      overviewHooks.onDatabaseError(err.message);
      return;
    }
    await modalAlert('Ralat', (err && err.message) || 'Ralat tidak diketahui');
  }
}

export async function openUserEditModal(id) {
  if (state.isDatabaseUnavailable) return;

  let b = ov.bookings.find((x) => x.booking_id === id);
  if (!b) b = state.myBookings.find((x) => x.booking_id === id);
  if (!b) return;

  await openUnifiedBookingEditModal(b, 'Kemaskini Tempahan', id, async () => {
    loadOverview(false);
    loadMyBookings(false);
    await overviewHooks.onBookingMutated(b.bilik);
  });
}

export async function loadMyBookings(showLoading) {
  const client = overviewHooks.getClient();
  if (state.isDatabaseUnavailable || !state.user || !client) return;

  const today = todayYMD();
  const cacheKey = `my_${encodeURIComponent(state.user.nama)}_${today}`;

  let hasCachedData = false;
  try {
    const cached = await getCacheEntry(cacheKey);
    if (cached && Array.isArray(cached.data)) {
      hasCachedData = true;
      state.myBookings = cached.data;
      renderMyBookingsTable();
    }
  } catch {}

  if (myBookingsAbortController) {
    myBookingsAbortController.abort();
  }
  const controller = new AbortController();
  myBookingsAbortController = controller;

  if (showLoading && !hasCachedData) modalLoading('Memuatkan senarai tempahan anda...');

  try {
    let query = client
      .from('v_bookings_active')
      .select('*')
      .eq('nama_penempah', state.user.nama)
      .gte('tarikh', today)
      .order('tarikh', { ascending: true })
      .order('masa_mula', { ascending: true });

    if (typeof query.abortSignal === 'function') {
      query = query.abortSignal(controller.signal);
    }

    const { data, error } = await query;

    if (controller.signal.aborted || state.isDatabaseUnavailable) return;
    if (showLoading && !hasCachedData) modalClose();

    if (error) {
      if (isDatabaseConnectionError(error)) {
        overviewHooks.onDatabaseError(error.message);
        return;
      }
      if (!hasCachedData) toastErr('Gagal memuatkan tempahan peribadi.');
      return;
    }

    const freshData = data || [];
    state.myBookings = freshData;
    renderMyBookingsTable();

    setCache(cacheKey, freshData, 180).catch(() => {});
  } catch (err) {
    if (controller.signal.aborted) return;
    if (showLoading && !hasCachedData) modalClose();
    if (isDatabaseConnectionError(err)) {
      overviewHooks.onDatabaseError(err.message);
      return;
    }
    if (!hasCachedData) toastErr('Ralat rangkaian tempahan saya');
  }
}

export function renderMyBookingsTable() {
  const tbody = $('myBookingsTableBody');
  if (!tbody) return;
  clearElementChildren(tbody);

  if (!state.myBookings || state.myBookings.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.style.cssText = 'text-align:center;padding:15px';
    td.textContent = 'Tiada tempahan aktif atau akan datang.';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  const docFrag = document.createDocumentFragment();

  state.myBookings.forEach((b) => {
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

    const tdAction = document.createElement('td');
    tdAction.style.textAlign = 'center';

    const divWrap = document.createElement('div');
    divWrap.style.cssText = 'display:flex; gap:8px; justify-content:center;';

    const btnEdit = document.createElement('button');
    btnEdit.type = 'button';
    btnEdit.className = 'btn-icon-edit-my';
    btnEdit.dataset.id = b.booking_id;
    btnEdit.title = 'Kemaskini';
    btnEdit.textContent = '✏️';
    btnEdit.style.cssText = 'background:none; border:none; cursor:pointer; font-size:1.1rem; min-height:36px;';
    btnEdit.addEventListener('click', () => openUserEditModal(btnEdit.dataset.id));
    divWrap.appendChild(btnEdit);

    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'btn-icon-del-my';
    btnDel.dataset.id = b.booking_id;
    btnDel.title = 'Batal';
    btnDel.textContent = '🗑️';
    btnDel.style.cssText = 'background:none; border:none; cursor:pointer; font-size:1.1rem; min-height:36px;';
    btnDel.addEventListener('click', () => cancelBooking(btnDel.dataset.id));
    divWrap.appendChild(btnDel);

    tdAction.appendChild(divWrap);
    tr.appendChild(tdAction);

    docFrag.appendChild(tr);
  });

  tbody.appendChild(docFrag);
}