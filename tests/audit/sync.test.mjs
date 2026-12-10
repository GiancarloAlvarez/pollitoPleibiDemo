import {before,after,test} from 'node:test';import assert from 'node:assert/strict';
import {browserHarness} from './browser-harness.mjs';
let harness,session,paid,unpaid,first,retry,sync;
let failPayment=true, failCatalog=false;
let clearSessionAfterPayment;
const saleAttempts = [];
const committedSales = new Map();
const requests=[];const remote = new Map();
before(async()=>{
 harness=await browserHarness({transport:async r=>{
  const req=r.request(),u=new URL(req.url());if(!u.pathname.startsWith('/rest/v1/'))return r.abort();
  const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'};
   if(req.method()==='OPTIONS')return r.fulfill({status:204,headers});
   const table=u.pathname.split('/').at(-1);
   if (req.method() === 'POST' && table === 'registrar_venta') {
     const body = req.postDataJSON();
     saleAttempts.push(body);
     const { p_orden: order, p_lineas: lines } = body;
     if (!committedSales.has(order.id)) {
       committedSales.set(order.id, { orden_id: order.id, numero_orden: 9001, pagado: order.pagado,
         lineas: lines.length, total: order.total });
       return r.abort('connectionfailed');
     }
     return r.fulfill({ status: 200, headers, json: committedSales.get(order.id) });
   }
   if(req.method()==='GET') {
     if(table==='productos') {
       const ids=u.searchParams.get('id');
       if(ids?.startsWith('in.(')) {
         const rows=ids.slice(4,-1).split(',').map(id=>remote.get(`productos:${id}`)).filter(Boolean);
         return r.fulfill({status:200,headers,json:rows});
       }
       if(failCatalog)return r.fulfill({status:403,headers,json:{message:'Catálogo no disponible'}});
       const cursor=ids?.slice(3) || '';
       const since=u.searchParams.get('updated_at')?.slice(3) || '';
       const rows=[...remote].filter(([key,row])=>key.startsWith('productos:')&&row.id>cursor&&row.updated_at>since)
         .map(([,row])=>row).sort((a,b)=>a.id.localeCompare(b.id)).slice(0,1);
       return r.fulfill({status:200,headers,json:rows});
     }
     const id=u.searchParams.get('id')?.replace('eq.','');
     const order=remote.get(`ordenes:${id}`);
     const rows=id&&order?[{...order,orden_detalles:[...remote.values()].filter(row=>row.orden_id===id&&row.nombre_snapshot),pagos:[...remote.values()].filter(row=>row.orden_id===id&&row.metodo)}]:[];
     return r.fulfill({status:200,headers,contentType:'application/json',body:JSON.stringify(rows)});
   }
   if(req.method()!=='POST')return r.abort();
  const body=req.postDataJSON();requests.push({table,body,conflict:u.searchParams.get('on_conflict')});if(table==='pagos'&&failPayment){failPayment=false;return r.abort('connectionfailed')}
   if (table === 'pagos' && body.orden_id === clearSessionAfterPayment) {
     clearSessionAfterPayment = null;
     await req.frame().page().evaluate(async () => (await import('/js/core/supabase.js')).clearSession());
   }
   remote.set(`${table}:${body.id}`,body);return r.fulfill({status:204,headers});
 }});session=await harness.page('cajero');const p=session.page;
 paid=await p.evaluate(async()=>{const{state}=await import('/js/core/state.js');return(await import('/js/core/repo.js')).createOrder({items:state.products.slice(0,2).map(p=>({...p,qty:1})),customer:'QA sync paid',paymentMethod:'Tarjeta'})});
 await p.evaluate(()=>localStorage.setItem('pollito-supabase-session',JSON.stringify({access_token:'fixture',expires_at:Date.now()+3600000})));
 for (const item of paid.items) remote.set(`productos:${item.product_id}`,{id:item.product_id});
 sync=()=>p.evaluate(async()=>{Object.defineProperty(navigator,'onLine',{value:true,configurable:true});try{const result=await(await import('/js/core/sync.js')).syncNow({silent:true});const pending=await(await import('/js/core/db.js')).dbGetAll('outbox');return {ok:result.ok,message:result.error?.message,pending:pending.filter(e=>e.table==='orders').map(e=>e.payload.id)}}finally{Object.defineProperty(navigator,'onLine',{value:false,configurable:true})}});
 first=await sync();retry=await sync();
 unpaid=await p.evaluate(async()=>{const{state}=await import('/js/core/state.js');return(await import('/js/core/repo.js')).createOrder({items:[{...state.products[0],qty:1}],customer:'QA sync unpaid',paymentMethod:'Pendiente',paid:false})});await sync();
});

