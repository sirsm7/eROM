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
  getLocalDayOfWeek,
  toHHMM,
  toYMDNorm,
  toMinutes,
  addDaysYMD,
  createEl,
  clearElementChildren,
  markInvalid,
  modalAlert,
  modalBookingList,
  modalClose,
  modalConfirm,
  modalLoading,
  toastErr,
  toastInfo,
  toastOk,
  toastWarn
} from './ui-modal.js';
import {
  state,
  ensureValidSessionToken,
  handleInvalidSessionError,
  isDatabaseConnectionError
} from './auth-session.js';

const SHOW_PAST_DAYS = false;

export const ROOM_OPTIONS = Object.freeze([
  'PKG Melekek - Bilik Kuliah (25 orang)',
  'PKG Melekek - Bilik Mesyuarat (25 orang)',
  'PKG Masjid Tanah - Bilik Seri Cempaka (24 orang)',
  'PKG Masjid Tanah - Bilik Seri Melur (18 orang)',
  'PKG Masjid Tanah - Bilik Pendidikan Digital (12 orang)',
  'Bilik Mesyuarat PPDAG di SK Alor Gajah 1 (40 orang)',
  'Bilik Mesyuarat Utama PPDAG (73 orang)',
  'Bilik Perbincangan PPDAG (15 orang)',
  'Makmal Komputer PPDAG (31 orang)',
  'Bilik Seminar PPDAG (22 orang)',
  'Bilik Temuduga PPDAG (4 orang)',
  'Bilik Runding Cara PPDAG (4 orang)',
  'Kafeteria PPDAG (30 orang)'
]);

export const CATEGORY_OPTIONS = Object.freeze([
  'Mesyuarat / Taklimat',
  'Bengkel / Kursus',
  'Lain-Lain'
]);

let calendarHooks = {
  getClient: () => null,
  onDatabaseError: () => {},
  onBookingMutated: async () => {}
};

let isBookingSubmitting = false;
let calendarFetchAbortController = null;

export function initBookingCalendar(hooks = {}) {
  calendarHooks = {
    ...calendarHooks,
    ...hooks
  };
}

export function abortBookingCalendarOperations() {
  if (calendarFetchAbortController) {
    calendarFetchAbortController.abort();
    calendarFetchAbortController = null;
  }
}

export function toggleCalendarHint() {
  const noRoomHint = $('noRoomHint');
  if (noRoomHint) noRoomHint.style.display = state.room ? 'none' : 'block';
}

export function toggleBookingForm(enable) {
  const effectiveEnable = Boolean(enable) && !state.isDatabaseUnavailable;
  const fields = document.querySelectorAll('#bookingFormContainer input, #bookingFormContainer select, #bookingFormContainer button');
  fields.forEach((f) => {
    f.disabled = !effectiveEnable;
  });

  const loginWarning = $('loginWarning');
  if (loginWarning) loginWarning.style.display = effectiveEnable ? 'none' : 'block';

  const btnBook = $('btnBook');
  if (btnBook) btnBook.style.display = effectiveEnable ? 'inline-block' : 'none';

  if (effectiveEnable) {
    resetBookingForm(true);
  }
}

export function resetBookingForm(clearFields) {
  setRangeMode(false);
  const pickedDate = $('pickedDate');
  if (pickedDate) pickedDate.required = true;
  const fromDate = $('fromDate');
  if (fromDate) fromDate.required = false;
  const toDate = $('toDate');
  if (toDate) toDate.required = false;
  const rangeCounter = $('rangeCounter');
  if (rangeCounter) {
    rangeCounter.style.display = 'none';
    rangeCounter.textContent = '';
  }

  if (clearFields) {
    ['pickedDate', 'fromDate', 'toDate', 'startTime', 'endTime', 'note'].forEach((id) => {
      const el = $(id);
      if (el) el.value = '';
    });

    const sek = $('sektor');
    clearElementChildren(sek);

    const nama = $('nama');
    clearElementChildren(nama);

    if (state.user && sek && nama) {
      const optSek = document.createElement('option');
      optSek.value = state.user.sektor;
      optSek.textContent = state.user.sektor;
      sek.appendChild(optSek);
      sek.value = state.user.sektor;
      sek.disabled = false;

      const optNama = document.createElement('option');
      optNama.value = state.user.nama;
      optNama.textContent = state.user.nama;
      nama.appendChild(optNama);
      nama.value = state.user.nama;
      nama.disabled = false;
    } else if (nama) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '— Sila pilih sektor dahulu —';
      nama.appendChild(opt);
      nama.disabled = true;
    }
  }

  state.selectedDate = null;
  state.range = { from: null, to: null };
  highlightRangeTiles();
}

