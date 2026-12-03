import { getSupabaseClient, resetTimestampRegistry, getActiveSchema } from './realtime.js';
import { clearAllCache } from './idb-cache.js';

export const MIGRATION_APP_NAME = 'eROM@AG';
export const MIGRATION_SCHEMA_VERSION = '2.0';
const MIGRATION_CHUNK_SIZE = 300;

async function verifyMigrationAdminAccess(adminEmail, sessionToken) {
  if (typeof window !== 'undefined' && typeof window.verifySuperAdminServer === 'function') {
    const serverAdmin = await window.verifySuperAdminServer();
    if (serverAdmin && serverAdmin.ok) {
      return {
        ok: true,
        email: String(serverAdmin.email || adminEmail || '').trim(),
        token: String(serverAdmin.token || sessionToken || '').trim()
      };
    }
  }

  if (adminEmail && sessionToken) {
    return {
      ok: true,
      email: adminEmail,
      token: sessionToken
    };
  }

  return {
    ok: false,
    error: 'Sesi pentadbir tidak sah atau tamat tempoh. Sila log masuk semula sebagai Pentadbir.'
  };
}

export const MIGRATION_TABLE_ORDER = Object.freeze([
  'erom_users',
  'erom_pic',
  'erom_bookings'
]);

export const MIGRATION_TABLE_SCHEMAS = Object.freeze({
  erom_users: Object.freeze({
    table_name: 'erom_users',
    primary_key: 'id',
    headers: Object.freeze([
      'id',
      'nama',
      'sektor',
      'email',
      'role',
      'password',
      'created_at'
    ])
  }),
  erom_pic: Object.freeze({
    table_name: 'erom_pic',
    primary_key: 'id',
    headers: Object.freeze([
      'id',
      'bilik',
      'telegram_id',
      'telegram_username',
      'is_pic',
      'registered_at'
    ])
  }),
  erom_bookings: Object.freeze({
    table_name: 'erom_bookings',
    primary_key: 'id',
    headers: Object.freeze([
      'id',
      'bilik',
      'tarikh',
      'masa_mula',
      'masa_tamat',
      'kategori',
      'tujuan',
      'sektor',
      'nama_penempah',
      'status',
      'created_at',
      'updated_at'
    ])
  })
});

let isExportInProgress = false;
let isImportInProgress = false;
let activeAbortController = null;
let activeDownloadObjectUrl = null;
let unloadListenerBound = false;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeRowByHeaders(row, headers) {
  const normalized = {};
  for (let i = 0; i < headers.length; i++) {
    const col = headers[i];
    normalized[col] = Object.prototype.hasOwnProperty.call(row, col) ? row[col] : null;
  }
  return normalized;
}

function createAbortError() {
  const err = new Error('Operasi migrasi telah dibatalkan.');
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    throw createAbortError();
  }
}

function revokeActiveDownloadUrl() {
  if (activeDownloadObjectUrl) {
    try {
      URL.revokeObjectURL(activeDownloadObjectUrl);
    } catch {}
    activeDownloadObjectUrl = null;
  }
}

function bindUnloadCleanup() {
  if (unloadListenerBound || typeof window === 'undefined') {
    return;
  }
  window.addEventListener('beforeunload', revokeActiveDownloadUrl);
  unloadListenerBound = true;
}

export function isMigrationBusy() {
  return isExportInProgress || isImportInProgress;
}

export function abortMigrationOperations() {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
  revokeActiveDownloadUrl();
}

