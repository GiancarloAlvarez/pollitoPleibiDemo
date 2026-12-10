import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { ids, source } from './database-harness.mjs';

const [psql, port] = process.argv.slice(2);
assert(psql && /^\d+$/.test(port) && Number(port) > 1024 && Number(port) <= 65535,
  'Indica el ejecutable psql y el puerto TCP del clúster aislado de QA.');

function query(sql, application = 'pollito_control') {
  return new Promise((resolve, reject) => {
    const child = spawn(psql, ['-X', '-w', '-h', '127.0.0.1', '-p', port, '-U', 'pollito_qa',
      '-d', 'pollito_concurrencia_qa', '-v', 'ON_ERROR_STOP=1', '-qAt'],
    { env: { ...process.env, PGAPPNAME: application, PGCLIENTENCODING: 'UTF8', PGCONNECT_TIMEOUT: '5' } });
    let output = '';
    let error = '';
    child.stdout.setEncoding('utf8').on('data', value => { output += value; });
    child.stderr.setEncoding('utf8').on('data', value => { error += value; });
    child.on('error', reject);
    child.stdin.on('error', reject);
    child.on('close', code => resolve({ code, output: output.trim(), error }));
    child.stdin.end(sql);
  });
}

async function checked(sql) {
  const result = await query(sql);
  assert.equal(result.code, 0, result.error);
  return result.output;
}

assert.equal(await checked(`SELECT current_database() || ':' || current_user || ':' ||
  count(*) FILTER (WHERE schemaname NOT IN ('pg_catalog', 'information_schema')) FROM pg_tables;`),
'pollito_concurrencia_qa:pollito_qa:0', 'La prueba requiere una base local vacía y dedicada.');
await checked(`
  CREATE SCHEMA auth;
  CREATE SCHEMA extensions;
  CREATE ROLE anon NOLOGIN NOBYPASSRLS;
  CREATE ROLE authenticated NOLOGIN NOBYPASSRLS;
  CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,raw_app_meta_data jsonb DEFAULT '{}',
    raw_user_meta_data jsonb DEFAULT '{}',email_confirmed_at timestamptz,created_at timestamptz DEFAULT now());
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  GRANT USAGE ON SCHEMA auth,extensions TO anon,authenticated;
  SELECT set_config('pollito.qa_fixture','isolated-qa',false);
  ${source.slice(0, source.indexOf('-- 21. SEED'))}
  ${await readFile(new URL('./seed-test.sql', import.meta.url), 'utf8')}
`);
for (const file of ['20261111_caja_comprobantes.sql','20261117_caja_apertura_cierre.sql','20261210_venta_transaccional.sql']) {
  await checked(await readFile(new URL(`../../docs/supabase/${file}`, import.meta.url), 'utf8'));
}

const secondCashier = '00000000-0000-4000-8000-000000000004';
const secondBox = '60000000-0000-4000-8000-000000000004';
await checked(`
  INSERT INTO auth.users (id,email,raw_app_meta_data) VALUES ('${secondCashier}','segundo@qa.invalid','{"role":"cajero"}');
  INSERT INTO public.perfiles (id,nombre,rol,activo) VALUES ('${secondCashier}','QA Segundo Cajero','cajero',true)
    ON CONFLICT (id) DO UPDATE SET activo=true,rol='cajero';
  SET ROLE authenticated;
  SELECT set_config('request.jwt.claim.sub','${secondCashier}',false);
  SELECT public.abrir_caja('${secondBox}',100);
`);

const orders = Array.from({ length: 4 }, (_, i) => `73000000-0000-4000-8000-00000000000${i+1}`);
const sale = (id, actor, box, wait = false) => `
  BEGIN;
  SET LOCAL statement_timeout='12s';
  SET LOCAL ROLE authenticated;
  SELECT set_config('request.jwt.claim.sub','${actor}',true);
  SELECT public.registrar_venta(
    '{"id":"${id}","usuario_id":"${actor}","caja_sesion_id":"${box}","cliente":"QA","canal":"Mostrador",
      "subtotal":100,"itbis":18,"total":118,"descuento":0,"propina":0,"pagado":true,"metodo_pago":"tarjeta",
      "estado":"nueva","creado_en":"2026-12-10T12:00:00Z"}',
    '[{"producto_id":"${ids.product}","cantidad":1,"nombre_snapshot":"Producto QA","precio_unitario":100,"costo_unitario":10}]'
  );
  ${wait ? 'SELECT pg_sleep(3);' : ''}
  COMMIT;
`;

