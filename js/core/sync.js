import { STORES, dbGetAll, dbPut, dbDelete, dbGet, dbCount, dbAtomicPut } from './db.js';
import { round2, uid } from './utils.js';
import { getSupabaseConfig, isSupabaseConfigured } from '../config.js';
import { upsertRow, deleteRow, pullRows, restRequest } from './supabase.js';
import { toRemote, remoteDetailRowsFor, pagoRow, fromRemote, REMOTE_TABLES, PUSH_RANK } from './schema-map.js';
import { localEnabled, localStatus, flushLocalCommands } from './local-client.js';

const LAST_SYNC_KEY = 'last_sync';
const PRODUCT_SYNC_KEY = 'last_sync_products';
const ORDER_PRODUCT_UNCONFIRMED = 'ORDER_PRODUCT_UNCONFIRMED';
const PULL_TABLES = ['products', 'orders', 'inventory', 'suppliers', 'users', 'movements', 'settings'];
let status = {
  state: 'local',
  pending: 0,
  lastSync: null,
  message: 'Modo local',
  syncing: false,
};

let timer = null;
let interval = null;
let started = false;

function emit() {
  window.dispatchEvent(new CustomEvent('sync:status', { detail: { ...status } }));
}

function setStatus(patch) {
  status = { ...status, ...patch };
  emit();
}

export function getSyncStatus() {
  return { ...status };
}

export async function refreshPending() {
  try {
    if (localEnabled()) {
      const lan = localStatus();
      setStatus({ state: lan.connected ? 'lan' : 'offline', pending: lan.pendingLocal,
        pendingCloud: lan.pendingCloud, message: lan.message });
      return lan.pendingLocal;
    }
    const pending = await dbCount(STORES.OUTBOX);
    const configured = isSupabaseConfigured();
    const state = !configured ? 'local' : !navigator.onLine ? 'offline' : pending ? 'pending' : status.state === 'error' ? 'error' : 'synced';
    setStatus({ pending, state });
    const badge = document.querySelector('[data-sync-badge]');
    if (badge) renderBadge(badge);
    return pending;
  } catch (error) {
    return status.pending;
  }
}

export function renderBadge(element) {
  if (!element) return;
  const labels = {
    local: 'Modo local',
    offline: 'Sin conexión',
    pending: `${status.pending} pendientes`,
    syncing: 'Sincronizando…',
    synced: 'Sincronizado',
    error: 'Error de sync',
    lan: status.pending ? `${status.pending} pendientes LAN` : `Red local · ${status.pendingCloud || 0} pendientes nube`,
  };
  element.className = `sync-status ${status.state}`;
  element.innerHTML = `<i></i><span>${labels[status.state] || 'Modo local'}</span>`;
  element.title = status.message || labels[status.state] || '';
}

export async function queueChange(table, op, payload) {
  const entry = {
    id: uid(),
    table,
    op,
    payload,
    created_at: new Date().toISOString(),
    attempts: 0,
  };
  await dbPut(STORES.OUTBOX, entry);
  await refreshPending();
  if (isSupabaseConfigured() && navigator.onLine) scheduleSync(1200);
  return entry;
}

export function scheduleSync(delay = 800) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    syncNow({ silent: true });
  }, delay);
}

async function mapTable(logical) {
  const config = getSupabaseConfig();
  return (config.tables && config.tables[logical]) || REMOTE_TABLES[logical] || logical;
}

async function pushInventoryMove(entry) {
  const requested = entry.payload.movement;
  const ack = await restRequest('rpc/registrar_movimiento_inventario', {
    method: 'POST', body: { p_movimiento: requested },
  });
  const movement = ack?.movimiento;
  if (movement?.id !== requested.id || movement.inventario_id !== requested.inventario_id
      || movement.usuario_id !== requested.usuario_id || movement.tipo !== requested.tipo
      || movement.unidad !== requested.unidad || movement.existencia_anterior == null
      || movement.existencia_resultante == null || Number(movement.cantidad) !== Math.abs(requested.delta)
      || round2(Number(movement.existencia_resultante) - Number(movement.existencia_anterior)) !== requested.delta) {
    throw new Error('Supabase no confirmó el movimiento completo. Se conserva el pendiente.');
  }
  // Un ACK repetido devuelve el saldo del movimiento, que puede ser más antiguo que el saldo actual.
  const table = await mapTable('inventory');
  const params = new URLSearchParams({ id: `eq.${entry.payload.id}`, select: '*' });
  const rows = await restRequest(`${table}?${params}`, { requireSession: true });
  const current = rows?.[0];
  if (current?.id !== requested.inventario_id || current.existencia == null
      || !Number.isFinite(Number(current.existencia))) {
    throw new Error('Supabase no devolvió el saldo actual. El movimiento queda pendiente de confirmación.');
  }
  const localMovement = await dbGet(STORES.MOVEMENTS, movement.id);
  await dbAtomicPut(null, {
    store: STORES.OUTBOX, all: true, stores: [STORES.OUTBOX, STORES.INVENTORY, STORES.MOVEMENTS],
    buildEntries(pending) {
      const changes = [
        { store: STORES.MOVEMENTS, value: fromRemote('movements', movement, localMovement) },
        { store: STORES.OUTBOX, deleteKey: entry.id },
      ];
      if (!pending.some(row => row.id !== entry.id && row.table === 'inventory' && row.payload.id === current.id)) {
        changes.push({ store: STORES.INVENTORY, value: fromRemote('inventory', current) });
      }
      return changes;
    },
  });
  window.dispatchEvent(new CustomEvent('sync:data'));
}

