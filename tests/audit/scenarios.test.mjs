import {before,after,test} from 'node:test';import assert from 'node:assert/strict';
import {browserHarness,nav,product,sale} from './browser-harness.mjs';let harness;
before(async()=>{harness=await browserHarness()});after(async()=>harness?.close());
test('E1 día completo exige receta y caja antes de aprobar ventas/cierre',async()=>{const{page:p,close}=await harness.page();try{await product(p,'QA E1');assert.ok(await p.locator('[data-nav*="receta"]').count(),'Bloqueo E1: no existe entrada a gestión de recetas. No se aprueba el día completo.')}finally{await close()}});
test('E2 entrada incrementa stock y requiere receta para comprobar margen',async()=>{const{page:p,close}=await harness.page();try{const before=await p.evaluate(async()=>(await(await import('/js/core/db.js')).dbGetAll('inventory'))[0]);await nav(p,'inventario/entrada');await p.locator('select[name=itemId]').selectOption(before.id);await p.locator('input[name=quantity]').fill('2');await p.locator('input[name=unitCost]').fill(String(Math.round((before.unit_cost+10)*100)/100));await p.locator('#inventory-entry-form button[type=submit]').click();await p.waitForURL('**/#/inventario');const after=await p.evaluate(async id=>(await(await import('/js/core/db.js')).dbGet('inventory',id)),before.id);assert.equal(after.stock,before.stock+2);assert.ok(await p.locator('[data-nav*="receta"]').count(),'Bloqueo E2: falta receta vinculada para validar el margen; entrada sola no completa la compra.')}finally{await close()}});
test('E3 anulación debe existir como acción operativa con motivo',async()=>{const{page:p,close}=await harness.page();try{const pr=await product(p,'QA E3');await sale(p,pr.id,'QA E3 cancel');assert.ok(await p.getByRole('button',{name:/anular/i}).count(),'Bloqueo E3: no hay acción soportada para iniciar anulación.')}finally{await close()}});
test('E4 stock igual al mínimo debe activar alerta',async()=>{const{page:p,close}=await harness.page();try{await p.evaluate(async()=>(await import('/js/core/repo.js')).saveInventory({name:'QA E4 mínimo',stock:5,min:5,unit:'und',unit_cost:1}));await nav(p,'inventario');const row=await p.locator('tbody tr').filter({hasText:'QA E4 mínimo'}).innerText();assert.match(row,/Stock bajo/,'Stock mínimo se muestra en buen nivel')}finally{await close()}});
test('E5 precio nuevo no modifica venta anterior',async()=>{const{page:p,close}=await harness.page();try{const pr=await product(p,'QA E5');const first=await sale(p,pr.id,'QA E5 antes');await nav(p,`productos/editar/${pr.id}`);await p.locator('input[name=price]').fill('150');await p.locator('#product-form button[type=submit]').click();await p.waitForURL('**/#/productos');const second=await sale(p,pr.id,'QA E5 después');const history=await p.evaluate(async id=>(await(await import('/js/core/db.js')).dbGet('orders',id)),first.id);assert.equal(history.items[0].price,100);assert.equal(history.total,118);assert.equal(second.items[0].price,150);assert.equal(second.total,177)}finally{await close()}});
test('E6 cajero bloqueado tanto por ruta como por repositorio local',async()=>{const{page:p,close}=await harness.page('cajero');try{for(const route of ['dashboard','usuarios','reportes']){await nav(p,route);assert.equal(await p.evaluate(()=>location.hash),'#/pos')}const denied=await p.evaluate(async()=>{const r=await import('/js/core/repo.js');const{state}=await import('/js/core/state.js');try{await r.saveProduct({...state.products[0],price:496});return false}catch{return true}});assert.ok(denied,'La ruta bloquea, pero saveProduct acepta la llamada del cajero. No es una prueba de RLS remoto.')}finally{await close()}});
test('E7 enlaces URL respetan la matriz de roles y subrutas',async()=>{
 const cases=[
  ['cajero','#/pos',['dashboard','usuarios','reportes','productos','proveedores','config','config/connection'],['pos','ordenes','cocina','inventario']],
  ['cocina','#/cocina',['dashboard','pos','ordenes','usuarios','reportes','productos','proveedores','config'],['cocina','inventario']],
 ];
 for(const [role,fallback,blocked,allowed] of cases){
  const{page:p,close}=await harness.page(role);
  try{
   for(const route of blocked){await nav(p,route);assert.equal(await p.evaluate(()=>location.hash),fallback,`${role} accedió a ${route}`)}
   await nav(p,'inventario/entrada');
   assert.equal(await p.evaluate(()=>location.hash),'#/inventario',`${role} accedió a inventario/entrada`);
   for(const route of allowed){await nav(p,route);assert.equal(await p.evaluate(()=>location.hash),`#/${route}`,`${role} no pudo abrir ${route}`)}
  }finally{await close()}
 }
 const{page:p,close}=await harness.page('admin');
 try{for(const route of ['usuarios','config/roles','productos/nuevo','inventario/entrada']){await nav(p,route);assert.equal(await p.evaluate(()=>location.hash),`#/${route}`)}}finally{await close()}
});
test('POS compacto conserva catálogo y cobro visibles a 1024x768 y 819x614',async()=>{
 const{page:p,close}=await harness.page('admin');
 try{
  await nav(p,'pos');
  for(const [width,height] of [[1024,768],[819,614]]){
   await p.setViewportSize({width,height});
   const catalog=await p.locator('.pos-products').boundingBox();
   const cart=await p.locator('.cart').boundingBox();
   const checkout=await p.locator('[data-action=checkout]').boundingBox();
   assert.ok(catalog&&cart&&cart.x>=catalog.x+catalog.width,`Carrito debajo del catálogo a ${width}x${height}`);
   assert.ok(checkout&&checkout.y>=0&&checkout.y+checkout.height<=height,`Cobro fuera de vista a ${width}x${height}`);
   assert.ok(await p.locator('.product-card').evaluateAll(cards=>cards.length>0&&cards.every(card=>card.getBoundingClientRect().width>=120)));
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth));
   const navButton=p.getByRole('button',{name:'Punto de venta',exact:true});
   assert.ok(await navButton.locator('.ico').isVisible());
   await navButton.focus();
   assert.ok(await navButton.evaluate(button=>button===document.activeElement));
  }
 }finally{await close()}
});