async function observe(application, kind, event) {
  for (let i = 0; i < 25; i += 1) {
    const actual = await checked(`SELECT count(*) FROM pg_stat_activity
      WHERE application_name='${application}' AND wait_event_type='${kind}'
      ${event ? `AND wait_event='${event}'` : ''};`);
    if (Number(actual) >= 1) return;
    await delay(40);
  }
  assert.fail(`No se observó la espera ${kind} de ${application} en PostgreSQL.`);
}

async function parallelSales(first, second, stock) {
  await checked(`UPDATE public.inventario SET existencia=${stock} WHERE id IN ('${ids.stock}','${ids.ingredient2}');`);
  const lead = query(sale(first, ids.cajero, ids.cashierBox, true), 'pollito_caja_1');
  await observe('pollito_caja_1','Timeout','PgSleep');
  const follower = query(sale(second, secondCashier, secondBox), 'pollito_caja_2');
  await observe('pollito_caja_2','Lock');
  return Promise.all([lead, follower]);
}

async function totals(first, second) {
  const set = `('${first}','${second}')`;
  return JSON.parse(await checked(`SELECT json_build_object(
    'ordenes', (SELECT count(*) FROM ordenes WHERE id IN ${set}),
    'folios', (SELECT count(DISTINCT numero_orden) FROM ordenes WHERE id IN ${set}),
    'lineas', (SELECT count(*) FROM orden_detalles WHERE orden_id IN ${set}),
    'pagos', (SELECT count(*) FROM pagos WHERE orden_id IN ${set}),
    'movimientos', (SELECT count(*) FROM inventario_movimientos WHERE orden_id IN ${set}),
    'existencia', (SELECT existencia FROM inventario WHERE id='${ids.stock}')
  );`));
}

const enough = await parallelSales(orders[0], orders[1], 2);
assert.deepEqual(enough.map(result => result.code), [0,0], enough.map(result => result.error).join('\n'));
assert.deepEqual(await totals(orders[0], orders[1]), { ordenes: 2, folios: 2, lineas: 2, pagos: 2, movimientos: 4, existencia: 0 });
console.log('Stock para ambas: dos ventas, dos folios, dos pagos y saldo cero.');

const last = await parallelSales(orders[2], orders[3], 1);
assert.equal(last[0].code, 0, last[0].error);
assert.notEqual(last[1].code, 0);
assert.match(last[1].error, /Inventario insuficiente/);
assert.deepEqual(await totals(orders[2], orders[3]), { ordenes: 1, folios: 1, lineas: 1, pagos: 1, movimientos: 2, existencia: 0 });
console.log('Última unidad: una venta confirmada, otra rechazada, sin escrituras parciales y saldo cero.');

const retry = await query(sale(orders[2], ids.cajero, ids.cashierBox));
assert.equal(retry.code, 0, retry.error);
assert.equal(retry.output, last[0].output, 'Un reintento debe devolver el mismo ACK.');
assert.equal((await totals(orders[2], orders[3])).pagos, 1);
console.log('Reintento: mismo ACK, sin cargo adicional.');

await checked(`
  SET ROLE authenticated;
  SELECT set_config('request.jwt.claim.sub','${ids.admin}',false);
  UPDATE public.inventario SET existencia=2 WHERE id='${ids.stock}';
`);
assert.equal((await totals(orders[2], orders[3])).existencia, 2);
console.log('Bloqueo de producción reproducido: un ajuste absoluto heredado sobrescribe el saldo confirmado.');

const inventoryMigration = await readFile(new URL('../../docs/supabase/20261210_inventario_transaccional.sql', import.meta.url), 'utf8');
await checked(inventoryMigration);
await checked(inventoryMigration);
assert.equal(await checked(`SELECT has_function_privilege('authenticated','public.procesar_consumo_receta(uuid)','EXECUTE')
  OR has_function_privilege('authenticated','public.cobrar_orden(uuid,public.metodo_pago)','EXECUTE');`), 'f');