async function pushTransactionalSale(order) {
  const header = toRemote('orders', order);
  delete header.numero_orden;
  const lines = remoteDetailRowsFor(order).map(({ id, orden_id, ...line }) => line);
  const receipt = await restRequest('rpc/registrar_venta', {
    method: 'POST',
    body: { p_orden: header, p_lineas: lines },
  });
  if (receipt?.orden_id !== order.id || !Number.isSafeInteger(receipt.numero_orden)
      || receipt.numero_orden <= 0 || receipt.lineas !== lines.length
      || receipt.pagado !== order.paid || receipt.total == null || Number(receipt.total) !== header.total) {
    throw new Error('Supabase no confirmó la venta completa. Se conserva el pendiente.');
  }
  // El folio se guarda aun si una descarga anterior ya vio esta orden durante un reintento.
  await dbAtomicPut(null, {
    store: STORES.ORDERS, key: order.id, stores: [STORES.ORDERS],
    buildEntries(local) {
      if (!local) throw new Error('Falta la orden local para guardar el folio confirmado.');
      return [{ store: STORES.ORDERS, value: { ...local, code: `#${receipt.numero_orden}` } }];
    },
  });
  window.dispatchEvent(new CustomEvent('sync:data'));
}

async function pushSaleStatus(order) {
  const estado = toRemote('orders', order).estado;
  const receipt = await restRequest('rpc/avanzar_cocina_venta', {
    method: 'POST', body: { p_id: order.id, p_estado: estado },
  });
  const states = ['nueva', 'preparando', 'lista', 'entregada'];
  if (receipt?.orden_id !== order.id || states.indexOf(receipt.estado) < states.indexOf(estado)) {
    throw new Error('Supabase no confirmó el estado de cocina. Se conserva el pendiente.');
  }
}

async function pushOrderCompound(order, attempt = 0) {
  if (order.demo_sale) throw new Error('Venta de caja demo: permanece local y no se envía al proyecto real.');
  const payload = toRemote('orders', order);
  if (attempt) delete payload.numero_orden;
  const compound = remoteDetailRowsFor(order);
  if (!compound.length) throw new Error('Orden sin detalles: se conserva pendiente para revisión.');
  if (attempt === 0) {
    const productIds = [...new Set(compound.map(detail => detail.producto_id).filter(Boolean))];
    if (productIds.length) {
      const table = await mapTable('products');
      const query = new URLSearchParams({ select: 'id', id: `in.(${productIds.join(',')})` });
      const products = await restRequest(`${table}?${query}`, { requireSession: true });
      const found = new Set(products.map(product => product.id));
      const missing = compound.find(detail => detail.producto_id && !found.has(detail.producto_id));
      if (missing) {
        const error = new Error(`Supabase no confirmó el producto «${missing.nombre_snapshot}» (${missing.producto_id}). La venta sigue pendiente.`);
        error.code = ORDER_PRODUCT_UNCONFIRMED;
        throw error;
      }
    }
  }
  const payment = pagoRow(order);
  try {
    await upsertRow(await mapTable('orders'), payload, 'id');
  } catch (error) {
    const message = String((error && error.message) || '');
    if (attempt === 0 && message.includes('uq_ordenes_numero')) {
      await pushOrderCompound(order, 1);
      return;
    }
    throw error;
  }
  for (const detail of compound) {
    await upsertRow(await mapTable('order_details'), detail, 'id');
  }
  if (payment) await upsertRow(await mapTable('payments'), payment, 'id');
  const table = await mapTable('orders');
  const detailsTable = await mapTable('order_details');
  const paymentsTable = await mapTable('payments');
  const rows = await restRequest(
    `${table}?id=eq.${encodeURIComponent(order.id)}&select=*,${detailsTable}(*),${paymentsTable}(*)`,
    { requireSession: true },
  );
  const confirmed = rows?.[0];
  const equivalent = (left, right) => left && typeof left === 'object'
    ? Object.keys(left).length === Object.keys(right || {}).length && Object.entries(left).every(([key, value]) => equivalent(value, right?.[key]))
    : String(left ?? '') === String(right ?? '');
  const matches = (expected, actual) => actual && Object.entries(expected).every(([key, value]) =>
    ['creado_en', 'updated_at', 'numero_orden'].includes(key) || equivalent(value, actual[key]));
  if (!matches(payload, confirmed) || confirmed[detailsTable]?.length !== compound.length
      || !compound.every(detail => matches(detail, confirmed[detailsTable]?.find(row => row.id === detail.id)))
      || (payment ? confirmed[paymentsTable]?.length !== 1 || !matches(payment, confirmed[paymentsTable]?.find(row => row.id === payment.id))
        : confirmed[paymentsTable]?.length !== 0)) {
    throw new Error('Supabase no confirmó la orden completa; se conserva el pendiente.');
  }
}

