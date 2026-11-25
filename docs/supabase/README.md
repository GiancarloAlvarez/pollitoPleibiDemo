# Supabase — Implementación y entorno de pruebas

> Versión del esquema: **2** (reemplaza los 4 archivos `gemini-code-*.sql`; consérvalos solo como historial).

## Contenido de esta carpeta
| Archivo | Propósito |
|---|---|
| `schema_completo.sql` | DDL completo e idempotente: tipos, 21 tablas, índices, triggers (`updated_at`, auditoría, cocina), funciones endurecidas, vistas `security_invoker`, RLS producción, grants y seed demo |
| `20261111_caja_comprobantes.sql` | Historial: apertura de caja, columnas de vendedor/comprobante y validación de ventas por caja. |
| `20261117_caja_apertura_cierre.sql` | **Migración requerida**: consolida apertura, arqueo, movimientos, gastos y cierre Z; reemplaza el `cerrar_caja` anterior que contaba dos veces el efectivo. |
| `20261119_auth_perfiles.sql` | **Migración requerida para Auth**: crea el perfil al registrar el usuario en `auth.users`; sin rol explícito el perfil queda inactivo. |
| `20261125_integridad_base.sql` | Migración para proyectos existentes. Impide precios negativos y exige un perfil activo y vigente en `es_admin()`. |
| `seed_admin.sql` | Plantilla para insertar o corregir el perfil admin tras crear el usuario en Auth |
| `verificar_esquema_sync.sql` | Verificación no destructiva del contrato de sync: tablas, columnas, enums, índices, FKs, RLS, RPC y smoke test con `ROLLBACK` |
| `README.md` | Este documento: pasos de implementación, verificación y pruebas |

## 1. Implementar en Supabase (1 proyecto nuevo por negocio — recomendado)

Para actualizar un proyecto existente, guarda la definición actual con `SELECT pg_get_functiondef('public.es_admin()'::regprocedure);` y verifica cuántas filas devuelve `SELECT count(*) FROM public.productos WHERE precio < 0;`. La migración se revierte íntegramente si encuentra precios negativos o falla al tomar un bloqueo. Concilia cualquier precio inválido antes de reintentar. Si se requiere revertir después de aplicar, restaura la definición guardada y elimina `productos_precio_no_negativo` en una transacción revisada, solo si la restricción fue introducida por esta migración.

1. Crea el proyecto en Supabase (región recomendada: `us-east-1` o `us-east-2` para latencia RD).
2. **SQL Editor → New query → pega TODO el contenido de `schema_completo.sql` → Run**.
3. Para un proyecto nuevo, aplica únicamente `schema_completo.sql` completo. La sección 23, después de los datos iniciales, contiene el cierre definitivo de caja. En proyectos existentes, revisa las migraciones individuales de caja y Auth.
4. Comprueba que no aparezcan errores y continúa con el alta de la cuenta administradora.
5. **Authentication → Users → Add user**: ingresa el email y contraseña del admin (ej. `admin@pollitopleibi.do`).
6. Copia el *UUID* del usuario creado y ejecuta en SQL Editor el bloque de `seed_admin.sql`
   (o inserta manualmente en `perfiles`).
7. Copia la **Project URL** y la **anon key** en la vista *Configuración → Conexión* de la app
   (se guarda en localStorage del negocio; nunca la service_role).
   Si el navegador ya tiene datos o pendientes de otro proyecto, usa un perfil de navegador separado para las pruebas con el proyecto nuevo.
8. Entra con la cuenta remota y pulsa *Configuración → Conexión → Probar conexión*.
   Debe confirmar sesión, perfil y esquema de caja; si falta la migración, la app lo indica.
9. Activa el sync (badge en la app) y realiza una acción (crear/editar producto) para validar el round-trip.

## 1.1 Auth de usuarios (obligatorio para sincronizar)

La app inicia sesión contra Supabase Auth y luego lee el rol, nombre y estado desde `public.perfiles`. Una cuenta local/demo no crea una sesión Supabase y, por diseño, no puede escribir en el proyecto remoto.