export function renderMigrationStatus(container, statusData) {
  if (!container) return;

  while (container.firstChild) {
    container.removeChild(container.firstChild);
  }

  if (!statusData) return;

  const fragment = document.createDocumentFragment();
  const wrapper = document.createElement('div');
  const type = statusData.type || 'info';

  const colorMap = {
    info: '#1e40af',
    success: '#065f46',
    error: '#991b1b',
    warning: '#92400e'
  };
  const bgMap = {
    info: '#eff6ff',
    success: '#ecfdf5',
    error: '#fef2f2',
    warning: '#fffbeb'
  };
  const borderMap = {
    info: '#bfdbfe',
    success: '#a7f3d0',
    error: '#fecaca',
    warning: '#fde68a'
  };

  wrapper.style.padding = '12px 14px';
  wrapper.style.borderRadius = '10px';
  wrapper.style.fontSize = '0.9rem';
  wrapper.style.color = colorMap[type] || colorMap.info;
  wrapper.style.background = bgMap[type] || bgMap.info;
  wrapper.style.border = `1px solid ${borderMap[type] || borderMap.info}`;

  const titleEl = document.createElement('div');
  titleEl.style.fontWeight = '600';
  titleEl.textContent = statusData.title || '';
  wrapper.appendChild(titleEl);

  if (statusData.message) {
    const msgEl = document.createElement('div');
    msgEl.style.marginTop = '4px';
    msgEl.textContent = statusData.message;
    wrapper.appendChild(msgEl);
  }

  if (Array.isArray(statusData.details) && statusData.details.length > 0) {
    const listEl = document.createElement('ul');
    listEl.style.margin = '8px 0 0 18px';
    listEl.style.padding = '0';

    for (let i = 0; i < statusData.details.length; i++) {
      const li = document.createElement('li');
      li.textContent = String(statusData.details[i]);
      listEl.appendChild(li);
    }
    wrapper.appendChild(listEl);
  }

  if (statusData.downloadAction && statusData.downloadAction.url && statusData.downloadAction.filename) {
    const actionWrap = document.createElement('div');
    actionWrap.style.marginTop = '10px';

    const linkEl = document.createElement('a');
    linkEl.setAttribute('href', statusData.downloadAction.url);
    linkEl.setAttribute('download', statusData.downloadAction.filename);
    linkEl.setAttribute('rel', 'noopener');
    linkEl.textContent = statusData.downloadAction.label || `Muat Turun Manual (${statusData.downloadAction.filename})`;
    linkEl.style.display = 'inline-flex';
    linkEl.style.alignItems = 'center';
    linkEl.style.justifyContent = 'center';
    linkEl.style.minHeight = '44px';
    linkEl.style.padding = '8px 14px';
    linkEl.style.borderRadius = '8px';
    linkEl.style.background = '#065f46';
    linkEl.style.color = '#ffffff';
    linkEl.style.fontWeight = '600';
    linkEl.style.textDecoration = 'none';

    actionWrap.appendChild(linkEl);
    wrapper.appendChild(actionWrap);
  }

  fragment.appendChild(wrapper);
  container.appendChild(fragment);
}