function pushUnsupported(entry, reason) {
  if (reason) setStatus({ message: `Sync: ${reason} (guardado local)` });
  return dbDelete(STORES.OUTBOX, entry.id);
}

async function pushOutbox() {
  const entries = await dbGetAll(STORES.OUTBOX);
  entries.sort((a, b) => {
    const productPriority = Number(b.table === 'products') - Number(a.table === 'products');
    if (productPriority) return productPriority;
    const byTime = String(a.created_at).localeCompare(String(b.created_at));
    if (byTime !== 0) return byTime;
    if (a.table === 'orders' && b.table === 'orders') {
      const phase = entry => entry.op === 'sale_create' ? 0 : entry.op === 'sale_status' ? 2 : 1;
      return phase(a) - phase(b);
    }
    return (PUSH_RANK[a.table] ?? 99) - (PUSH_RANK[b.table] ?? 99);
  });
  if (!entries.length) return 0;
  const users = await dbGetAll(STORES.USERS);
  const usersById = new Map(users.map(user => [String(user.id), user]));
  let pushed = 0;
  let skipped = 0;
  let pendingError;
  const failedProducts = new Set();
  const blockedInventory = new Set();
  const blockedOrders = new Set();
  const blockedProfiles = new Set();
  for (const entry of entries) {
    if (entry.table === 'products' && failedProducts.has(entry.payload.id)) continue;
    if (entry.table === 'inventory' && blockedInventory.has(entry.payload.id)) continue;
    if (entry.table === 'orders' && blockedOrders.has(entry.payload.id)) continue;
    if (entry.table === 'users' && blockedProfiles.has(entry.payload.remote_id)) continue;
    const ctx = {};
    // Conservar ventas demo para respaldo, sin enviarlas ni bloquear ventas reales.
    if (entry.table === 'orders' && entry.payload.demo_sale) {
      skipped += 1;
      continue;
    }
    try {
      if (entry.op === 'delete') {
        const key = entry.table === 'users' ? (entry.payload.remote_id || entry.payload.id) : entry.payload.id;
        await deleteRow(await mapTable(entry.table), key);
      } else if (entry.table === 'users') {
        if (!entry.payload.remote_id) {
          await pushUnsupported(entry, 'usuario demo sin identidad de Supabase');
          skipped += 1;
          setStatus({ pending: entries.length - pushed - skipped });
          continue;
        }
        await upsertRow(await mapTable('users'), toRemote('users', entry.payload, ctx), 'id');
      } else if (entry.table === 'orders') {
        const owner = usersById.get(String(entry.payload.user_id));
        const order = { ...entry.payload, remote_user_id: entry.payload.remote_user_id || owner?.remote_id || null };
        if (entry.op === 'sale_create') await pushTransactionalSale(order);
        else if (entry.op === 'sale_status') await pushSaleStatus(order);
        else await pushOrderCompound(order);
      } else if (entry.op === 'inventory_move') {
        await pushInventoryMove(entry);
      } else if (entry.op === 'inventory_metadata') {
        const metadata = toRemote('inventory', entry.payload);
        delete metadata.existencia;
        await upsertRow(await mapTable('inventory'), metadata);
      } else if (entry.table === 'movements') {
        const owner = entry.payload.user_id ? usersById.get(String(entry.payload.user_id)) : null;
        if (!owner || !owner.remote_id) {
          pendingError ??= new Error('Hay un movimiento sin identidad de Supabase. Se conserva pendiente para revisión.');
          continue;
        }
        const payload = toRemote('movements', { ...entry.payload, remote_user_id: owner.remote_id }, ctx);
        await upsertRow(await mapTable('movements'), payload, 'id');
      } else {
        await upsertRow(await mapTable(entry.table), toRemote(entry.table, entry.payload, ctx), entry.payload.key ? 'key' : 'id');
      }
      if (entry.op !== 'inventory_move') await dbDelete(STORES.OUTBOX, entry.id);
      pushed += 1;
      setStatus({ pending: entries.length - pushed - skipped, state: 'syncing' });
    } catch (error) {
      const row = { ...entry, attempts: (entry.attempts || 0) + 1 };
      await dbPut(STORES.OUTBOX, row);
      if (entry.table === 'products') {
        failedProducts.add(entry.payload.id);
        pendingError ??= error;
        continue;
      }
      if (entry.table === 'inventory' && [400, 403, 409, 422].includes(error.status)) {
        blockedInventory.add(entry.payload.id);
        pendingError ??= error;
        continue;
      }
      if (entry.table === 'orders' && (error.code === ORDER_PRODUCT_UNCONFIRMED
        || (['sale_create', 'sale_status'].includes(entry.op) && [400, 403, 409, 422].includes(error.status)))) {
        blockedOrders.add(entry.payload.id);
        pendingError ??= error;
        continue;
      }
      if (entry.table === 'users' && error.code === 'SUPABASE_PROFILE_AUTH_MISSING') {
        blockedProfiles.add(entry.payload.remote_id);
        pendingError ??= error;
        continue;
      }
      throw error;
    }
  }
  if (pendingError) throw pendingError;
  return pushed;
}