**«Nuevo usuario» en la app crea un usuario local, no una cuenta en Supabase Auth.** Crea primero la identidad en el panel **Authentication → Users**. El alta en Auth dispara la creación de `public.perfiles`; el perfil se activa y recibe permisos según los pasos siguientes. Instalar la CLI no cambia el comportamiento de «Nuevo usuario».

1. **Proyecto nuevo:** `schema_completo.sql` ya incluye el trigger. **Proyecto existente:** ejecuta `20261119_auth_perfiles.sql`.
2. Para un proyecto de uso interno, deshabilita el registro público y crea las cuentas en **Authentication → Users → Add user**. Confirma el correo si el proyecto lo requiere.
3. Copia el UUID de la cuenta y crea o activa su perfil en `public.perfiles`, con el rol correspondiente (`admin`, `cajero` o `cocinero`). Para la cuenta administradora, sustituye `<uuid-del-usuario>` en [`seed_admin.sql`](seed_admin.sql) y ejecútalo en SQL Editor. El script actualiza el perfil si ya existe; no lo uses para cuentas que no deban ser administradoras.
4. El trigger solo activa automáticamente un perfil si el alta trae un rol válido en `app_metadata` asignado por una herramienta administrativa. Un alta normal desde el panel puede quedar inactiva hasta completar el paso anterior. Cambiar los metadatos después del alta no actualiza el perfil. Los usuarios ya existentes se configuran individualmente.
5. Verifica la relación Auth → perfil:
   ```sql
   SELECT u.email, p.nombre, p.rol, p.activo
   FROM auth.users u
   LEFT JOIN public.perfiles p ON p.id = u.id
   ORDER BY u.created_at DESC;
   ```
6. En la app, configura URL + anon key, cierra sesión e inicia con el correo/contraseña de Supabase. Con Supabase conectado, la app no usa el fallback local silencioso: si el perfil falta o está inactivo, muestra el motivo.

Prueba la migración primero en un proyecto de pruebas con `public.perfiles` ya instalado. Si el trigger interfiere con el alta de cuentas, puedes retirarlo con `DROP TRIGGER IF EXISTS pollito_perfil_auth_alta ON auth.users;` y continuar asignando perfiles manualmente. Esto conserva los perfiles existentes. El control de perfil al iniciar sesión en la app no sustituye la revisión de políticas RLS.

## 2. Conexión rápido (URL + token)
- URL: `https://<ref>.supabase.co`
- REST: `/rest/v1/…` con cabeceras `apikey` y `Authorization: Bearer <anon|jwt>`.
- Autentica: `POST /auth/v1/token?grant_type=password` (la app ya lo hace en `supabase.js`).

### CLI en Windows

Desde PowerShell, con Node.js 20 o posterior:

```powershell
npx supabase@3.2.0 --version
npx supabase@3.2.0 login
npx supabase@3.2.0 db query --remote='<ref-del-proyecto>' --read-only 'SELECT current_database();'
```

El login de la CLI autoriza la administración del proyecto; las cuentas del POS se crean por separado en Authentication. No pegues tokens en el chat ni en el repositorio. Para la primera instalación, ejecuta el SQL completo en el SQL Editor del proyecto nuevo y corre el verificador de la sección 5.6 después de crear un perfil de prueba. El verificador usa una prueba de inserción revertida, por lo que no se ejecuta con `--read-only`.

## 3. Tablas (comunes a la app y al talonario)
| Dominio | Tablas |
|---|---|
| Seguridad | `perfiles` (↓ `auth.users`), `registro_auditoria` |
| Catálogo | `categorias`, `productos`, `recetas`, `price_lists`, `price_list_items`, `price_history` |
| Compras | `proveedores`, `inventario`, `compras`, `compra_detalles`, `inventario_movimientos` |
| Ventas | `ordenes`, `orden_detalles`, `pagos`, `cocina_tickets` |
| Caja/Gastos | `caja_sesiones`, `movimientos_caja`, `gastos` |
| Sistema | `configuracion` |