test('POS remoto reintenta el mismo payload RPC después de perder la respuesta', async () => {
 const order = await session.page.evaluate(async () => {
  const { getSupabaseConfig, saveSupabaseConfig } = await import('/js/config.js');
  const { state } = await import('/js/core/state.js');
  const { dbPut, STORES } = await import('/js/core/db.js');
  const { createOrder } = await import('/js/core/repo.js');
  const config = getSupabaseConfig();
  const user = state.user;
  saveSupabaseConfig({ transactionalSales: true });
  try {
   state.user = { ...user, remote_id: crypto.randomUUID() };
   const cash = { id: crypto.randomUUID(), usuario_id: state.user.remote_id, estado: 'abierta' };
   await dbPut(STORES.CASH_SESSIONS, cash);
   return await createOrder({ items: [{ ...state.products[0], qty: 1 }], cashSession: cash, paymentMethod: 'Tarjeta' });
  } finally {
   state.user = user;
   saveSupabaseConfig({ transactionalSales: config.transactionalSales === true });
  }
 });
 const lost = await sync();
 assert.equal(lost.ok, false);
 assert.ok(lost.pending.includes(order.id));
 assert.ok(committedSales.has(order.id));
 const retry = await sync();
 assert.equal(retry.ok, true, retry.message);
 assert.ok(!retry.pending.includes(order.id));
 const code = await session.page.evaluate(async id => (await (await import('/js/core/db.js')).dbGet('orders', id)).code, order.id);
 assert.equal(code, '#9001');
 const attempts = saleAttempts.filter(({ p_orden }) => p_orden.id === order.id);
 assert.equal(attempts.length, 2);
 assert.deepEqual(attempts[0], attempts[1]);
 assert.ok(!requests.some(({ body }) => body.id === order.id || body.orden_id === order.id));
});
after(async()=>{await session?.close();await harness?.close()});

test('IndexedDB serializa las entradas y revierte saldo, movimiento y cola si falla una escritura', async () => {
 const offlineHarness = await browserHarness({ realServiceWorker: true });
 try {
  const { page } = await offlineHarness.page('admin');
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const result = await page.evaluate(async () => {
   const { dbGetAll, dbGet, STORES } = await import('/js/core/db.js');
   const { addInventoryEntry } = await import('/js/core/repo.js');
   const [item] = await dbGetAll(STORES.INVENTORY);
   const input = { itemId: item.id, quantity: 1 };
   const entries = await Promise.all([addInventoryEntry(input), addInventoryEntry(input)]);
   const snapshot = async () => ({
    stock: (await dbGet(STORES.INVENTORY, item.id)).stock,
    movements: (await dbGetAll(STORES.MOVEMENTS)).length,
    outbox: (await dbGetAll(STORES.OUTBOX)).length,
   });
   const committed = await snapshot();
   const pending = await dbGetAll(STORES.OUTBOX);
   const put = IDBObjectStore.prototype.put;
   let failed = false;
   IDBObjectStore.prototype.put = function (value, ...args) {
    if (this.name === STORES.MOVEMENTS) throw new Error('Fallo simulado');
    return put.call(this, value, ...args);
   };
   try {
    await addInventoryEntry(input);
   } catch (error) {
    failed = error.message === 'Fallo simulado';
   } finally {
    IDBObjectStore.prototype.put = put;
   }
   return { initial: item.stock, committed, afterFailure: await snapshot(), failed,
    balances: entries.map(({ movement }) => [movement.stock_before, movement.stock_after]),
    queued: entries.every(({ movement }) => pending.some(row => row.payload.id === movement.id)),
    pendingCount: pending.length };
  });
  assert.deepEqual(result.balances, [[result.initial, result.initial + 1], [result.initial + 1, result.initial + 2]]);
  assert.equal(result.committed.stock, result.initial + 2);
  assert.equal(result.pendingCount, 4);
  assert.ok(result.queued && result.failed);
  assert.deepEqual(result.afterFailure, result.committed);
  await page.context().setOffline(true);
  await page.reload();
  const pendingAfterReload = await page.evaluate(async () => {
   const { dbCount, STORES } = await import('/js/core/db.js');
   return dbCount(STORES.OUTBOX);
  });
  assert.equal(pendingAfterReload, 4);
 } finally {
  await offlineHarness.close();
 }
});
test('SYNC-01 los dos detalles persisten una vez tras reenviar la operación',()=>{
 const details=[...remote.entries()].filter(([key,row])=>key.startsWith('orden_detalles:')&&row.orden_id===paid.id).map(([,row])=>row);
 assert.equal(details.length,2);
 assert.deepEqual(details.map(row=>[row.producto_id,row.cantidad,row.precio_unitario,row.costo_unitario]),paid.items.map(item=>[item.product_id,item.qty,item.price,item.cost]));
 assert.equal(requests.filter(r=>r.table==='orden_detalles'&&r.body.orden_id===paid.id).length,4);
});
test('SYNC-02 el pago conserva Tarjeta',()=>assert.equal(requests.find(r=>r.table==='pagos'&&r.body.orden_id===paid.id)?.body.metodo,'tarjeta'));
test('SYNC-03 una orden pendiente no genera cobro',()=>assert.equal(requests.filter(r=>r.table==='pagos'&&r.body.orden_id===unpaid.id).length,0));
test('SYNC-04 fallo de transporte conserva cola e identidad para reintento',()=>{assert.equal(first.ok,false);assert.ok(first.pending.includes(paid.id));assert.equal(retry.ok,true);assert.ok(!retry.pending.includes(paid.id));const posts=requests.filter(r=>r.table==='ordenes'&&r.body.id===paid.id);assert.equal(posts.length,2);assert.ok(posts.every(r=>r.conflict==='id'))});