async function findLocalRow(logical, remote) {
  if (logical === 'settings') return dbGet(STORES.SETTINGS, remote.key);
  if (logical === 'users') {
    const users = await dbGetAll(STORES.USERS);
    return users.find(user => user.remote_id === remote.id || user.id === remote.id) || null;
  }
  return dbGet(STORES[logical.toUpperCase()], remote.id);
}

async function pullChanges() {
  const startedAt = new Date().toISOString();
  const meta = await dbGet(STORES.META, LAST_SYNC_KEY);
  const since = meta && meta.value ? meta.value : '1970-01-01T00:00:00.000Z';
  const transactional = getSupabaseConfig().transactionalSales === true;
  let changed = false;
  let skippedPendingGeneral = false;
  const pending = await dbGetAll(STORES.OUTBOX);
  for (const logical of PULL_TABLES) {
    const table = await mapTable(logical);
    const select = logical === 'orders' ? '*,orden_detalles(*)' : '*';
    const productMeta = logical === 'products' ? await dbGet(STORES.META, PRODUCT_SYNC_KEY) : null;
    let rows;
    try {
      if (logical === 'inventory' && transactional) {
        // El instante de inicio de una transacción no siempre coincide con su orden de confirmación.
        rows = await pullRows(table, null, select, { paginate: true });
      } else {
        rows = logical === 'products'
          ? await pullRows(table, productMeta?.value, select, { paginate: true })
          : await pullRows(table, since, select);
      }
    } catch (error) {
      if (logical === 'orders' || logical === 'products' || (logical === 'inventory' && transactional)) throw error;
      if (error.status === 404) continue;
      if (error.status === 400 || error.status === 401 || error.status === 403) continue;
      throw error;
    }
    if (logical === 'inventory' && transactional) {
      await dbAtomicPut(null, {
        store: STORES.OUTBOX, all: true, stores: [STORES.OUTBOX, STORES.INVENTORY],
        buildEntries(currentPending) {
          const pendingIds = new Set(currentPending.filter(entry => entry.table === 'inventory').map(entry => entry.payload.id));
          const entries = rows.filter(row => !pendingIds.has(row.id))
            .map(row => ({ store: STORES.INVENTORY, value: fromRemote('inventory', row) }));
          changed ||= entries.length > 0;
          return entries;
        },
      });
      continue;
    }
    const prepared = [];
    let skippedPending = false;
    for (const remote of rows) {
      if (pending.some(entry => entry.table === logical && entry.payload.id === remote.id)) {
        skippedPending = true;
        continue;
      }
      const remoteTime = Date.parse(remote.updated_at || 0) || 0;
      const local = await findLocalRow(logical, remote);
      const localTime = Date.parse(local && local.updated_at ? local.updated_at : 0) || 0;
      if (local && localTime > remoteTime) continue;
      let merged;
      if (logical === 'users') {
        merged = { ...fromRemote('users', remote, local) };
        if (local) merged = { ...local, ...merged, password_hash: local.password_hash, password_salt: local.password_salt };
      } else {
        merged = fromRemote(logical, remote, local);
      }
      prepared.push(merged);
    }
    if (prepared.length) {
      const { dbPutMany } = await import('./db.js');
      await dbPutMany(STORES[logical.toUpperCase()], prepared);
      if (logical === 'products') window.dispatchEvent(new CustomEvent('sync:data'));
      else changed = true;
    }
    if (logical === 'products') {
      if (!skippedPending) await dbPut(STORES.META, { key: PRODUCT_SYNC_KEY, value: startedAt });
    } else if (skippedPending) {
      skippedPendingGeneral = true;
    }
  }
  if (!skippedPendingGeneral) await dbPut(STORES.META, { key: LAST_SYNC_KEY, value: startedAt });
  setStatus({ lastSync: startedAt });
  if (changed) {
    window.dispatchEvent(new CustomEvent('sync:data'));
  }
  return changed;
}

