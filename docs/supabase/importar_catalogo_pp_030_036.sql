-- Catálogo parcial del menú Pollito Pleibi (precios de la foto, en DOP).
-- Ejecutar después de schema_completo.sql en el proyecto de pruebas.
-- Precios finales confirmados con ITBIS incluido; se usa la tasa del catálogo
-- de 18%. Actualiza el POS antes de importar para que desglose, sin recargar.
-- «Adicionales» se mapea a «Extras», nombre usado por los filtros del POS.
-- descripcion replica el nombre de categoría por compatibilidad con schema-map.js.
-- Las notas de la fuente se conservan aquí, no en descripcion.
-- No incluye PP-037 en adelante: no hay precios confirmados en el fragmento.

BEGIN;

DO $$
BEGIN
  IF (SELECT count(*) FROM public.categorias
      WHERE nombre IN ('Extras', 'Combos') AND activa IS TRUE AND deleted_at IS NULL) <> 2 THEN
    RAISE EXCEPTION 'Se requieren categorías activas Extras y Combos para importar el menú.';
  END IF;
END $$;

WITH menu(codigo, categoria, nombre, precio, disponible) AS (
  VALUES
    -- PP-030: anunciada junto al combo de pollo frito.
    ('PP-030', 'Extras', 'Pieza de pollo adicional', 100.00, true),
    -- PP-031: anunciada como extra de chofán.
    ('PP-031', 'Extras', 'Pieza de pollo adicional para chofán', 50.00, true),
    -- PP-032: dos guarniciones (papas/tostones) y dos salsas a elegir.
    ('PP-032', 'Combos', '20 alitas crujientes', 999.00, true),
    -- PP-033: incluye dos guarniciones y dos salsas.
    ('PP-033', 'Combos', '12 alitas + 8 pechurinas crujientes', 999.00, true),
    -- PP-034: promoción especial.
    ('PP-034', 'Combos', '2 hamburguesas clásicas + 6 alitas', 999.00, true),
    -- PP-035: dos hamburguesas clásicas de pollo, 10 alitas, guarnición y cuatro egg rolls.
    ('PP-035', 'Combos', 'Combo perfecto', 1299.00, true),
    -- PP-036: precio confirmado; oculto en POS hasta verificar componentes.
    ('PP-036', 'Combos', 'Combo oriental para compartir', 1299.00, false)
)
INSERT INTO public.productos (codigo, categoria_id, descripcion, nombre, precio, disponible, itbis_incluido, tasa_itbis)
SELECT m.codigo, c.id, c.nombre, m.nombre, m.precio, m.disponible, true, 18.00
FROM menu AS m
JOIN public.categorias AS c ON c.nombre = m.categoria
ON CONFLICT (codigo) DO NOTHING
RETURNING codigo AS codigo_insertado;

SELECT p.codigo, p.nombre, c.nombre AS categoria, p.precio, p.itbis_incluido, p.tasa_itbis, p.disponible, p.deleted_at
FROM public.productos AS p
LEFT JOIN public.categorias AS c ON c.id = p.categoria_id
WHERE p.codigo IN ('PP-030', 'PP-031', 'PP-032', 'PP-033', 'PP-034', 'PP-035', 'PP-036')
ORDER BY p.codigo;

COMMIT;
