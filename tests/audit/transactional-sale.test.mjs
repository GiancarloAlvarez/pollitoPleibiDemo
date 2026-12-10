import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fixture, asRole, ids } from './database-harness.mjs';

let db;
const second = '10000000-0000-4000-8000-000000000002';
const missing = '1d232b34-c9fc-4f7b-b170-e0608ace2b80';
const line = (product = ids.product, qty = 1) => ({
  producto_id: product, cantidad: qty, nombre_snapshot: 'Producto QA', precio_unitario: 100, costo_unitario: 10,
});
const order = (qty = 1) => ({
  id: randomUUID(), usuario_id: ids.cajero, caja_sesion_id: ids.cashierBox, cliente: 'Mostrador',
  canal: 'Mostrador', subtotal: 100 * qty, itbis: 18 * qty, total: 118 * qty,
  descuento: 0, propina: 0, pagado: true, metodo_pago: 'tarjeta', estado: 'nueva',
  creado_en: '2026-12-10T12:00:00Z',
});
const sale = async (q, header, lines = [line()]) =>
  (await q.query('SELECT public.registrar_venta($1::jsonb,$2::jsonb) AS ack', [JSON.stringify(header), JSON.stringify(lines)])).rows[0].ack;
const cashier = (fn, prepare) => asRole(db, 'authenticated', ids.cajero, fn, prepare);
const counts = async (q, id) => (await q.query(`
  SELECT (SELECT count(*)::int FROM ordenes WHERE id=$1) AS ordenes,
    (SELECT count(*)::int FROM orden_detalles WHERE orden_id=$1) AS detalles,
    (SELECT count(*)::int FROM pagos WHERE orden_id=$1) AS pagos,
    (SELECT count(*)::int FROM inventario_movimientos WHERE orden_id=$1) AS movimientos,
    (SELECT existencia::int FROM inventario WHERE id=$2) AS existencia
`, [id, ids.stock])).rows[0];

async function rejected(q, operation, error) {
  await q.exec('SAVEPOINT venta_qa');
  await assert.rejects(operation, error);
  await q.exec('ROLLBACK TO SAVEPOINT venta_qa; RELEASE SAVEPOINT venta_qa');
}

before(async () => {
  db = await fixture();
  for (const file of ['20261111_caja_comprobantes.sql', '20261117_caja_apertura_cierre.sql', '20261210_venta_transaccional.sql']) {
    await db.exec(await readFile(new URL(`../../docs/supabase/${file}`, import.meta.url), 'utf8'));
  }
  await db.exec(await readFile(new URL('../../docs/supabase/20261210_venta_transaccional.sql', import.meta.url), 'utf8'));
});
after(async () => db?.close());

test('Registra orden, pago e inventario una sola vez y devuelve el ACK original', () => cashier(async q => {
  const header = order();
  const ack = await sale(q, header);
  assert.deepEqual(await sale(q, header), ack);
  assert.equal(ack.total, 118);
  assert.equal(ack.lineas, 1);
  assert.deepEqual(await counts(q, header.id), { ordenes: 1, detalles: 1, pagos: 1, movimientos: 2, existencia: 9 });
  await rejected(q, () => sale(q, { ...header, cliente: 'Otro registro' }), /otro contenido/);
  await rejected(q, () => q.query('SELECT procesar_consumo_receta($1)', [header.id]), /ajuste autorizado/);
  assert.equal((await counts(q, header.id)).existencia, 9);
}));

test('Rechaza producto ausente, precio e importes inconsistentes sin cabecera', () => cashier(async q => {
  const header = order();
  await rejected(q, () => sale(q, header, [line(missing)]), /no está disponible/);
  await rejected(q, () => sale(q, header, [{ ...line(), precio_unitario: 1 }]), /precio o costo/);
  await rejected(q, () => sale(q, { ...header, total: 1 }), /total registrado/);
  assert.deepEqual(await counts(q, header.id), { ordenes: 0, detalles: 0, pagos: 0, movimientos: 0, existencia: 10 });
}));

test('Agrupa insumos compartidos y rechaza exceso de stock sin dejar componentes', () => cashier(async q => {
  const insufficient = order(11);
  await rejected(q, () => sale(q, insufficient, [line(ids.product, 6), line(second, 5)]), /Inventario insuficiente/);
  assert.deepEqual(await counts(q, insufficient.id), { ordenes: 0, detalles: 0, pagos: 0, movimientos: 0, existencia: 10 });
  const header = order(3);
  await sale(q, header, [line(ids.product, 2), line(second)]);
  assert.deepEqual(await counts(q, header.id), { ordenes: 1, detalles: 2, pagos: 1, movimientos: 4, existencia: 7 });
  const { rows } = await q.query('SELECT cantidad::int FROM inventario_movimientos WHERE orden_id=$1 AND inventario_id=$2',
    [header.id, ids.stock]);
  assert.deepEqual(rows, [{ cantidad: 3 }]);
}, q => q.query('INSERT INTO recetas (producto_id,inventario_id,cantidad_requerida) VALUES ($1,$2,1)', [second, ids.stock])));

test('Fallo en el ledger revierte cabecera, pago y actualización de stock', () => cashier(async q => {
  const header = order();
  await rejected(q, () => sale(q, header), /Fallo deliberado de QA/);
  assert.deepEqual(await counts(q, header.id), { ordenes: 0, detalles: 0, pagos: 0, movimientos: 0, existencia: 10 });
}, q => q.exec(`
  CREATE FUNCTION public.fallo_venta_qa() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'Fallo deliberado de QA'; END $$;
  CREATE TRIGGER z_venta_qa BEFORE INSERT ON public.inventario_movimientos
    FOR EACH ROW EXECUTE FUNCTION public.fallo_venta_qa();
`)));

test('Rechaza acceso anónimo, cocina, caja ajena y ventas heredadas con el mismo UUID', async () => {
  await asRole(db, 'anon', null, q => assert.rejects(sale(q, order()), { code: '42501' }));
  await asRole(db, 'authenticated', ids.cocina, q => assert.rejects(sale(q, order()), { code: '42501' }));
  await cashier(q => assert.rejects(sale(q, { ...order(), caja_sesion_id: ids.adminBox }), { code: '42501' }));
  await cashier(async q => {
    const original = await q.query('SELECT total FROM ordenes WHERE id=$1', [ids.order]);
    await rejected(q, () => sale(q, { ...order(), id: ids.order }), /requiere conciliación/);
    assert.deepEqual((await q.query('SELECT total FROM ordenes WHERE id=$1', [ids.order])).rows, original.rows);
  });
});

test('Cocina avanza sin reescribir el pago y recupera confirmaciones atrasadas', () => cashier(async q => {
  const header = order();
  await sale(q, header);
  const advance = async estado => (await q.query('SELECT avanzar_cocina_venta($1,$2) AS ack', [header.id, estado])).rows[0].ack;
  await rejected(q, () => advance('lista'), /Transición/);
  assert.equal((await advance('preparando')).estado, 'preparando');
  assert.equal((await advance('lista')).estado, 'lista');
  assert.equal((await advance('preparando')).estado, 'lista');
  await rejected(q, () => q.query('UPDATE pagos SET monto=119 WHERE orden_id=$1', [header.id]), /ajuste autorizado/);
  assert.equal((await counts(q, header.id)).pagos, 1);
}));