## 4. Comportamiento de seguridad (RLS por defecto)
- `SELECT` para todos los usuarios `authenticated`.
- Escritura admin-only en: catálogo, precios, compras, configuración, perfiles.
- Escritura autenticada en: órdenes/detalles/pagos/tickets y movimientos de inventario.
- Caja (`caja_sesiones`, `movimientos_caja`, `gastos`): lectura propia (admin puede leer todas);
  las escrituras se hacen **solo por RPC** (`abrir_caja`, `registrar_movimiento_caja`,
  `registrar_gasto_caja`, `cerrar_caja`). Las tablas tienen INSERT/UPDATE/DELETE revocados.
- El cierre es inmutable: reintentar el mismo arqueo devuelve el resumen; otro monto falla.
  El efectivo esperado usa pagos en efectivo (no vuelve a sumar `ordenes.total`).
- `registro_auditoria`: escritura via trigger `SECURITY DEFINER` (bypass); lectura admin-only.
- Si necesitas pruebas con la **anon key sin JWT**, descomenta el bloque
  *"MODO PRUEBAS con anon key"* en la sección 19.5 del `schema_completo.sql`.
  Nunca dejes esta política en producción.

## 5. Verificación posterior a la implementación
```sql
-- 5.1 Perfil admin creado
SELECT id, nombre, rol FROM perfiles;

-- 5.2 updated_at funciona (debe regresar ~NOW() tras el UPDATE)
UPDATE configuracion SET valor = '{"jy":"b"}'::jsonb WHERE key = 'jyb-test' RETURNING updated_at;

-- 5.3 Auditoría automática (debe crecer tras editar productos)
SELECT count(*) FROM registro_auditoria;

-- 5.4 Ticket de cocina se sincroniza al cambiar estado
SELECT o.numero_orden, o.estado, t.estado
FROM ordenes o JOIN cocina_tickets t ON t.orden_id = o.id
ORDER BY o.numero_orden DESC LIMIT 5;

-- 5.5 Migración de caja aplicada (todas las claves deben ser true)
SELECT caja_estado_esquema();
```

### 5.6 Verificar el contrato de sync con la app
Ejecuta `verificar_esquema_sync.sql` en el SQL Editor de un proyecto de **pruebas**, después de aplicar el esquema base (proyecto nuevo) o la migración de caja (proyecto existente).

- Es no destructivo: lee catálogos `pg_*`; el smoke test inserta dentro de una transacción y hace `ROLLBACK`.
- Verifica 21 tablas, 141 columnas usadas por `schema-map.js`, enums, NOT NULL, claves únicas, índices de sync (`uq_ordenes_numero`, `uq_caja_abierta_usuario`), triggers `updated_at`, FKs y huérfanos, RLS/permisos/políticas, RPC de caja y un round-trip mínimo.
- Cada bloque devuelve una fila `PASS`/`FAIL`/`WARN`; la última fila resume `pass/fail/warn`.
- Referencia en PGlite con las migraciones de caja y Auth: `319 pass, 0 fail, 1 warn`. El bloque `AUTH` comprueba que el trigger de provisión esté habilitado. El `WARN` es `reporte_resumen(date,date)` ejecutable por `anon`; endurecer privilegios antes de producción.
- Si aparecen `FAIL` en columnas, índice o RPC de caja, falta la sección 23 de `schema_completo.sql` o la migración `20261117_caja_apertura_cierre.sql`.
- No prueba JWT, PostgREST, despliegue ni concurrencia multiconexión; para el round-trip real usa la app con una cuenta de Supabase.

## 6. Cómo probar en la app (offline + sync)
1. Login en la app con el usuario de `config.demo` (sigue funcionando local).
2. Config tabs → *Conexión*: pega URL + anon key del proyecto recién implementado; guarda.
3. Cualquier cambio local se pondrá en outbox; al recuperar conexión, el sync lo envía con JWT
   del login de Supabase solo si hiciste `signIn`; usa el botón "Sync" para forzar push/pull.
