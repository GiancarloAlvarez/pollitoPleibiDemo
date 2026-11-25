-- ============================================================================
-- Pollito Pleibi — Verificación del esquema para el sync (NO DESTRUCTIVO)
-- ----------------------------------------------------------------------------
-- Objetivo:
--   Comprobar que el proyecto Supabase puede almacenar las filas que envía
--   vanilla/js/core/schema-map.js y que las lecturas de sync.js no fallan.
--
-- Qué hace:
--   1) Verifica que existan las 21 tablas y las columnas que usa la app.
--   2) Verifica tipos, enums, NOT NULL y claves únicas usadas por los upserts.
--   3) Verifica la cadena de FKs (sin huérfanos) y los triggers de updated_at.
--   4) Verifica RLS, permisos de authenticated y RPC de caja.
--   5) Ejecuta un flujo de sync real dentro de una subtransacción y lo REVIERTE.
--
-- Qué NO hace:
--   - No crea, altera ni borra objetos del esquema.
--   - No prueba JWT, GoTrue, PostgREST, concurrencia multiconexión ni RLS remota.
--   - No sustituye pruebas contra un proyecto de PRUEBAS con usuarios Auth reales.
--
-- Uso:
--   SQL Editor de un proyecto de PRUEBAS (o psql) después de ejecutar
--   docs/supabase/schema_completo.sql y, si aplica,
--   docs/supabase/20261117_caja_apertura_cierre.sql.
--   Revisa los SELECT finales: cualquier fila con estado FAIL debe corregirse
--   antes de sincronizar. WARN es una advertencia que no impide almacenar.
-- ============================================================================

DROP TABLE IF EXISTS pg_temp._sync_verif;
DROP TABLE IF EXISTS pg_temp._sync_contract;
DROP TABLE IF EXISTS pg_temp._sync_cols;

CREATE TEMP TABLE _sync_verif (
  bloque  text NOT NULL,
  item    text NOT NULL,
  estado  text NOT NULL CHECK (estado IN ('PASS', 'FAIL', 'WARN', 'SKIP')),
  detalle text
);

-- Columnas que la app escribe/lee por tabla lógica de REMOTE_TABLES.
-- familia: uuid | text | numeric | boolean | timestamptz | int | jsonb | <enum>
CREATE TEMP TABLE _sync_contract (tabla text, columna text, familia text);

