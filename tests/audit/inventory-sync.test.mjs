import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserHarness, nav } from './browser-harness.mjs';

test('El ajuste desde el formulario conserva el UUID y recupera el saldo vigente después de perder el ACK', async () => {
  const requests = [];
  const operations = new Map();
  let stock = 10;
  const harness = await browserHarness({ transport: route => {
    const req = route.request();
    const url = new URL(req.url());
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.endsWith('/rpc/registrar_movimiento_inventario')) {
      const movement = req.postDataJSON().p_movimiento;
      requests.push(movement);
      if (!operations.has(movement.id)) {
        const before = stock;
        stock += movement.delta;
        operations.set(movement.id, { ...movement, cantidad: Math.abs(movement.delta),
          existencia_anterior: before, existencia_resultante: stock, costo_unitario: 5, total: 10 });
        return route.abort('connectionfailed');
      }
      return route.fulfill({ status: 200, headers, json: { movimiento: operations.get(movement.id) } });
    }
    if (req.method() === 'GET') {
      const filter = url.searchParams.get('id');
      const id = url.pathname.endsWith('/inventario') && filter?.startsWith('eq.') && filter.slice(3);
      return route.fulfill({ status: 200, headers, json: id ? [{
        id, nombre: 'QA insumo', existencia: stock, unidad_medida: 'und',
        costo_unitario: 5, updated_at: new Date().toISOString(),
      }] : [] });
    }
    return route.abort();
  } });
  try {
    const { page } = await harness.page('admin');
    const itemId = await page.evaluate(async () => {
      const { saveSupabaseConfig } = await import('/js/config.js');
      const { state } = await import('/js/core/state.js');
      const { dbPut } = await import('/js/core/db.js');
      state.user = { ...state.user, remote_id: crypto.randomUUID() };
      const item = { id: crypto.randomUUID(), name: 'QA insumo', stock: 10, unit: 'und', unit_cost: 5, min: 0 };
      await dbPut('inventory', item);
      state.inventory = [item];
      saveSupabaseConfig({ transactionalSales: true });
      localStorage.setItem('pollito-supabase-session', JSON.stringify({
        access_token: 'fixture', expires_at: Date.now() + 3600000,
      }));
      return item.id;
    });
    await nav(page, 'inventario/entrada');
    const select = page.getByLabel('Tipo de movimiento');
    for (const [width, height] of [[360, 800], [768, 1024], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await select.focus();
      assert.equal(await select.evaluate(el => document.activeElement === el), true);
    }
    await select.selectOption('ajuste');
    await page.getByLabel('Cantidad', { exact: true }).fill('-2');
    await page.getByLabel('Nota').fill('Conteo de prueba');
    await page.getByRole('button', { name: 'Guardar ajuste' }).click();
    await page.waitForURL('**/#/inventario');
    const sync = () => page.evaluate(async id => {
      const { dbGet, dbGetAll } = await import('/js/core/db.js');
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
      try {
        const result = await (await import('/js/core/sync.js')).syncNow({ silent: true });
        return { ok: result.ok, message: result.error?.message, stock: (await dbGet('inventory', id)).stock,
          queued: (await dbGetAll('outbox')).filter(entry => entry.payload.id === id),
          movements: (await dbGetAll('movements')).filter(entry => entry.item_id === id) };
      } finally {
        Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
      }
    }, itemId);
    const first = await sync();
    assert.equal(first.ok, false);
    assert.equal(first.queued[0].op, 'inventory_move');
    assert.equal(first.stock, 8);
    stock += 3;
    const second = await sync();
    assert.equal(second.ok, true, second.message);
    assert.equal(second.queued.length, 0);
    assert.equal(second.stock, 11);
    assert.deepEqual(requests, [requests[0], requests[0]]);
    assert.equal(requests[0].delta, -2);
    assert.equal(operations.size, 1);
    assert.deepEqual(second.movements.map(movement => [movement.stock_before, movement.stock_after]), [[10, 8]]);
  } finally {
    await harness.close();
  }
});
