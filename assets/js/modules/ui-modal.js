export const $ = (id) => document.getElementById(id);

export const pad2 = (n) => String(n).padStart(2, '0');

export const formatMonthLabel = (y, m) =>
  new Intl.DateTimeFormat('ms-MY', { month: 'long', year: 'numeric' }).format(new Date(y, m - 1, 1));

export const toYMD = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

export const firstDay = (y, m) => `${y}-${pad2(m)}-01`;

export const lastDay = (y, m) => toYMD(new Date(y, m, 0));

export const todayYMD = () => toYMD(new Date());

export function parseLocalYMD(ymd) {
  const parts = String(ymd || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    return new Date();
  }
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

export function getLocalDayOfWeek(ymd) {
  return parseLocalYMD(ymd).getDay();
}

export function toHHMM(x) {
  if (x == null) return '';
  const s = String(x).trim();
  if (/^\d{2}:\d{2}/.test(s)) return s.slice(0, 5);
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return s;
}

export function toYMDNorm(x) {
  if (x == null) return '';
  const s = String(x);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) return toYMD(d);
  return s.slice(0, 10);
}

export const toMinutes = (t) => {
  if (!t) return 0;
  const [h, m] = toHHMM(t).split(':').map(Number);
  return (h * 60) + (m || 0);
};

export function addDaysYMD(ymd, n) {
  const dt = parseLocalYMD(ymd);
  dt.setDate(dt.getDate() + n);
  return toYMD(dt);
}

export function createEl(tag, cls) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  return el;
}

export function clearElementChildren(el) {
  if (!el) return;
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

export function markInvalid(el) {
  if (!el) return;
  el.classList.add('invalid');
  setTimeout(() => el.classList.remove('invalid'), 1200);
  el.focus();
}

let uiLockPredicate = () => false;

export function setUiLockGuard(predicateFn) {
  uiLockPredicate = typeof predicateFn === 'function' ? predicateFn : () => false;
}

function isUiLocked() {
  try {
    return Boolean(uiLockPredicate());
  } catch {
    return false;
  }
}

function ensureToastContainer() {
  let container = $('eromToastContainer');
  if (!container && typeof document !== 'undefined' && document.body) {
    container = document.createElement('div');
    container.id = 'eromToastContainer';
    container.setAttribute('aria-live', 'polite');
    document.body.appendChild(container);
  }
  return container;
}

export function showToast(message, type = 'info', duration = 2600) {
  const container = ensureToastContainer();
  if (!container) return;

  const toast = createEl('div', `erom-toast ${type}`);
  toast.textContent = String(message ?? '');
  container.appendChild(toast);

  setTimeout(() => {
    if (toast.parentNode) {
      toast.parentNode.removeChild(toast);
    }
  }, duration);
}

export function toastOk(t) {
  showToast(t, 'success');
}

export function toastInfo(t) {
  showToast(t, 'info');
}

export function toastWarn(t) {
  showToast(t, 'warning', 3200);
}

export function toastErr(t) {
  showToast(t, 'error', 3600);
}

let activeDialogEl = null;

function closeDialogElement(dialog) {
  if (!dialog) return;
  try {
    if (dialog.open && typeof dialog.close === 'function') {
      dialog.close();
    }
  } catch {}
  if (dialog.parentNode) {
    dialog.parentNode.removeChild(dialog);
  }
  if (activeDialogEl === dialog) {
    activeDialogEl = null;
  }
}

export function modalClose() {
  if (activeDialogEl) {
    closeDialogElement(activeDialogEl);
  }
}

function createBaseDialog(wide = false) {
  modalClose();
  const dialog = createEl('dialog', wide ? 'erom-modal wide' : 'erom-modal');
  const box = createEl('div', 'erom-modal-box');
  dialog.appendChild(box);
  document.body.appendChild(dialog);
  activeDialogEl = dialog;
  return { dialog, box };
}

function openDialog(dialog) {
  if (typeof dialog.showModal === 'function') {
    dialog.showModal();
  } else {
    dialog.setAttribute('open', 'open');
  }
}

export function modalLoading(title = 'Memproses...') {
  if (isUiLocked()) return;
  if (typeof document === 'undefined' || !document.body) return;
  const { dialog, box } = createBaseDialog(false);

  const spinner = createEl('div', 'erom-spinner');
  spinner.setAttribute('aria-hidden', 'true');
  box.appendChild(spinner);

  const titleEl = createEl('h3', 'erom-modal-title');
  titleEl.style.textAlign = 'center';
  titleEl.textContent = title;
  box.appendChild(titleEl);

  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
  });

  openDialog(dialog);
}