INSERT INTO _sync_contract (tabla, columna, familia) VALUES
  ('productos', 'id', 'uuid'),
  ('productos', 'codigo', 'text'),
  ('productos', 'nombre', 'text'),
  ('productos', 'descripcion', 'text'),
  ('productos', 'precio', 'numeric'),
  ('productos', 'costo_estimado', 'numeric'),
  ('productos', 'emoji', 'text'),
  ('productos', 'color', 'text'),
  ('productos', 'activo', 'boolean'),
  ('productos', 'disponible', 'boolean'),
  ('productos', 'creado_en', 'timestamptz'),
  ('productos', 'updated_at', 'timestamptz'),
  ('productos', 'deleted_at', 'timestamptz'),

  ('inventario', 'id', 'uuid'),
  ('inventario', 'nombre', 'text'),
  ('inventario', 'categoria', 'text'),
  ('inventario', 'unidad_medida', 'text'),
  ('inventario', 'costo_unitario', 'numeric'),
  ('inventario', 'existencia', 'numeric'),
  ('inventario', 'stock_minimo', 'numeric'),
  ('inventario', 'activo', 'boolean'),
  ('inventario', 'creado_en', 'timestamptz'),
  ('inventario', 'updated_at', 'timestamptz'),
  ('inventario', 'deleted_at', 'timestamptz'),

  ('proveedores', 'id', 'uuid'),
  ('proveedores', 'nombre_empresa', 'text'),
  ('proveedores', 'contacto_nombre', 'text'),
  ('proveedores', 'telefono', 'text'),
  ('proveedores', 'email', 'text'),
  ('proveedores', 'productos_suministrados', 'text'),
  ('proveedores', 'notas', 'text'),
  ('proveedores', 'activo', 'boolean'),
  ('proveedores', 'creado_en', 'timestamptz'),
  ('proveedores', 'updated_at', 'timestamptz'),
  ('proveedores', 'deleted_at', 'timestamptz'),

  ('perfiles', 'id', 'uuid'),
  ('perfiles', 'nombre', 'text'),
  ('perfiles', 'rol', 'rol_usuario'),
  ('perfiles', 'activo', 'boolean'),
  ('perfiles', 'creado_en', 'timestamptz'),
  ('perfiles', 'updated_at', 'timestamptz'),
  ('perfiles', 'deleted_at', 'timestamptz'),

  ('ordenes', 'id', 'uuid'),
  ('ordenes', 'numero_orden', 'int'),
  ('ordenes', 'cliente', 'text'),
  ('ordenes', 'usuario_id', 'uuid'),
  ('ordenes', 'caja_sesion_id', 'uuid'),
  ('ordenes', 'comprobante_negocio', 'jsonb'),
  ('ordenes', 'efectivo_recibido', 'numeric'),
  ('ordenes', 'cambio', 'numeric'),
  ('ordenes', 'canal', 'canal_venta'),
  ('ordenes', 'notas', 'text'),
  ('ordenes', 'subtotal', 'numeric'),
  ('ordenes', 'descuento', 'numeric'),
  ('ordenes', 'propina', 'numeric'),
  ('ordenes', 'itbis', 'numeric'),
  ('ordenes', 'total', 'numeric'),
  ('ordenes', 'pagado', 'boolean'),
  ('ordenes', 'metodo_pago', 'metodo_pago'),
  ('ordenes', 'estado', 'estado_orden'),
  ('ordenes', 'vendedor_nombre', 'text'),
  ('ordenes', 'creado_en', 'timestamptz'),
  ('ordenes', 'updated_at', 'timestamptz'),
  ('ordenes', 'deleted_at', 'timestamptz'),

  ('orden_detalles', 'id', 'uuid'),
  ('orden_detalles', 'orden_id', 'uuid'),
  ('orden_detalles', 'producto_id', 'uuid'),
  ('orden_detalles', 'nombre_snapshot', 'text'),
  ('orden_detalles', 'cantidad', 'int'),
  ('orden_detalles', 'precio_unitario', 'numeric'),
  ('orden_detalles', 'costo_unitario', 'numeric'),
  ('orden_detalles', 'itbis_aplicado', 'numeric'),
  ('orden_detalles', 'creado_en', 'timestamptz'),
  ('orden_detalles', 'updated_at', 'timestamptz'),

  ('pagos', 'id', 'uuid'),
  ('pagos', 'orden_id', 'uuid'),
  ('pagos', 'metodo', 'metodo_pago'),
  ('pagos', 'monto', 'numeric'),
  ('pagos', 'creado_en', 'timestamptz'),
  ('pagos', 'updated_at', 'timestamptz'),

  ('inventario_movimientos', 'id', 'uuid'),
  ('inventario_movimientos', 'inventario_id', 'uuid'),
  ('inventario_movimientos', 'tipo', 'tipo_movimiento_inv'),
  ('inventario_movimientos', 'cantidad', 'numeric'),
  ('inventario_movimientos', 'unidad', 'text'),
  ('inventario_movimientos', 'costo_unitario', 'numeric'),
  ('inventario_movimientos', 'total', 'numeric'),
  ('inventario_movimientos', 'existencia_anterior', 'numeric'),
  ('inventario_movimientos', 'existencia_resultante', 'numeric'),
  ('inventario_movimientos', 'proveedor_id', 'uuid'),
  ('inventario_movimientos', 'usuario_id', 'uuid'),
  ('inventario_movimientos', 'motivo', 'text'),
  ('inventario_movimientos', 'orden_id', 'uuid'),
  ('inventario_movimientos', 'creado_en', 'timestamptz'),
  ('inventario_movimientos', 'updated_at', 'timestamptz'),
  ('inventario_movimientos', 'deleted_at', 'timestamptz'),

  ('configuracion', 'key', 'text'),
  ('configuracion', 'valor', 'jsonb'),
  ('configuracion', 'updated_at', 'timestamptz'),

  -- Módulo de caja usado por cash.js / cash-session.js.
  ('caja_sesiones', 'id', 'uuid'),
  ('caja_sesiones', 'usuario_id', 'uuid'),
  ('caja_sesiones', 'monto_inicial', 'numeric'),
  ('caja_sesiones', 'monto_esperado', 'numeric'),
  ('caja_sesiones', 'monto_declarado', 'numeric'),
  ('caja_sesiones', 'diferencia', 'numeric'),
  ('caja_sesiones', 'fecha_apertura', 'timestamptz'),
  ('caja_sesiones', 'fecha_cierre', 'timestamptz'),
  ('caja_sesiones', 'notas', 'text'),
  ('caja_sesiones', 'estado', 'text'),
  ('caja_sesiones', 'creado_en', 'timestamptz'),
  ('caja_sesiones', 'updated_at', 'timestamptz'),
  ('caja_sesiones', 'deleted_at', 'timestamptz'),

  ('movimientos_caja', 'id', 'uuid'),
  ('movimientos_caja', 'caja_sesion_id', 'uuid'),
  ('movimientos_caja', 'tipo', 'tipo_movimiento_caja'),
  ('movimientos_caja', 'monto', 'numeric'),
  ('movimientos_caja', 'concepto', 'text'),
  ('movimientos_caja', 'fecha', 'timestamptz'),
  ('movimientos_caja', 'usuario_id', 'uuid'),
  ('movimientos_caja', 'creado_en', 'timestamptz'),
  ('movimientos_caja', 'updated_at', 'timestamptz'),
  ('movimientos_caja', 'deleted_at', 'timestamptz'),

  ('gastos', 'id', 'uuid'),
  ('gastos', 'categoria', 'text'),
  ('gastos', 'descripcion', 'text'),
  ('gastos', 'monto', 'numeric'),
  ('gastos', 'fecha', 'timestamptz'),
  ('gastos', 'usuario_id', 'uuid'),
  ('gastos', 'salio_de_caja', 'boolean'),
  ('gastos', 'caja_sesion_id', 'uuid'),
  ('gastos', 'creado_en', 'timestamptz'),
  ('gastos', 'updated_at', 'timestamptz'),
  ('gastos', 'deleted_at', 'timestamptz'),

  ('cocina_tickets', 'id', 'uuid'),
  ('cocina_tickets', 'orden_id', 'uuid'),
  ('cocina_tickets', 'numero_orden', 'int'),
  ('cocina_tickets', 'estado', 'estado_orden'),
  ('cocina_tickets', 'fecha_entrada', 'timestamptz'),
  ('cocina_tickets', 'fecha_entregada', 'timestamptz'),
  ('cocina_tickets', 'creado_en', 'timestamptz'),
  ('cocina_tickets', 'updated_at', 'timestamptz');

