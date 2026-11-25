# Auditoría Pollito Pleibi — 2026-11-02

1. [Informe final y Go/No-Go](INFORME_FINAL.md).
2. [Backlog por módulos y plan de presentación en 4 horas](PLAN_INTEGRACION_4_HORAS.md).
3. [Supabase y operación local/online](SUPABASE_LOCAL_ONLINE.md).
4. [Workflow y diagramas Mermaid](WORKFLOW_Y_DIAGRAMAS.md).
5. [Resultados de Fase 7](FASE_7_RESULTADOS.md).
6. [Inventario SQL generado en base aislada](INVENTARIO_SQL.md).
7. [Pruebas reproducibles](../../tests/audit/README.md).
8. [Siete diagramas SVG para revisión/presentación](diagramas/README.md).

El objetivo de estas entregas es documentar lo comprobado y priorizar trabajo.
**No acreditan que las correcciones estén implementadas ni autorizan producción.**
Se añadieron pruebas y documentación; no se cambió la lógica de la aplicación.


## Pendiente para el servidor · sincronización de productos y ventas

**Estado: corrección implementada en la conexión directa y validada con Supabase simulado. Queda pendiente la validación en un proyecto de pruebas y la conciliación de ventas anteriores.**

`orden_detalles_producto_id_fkey` rechaza el detalle si el UUID enviado por el POS no existe en `public.productos.id`. Los productos demo tienen UUID locales. El [flujo directo](../../js/core/sync.js) envía primero los cambios pendientes del catálogo y verifica los UUID de producto antes de escribir la cabecera. Si falla un detalle o pago después de esa comprobación, la venta puede quedar parcial y seguirá pendiente hasta que Supabase confirme todas sus filas.

### Conciliación y reintentos

1. Reproducir con un producto que exista solo en IndexedDB. Comparar los UUID de la venta afectada con el catálogo del proyecto de destino y comprobar si ya existen cabecera, detalles o pago remotos.
2. Para un alta legítima que esté en cola, comprobar que el siguiente ciclo envía el mismo UUID antes de volver a enviar la venta.
3. Si falta un producto sin alta válida, la venta queda en cola con el producto indicado en el error. El ciclo sigue enviando las demás ventas. Para ventas anteriores, corregir la referencia solo después de verificar su correspondencia con el catálogo. Evitar vincular por nombre o publicar productos demo. Preservar precios, costos y cantidades históricos.
4. Reintentar con los UUID originales de la venta, los detalles y el pago. Confirmar las filas completas antes de retirar el pendiente. Si se requiere que cualquier error revierta toda la venta, implementar una RPC transaccional mediante una migración revisada.

### Pruebas y publicación

- Con fixtures, cubrir un producto remoto, un alta pendiente, un producto local sin vínculo y una orden parcial previa. Comprobar que un producto sin vínculo conserva el pendiente sin crear una cabecera nueva y que un reintento no duplica detalles ni pagos.
- Desde `tests/`, ejecutar `npm run audit:sync`. Si se añade la RPC, ejecutar también `npm run audit:db` y validar autorización y reintentos en un proyecto Supabase de pruebas.
- Antes de publicar, respaldar la versión desplegada y conservar la cola local y la clave foránea. Si se añade una migración, revisar precondiciones y recuperación. Verificar el proyecto de destino y la versión servida. Si se actualiza la caché de la PWA, comprobar la primera recarga offline.
- Para cerrar el incidente, cotejar en Supabase la cabecera, los detalles y el pago esperado de cada venta recuperada, junto con el estado de su pendiente local.