export function onRoomSelectChange(e) {
  if (state.isDatabaseUnavailable) return;

  state.room = e.target.value;
  const pickedDateEl = $('pickedDate');
  const fromDateEl = $('fromDate');
  const toDateEl = $('toDate');
  if (pickedDateEl) pickedDateEl.value = '';
  if (fromDateEl) fromDateEl.value = '';
  if (toDateEl) toDateEl.value = '';

  state.selectedDate = null;
  state.range = { from: null, to: null };
  document.querySelectorAll('.tile.sel').forEach((el) => el.classList.remove('sel'));
  highlightRangeTiles();

  const noRoomHint = $('noRoomHint');
  if (state.room) {
    if (noRoomHint) noRoomHint.style.display = 'none';
    refreshCalendar(true);
  } else {
    clearElementChildren($('grid'));
    if (noRoomHint) noRoomHint.style.display = 'block';
  }
}

export async function refreshCalendar(showLoading) {
  const client = calendarHooks.getClient();
  if (state.isDatabaseUnavailable || !state.room || !client) return;

  const start = firstDay(state.year, state.month);
  const end = lastDay(state.year, state.month);
  const cacheKey = `cal_${state.room}_${state.year}_${pad2(state.month)}`;

  let hasCachedData = false;
  try {
    const cached = await getCacheEntry(cacheKey);
    if (cached && Array.isArray(cached.data)) {
      hasCachedData = true;
      state.days = processBookingsForCalendar(cached.data);
      renderCalendar();
      highlightSelectedTile();
      if (state.rangeMode) highlightRangeTiles();
    }
  } catch {}

  if (calendarFetchAbortController) {
    calendarFetchAbortController.abort();
  }
  const controller = new AbortController();
  calendarFetchAbortController = controller;

  if (showLoading && !hasCachedData) modalLoading('Memuatkan kalendar...');

  try {
    let query = client
      .from('v_bookings_active')
      .select('*')
      .eq('bilik', state.room)
      .gte('tarikh', start)
      .lte('tarikh', end);

    if (typeof query.abortSignal === 'function') {
      query = query.abortSignal(controller.signal);
    }

    const { data, error } = await query;

    if (controller.signal.aborted || state.isDatabaseUnavailable) return;
    if (showLoading && !hasCachedData) modalClose();

    if (error) {
      if (isDatabaseConnectionError(error)) {
        calendarHooks.onDatabaseError(error.message);
        return;
      }
      if (!hasCachedData) toastErr('Gagal memuatkan data');
      return;
    }

    const freshData = data || [];
    state.days = processBookingsForCalendar(freshData);
    renderCalendar();
    highlightSelectedTile();
    if (state.rangeMode) highlightRangeTiles();

    setCache(cacheKey, freshData, 300).catch(() => {});
  } catch (err) {
    if (controller.signal.aborted) return;
    if (showLoading && !hasCachedData) modalClose();
    if (isDatabaseConnectionError(err)) {
      calendarHooks.onDatabaseError(err.message);
      return;
    }
    if (!hasCachedData) toastErr('Ralat rangkaian kalendar');
  }
}

function processBookingsForCalendar(bookings) {
  const map = {};
  const daysInMonth = new Date(state.year, state.month, 0).getDate();
  const today = todayYMD();

  for (let d = 1; d <= daysInMonth; d++) {
    const ymd = `${state.year}-${pad2(state.month)}-${pad2(d)}`;
    map[ymd] = {
      date: ymd,
      bookings: [],
      totalMin: 0,
      count: 0,
      isPast: ymd < today,
      status: 'green'
    };
  }

  bookings.forEach((b) => {
    const ymd = toYMDNorm(b.tarikh);
    if (map[ymd]) {
      const min = toMinutes(b.masa_tamat) - toMinutes(b.masa_mula);
      map[ymd].bookings.push(b);
      map[ymd].totalMin += min;
      map[ymd].count += 1;
    }
  });

  Object.values(map).forEach((day) => {
    if (day.totalMin >= 360 || day.count >= 6) {
      day.status = 'red';
    } else if (day.count > 0) {
      day.status = 'orange';
    } else {
      day.status = 'green';
    }
  });

  return Object.values(map);
}