4. En la vista *Inventario* agrega una entrada y verifica que al recargarla persiste desde el respaldo local
   (IndexedDB → `vanilla/local`) después de reactivar el modo offline con el DevTools.

### Cerrar caja en Punto de venta

En el POS, abre caja como administrador o cajero. Con la sesión abierta aparece **Cerrar caja**. Revisa el arqueo, introduce el efectivo contado, confirma e imprime el comprobante Z si lo necesitas. El monto contado se deja en blanco para que lo introduzcas manualmente. En Supabase, el cierre requiere conexión y se bloquea si quedan órdenes de esa caja por sincronizar en este navegador. Si usas otros dispositivos, sincronízalos antes de cerrar: el POS no puede revisar sus colas locales. La demostración independiente cierra en el navegador; el servicio LAN no incluye este cierre.

## 7. Tabs de pruebas en `vanilla/tests/`
Ver `../tests/README.md` para las instrucciones completas de las siguientes verificaciones
(Playwright + Chrome del sistema + servidor estático local):
- `e2e-smoke.js` — sin Supabase (login, dashboard, POS, cocina, inventario, reportes, dark mode, roles).
- `supabase-integration.js` — con variables `SUPABASE_*` (auth, perfiles, `price_lists`,
  auditoría con trigger, todo vía REST con anon key o según tu setup).

## 8. Nota sobre versiones previas (gemini-code-*)
Los 4 archivos anteriores en `vanilla/docs/` son Canvas, ya no se ejecutan individualmente.
El esquema de `schema_completo.sql` es un **superset** y además incluye:
- `updated_at`/`deleted_at` en todas las tablas de sync (crítico para `sync.js`).
- `caja_sesion_id` nullable (para que POS funcione antes de implementar Caja en la app).
- `pagos` (permite pago mixto), `compras`/`compra_detalles` (compra multi-línea con ITBIS),
  `price_lists`/`price_list_items`/`price_history` (talonario).
- Triggers de auditoría sobre tablas sensibles.
- Funciones endurecidas (`SECURITY DEFINER` con `search_path` fijo + `auth.uid()` requerido).
- `cerrar_caja` corregido por `20261117_caja_apertura_cierre.sql`: pagos en efectivo,
  entradas/retiros, gastos de caja y cierre inmutable, sin doble conteo.
- Vista/trigger de cocina como proyección de `ordenes.estado` (fuente de verdad única).


## 9. Actualización 2026-11-18: caja incluida en el esquema base
- `schema_completo.sql` ya incorpora la sección 23 de caja. En un proyecto NUEVO basta con ejecutar ese archivo.
- En un proyecto EXISTENTE aplica `20261117_caja_apertura_cierre.sql`; sigue siendo idempotente.
- Se retiró el bloque final no SQL que contenía URL y token anon en texto plano.
- Verifica después con `SELECT public.caja_estado_esquema();`; todas las RPC deben devolver true.
# Avisos RLS y perfiles pendientes

La [migración de rendimiento del 25 de noviembre](20261125_rls_rendimiento.sql)
separa las políticas de escritura de las lecturas ya concedidas y optimiza las
llamadas a `auth.uid()` reportadas. Conserva el acceso existente. Antes de
aplicarla, exportar las definiciones de `pg_policies` de las tablas afectadas
y probarla en una copia del destino. Si una precondición falla, la transacción
se revierte. Para revertir una aplicación confirmada, restaurar las políticas
originales y retirar las políticas terminadas en `_insert`, `_update` y
`_delete` que crea la migración, dentro de una transacción. Volver a ejecutar
el asesor de Supabase y verificar lectura y escritura con los roles de la app.

Si un perfil pendiente falla por `perfiles_id_fkey`, cotejar su `remote_id`
con el UUID de la cuenta en Authentication del proyecto al que apunta la app.
Si falta la cuenta, darla de alta por el flujo Auth autorizado. Si ya existe
con otro UUID, verificar la identidad y el rol antes de reconciliar el vínculo
local y su operación pendiente. La app conserva ese cambio en cola y sigue
procesando otras operaciones. No retirar la clave foránea.