CREATE TEMP TABLE _sync_cols AS
SELECT
  c.table_name,
  c.column_name,
  CASE
    WHEN c.data_type = 'uuid' THEN 'uuid'
    WHEN c.data_type IN ('text', 'character varying', 'character') THEN 'text'
    WHEN c.data_type = 'numeric' THEN 'numeric'
    WHEN c.data_type = 'boolean' THEN 'boolean'
    WHEN c.data_type = 'timestamp with time zone' THEN 'timestamptz'
    WHEN c.data_type IN ('integer', 'bigint', 'smallint') THEN 'int'
    WHEN c.data_type = 'jsonb' THEN 'jsonb'
    WHEN c.data_type = 'USER-DEFINED' THEN c.udt_name
    ELSE c.data_type
  END AS familia,
  c.is_nullable
FROM information_schema.columns c
WHERE c.table_schema = 'public';

-- ============================================================================
-- 1. TABLAS ESPERADAS
-- ============================================================================
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT
  'TABLAS',
  t.nombre,
  CASE WHEN c.oid IS NULL THEN 'FAIL' ELSE 'PASS' END,
  CASE WHEN c.oid IS NULL THEN 'Falta la tabla public.' || t.nombre ELSE 'ok' END
FROM (VALUES
  ('perfiles'), ('categorias'), ('productos'), ('proveedores'), ('inventario'),
  ('recetas'), ('caja_sesiones'), ('movimientos_caja'), ('gastos'), ('compras'),
  ('compra_detalles'), ('ordenes'), ('orden_detalles'), ('pagos'), ('cocina_tickets'),
  ('inventario_movimientos'), ('registro_auditoria'), ('price_lists'),
  ('price_list_items'), ('price_history'), ('configuracion')
) AS t(nombre)
LEFT JOIN pg_class c
  ON c.relname = t.nombre
 AND c.relkind = 'r'
 AND c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public');

-- ============================================================================
-- 2. COLUMNAS DEL CONTRATO DE SYNC (presencia y tipo)
-- ============================================================================
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT
  'COLUMNAS',
  k.tabla || '.' || k.columna,
  CASE
    WHEN c.column_name IS NULL THEN 'FAIL'
    WHEN c.familia <> k.familia THEN 'FAIL'
    ELSE 'PASS'
  END,
  CASE
    WHEN c.column_name IS NULL THEN 'Falta la columna'
    WHEN c.familia <> k.familia THEN 'Tipo observado: ' || c.familia || '; esperado: ' || k.familia
    ELSE 'ok'
  END
FROM _sync_contract k
LEFT JOIN _sync_cols c
  ON c.table_name = k.tabla AND c.column_name = k.columna;

-- ============================================================================
-- 3. ENUMS: valores que envía la app
-- ============================================================================
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT
  'ENUMS',
  e.tipo || '=' || e.valor,
  CASE WHEN EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_enum en ON en.enumtypid = t.oid
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typname = e.tipo AND en.enumlabel = e.valor
  ) THEN 'PASS' ELSE 'FAIL' END,
  CASE WHEN EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_enum en ON en.enumtypid = t.oid
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typname = e.tipo AND en.enumlabel = e.valor
  ) THEN 'ok' ELSE 'Falta el valor en el enum' END
FROM (VALUES
  ('rol_usuario', 'admin'), ('rol_usuario', 'cajero'), ('rol_usuario', 'cocinero'),
  ('estado_orden', 'nueva'), ('estado_orden', 'preparando'), ('estado_orden', 'lista'),
  ('estado_orden', 'entregada'), ('estado_orden', 'anulada'),
  ('tipo_movimiento_inv', 'entrada'), ('tipo_movimiento_inv', 'consumo_venta'),
  ('tipo_movimiento_inv', 'merma'), ('tipo_movimiento_inv', 'desperdicio'),
  ('tipo_movimiento_inv', 'ajuste'), ('tipo_movimiento_inv', 'devolucion'),
  ('tipo_movimiento_inv', 'consumo_interno'),
  ('metodo_pago', 'efectivo'), ('metodo_pago', 'tarjeta'),
  ('metodo_pago', 'transferencia'), ('metodo_pago', 'mixto'),
  ('tipo_movimiento_caja', 'entrada'), ('tipo_movimiento_caja', 'retiro'),
  ('tipo_movimiento_caja', 'gasto'),
  ('canal_venta', 'Mostrador'), ('canal_venta', 'Para llevar'), ('canal_venta', 'Delivery')
) AS e(tipo, valor);