test('un producto nuevo se envía antes de una venta bloqueada y se verifica por UUID', async () => {
 const result = await session.page.evaluate(async () => {
  const { dbAtomicPut } = await import('/js/core/db.js');
  const { createOrder } = await import('/js/core/repo.js');
  const product = { id: crypto.randomUUID(), name: 'Producto de prueba', price: 100, cost: 45 };
  const missing = { ...product, id: '1d232b34-c9fc-4f7b-b170-e0608ace2b80', name: 'Tenders x5' };
  const order = await createOrder({ items: [{ ...missing, qty: 1 }], paymentMethod: 'Pendiente', paid: false });
  const linkedOrder = await createOrder({ items: [{ ...product, qty: 1 }], paymentMethod: 'Pendiente', paid: false });
  const later = new Date(Date.now() + 1000).toISOString();
  await dbAtomicPut([
   { store: 'products', value: { ...product, updated_at: later } },
   { store: 'outbox', value: { id: crypto.randomUUID(), table: 'products', op: 'upsert', payload: product, created_at: later } },
  ]);
  return { product, missing, order, linkedOrder };
 });
 const blocked = await sync();
 assert.equal(blocked.ok, false);
 assert.equal(blocked.message, `Supabase no confirmó el producto «Tenders x5» (${result.missing.id}). La venta sigue pendiente.`);
 assert.ok(blocked.pending.includes(result.order.id));
 assert.ok(remote.has(`productos:${result.product.id}`));
 assert.ok(!remote.has(`ordenes:${result.order.id}`));
 assert.ok(!blocked.pending.includes(result.linkedOrder.id));
 assert.ok(remote.has(`ordenes:${result.linkedOrder.id}`));
 const productPost = requests.findIndex(entry => entry.body.id === result.product.id);
 assert.ok(productPost >= 0);
 remote.set(`productos:${result.missing.id}`, { id: result.missing.id });
 const recovered = await sync();
 assert.equal(recovered.ok, true, recovered.message);
 assert.ok(!recovered.pending.includes(result.order.id));
 assert.ok(!recovered.pending.includes(result.linkedOrder.id));
 assert.ok(requests.findIndex(entry => entry.body.id === result.linkedOrder.id) > productPost);
});

test('si se pierde la sesión después del pago, la venta conserva el pendiente hasta confirmar con sesión', async () => {
 const order = await session.page.evaluate(async () => {
  const { state } = await import('/js/core/state.js');
  const { createOrder } = await import('/js/core/repo.js');
  return createOrder({ items: [{ ...state.products[0], qty: 1 }], paymentMethod: 'Tarjeta' });
 });
 remote.set(`productos:${order.items[0].product_id}`, { id: order.items[0].product_id });
 clearSessionAfterPayment = order.id;
 const unconfirmed = await sync();
 assert.equal(unconfirmed.ok, false);
 assert.match(unconfirmed.message, /sesión vigente/);
 assert.ok(unconfirmed.pending.includes(order.id));
 const paymentsForOrder = () => [...remote.values()].filter(row => row.orden_id === order.id && row.metodo);
 assert.equal(paymentsForOrder().length, 1);
 const originalPayment = paymentsForOrder()[0];
 await session.page.evaluate(() => localStorage.setItem('pollito-supabase-session', JSON.stringify({
  access_token: 'fixture', expires_at: Date.now() + 3600000,
 })));
 const recovered = await sync();
 assert.equal(recovered.ok, true, recovered.message);
 assert.ok(!recovered.pending.includes(order.id));
 assert.deepEqual(paymentsForOrder(), [originalPayment]);
});

test('una lectura rechazada conserva el cursor y el reintento descarga todas las páginas', async () => {
 const cursor = () => session.page.evaluate(async () =>
  (await (await import('/js/core/db.js')).dbGet('meta', 'last_sync_products')).value);
 const previous = await cursor();
 const fixtures = ['00000000-0000-4000-8000-000000000011', '00000000-0000-4000-8000-000000000012'];
 for (const id of fixtures) {
  remote.set(`productos:${id}`, { id, nombre: 'Producto remoto', precio: 125, updated_at: new Date(Date.parse(previous) + 1).toISOString() });
 }
 failCatalog = true;
 const rejected = await sync();
 failCatalog = false;
 assert.equal(rejected.ok, false);
 assert.equal(await cursor(), previous);
 const recovered = await sync();
 assert.equal(recovered.ok, true, recovered.message);
 const downloaded = await session.page.evaluate(async ids => {
  const { dbGet } = await import('/js/core/db.js');
  return Promise.all(ids.map(id => dbGet('products', id)));
 }, fixtures);
 assert.deepEqual(downloaded.map(product => [product.id, product.price]), fixtures.map(id => [id, 125]));
});