const asUser = (actor, sql) => `
  SET ROLE authenticated;
  SET statement_timeout='12s';
  SELECT set_config('request.jwt.claim.sub','${actor}',false);
  ${sql}
`;
const stale = await query(asUser(ids.admin, `UPDATE inventario SET existencia=25 WHERE id='${ids.stock}';`));
assert.notEqual(stale.code, 0);
assert.match(stale.error, /RPC de movimientos/);
const ledgerWrite = await query(asUser(ids.admin, `UPDATE inventario_movimientos SET existencia_resultante=25
  WHERE inventario_id='${ids.stock}';`));
assert.notEqual(ledgerWrite.code, 0);
assert.match(ledgerWrite.error, /movimiento autorizado/);
await checked(asUser(ids.admin, `UPDATE inventario SET stock_minimo=3 WHERE id='${ids.stock}';`));

const movement = {
  id: '74000000-0000-4000-8000-000000000001', inventario_id: ids.stock,
  usuario_id: ids.admin, tipo: 'entrada', delta: 5, unidad: 'und',
  costo_unitario: null, creado_en: '2026-12-10T12:00:00Z',
};
const sendMovement = value => `SELECT public.registrar_movimiento_inventario('${JSON.stringify(value)}');`;
await checked(`UPDATE inventario SET existencia=2 WHERE id IN ('${ids.stock}','${ids.ingredient2}');`);
const saleId = '73000000-0000-4000-8000-000000000005';
const saleWhileReceiving = query(sale(saleId, ids.cajero, ids.cashierBox, true), 'pollito_caja_1');
await observe('pollito_caja_1', 'Timeout', 'PgSleep');
const receiving = query(asUser(ids.admin, sendMovement(movement)), 'pollito_inventario');
await observe('pollito_inventario', 'Lock');
const [saleResult, received] = await Promise.all([saleWhileReceiving, receiving]);
assert.equal(saleResult.code, 0, saleResult.error);
assert.equal(received.code, 0, received.error);
const receivedRow = JSON.parse(received.output.split('\n').at(-1)).movimiento;
assert.equal(receivedRow.existencia_anterior, 1);
assert.equal(receivedRow.existencia_resultante, 6);
assert.equal((await totals(saleId, saleId)).existencia, 6);
const retryMovement = await query(asUser(ids.admin, sendMovement(movement)));
assert.deepEqual(retryMovement, received);
assert.equal(await checked(`SELECT count(*) FROM inventario_movimientos WHERE id='${movement.id}';`), '1');
console.log('Venta y entrada simultáneas: saldo 2 - 1 + 5 = 6, un movimiento por UUID y actualización directa bloqueada.');

const badMovements = [
  [{ ...movement, delta: 4 }, /otra operación/],
  [{ ...movement, id: '74000000-0000-4000-8000-000000000002', unidad: 'kg' }, /unidad del insumo/],
  [{ ...movement, id: '74000000-0000-4000-8000-000000000003', tipo: 'ajuste', delta: -7, motivo: 'Conteo QA' }, /rango permitido/],
];
for (const [operation, message] of badMovements) {
  const rejected = await query(asUser(ids.admin, sendMovement(operation)));
  assert.notEqual(rejected.code, 0);
  assert.match(rejected.error, message);
}
const unauthorized = await query(asUser(ids.cajero, sendMovement({ ...movement, usuario_id: ids.cajero })));
assert.notEqual(unauthorized.code, 0);
assert.match(unauthorized.error, /administrador activo/);
assert.equal((await totals(saleId, saleId)).existencia, 6);
const adjustment = await query(asUser(ids.admin, sendMovement({
  ...movement, id: '74000000-0000-4000-8000-000000000004', tipo: 'ajuste', delta: -2, motivo: 'Conteo QA',
})));
assert.equal(adjustment.code, 0, adjustment.error);
assert.equal((await totals(saleId, saleId)).existencia, 4);
console.log('Se rechazaron conflictos de UUID, permisos y unidades, y el ajuste de -2 quedó registrado.');