-- ============================================================================
-- 4. NOT NULL CRÍTICOS PARA NO PERDER FILAS DEL SYNC
-- ============================================================================
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT
  'NOT_NULL',
  n.tabla || '.' || n.columna,
  CASE WHEN c.column_name IS NULL THEN 'FAIL'
       WHEN c.is_nullable = 'NO' THEN 'PASS' ELSE 'FAIL' END,
  CASE WHEN c.column_name IS NULL THEN 'Falta la columna'
       WHEN c.is_nullable = 'NO' THEN 'ok' ELSE 'La columna admite NULL' END
FROM (VALUES
  ('productos', 'codigo'), ('productos', 'nombre'),
  ('inventario', 'nombre'), ('inventario', 'unidad_medida'),
  ('configuracion', 'valor'),
  ('ordenes', 'subtotal'), ('ordenes', 'itbis'), ('ordenes', 'total'),
  ('orden_detalles', 'orden_id'), ('orden_detalles', 'nombre_snapshot'),
  ('orden_detalles', 'cantidad'), ('orden_detalles', 'precio_unitario'),
  ('pagos', 'orden_id'), ('pagos', 'metodo'), ('pagos', 'monto'),
  ('inventario_movimientos', 'inventario_id'), ('inventario_movimientos', 'usuario_id'),
  ('inventario_movimientos', 'existencia_anterior'),
  ('inventario_movimientos', 'existencia_resultante')
) AS n(tabla, columna)
LEFT JOIN _sync_cols c
  ON c.table_name = n.tabla AND c.column_name = n.columna;

-- ============================================================================
-- 5. CLAVES ÚNICAS NECESARIAS PARA on_conflict / reintentos
-- ============================================================================
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT
  'UNIQUE',
  u.tabla || '.' || u.columna,
  CASE WHEN EXISTS (
    SELECT 1
    FROM pg_constraint co
    JOIN pg_class c ON c.oid = co.conrelid
    WHERE c.relname = u.tabla
      AND c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public')
      AND co.contype IN ('p', 'u')
      AND (
        SELECT array_agg(att.attname::text ORDER BY k.ord)
        FROM unnest(co.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute att ON att.attrelid = co.conrelid AND att.attnum = k.attnum
      ) = ARRAY[u.columna]
  ) OR EXISTS (
    SELECT 1
    FROM pg_index ix
    JOIN pg_class c ON c.oid = ix.indrelid
    WHERE c.relname = u.tabla
      AND c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public')
      AND ix.indisunique AND ix.indisvalid
      AND (
        SELECT array_agg(att.attname::text ORDER BY k.ord)
        FROM generate_series(0, ix.indnkeyatts - 1) AS k(ord)
        JOIN pg_attribute att ON att.attrelid = ix.indrelid AND att.attnum = ix.indkey[k.ord]
      ) = ARRAY[u.columna]
  ) THEN 'PASS' ELSE 'FAIL' END,
  CASE WHEN EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = u.tabla
      AND indexdef ILIKE '%UNIQUE%' AND indexdef ILIKE '%' || u.columna || '%'
  ) THEN 'ok' ELSE 'Falta PK/UNIQUE sobre la columna' END
FROM (VALUES
  ('productos', 'id'), ('productos', 'codigo'),
  ('inventario', 'id'), ('proveedores', 'id'), ('perfiles', 'id'),
  ('ordenes', 'id'), ('ordenes', 'numero_orden'),
  ('orden_detalles', 'id'), ('pagos', 'id'),
  ('inventario_movimientos', 'id'), ('configuracion', 'key')
) AS u(tabla, columna);

-- Índices con nombre que usa la lógica de reintento / caja.
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT
  'INDICES',
  i.nombre,
  CASE WHEN EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = i.nombre
  ) THEN 'PASS' ELSE 'FAIL' END,
  CASE WHEN EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = i.nombre
  ) THEN 'ok' ELSE 'Falta el índice; puede romper el reintento o la caja' END
FROM (VALUES ('uq_ordenes_numero'), ('uq_caja_abierta_usuario')) AS i(nombre);

-- ============================================================================
-- 6. updated_at: columna con DEFAULT NOW() + trigger BEFORE UPDATE
-- ============================================================================
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT
  'SYNC_UPDATED_AT',
  t.tabla,
  CASE
    WHEN c.oid IS NULL THEN 'FAIL'
    WHEN NOT EXISTS (
      SELECT 1 FROM pg_attribute a
      WHERE a.attrelid = c.oid AND a.attname = 'updated_at' AND NOT a.attisdropped
    ) THEN 'FAIL'
    WHEN NOT EXISTS (
      SELECT 1 FROM pg_attrdef d
      JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
      WHERE d.adrelid = c.oid AND a.attname = 'updated_at'
        AND pg_get_expr(d.adbin, d.adrelid) ILIKE '%now()%'
    ) THEN 'FAIL'
    WHEN NOT EXISTS (
      SELECT 1 FROM pg_trigger g
      WHERE g.tgrelid = c.oid AND NOT g.tgisinternal
        AND (g.tgtype & 2) = 2      -- BEFORE
        AND (g.tgtype & 16) = 16    -- UPDATE
    ) THEN 'FAIL'
    ELSE 'PASS'
  END,
  CASE
    WHEN c.oid IS NULL THEN 'Falta la tabla'
    WHEN NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'updated_at' AND NOT a.attisdropped)
      THEN 'Falta updated_at'
    WHEN NOT EXISTS (
      SELECT 1 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
      WHERE d.adrelid = c.oid AND a.attname = 'updated_at' AND pg_get_expr(d.adbin, d.adrelid) ILIKE '%now()%'
    ) THEN 'updated_at sin DEFAULT NOW()'
    WHEN NOT EXISTS (
      SELECT 1 FROM pg_trigger g WHERE g.tgrelid = c.oid AND NOT g.tgisinternal
        AND (g.tgtype & 2) = 2 AND (g.tgtype & 16) = 16
    ) THEN 'updated_at sin trigger BEFORE UPDATE (el pull puede perder cambios)'
    ELSE 'ok'
  END