export function validateMigrationPayload(payload) {
  if (!isPlainObject(payload)) {
    return { ok: false, error: 'Struktur akar fail JSON tidak sah.' };
  }

  const { metadata, tables } = payload;

  if (!isPlainObject(metadata)) {
    return { ok: false, error: 'Objek metadata tiada atau tidak sah dalam fail JSON.' };
  }

  if (metadata.app !== MIGRATION_APP_NAME) {
    return {
      ok: false,
      error: `Aplikasi tidak sepadan: dijangka "${MIGRATION_APP_NAME}", diterima "${String(metadata.app || '')}".`
    };
  }

  if (typeof metadata.schema_version !== 'string' || !metadata.schema_version.trim()) {
    return { ok: false, error: 'Versi skema metadata tidak sah.' };
  }

  if (!Array.isArray(metadata.table_order)) {
    return { ok: false, error: 'Susunan jadual (metadata.table_order) mesti berbentuk tatasusunan.' };
  }

  if (metadata.table_order.length !== MIGRATION_TABLE_ORDER.length) {
    return {
      ok: false,
      error: `Bilangan jadual tidak sepadan: dijangka ${MIGRATION_TABLE_ORDER.length}, diterima ${metadata.table_order.length}.`
    };
  }

  for (let i = 0; i < MIGRATION_TABLE_ORDER.length; i++) {
    if (metadata.table_order[i] !== MIGRATION_TABLE_ORDER[i]) {
      return {
        ok: false,
        error: `Urutan kebergantungan jadual tidak sah pada indeks ${i}: dijangka "${MIGRATION_TABLE_ORDER[i]}".`
      };
    }
  }

  if (!isPlainObject(tables)) {
    return { ok: false, error: 'Objek jadual (tables) tiada atau tidak sah.' };
  }

  const normalizedTables = {};

  for (let i = 0; i < MIGRATION_TABLE_ORDER.length; i++) {
    const tableName = MIGRATION_TABLE_ORDER[i];
    const expectedSchema = MIGRATION_TABLE_SCHEMAS[tableName];
    const tableBlock = tables[tableName];

    if (!isPlainObject(tableBlock)) {
      return { ok: false, error: `Definisi jadual "${tableName}" tiada dalam fail JSON.` };
    }

    if (tableBlock.table_name !== expectedSchema.table_name) {
      return {
        ok: false,
        error: `Nama jadual tidak sepadan bagi "${tableName}".`
      };
    }

    if (tableBlock.primary_key !== expectedSchema.primary_key) {
      return {
        ok: false,
        error: `Kunci utama (primary_key) tidak sepadan bagi "${tableName}": dijangka "${expectedSchema.primary_key}".`
      };
    }

    if (!Array.isArray(tableBlock.headers) || tableBlock.headers.length !== expectedSchema.headers.length) {
      return {
        ok: false,
        error: `Senarai lajur (headers) bagi "${tableName}" tidak sepadan dengan skema sasaran.`
      };
    }

    const allowedHeadersSet = new Set(expectedSchema.headers);
    for (let h = 0; h < expectedSchema.headers.length; h++) {
      if (tableBlock.headers[h] !== expectedSchema.headers[h]) {
        return {
          ok: false,
          error: `Lajur "${String(tableBlock.headers[h])}" pada jadual "${tableName}" tidak sepadan dengan "${expectedSchema.headers[h]}".`
        };
      }
    }

    if (!Array.isArray(tableBlock.rows)) {
      return { ok: false, error: `Rekod baris (rows) bagi "${tableName}" mesti berbentuk tatasusunan.` };
    }

    const normalizedRows = [];
    for (let r = 0; r < tableBlock.rows.length; r++) {
      const rawRow = tableBlock.rows[r];
      if (!isPlainObject(rawRow)) {
        return { ok: false, error: `Baris ke-${r + 1} dalam jadual "${tableName}" bukan objek sah.` };
      }

      const rowKeys = Object.keys(rawRow);
      for (let k = 0; k < rowKeys.length; k++) {
        if (!allowedHeadersSet.has(rowKeys[k])) {
          return {
            ok: false,
            error: `Medan tidak dikenali "${rowKeys[k]}" ditemui pada baris ke-${r + 1} jadual "${tableName}".`
          };
        }
      }

      const pkValue = rawRow[expectedSchema.primary_key];
      if (pkValue === undefined || pkValue === null || String(pkValue).trim() === '') {
        return {
          ok: false,
          error: `Nilai kunci utama "${expectedSchema.primary_key}" kosong pada baris ke-${r + 1} jadual "${tableName}".`
        };
      }

      normalizedRows.push(normalizeRowByHeaders(rawRow, expectedSchema.headers));
    }

    normalizedTables[tableName] = {
      table_name: expectedSchema.table_name,
      primary_key: expectedSchema.primary_key,
      headers: [...expectedSchema.headers],
      rows: normalizedRows
    };
  }

  return {
    ok: true,
    data: {
      metadata: {
        app: MIGRATION_APP_NAME,
        schema_version: metadata.schema_version.trim(),
        exported_at: typeof metadata.exported_at === 'string' ? metadata.exported_at : new Date().toISOString(),
        table_order: [...MIGRATION_TABLE_ORDER]
      },
      tables: normalizedTables
    }
  };
}