export function modalAlert(title, text) {
  if (isUiLocked()) {
    return Promise.resolve();
  }
  if (typeof document === 'undefined' || !document.body) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const { dialog, box } = createBaseDialog(false);

    const titleEl = createEl('h3', 'erom-modal-title');
    titleEl.textContent = title;
    box.appendChild(titleEl);

    if (text) {
      const textEl = createEl('p', 'erom-modal-text');
      textEl.textContent = text;
      box.appendChild(textEl);
    }

    const actions = createEl('div', 'erom-modal-actions');
    const okBtn = createEl('button', 'btn');
    okBtn.type = 'button';
    okBtn.textContent = 'Tutup';
    actions.appendChild(okBtn);
    box.appendChild(actions);

    const done = () => {
      closeDialogElement(dialog);
      resolve();
    };

    okBtn.addEventListener('click', done);
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      done();
    });

    openDialog(dialog);
    okBtn.focus();
  });
}

export function modalConfirm(title, text, confirmText = 'Ya, Teruskan', cancelText = 'Batal', isDanger = false) {
  if (isUiLocked()) {
    return Promise.resolve(false);
  }
  if (typeof document === 'undefined' || !document.body) {
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    const { dialog, box } = createBaseDialog(false);

    const titleEl = createEl('h3', 'erom-modal-title');
    titleEl.textContent = title;
    box.appendChild(titleEl);

    if (text) {
      const textEl = createEl('p', 'erom-modal-text');
      textEl.textContent = text;
      box.appendChild(textEl);
    }

    const actions = createEl('div', 'erom-modal-actions');

    const cancelBtn = createEl('button', 'btn ghost');
    cancelBtn.type = 'button';
    cancelBtn.textContent = cancelText;
    actions.appendChild(cancelBtn);

    const confirmBtn = createEl('button', isDanger ? 'btn bad' : 'btn');
    confirmBtn.type = 'button';
    confirmBtn.textContent = confirmText;
    actions.appendChild(confirmBtn);

    box.appendChild(actions);

    const done = (result) => {
      closeDialogElement(dialog);
      resolve(result);
    };

    cancelBtn.addEventListener('click', () => done(false));
    confirmBtn.addEventListener('click', () => done(true));
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(false);
    });

    openDialog(dialog);
    confirmBtn.focus();
  });
}