FROM (VALUES
  ('productos'), ('inventario'), ('proveedores'), ('perfiles'), ('ordenes'),
  ('orden_detalles'), ('pagos'), ('inventario_movimientos'), ('configuracion')
) AS t(tabla)
LEFT JOIN pg_class c
  ON c.relname = t.tabla AND c.relkind = 'r'
 AND c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public');

-- ============================================================================
-- 7. FOREIGN KEYS: existen, están validadas y no tienen huérfanos
-- ============================================================================
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT
  'FK_DECLARADAS',
  count(*)::text || ' FK en public',
  CASE WHEN count(*) FILTER (WHERE NOT convalidated) = 0 THEN 'PASS' ELSE 'FAIL' END,
  count(*) FILTER (WHERE NOT convalidated)::text || ' FK sin validar (NOT VALID)'
FROM pg_constraint
WHERE contype = 'f'
  AND connamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public');

-- FKs esperadas de la cadena de venta/inventario/caja.
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT
  'FK_ESPERADAS',
  f.tabla || '.' || f.columna || ' -> ' || f.ref_tabla,
  CASE WHEN EXISTS (
    SELECT 1
    FROM pg_constraint co
    JOIN pg_class c ON c.oid = co.conrelid
    JOIN pg_class r ON r.oid = co.confrelid
    WHERE co.contype = 'f'
      AND c.relname = f.tabla
      AND r.relname = f.ref_tabla
      AND c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public')
      AND (
        SELECT array_agg(att.attname::text ORDER BY k.ord)
        FROM unnest(co.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute att ON att.attrelid = co.conrelid AND att.attnum = k.attnum
      ) = ARRAY[f.columna]
  ) THEN 'PASS' ELSE 'FAIL' END,
  CASE WHEN EXISTS (
    SELECT 1 FROM pg_constraint co
    JOIN pg_class c ON c.oid = co.conrelid
    JOIN pg_class r ON r.oid = co.confrelid
    WHERE co.contype = 'f' AND c.relname = f.tabla AND r.relname = f.ref_tabla
      AND c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public')
      AND (
        SELECT array_agg(att.attname::text ORDER BY k.ord)
        FROM unnest(co.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute att ON att.attrelid = co.conrelid AND att.attnum = k.attnum
      ) = ARRAY[f.columna]
  ) THEN 'ok' ELSE 'Falta FK o está en otra columna' END
FROM (VALUES
  ('productos', 'categoria_id', 'categorias'),
  ('inventario', 'proveedor_pref_id', 'proveedores'),
  ('recetas', 'producto_id', 'productos'),
  ('recetas', 'inventario_id', 'inventario'),
  ('caja_sesiones', 'usuario_id', 'perfiles'),
  ('movimientos_caja', 'caja_sesion_id', 'caja_sesiones'),
  ('movimientos_caja', 'usuario_id', 'perfiles'),
  ('gastos', 'usuario_id', 'perfiles'),
  ('gastos', 'caja_sesion_id', 'caja_sesiones'),
  ('ordenes', 'usuario_id', 'perfiles'),
  ('ordenes', 'caja_sesion_id', 'caja_sesiones'),
  ('orden_detalles', 'orden_id', 'ordenes'),
  ('orden_detalles', 'producto_id', 'productos'),
  ('pagos', 'orden_id', 'ordenes'),
  ('cocina_tickets', 'orden_id', 'ordenes'),
  ('inventario_movimientos', 'inventario_id', 'inventario'),
  ('inventario_movimientos', 'proveedor_id', 'proveedores'),
  ('inventario_movimientos', 'usuario_id', 'perfiles'),
  ('inventario_movimientos', 'orden_id', 'ordenes'),
  ('perfiles', 'id', 'users')
) AS f(tabla, columna, ref_tabla);

-- FK perfiles.id -> auth.users.id (el auth schema debe existir).
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT
  'FK_AUTH',
  'perfiles.id -> auth.users.id',
  CASE WHEN EXISTS (
    SELECT 1 FROM pg_constraint co
    JOIN pg_class c ON c.oid = co.conrelid
    JOIN pg_class r ON r.oid = co.confrelid
    JOIN pg_namespace rn ON rn.oid = r.relnamespace
    WHERE co.contype = 'f' AND c.relname = 'perfiles' AND rn.nspname = 'auth' AND r.relname = 'users'
      AND c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public')
  ) THEN 'PASS' ELSE 'FAIL' END,
  CASE WHEN to_regclass('auth.users') IS NULL THEN 'Falta auth.users (proyecto Supabase incompleto)'
       ELSE 'ok' END;

-- Huérfanos: recorre todas las FKs de public cuyo padre también está en public.
DO $$
DECLARE
  r record;
  n bigint;
  cond text;
  nonnull text;
BEGIN
  FOR r IN
    SELECT
      c.relname AS hijo,
      p.relname AS padre,
      co.conname,
      (SELECT array_agg(att.attname::text ORDER BY k.ord)
         FROM unnest(co.conkey) WITH ORDINALITY AS k(attnum, ord)
         JOIN pg_attribute att ON att.attrelid = co.conrelid AND att.attnum = k.attnum) AS hijo_cols,
      (SELECT array_agg(att.attname::text ORDER BY k.ord)
         FROM unnest(co.confkey) WITH ORDINALITY AS k(attnum, ord)
         JOIN pg_attribute att ON att.attrelid = co.confrelid AND att.attnum = k.attnum) AS padre_cols
    FROM pg_constraint co
    JOIN pg_class c ON c.oid = co.conrelid
    JOIN pg_class p ON p.oid = co.confrelid
    JOIN pg_namespace nc ON nc.oid = c.relnamespace
    JOIN pg_namespace np ON np.oid = p.relnamespace
    WHERE co.contype = 'f'
      AND nc.nspname = 'public' AND np.nspname = 'public'
      AND c.relkind = 'r' AND p.relkind = 'r'
  LOOP
    BEGIN
      SELECT string_agg(format('c.%I = p.%I', hc, pc), ' AND ' ORDER BY ord)
        INTO cond
      FROM unnest(r.hijo_cols, r.padre_cols) WITH ORDINALITY AS u(hc, pc, ord);

      SELECT string_agg(format('c.%I IS NOT NULL', hc), ' AND ')
        INTO nonnull
      FROM unnest(r.hijo_cols) AS hc;

      EXECUTE format(
        'SELECT count(*) FROM public.%I c LEFT JOIN public.%I p ON %s WHERE %s AND p.%I IS NULL',
        r.hijo, r.padre, cond, nonnull, r.padre_cols[1]
      ) INTO n;

      INSERT INTO _sync_verif (bloque, item, estado, detalle)
      VALUES ('FK_HUERFANOS', r.hijo || '.' || array_to_string(r.hijo_cols, ',') || ' -> ' || r.padre,
              CASE WHEN n = 0 THEN 'PASS' ELSE 'FAIL' END,
              CASE WHEN n = 0 THEN 'sin huérfanos' ELSE n::text || ' fila(s) huérfana(s)' END);
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO _sync_verif (bloque, item, estado, detalle)
      VALUES ('FK_HUERFANOS', r.hijo || ' -> ' || r.padre, 'FAIL', 'No se pudo comprobar: ' || SQLERRM);
    END;
  END LOOP;
END $$;

-- Duplicados que romperían claves únicas durante el sync.
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT 'DUPLICADOS', 'ordenes.numero_orden',
  CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
  count(*)::text || ' número(s) duplicado(s)'
FROM (
  SELECT numero_orden FROM public.ordenes
  WHERE numero_orden IS NOT NULL
  GROUP BY numero_orden HAVING count(*) > 1
) d;

INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT 'DUPLICADOS', 'productos.codigo',
  CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
  count(*)::text || ' código(s) duplicado(s)'
FROM (
  SELECT codigo FROM public.productos
  WHERE codigo IS NOT NULL
  GROUP BY codigo HAVING count(*) > 1
) d;

INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT 'DUPLICADOS', 'caja_sesiones abierta por usuario',
  CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
  count(*)::text || ' usuario(s) con más de una caja abierta'
FROM (
  SELECT usuario_id FROM public.caja_sesiones
  WHERE estado = 'abierta' AND deleted_at IS NULL
  GROUP BY usuario_id HAVING count(*) > 1
) d;

-- ============================================================================
-- 8. RLS Y PERMISOS DE authenticated PARA LAS TABLAS DE SYNC
-- ============================================================================
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT
  'RLS',
  t.tabla,
  CASE
    WHEN c.oid IS NULL THEN 'FAIL'
    WHEN NOT c.relrowsecurity THEN 'FAIL'
    ELSE 'PASS'
  END,
  CASE
    WHEN c.oid IS NULL THEN 'Falta la tabla'
    WHEN NOT c.relrowsecurity THEN 'RLS deshabilitado'
    ELSE 'ok'
  END
FROM (VALUES
  ('productos'), ('inventario'), ('proveedores'), ('perfiles'), ('ordenes'),
  ('orden_detalles'), ('pagos'), ('inventario_movimientos'), ('configuracion')
) AS t(tabla)
LEFT JOIN pg_class c
  ON c.relname = t.tabla AND c.relkind = 'r'
 AND c.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public');

INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT
  'PERMISOS',
  t.tabla,
  CASE WHEN p.oid IS NULL THEN 'FAIL'
       WHEN has_table_privilege('authenticated', p.oid, 'SELECT')
        AND has_table_privilege('authenticated', p.oid, 'INSERT')
        AND has_table_privilege('authenticated', p.oid, 'UPDATE')
        AND has_table_privilege('authenticated', p.oid, 'DELETE') THEN 'PASS'
       ELSE 'FAIL' END,
  CASE WHEN p.oid IS NULL THEN 'Falta la tabla'
       ELSE format('SELECT=%s INSERT=%s UPDATE=%s DELETE=%s',
         has_table_privilege('authenticated', p.oid, 'SELECT'),
         has_table_privilege('authenticated', p.oid, 'INSERT'),
         has_table_privilege('authenticated', p.oid, 'UPDATE'),
         has_table_privilege('authenticated', p.oid, 'DELETE')) END
FROM (VALUES
  ('productos'), ('inventario'), ('proveedores'), ('perfiles'), ('ordenes'),
  ('orden_detalles'), ('pagos'), ('inventario_movimientos'), ('configuracion')
) AS t(tabla)
LEFT JOIN LATERAL (SELECT to_regclass(format('public.%I', t.tabla)) AS oid) p ON true;

-- Cada tabla de sync debe tener políticas para SELECT e INSERT/UPDATE (y DELETE).
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT
  'POLITICAS',
  t.tabla,
  CASE
    WHEN NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t.tabla
      AND 'authenticated' = ANY (p.roles) AND p.cmd IN ('ALL', 'SELECT')) THEN 'FAIL'
    WHEN NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t.tabla
      AND 'authenticated' = ANY (p.roles) AND p.cmd IN ('ALL', 'INSERT')) THEN 'FAIL'
    WHEN NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t.tabla
      AND 'authenticated' = ANY (p.roles) AND p.cmd IN ('ALL', 'UPDATE')) THEN 'FAIL'
    WHEN NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t.tabla
      AND 'authenticated' = ANY (p.roles) AND p.cmd IN ('ALL', 'DELETE')) THEN 'FAIL'
    ELSE 'PASS'
  END,
  coalesce((
    SELECT string_agg(DISTINCT cmd, ',' ORDER BY cmd)
    FROM pg_policies p
    WHERE p.schemaname = 'public' AND p.tablename = t.tabla AND 'authenticated' = ANY (p.roles)
  ), 'sin políticas')
