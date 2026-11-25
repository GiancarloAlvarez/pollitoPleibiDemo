-- Ejecutar en el SQL Editor del proyecto de destino. Solo contiene SELECT.
-- Para comprobar el producto de una venta, sustituir NULL::uuid en la última
-- consulta por 'UUID_DEL_PRODUCTO'::uuid usando el UUID del error o del pendiente.

-- Inventario de tablas públicas y columnas del contrato de ventas y catálogo.
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
ORDER BY table_name;

SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('productos', 'categorias', 'ordenes', 'orden_detalles', 'pagos')
ORDER BY table_name, ordinal_position;

-- Definiciones desplegadas, incluido el esquema de la tabla referenciada.
SELECT n.nspname AS esquema, t.relname AS tabla, c.conname AS restriccion,
       destino_n.nspname AS esquema_referenciado, destino.relname AS tabla_referenciada,
       pg_get_constraintdef(c.oid) AS definicion, c.convalidated AS validada
FROM pg_constraint c
JOIN pg_class t ON t.oid = c.conrelid
JOIN pg_namespace n ON n.oid = t.relnamespace
LEFT JOIN pg_class destino ON destino.oid = c.confrelid
LEFT JOIN pg_namespace destino_n ON destino_n.oid = destino.relnamespace
WHERE n.nspname = 'public'
  AND t.relname IN ('categorias', 'productos', 'ordenes', 'orden_detalles', 'pagos')
  AND c.contype IN ('p', 'f', 'u')
ORDER BY t.relname, c.conname;

-- Reglas que determinan qué puede leer y escribir una sesión de la app.
SELECT tablename, policyname, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('productos', 'ordenes', 'orden_detalles', 'pagos')
ORDER BY tablename, policyname;

-- Busca exclusivamente el UUID indicado y no devuelve nombres ni datos de ventas.
WITH entrada AS (SELECT NULL::uuid AS producto_id)
SELECT e.producto_id, p.id IS NOT NULL AS existe_en_catalogo,
       p.codigo, p.activo, p.disponible, p.deleted_at IS NOT NULL AS borrado_logico
FROM entrada e
LEFT JOIN public.productos p ON p.id = e.producto_id
WHERE e.producto_id IS NOT NULL;