function triggerJsonDownload(jsonContent, filename) {
  bindUnloadCleanup();
  revokeActiveDownloadUrl();

  const blob = new Blob([jsonContent], { type: 'application/json;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  activeDownloadObjectUrl = objectUrl;

  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();

  setTimeout(() => {
    if (anchor.parentNode) {
      anchor.parentNode.removeChild(anchor);
    }
  }, 0);

  return objectUrl;
}

export async function exportDatabaseJSON(options = {}) {
  if (isMigrationBusy()) {
    return { ok: false, error: 'Operasi sandaran atau pemulihan sedang berjalan. Sila tunggu sehingga selesai.' };
  }

  const statusEl = options.statusEl || null;
  const rawAdminEmail = String(options.adminEmail || '').trim();
  const rawSessionToken = String(options.sessionToken || '').trim();

  const authCheck = await verifyMigrationAdminAccess(rawAdminEmail, rawSessionToken);
  if (!authCheck.ok) {
    renderMigrationStatus(statusEl, { type: 'error', title: 'Akses Ditolak', message: authCheck.error });
    return { ok: false, error: authCheck.error };
  }

  const adminEmail = authCheck.email;
  const sessionToken = authCheck.token;

  const controller = new AbortController();
  activeAbortController = controller;
  isExportInProgress = true;

  try {
    const targetSchema = getActiveSchema();
    renderMigrationStatus(statusEl, {
      type: 'info',
      title: `Menjana Sandaran JSON 1-to-1 (${targetSchema})...`,
      message: 'Sedang mengekstrak semua jadual sistem melalui RPC pentadbir.'
    });

    if (typeof window !== 'undefined' && window.ENV_READY) {
      await window.ENV_READY;
    }
    throwIfAborted(controller.signal);

    const client = await getSupabaseClient();
    throwIfAborted(controller.signal);

    const { data: rpcResponse, error: rpcError } = await client.rpc('fn_admin_export_database_v2', {
      p_admin_email: adminEmail,
      p_session_token: sessionToken
    });
    throwIfAborted(controller.signal);

    if (rpcError) {
      throw new Error(rpcError.message || 'Gagal melaksanakan RPC eksport pangkalan data.');
    }

    if (!rpcResponse || !rpcResponse.ok || !isPlainObject(rpcResponse.data)) {
      throw new Error((rpcResponse && rpcResponse.error) || 'Pelayan gagal memulangkan data eksport yang sah.');
    }

    const exportedAt = new Date().toISOString();
    const tablesOutput = {};
    const summaryDetails = [];

    for (let i = 0; i < MIGRATION_TABLE_ORDER.length; i++) {
      const tableName = MIGRATION_TABLE_ORDER[i];
      const schema = MIGRATION_TABLE_SCHEMAS[tableName];
      const rawRows = Array.isArray(rpcResponse.data[tableName]) ? rpcResponse.data[tableName] : [];
      const rows = rawRows.map((row) => normalizeRowByHeaders(row, schema.headers));

      tablesOutput[tableName] = {
        table_name: schema.table_name,
        primary_key: schema.primary_key,
        headers: [...schema.headers],
        rows
      };

      summaryDetails.push(`${targetSchema}.${tableName}: ${rows.length} rekod`);
    }

    const payload = {
      metadata: {
        app: MIGRATION_APP_NAME,
        schema_version: MIGRATION_SCHEMA_VERSION,
        exported_at: exportedAt,
        table_order: [...MIGRATION_TABLE_ORDER]
      },
      tables: tablesOutput
    };

    const safeTimestamp = exportedAt.replace(/[:.]/g, '-');
    const filename = `erom-ag-backup-${safeTimestamp}.json`;
    const serialized = JSON.stringify(payload, null, 2);

    const downloadUrl = triggerJsonDownload(serialized, filename);

    renderMigrationStatus(statusEl, {
      type: 'success',
      title: 'Eksport Sandaran JSON Berjaya',
      message: `Fail "${filename}" telah dijana. Jika muat turun automatik tidak bermula, gunakan pautan manual di bawah.`,
      details: summaryDetails,
      downloadAction: {
        url: downloadUrl,
        filename,
        label: `Muat Turun Fail Sandaran (${filename})`
      }
    });

    return { ok: true, filename, payload };
  } catch (err) {
    const errorMessage = err && err.message ? err.message : 'Ralat semasa menjana fail sandaran JSON.';
    renderMigrationStatus(statusEl, {
      type: err && err.name === 'AbortError' ? 'warning' : 'error',
      title: err && err.name === 'AbortError' ? 'Eksport Dibatalkan' : 'Eksport Sandaran Gagal',
      message: errorMessage
    });
    return { ok: false, error: errorMessage };
  } finally {
    isExportInProgress = false;
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
  }
}

export async function importDatabaseJSON(file, options = {}) {
  if (isMigrationBusy()) {
    return { ok: false, error: 'Operasi sandaran atau pemulihan sedang berjalan. Sila tunggu sehingga selesai.' };
  }

  const statusEl = options.statusEl || null;
  const rawAdminEmail = String(options.adminEmail || '').trim();
  const rawSessionToken = String(options.sessionToken || '').trim();

  const authCheck = await verifyMigrationAdminAccess(rawAdminEmail, rawSessionToken);
  if (!authCheck.ok) {
    renderMigrationStatus(statusEl, { type: 'error', title: 'Akses Ditolak', message: authCheck.error });
    return { ok: false, error: authCheck.error };
  }

  const adminEmail = authCheck.email;
  const sessionToken = authCheck.token;

  if (!file) {
    const msg = 'Sila pilih fail sandaran .json terlebih dahulu.';
    renderMigrationStatus(statusEl, { type: 'warning', title: 'Tiada Fail Dipilih', message: msg });
    return { ok: false, error: msg };
  }

  const fileName = String(file.name || '').toLowerCase();
  const fileType = String(file.type || '').toLowerCase();
  const isValidJsonFile =
    fileName.endsWith('.json') &&
    (!fileType || fileType === 'application/json' || fileType === 'text/json');

  if (!isValidJsonFile) {
    const msg = 'Format fail tidak sah. Hanya fail sambungan .json (application/json) dibenarkan.';
    renderMigrationStatus(statusEl, { type: 'error', title: 'Format Fail Ditolak', message: msg });
    return { ok: false, error: msg };
  }

  const controller = new AbortController();
  activeAbortController = controller;
  isImportInProgress = true;

  try {
    renderMigrationStatus(statusEl, {
      type: 'info',
      title: 'Mengesahkan Skema Fail JSON...',
      message: 'Menyemak sintaks JSON, susunan jadual, primary_key, dan headers.'
    });

    const rawText = await file.text();
    throwIfAborted(controller.signal);

    let parsedJson;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new Error('Sintaks JSON rosak atau tidak boleh dihuraikan.');
    }

    const validation = validateMigrationPayload(parsedJson);
    if (!validation.ok) {
      throw new Error(validation.error);
    }

    if (typeof window !== 'undefined' && window.ENV_READY) {
      await window.ENV_READY;
    }
    throwIfAborted(controller.signal);

    const client = await getSupabaseClient();
    throwIfAborted(controller.signal);

    const targetSchema = getActiveSchema();
    const validatedData = validation.data;

    const emptyTablesTemplate = {};
    for (let i = 0; i < validatedData.metadata.table_order.length; i++) {
      const tbl = validatedData.metadata.table_order[i];
      const tblBlock = validatedData.tables[tbl];
      emptyTablesTemplate[tbl] = {
        table_name: tblBlock.table_name,
        primary_key: tblBlock.primary_key,
        headers: [...tblBlock.headers],
        rows: []
      };
    }

    const summaryDetails = [];

    for (let i = 0; i < validatedData.metadata.table_order.length; i++) {
      const tableName = validatedData.metadata.table_order[i];
      const tableBlock = validatedData.tables[tableName];
      const allRows = tableBlock.rows;
      const totalChunks = Math.max(1, Math.ceil(allRows.length / MIGRATION_CHUNK_SIZE));
      let restoredTableCount = 0;

      for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
        throwIfAborted(controller.signal);
        const startOffset = chunkIdx * MIGRATION_CHUNK_SIZE;
        const chunkRows = allRows.slice(startOffset, startOffset + MIGRATION_CHUNK_SIZE);

        renderMigrationStatus(statusEl, {
          type: 'info',
          title: `Memulihkan Data 1-to-1 ke Skema "${targetSchema}"...`,
          message: `Jadual ${tableName} (kelompok ${chunkIdx + 1}/${totalChunks}, ${chunkRows.length} rekod)...`
        });

        const chunkPayload = {
          ...emptyTablesTemplate,
          [tableName]: {
            table_name: tableBlock.table_name,
            primary_key: tableBlock.primary_key,
            headers: [...tableBlock.headers],
            rows: chunkRows
          }
        };

        const { data: rpcResponse, error: rpcError } = await client.rpc('fn_admin_import_database_v2', {
          p_admin_email: adminEmail,
          p_session_token: sessionToken,
          p_tables: chunkPayload
        });
        throwIfAborted(controller.signal);

        if (rpcError) {
          throw new Error(rpcError.message || `Gagal melaksanakan RPC pemulihan pada jadual "${tableName}".`);
        }

        if (!rpcResponse || !rpcResponse.ok) {
          throw new Error((rpcResponse && rpcResponse.error) || `Pelayan gagal memulihkan jadual "${tableName}".`);
        }

        const counts = isPlainObject(rpcResponse.counts) ? rpcResponse.counts : {};
        restoredTableCount += typeof counts[tableName] === 'number' ? counts[tableName] : chunkRows.length;
      }

      summaryDetails.push(`${targetSchema}.${tableName}: ${restoredTableCount} rekod berjaya dipulihkan`);
    }

    renderMigrationStatus(statusEl, {
      type: 'info',
      title: 'Menyelaraskan Jujukan Identiti Pangkalan Data...',
      message: 'Mengemas kini nilai setval() bagi jujukan utama.'
    });

    const { data: seqResponse, error: seqError } = await client.rpc('fn_admin_reset_sequences_v2', {
      p_admin_email: adminEmail,
      p_session_token: sessionToken,
      p_tables: validatedData.metadata.table_order
    });
    throwIfAborted(controller.signal);

    if (seqError) {
      throw new Error(seqError.message || 'Gagal menyelaraskan jujukan identiti pangkalan data.');
    }

    if (seqResponse && seqResponse.ok === false) {
      throw new Error(seqResponse.error || 'Penyelarasan jujukan identiti pangkalan data ditolak.');
    }

    await clearAllCache();
    resetTimestampRegistry();

    if (typeof options.onComplete === 'function') {
      await options.onComplete({
        metadata: validatedData.metadata,
        details: summaryDetails
      });
    }

    renderMigrationStatus(statusEl, {
      type: 'success',
      title: `Pemulihan / Migrasi 1-to-1 Selesai (${targetSchema})`,
      message: 'Semua rekod telah disegerakkan dan cache tempatan telah dikosongkan.',
      details: summaryDetails
    });

    return { ok: true, details: summaryDetails };
  } catch (err) {
    const errorMessage = err && err.message ? err.message : 'Ralat semasa mengimport fail JSON.';
    renderMigrationStatus(statusEl, {
      type: err && err.name === 'AbortError' ? 'warning' : 'error',
      title: err && err.name === 'AbortError' ? 'Import Dibatalkan' : 'Import / Pemulihan Gagal',
      message: errorMessage
    });
    return { ok: false, error: errorMessage };
  } finally {
    isImportInProgress = false;
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
  }
}

export const exportBackupJson = exportDatabaseJSON;
export const importBackupJson = importDatabaseJSON;