export function modalForm(title, fields, confirmText = 'Simpan', cancelText = 'Batal') {
  if (isUiLocked()) {
    return Promise.resolve(null);
  }
  if (typeof document === 'undefined' || !document.body) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    const { dialog, box } = createBaseDialog(false);

    const titleEl = createEl('h3', 'erom-modal-title');
    titleEl.textContent = title;
    box.appendChild(titleEl);

    const formEl = document.createElement('form');
    formEl.className = 'erom-modal-fields';
    formEl.noValidate = true;

    const inputMap = {};
    let firstInput = null;

    fields.forEach((f) => {
      const wrap = createEl('div', 'erom-modal-field');

      if (f.label) {
        const lbl = createEl('label', 'small');
        lbl.setAttribute('for', `modal_field_${f.name}`);
        lbl.textContent = f.label;
        wrap.appendChild(lbl);
      }

      const input = document.createElement('input');
      input.id = `modal_field_${f.name}`;
      input.type = f.type || 'text';
      input.placeholder = f.placeholder || '';
      input.value = f.value != null ? String(f.value) : '';
      if (f.required) input.required = true;
      if (f.min != null) input.setAttribute('min', String(f.min));
      if (f.max != null) input.setAttribute('max', String(f.max));
      if (f.step != null) input.setAttribute('step', String(f.step));
      wrap.appendChild(input);

      inputMap[f.name] = input;
      if (!firstInput) firstInput = input;
      formEl.appendChild(wrap);
    });

    const errorBox = createEl('div', 'erom-modal-error');
    errorBox.style.display = 'none';
    formEl.appendChild(errorBox);

    const actions = createEl('div', 'erom-modal-actions');

    const cancelBtn = createEl('button', 'btn ghost');
    cancelBtn.type = 'button';
    cancelBtn.textContent = cancelText;
    actions.appendChild(cancelBtn);

    const submitBtn = createEl('button', 'btn');
    submitBtn.type = 'submit';
    submitBtn.textContent = confirmText;
    actions.appendChild(submitBtn);

    formEl.appendChild(actions);
    box.appendChild(formEl);

    const done = (result) => {
      closeDialogElement(dialog);
      resolve(result);
    };

    cancelBtn.addEventListener('click', () => done(null));
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      done(null);
    });

    formEl.addEventListener('submit', (e) => {
      e.preventDefault();
      const values = {};

      for (let i = 0; i < fields.length; i++) {
        const f = fields[i];
        const el = inputMap[f.name];
        const val = f.type === 'password' ? el.value : el.value.trim();
        if (f.required && !val) {
          errorBox.textContent = f.errorMessage || 'Sila lengkapkan semua ruang yang diperlukan.';
          errorBox.style.display = 'block';
          el.focus();
          return;
        }
        values[f.name] = val;
      }

      done(values);
    });

    openDialog(dialog);
    if (firstInput) firstInput.focus();
  });
}

export function modalBookingList(dateStr, bookings) {
  if (isUiLocked()) return;
  if (typeof document === 'undefined' || !document.body) return;

  const { dialog, box } = createBaseDialog(true);

  const titleEl = createEl('h3', 'erom-modal-title');
  titleEl.textContent = `Senarai Tempahan (${dateStr})`;
  box.appendChild(titleEl);

  const ul = createEl('ul', 'erom-modal-list');
  const frag = document.createDocumentFragment();

  bookings.forEach((b) => {
    const li = document.createElement('li');

    const pMasa = document.createElement('div');
    const strongMasa = document.createElement('strong');
    strongMasa.textContent = 'Masa: ';
    pMasa.appendChild(strongMasa);
    pMasa.appendChild(document.createTextNode(`${toHHMM(b.masa_mula)} - ${toHHMM(b.masa_tamat)}`));

    const pPenempah = document.createElement('div');
    const strongPenempah = document.createElement('strong');
    strongPenempah.textContent = 'Penempah: ';
    pPenempah.appendChild(strongPenempah);
    pPenempah.appendChild(document.createTextNode(`${b.nama_penempah} (${b.sektor})`));

    const pTujuan = document.createElement('div');
    const strongTujuan = document.createElement('strong');
    strongTujuan.textContent = 'Tujuan: ';
    pTujuan.appendChild(strongTujuan);
    pTujuan.appendChild(document.createTextNode(b.tujuan));

    li.appendChild(pMasa);
    li.appendChild(pPenempah);
    li.appendChild(pTujuan);
    frag.appendChild(li);
  });

  ul.appendChild(frag);
  box.appendChild(ul);

  const actions = createEl('div', 'erom-modal-actions');
  const closeBtn = createEl('button', 'btn');
  closeBtn.type = 'button';
  closeBtn.textContent = 'Tutup';
  actions.appendChild(closeBtn);
  box.appendChild(actions);

  const done = () => closeDialogElement(dialog);
  closeBtn.addEventListener('click', done);
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    done();
  });

  openDialog(dialog);
  closeBtn.focus();
}

export function showCustomDialog(wide, buildContentFn) {
  if (isUiLocked()) return null;
  if (typeof document === 'undefined' || !document.body) return null;

  const { dialog, box } = createBaseDialog(wide);
  const close = () => closeDialogElement(dialog);

  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });

  if (typeof buildContentFn === 'function') {
    buildContentFn(box, close, dialog);
  }

  openDialog(dialog);
  return { dialog, box, close };
}