export async function syncNow(options = {}) {
  if (localEnabled()) {
    try { await flushLocalCommands(); await refreshPending(); return { ok: true, scope: 'lan', cloudConfirmed: false }; }
    catch (error) { await refreshPending(); return { ok: false, reason: 'lan', error }; }
  }
  if (status.syncing) return { ok: false, reason: 'busy' };
  if (!isSupabaseConfigured()) {
    await refreshPending();
    setStatus({ state: 'local', message: 'Supabase no está configurado. Los datos se guardan en este dispositivo.' });
    if (!options.silent) {
      window.dispatchEvent(new CustomEvent('sync:toast', { detail: { message: 'Modo local: configura Supabase para sincronizar.', type: 'warning' } }));
    }
    return { ok: false, reason: 'local' };
  }
  if (!navigator.onLine) {
    await refreshPending();
    setStatus({ state: 'offline', message: 'Sin conexión. Los cambios se enviarán al reconectar.' });
    if (!options.silent) {
      window.dispatchEvent(new CustomEvent('sync:toast', { detail: { message: 'Sin conexión. Trabajando offline.', type: 'warning' } }));
    }
    return { ok: false, reason: 'offline' };
  }
  setStatus({ syncing: true, state: 'syncing', message: 'Sincronizando con Supabase…' });
  try {
    const pushError = await pushOutbox().then(() => null, error => error);
    await pullChanges();
    if (pushError) throw pushError;
    await refreshPending();
    setStatus({ syncing: false, state: status.pending ? 'pending' : 'synced', message: status.pending
      ? `${status.pending} operaciones permanecen locales o pendientes; las ventas demo no se envían.` : 'Sincronizado con Supabase.' });
    if (!options.silent) {
      window.dispatchEvent(new CustomEvent('sync:toast', { detail: { message: status.message, type: status.pending ? 'warning' : 'success' } }));
    }
    return { ok: true };
  } catch (error) {
    const pending = await refreshPending();
    setStatus({ syncing: false, pending, state: 'error', message: error.message || 'Error al sincronizar.' });
    if (!options.silent) {
      window.dispatchEvent(new CustomEvent('sync:toast', { detail: { message: `No se pudo sincronizar: ${error.message}`, type: 'error' } }));
    }
    return { ok: false, reason: 'error', error };
  }
}

export async function initSync() {
  if (started) return;
  started = true;
  if (localEnabled()) {
    window.addEventListener('lan:status', () => refreshPending());
    await refreshPending();
    return;
  }
  await refreshPending();
  window.addEventListener('online', () => {
    setStatus({ state: 'pending', message: 'Conexión restablecida.' });
    scheduleSync(400);
  });
  window.addEventListener('offline', () => {
    setStatus({ state: 'offline', message: 'Sin conexión. Trabajando offline.' });
    emit();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && isSupabaseConfigured()) scheduleSync(600);
  });
  clearInterval(interval);
  interval = setInterval(() => {
    if (document.visibilityState === 'visible' && isSupabaseConfigured()) syncNow({ silent: true });
  }, 60000);
  if (isSupabaseConfigured()) scheduleSync(1500);
  await refreshPending();
}