FROM (VALUES
  ('productos'), ('inventario'), ('proveedores'), ('perfiles'), ('ordenes'),
  ('orden_detalles'), ('pagos'), ('inventario_movimientos'), ('configuracion')
) AS t(tabla);

-- ============================================================================
-- 9. RPC DE CAJA / NEGOCIO
-- ============================================================================
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT
  'RPC',
  r.nombre || '(' || r.args || ')',
  CASE WHEN to_regprocedure('public.' || r.nombre || '(' || r.args || ')') IS NULL THEN 'FAIL'
       WHEN r.nombre = 'reporte_resumen'
        AND has_function_privilege('anon', to_regprocedure('public.' || r.nombre || '(' || r.args || ')'), 'EXECUTE')
       THEN 'WARN'
       ELSE 'PASS' END,
  CASE WHEN to_regprocedure('public.' || r.nombre || '(' || r.args || ')') IS NULL THEN 'Falta la función/migración'
       WHEN r.nombre = 'reporte_resumen'
        AND has_function_privilege('anon', to_regprocedure('public.' || r.nombre || '(' || r.args || ')'), 'EXECUTE')
       THEN 'anon puede ejecutar un reporte financiero (endurecer privilegios)'
       ELSE 'ok' END
FROM (VALUES
  ('abrir_caja', 'uuid,numeric'),
  ('cerrar_caja', 'uuid,numeric,text'),
  ('resumen_caja', 'uuid'),
  ('registrar_movimiento_caja', 'uuid,uuid,text,numeric,text'),
  ('registrar_gasto_caja', 'uuid,uuid,text,numeric,text'),
  ('caja_estado_esquema', ''),
  ('cobrar_orden', 'uuid,metodo_pago'),
  ('procesar_consumo_receta', 'uuid'),
  ('reporte_resumen', 'date,date')
) AS r(nombre, args);