function renderCalendar() {
  const grid = $('grid');
  if (!grid) return;
  clearElementChildren(grid);

  const daysToShow = SHOW_PAST_DAYS ? state.days : state.days.filter((d) => !d.isPast);

  if (daysToShow.length === 0) {
    const div = document.createElement('div');
    div.className = 'small';
    div.style.padding = '1rem';
    div.textContent = 'Tiada tarikh untuk dipaparkan.';
    grid.appendChild(div);
    return;
  }

  const docFrag = document.createDocumentFragment();
  const first = daysToShow[0];
  const weekday = (getLocalDayOfWeek(first.date) + 6) % 7;

  for (let i = 0; i < weekday; i++) {
    docFrag.appendChild(createEl('div', 'blank'));
  }

  daysToShow.forEach((day) => {
    docFrag.appendChild(buildTile(day));
  });

  grid.appendChild(docFrag);
}

function buildTile(day) {
  const dow = getLocalDayOfWeek(day.date);
  const isWeekend = dow === 0 || dow === 6;
  const tile = createEl('div', `tile ${day.isPast || isWeekend ? 'disabled' : ''}`);
  tile.dataset.date = day.date;

  const top = createEl('div', 'date');
  top.textContent = Number(day.date.slice(8, 10));

  if (!day.isPast && !isWeekend) {
    const statusMap = { red: 'PENUH', orange: 'SEPARA PENUH', green: 'TIADA TEMPAHAN' };
    const badge = createEl('span', `badge ${day.status}`);
    badge.textContent = statusMap[day.status] || '';
    top.appendChild(badge);
  }
  tile.appendChild(top);

  const body = createEl('div', 'body');
  if (!day.isPast && !isWeekend) {
    const list = createEl('div', 'small');

    if (day.bookings && day.bookings.length > 0) {
      day.bookings.sort((a, b) => a.masa_mula.localeCompare(b.masa_mula));
      day.bookings.forEach((b) => {
        const p = createEl('div');
        const note = b.tujuan ? ` • ${String(b.tujuan).slice(0, 30)}${b.tujuan.length > 30 ? '…' : ''}` : '';
        p.textContent = `${toHHMM(b.masa_mula)}–${toHHMM(b.masa_tamat)} • ${b.kategori}${note}`;
        list.appendChild(p);
      });
    } else {
      const p = createEl('div');
      p.className = 'small';
      p.textContent = 'Tiada tempahan.';
      list.appendChild(p);
    }
    body.appendChild(list);
  }
  tile.appendChild(body);

  return tile;
}

export function onGridClick(e) {
  if (state.isDatabaseUnavailable) return;

  const tile = e.target.closest('.tile');
  if (!tile || tile.classList.contains('disabled')) return;
  const date = tile.dataset.date;

  const dayData = state.days.find((d) => d.date === date);

  if (state.rangeMode) {
    const clickedDate = date;

    if (dayData && dayData.status === 'red') {
      toastWarn('Bilik ini telah PENUH pada tarikh tersebut. Anda tidak boleh menempahnya.');
    } else {
      if (!state.range.from) {
        state.range.from = clickedDate;
        toastInfo('Tarikh mula dipilih');
      } else if (!state.range.to) {
        if (clickedDate < state.range.from) {
          state.range.to = state.range.from;
          state.range.from = clickedDate;
        } else {
          state.range.to = clickedDate;
        }
        toastOk('Julat tarikh ditetapkan');
      } else {
        state.range = { from: clickedDate, to: null };
        toastInfo('Pilih tarikh akhir');
      }

      const fromDateEl = $('fromDate');
      const toDateEl = $('toDate');
      if (fromDateEl) fromDateEl.value = state.range.from || '';
      if (toDateEl) toDateEl.value = state.range.to || '';
      onRangeChange();
    }
  } else {
    if (dayData && dayData.status === 'red') {
      toastWarn('Bilik ini telah PENUH pada tarikh tersebut. Anda tidak boleh menempahnya.');
    } else {
      document.querySelectorAll('.tile.sel').forEach((el) => el.classList.remove('sel'));
      tile.classList.add('sel');
      state.selectedDate = date;
      const pickedDateEl = $('pickedDate');
      if (pickedDateEl) pickedDateEl.value = date;
      toastInfo(`Tarikh dipilih: ${state.selectedDate}`);
    }
  }

  if (dayData && dayData.bookings && dayData.bookings.length > 0) {
    modalBookingList(date, dayData.bookings);
  }
}