WITH trigger_auth AS (
  SELECT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = to_regclass('auth.users')
      AND tgfoid = to_regprocedure('public.pollito_provisionar_perfil_auth()')
      AND tgname = 'pollito_perfil_auth_alta'
      AND tgenabled IN ('O', 'A') AND NOT tgisinternal
  ) AS listo
)
INSERT INTO _sync_verif (bloque, item, estado, detalle)
SELECT 'AUTH', 'auth.users → public.perfiles',
       CASE WHEN listo THEN 'PASS' ELSE 'FAIL' END,
       CASE WHEN listo THEN 'Trigger de provisión habilitado'
            ELSE 'Aplica 20261119_auth_perfiles.sql y vuelve a verificar' END
FROM trigger_auth;

-- ============================================================================
-- 10. SMOKE TEST DEL CONTRATO DE SYNC (se revierte siempre)
-- ============================================================================
DO $$
DECLARE
  v_ok      boolean := false;
  v_msg     text;
  v_profile uuid;
  v_prod    uuid := gen_random_uuid();
  v_inv     uuid := gen_random_uuid();
  v_sup     uuid := gen_random_uuid();
  v_ord     uuid := gen_random_uuid();
  v_key     text := 'verif_sync_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
BEGIN
  SELECT id INTO v_profile FROM public.perfiles ORDER BY creado_en NULLS LAST LIMIT 1;

  BEGIN
    -- configuracion: payload de settings
    INSERT INTO public.configuracion (key, valor, updated_at)
    VALUES (v_key, jsonb_build_object('business_name', 'Verificación', 'tax_rate', 0.18), now());

    -- productos: payload de toRemote('products')
    INSERT INTO public.productos
      (id, codigo, nombre, descripcion, precio, costo_estimado, emoji, color,
       activo, disponible, creado_en, updated_at, deleted_at)
    VALUES
      (v_prod, 'VERIF-' || substr(v_prod::text, 1, 8), 'Verificación sync', 'Prueba',
       1.00, 0.50, '🍗', 'gold', true, true, now(), now(), NULL);

    -- inventario: payload de toRemote('inventory')
    INSERT INTO public.inventario
      (id, nombre, categoria, unidad_medida, costo_unitario, existencia,
       stock_minimo, activo, creado_en, updated_at, deleted_at)
    VALUES
      (v_inv, 'Verificación insumo', 'Pruebas', 'kg', 0.50, 10, 1,
       true, now(), now(), NULL);

    -- proveedores: payload de toRemote('suppliers')
    INSERT INTO public.proveedores
      (id, nombre_empresa, contacto_nombre, telefono, email,
       productos_suministrados, notas, activo, creado_en, updated_at, deleted_at)
    VALUES
      (v_sup, 'Verificación proveedor', 'QA', '809-000-0000', 'qa@example.test',
       'Insumos', 'Prueba', true, now(), now(), NULL);

    -- ordenes + detalles + pagos: payload compuesto de pushOrderCompound
    INSERT INTO public.ordenes
      (id, usuario_id, cliente, canal, notas, subtotal, descuento, propina, itbis,
       total, pagado, metodo_pago, estado, creado_en, updated_at, deleted_at)
    VALUES
      (v_ord, v_profile, 'Verificación sync', 'Mostrador', NULL,
       1.00, 0, 0, 0.18, 1.18, true, 'efectivo', 'entregada', now(), now(), NULL);

    INSERT INTO public.orden_detalles
      (id, orden_id, producto_id, nombre_snapshot, cantidad, precio_unitario,
       costo_unitario, itbis_aplicado, creado_en, updated_at)
    VALUES
      (gen_random_uuid(), v_ord, v_prod, 'Verificación sync', 1, 1.00, 0.50, 0.18, now(), now());

    INSERT INTO public.pagos (id, orden_id, metodo, monto, creado_en, updated_at)
    VALUES (gen_random_uuid(), v_ord, 'efectivo', 1.18, now(), now());

    -- inventario_movimientos: payload de toRemote('movements'), requiere perfil
    IF v_profile IS NOT NULL THEN
      INSERT INTO public.inventario_movimientos
        (id, inventario_id, tipo, cantidad, unidad, costo_unitario, total,
         existencia_anterior, existencia_resultante, proveedor_id, usuario_id,
         motivo, orden_id, creado_en, updated_at, deleted_at)
      VALUES
        (gen_random_uuid(), v_inv, 'entrada', 1, 'kg', 0.50, 0.50,
         0, 1, v_sup, v_profile, 'Verificación sync', v_ord, now(), now(), NULL);
    END IF;

    -- Si todo pasó, se fuerza la reversión de este bloque.
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = '__verif_sync_rollback__';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = '__verif_sync_rollback__' THEN
      v_ok := true;
    ELSE
      v_ok := false;
      v_msg := SQLERRM;
    END IF;
  END;

  IF v_ok THEN
    INSERT INTO _sync_verif (bloque, item, estado, detalle)
    VALUES ('SMOKE', 'producto->inventario->proveedor->orden->detalle->pago->movimiento',
            'PASS', 'Inserciones aceptadas por constraints/triggers y revertidas');
    IF v_profile IS NULL THEN
      INSERT INTO _sync_verif (bloque, item, estado, detalle)
      VALUES ('SMOKE', 'inventario_movimientos.usuario_id',
              'SKIP', 'No hay filas en perfiles; crea el perfil admin y repite');
    END IF;
  ELSE
    INSERT INTO _sync_verif (bloque, item, estado, detalle)
    VALUES ('SMOKE', 'producto->inventario->proveedor->orden->detalle->pago->movimiento',
            'FAIL', v_msg);
  END IF;
END $$;

-- ============================================================================
-- 11. RESULTADOS
-- ============================================================================
SELECT bloque, estado, count(*) AS total
FROM _sync_verif
GROUP BY bloque, estado
ORDER BY bloque, estado;

SELECT item, detalle
FROM _sync_verif
WHERE estado IN ('FAIL', 'WARN')
ORDER BY bloque, estado DESC, item;

SELECT
  count(*) FILTER (WHERE estado = 'PASS') AS pass,
  count(*) FILTER (WHERE estado = 'FAIL') AS fail,
  count(*) FILTER (WHERE estado = 'WARN') AS warn,
  count(*) FILTER (WHERE estado = 'SKIP') AS skip
FROM _sync_verif;

-- Para usar en CI/automatización, descomenta: falla si hay algún FAIL.
-- DO $$
-- BEGIN
--   IF EXISTS (SELECT 1 FROM _sync_verif WHERE estado = 'FAIL') THEN
--     RAISE EXCEPTION 'Verificación de esquema con FAIL. No sincronices hasta corregir.';
--   END IF;
-- END $$;