export function setRangeMode(on) {
  if (state.isDatabaseUnavailable) return;

  state.rangeMode = on;
  const toggleRangeOn = $('toggleRangeOn');
  const toggleRangeOff = $('toggleRangeOff');
  const pickedDate = $('pickedDate');
  const fromDateWrap = $('fromDateWrap');
  const toDateWrap = $('toDateWrap');
  const rangeCounter = $('rangeCounter');
  const fromDate = $('fromDate');
  const toDate = $('toDate');

  if (toggleRangeOn) toggleRangeOn.classList.toggle('active', on);
  if (toggleRangeOff) toggleRangeOff.classList.toggle('active', !on);
  if (pickedDate && pickedDate.parentElement) pickedDate.parentElement.style.display = on ? 'none' : 'block';
  if (fromDateWrap) fromDateWrap.style.display = on ? 'block' : 'none';
  if (toDateWrap) toDateWrap.style.display = on ? 'block' : 'none';
  if (rangeCounter) rangeCounter.style.display = on ? 'block' : 'none';

  state.range = { from: null, to: null };
  state.selectedDate = null;
  if (pickedDate) pickedDate.value = '';
  if (fromDate) fromDate.value = '';
  if (toDate) toDate.value = '';

  document.querySelectorAll('.tile.sel').forEach((el) => el.classList.remove('sel'));
  highlightRangeTiles();
  updateRangeCounter();
}

export function onDateChange(e) {
  if (state.isDatabaseUnavailable) return;

  state.selectedDate = e.target.value;
  const day = state.days.find((d) => d.date === state.selectedDate);
  if (day && day.status === 'red') {
    toastWarn('Tarikh penuh!');
    state.selectedDate = null;
    const pickedDate = $('pickedDate');
    if (pickedDate) pickedDate.value = '';
    return;
  }
  highlightSelectedTile();
}

export function highlightRangeTiles() {
  document.querySelectorAll('#grid .tile.range').forEach((el) => el.classList.remove('range'));

  if (!state.range.from) return;

  if (state.range.from && !state.range.to) {
    const el = document.querySelector(`#grid .tile[data-date="${state.range.from}"]`);
    if (el) el.classList.add('range');
    return;
  }

  let d = state.range.from;
  if (state.range.to < state.range.from) return;

  while (d <= state.range.to) {
    const el = document.querySelector(`#grid .tile[data-date="${d}"]`);
    if (el) el.classList.add('range');
    d = addDaysYMD(d, 1);
  }
}

export function highlightSelectedTile() {
  if (!state.selectedDate) return;
  const el = document.querySelector(`#grid .tile[data-date="${state.selectedDate}"]`);
  if (el) el.classList.add('sel');
}

export function onRangeChange() {
  if (state.isDatabaseUnavailable) return;

  const fromDate = $('fromDate');
  const toDate = $('toDate');
  state.range.from = fromDate ? fromDate.value || null : null;
  state.range.to = toDate ? toDate.value || null : null;

  if (state.range.from && state.range.to && state.range.from > state.range.to) {
    toastWarn('Tarikh Dari mesti sebelum atau sama dengan Tarikh Hingga');
  }
  highlightRangeTiles();
  updateRangeCounter();
}

function updateRangeCounter() {
  if (!state.rangeMode) return;
  const d1 = state.range.from;
  const d2 = state.range.to;
  const rangeCounter = $('rangeCounter');
  if (!rangeCounter) return;

  if (!d1 && !d2) {
    rangeCounter.textContent = 'Pilih julat tarikh...';
    return;
  }
  if (d1 && !d2) {
    rangeCounter.textContent = 'Sila pilih tarikh akhir...';
    return;
  }

  let count = 0;
  let curr = d1;
  while (curr <= d2) {
    const day = getLocalDayOfWeek(curr);
    if (day !== 0 && day !== 6) count++;
    curr = addDaysYMD(curr, 1);
  }
  rangeCounter.textContent = `Akan ditempah: ${count} hari bekerja`;
}

export async function onBook() {
  if (state.isDatabaseUnavailable) return;
  if (isBookingSubmitting) return;
  if (!state.user) return toastErr('Sila log masuk dahulu');

  const client = calendarHooks.getClient();
  if (!client) {
    calendarHooks.onDatabaseError('Perkhidmatan pangkalan data tidak tersedia.');
    return;
  }

  const pickedDateEl = $('pickedDate');
  const startTimeEl = $('startTime');
  const endTimeEl = $('endTime');
  const categoryEl = $('category');
  const noteEl = $('note');
  const sektorEl = $('sektor');
  const namaEl = $('nama');
  const fromDateEl = $('fromDate');
  const toDateEl = $('toDate');
  const btnBookEl = $('btnBook');

  const inputs = {
    room: state.room,
    date: pickedDateEl ? pickedDateEl.value : '',
    start: startTimeEl ? startTimeEl.value : '',
    end: endTimeEl ? endTimeEl.value : '',
    category: categoryEl ? categoryEl.value : '',
    note: noteEl ? noteEl.value.trim() : '',
    sektor: sektorEl ? sektorEl.value : '',
    nama: namaEl ? namaEl.value : ''
  };

  if (!inputs.room) return toastWarn('Sila pilih bilik');
  if (state.rangeMode) {
    if (!fromDateEl || !toDateEl || !fromDateEl.value || !toDateEl.value) return toastWarn('Sila pilih julat tarikh');
  } else {
    if (!inputs.date) return toastWarn('Sila pilih tarikh');
  }
  if (!inputs.start || !inputs.end) return toastWarn('Sila tetapkan masa');
  if (!inputs.note) {
    markInvalid(noteEl);
    return toastWarn('Sila isi tujuan');
  }

  const confirmMsg = state.rangeMode
    ? 'Anda pasti mahu merekod tempahan berturut (julat tarikh)?'
    : `Sahkan tempahan pada ${inputs.date}?`;

  const isConfirmed = await modalConfirm('Sahkan Tempahan?', confirmMsg);
  if (!isConfirmed || state.isDatabaseUnavailable) return;

  isBookingSubmitting = true;
  if (btnBookEl) btnBookEl.disabled = true;
  modalLoading('Menghantar tempahan...');

  try {
    const sessionCheck = await ensureValidSessionToken();
    if (!sessionCheck.ok) {
      modalClose();
      if (!sessionCheck.isDbError) {
        await modalAlert('Gagal', sessionCheck.error || 'Sesi tidak sah. Sila log masuk semula.');
      }
      return;
    }

    let res;
    if (state.rangeMode) {
      res = await client.rpc('fn_create_booking_range_secure_v2', {
        p_bilik: inputs.room,
        p_from: fromDateEl.value,
        p_to: toDateEl.value,
        p_start: inputs.start,
        p_end: inputs.end,
        p_category: inputs.category,
        p_note: inputs.note,
        p_sektor: inputs.sektor,
        p_nama: inputs.nama,
        p_session_token: sessionCheck.token
      });
    } else {
      res = await client.rpc('fn_create_booking_secure_v2', {
        p_bilik: inputs.room,
        p_date: inputs.date,
        p_start: inputs.start,
        p_end: inputs.end,
        p_category: inputs.category,
        p_note: inputs.note,
        p_sektor: inputs.sektor,
        p_nama: inputs.nama,
        p_session_token: sessionCheck.token
      });
    }

    modalClose();

    if (res.error && isDatabaseConnectionError(res.error)) {
      calendarHooks.onDatabaseError(res.error.message);
      return;
    }

    if (res.data && res.data.ok) {
      await modalAlert('Berjaya', 'Tempahan telah direkodkan.');
      await Promise.all([
        deleteCacheByPrefix('cal_'),
        deleteCacheByPrefix('ov_'),
        deleteCacheByPrefix('my_')
      ]).catch(() => {});
      if (state.room) refreshCalendar(false);
      await calendarHooks.onBookingMutated();
      if (noteEl) noteEl.value = '';
    } else {
      const errMsg = (res.data && res.data.error) || (res.error && res.error.message) || 'Ralat tidak diketahui';
      await handleInvalidSessionError(errMsg);
      await modalAlert('Gagal', errMsg);
    }
  } catch (e) {
    modalClose();
    if (isDatabaseConnectionError(e)) {
      calendarHooks.onDatabaseError(e.message);
      return;
    }
    await modalAlert('Ralat Rangkaian', e.message);
  } finally {
    isBookingSubmitting = false;
    if (btnBookEl && state.user && !state.isDatabaseUnavailable) btnBookEl.disabled = false;
  }
}