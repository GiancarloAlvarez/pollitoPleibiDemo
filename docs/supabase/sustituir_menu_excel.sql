-- Fuente: MenuPollitoPleibi.xlsx, Hoja1. Importes en DOP.
-- Vista previa por defecto. Antes de aplicar, revisar los SKU propuestos,
-- sustituirlos por los SKU existentes que correspondan.
-- Los precios del Excel incluyen ITBIS del 18 %, confirmado por el usuario.
-- El punto de recuperación es un respaldo de productos y categorias anterior al cambio.
BEGIN;

CREATE TEMP TABLE menu_excel (
  codigo varchar(20) PRIMARY KEY,
  categoria text NOT NULL,
  nombre varchar(100) NOT NULL,
  precio numeric(10,2) NOT NULL CHECK (precio > 0)
) ON COMMIT DROP;

INSERT INTO menu_excel VALUES
  ('MENU-001', 'Menu', 'Cerdo Agridulce', 450),
  ('MENU-002', 'Menu', 'Cerdo Teriyaki', 450),
  ('MENU-003', 'Menu', 'Res Teriyaki', 550),
  ('MENU-004', 'Menu', 'Pollo Teriyaki', 450),
  ('MENU-005', 'Menu', 'Rollos Primavera', 250),
  ('MENU-006', 'Menu', 'Dumpling en Salsa de Soya', 250),
  ('MENU-007', 'Menu', 'Pollo Kung Pao', 599),
  ('MENU-008', 'Menu', 'Lomein (Res, Pollo, Camarones)', 499),
  ('MENU-009', 'Menu', 'Chofan Longaniza', 499),
  ('MENU-010', 'Menu', 'Combo Oriental', 1299),
  ('MENU-011', 'Menu', 'Chop Suey', 499),
  ('MENU-012', 'Menu', 'Chofan de Pollo', 350),
  ('MENU-013', 'Menu', 'Chofan Arroz Frito', 450),
  ('MENU-014', 'Menu', 'Adicional 1 Pieza de Pollo', 50),
  ('MENU-015', 'Menu', 'Combo Cazuela Mixta', 599),
  ('MENU-016', 'Pollito', 'Sandwich Pleibi', 550),
  ('MENU-017', 'Pollito', 'Pechuga a la Gordon Blue', 699),
  ('MENU-018', 'Pollito', 'Yuca Frita', 150),
  ('MENU-019', 'Pollito', 'Tostones', 125),
  ('MENU-020', 'Pollito', 'Papas Fritas', 125),
  ('MENU-021', 'Pollito', 'Mozzarella Sticks', 299),
  ('MENU-022', 'Pollito', 'Sandwich Koreana', 550),
  ('MENU-023', 'Pollito', 'Hamburguesa Classic', 399),
  ('MENU-024', 'Pollito', 'Combo 12 Alitas + 8 Alitas 999', 999),
  ('MENU-025', 'Pollito', 'Pechuga al maduro', 650),
  ('MENU-026', 'Pollito', 'Especial 2 Hamburguesa + 6 Alitas', 999),
  ('MENU-027', 'Pollito', 'Combo 2 Hamburguesas + 10 Alitas y Guarnicion', 1299),
  ('MENU-028', 'Pollito', 'Pechuga a la Plancha', 550),
  ('MENU-029', 'Pollito', 'Pechuga a la Crema', 649),
  ('MENU-030', 'Pollito', 'Wrap de Pollo', 399),
  ('MENU-031', 'Pollito', 'Sandwich de Pollo Gourmet', 450),
  ('MENU-032', 'Pollito', 'Combo 20 Alitas', 999),
  ('MENU-033', 'Pollito', '3 Piezas de Pollo + Papas', 399),
  ('MENU-034', 'Pollito', '3 Kipes y Croquetas de pollo', 250);

-- Revisar coincidencias por nombre antes de asignar los SKU definitivos.
SELECT m.codigo AS sku_propuesto, m.nombre, p.codigo AS sku_existente, p.id
FROM menu_excel m
JOIN public.productos p ON lower(btrim(p.nombre)) = lower(btrim(m.nombre))
ORDER BY m.codigo, p.codigo;

SELECT m.codigo, m.categoria, m.nombre, m.precio, p.id AS uuid_existente,
       CASE WHEN p.id IS NULL THEN 'agregar' ELSE 'actualizar' END AS accion
FROM menu_excel m LEFT JOIN public.productos p USING (codigo)
ORDER BY m.codigo;

SELECT p.codigo, p.id, p.nombre
FROM public.productos p
WHERE p.disponible IS DISTINCT FROM false AND p.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM menu_excel m WHERE m.codigo = p.codigo)
ORDER BY p.codigo;

DO $$
DECLARE
  aplicar boolean := false;
  incluye_itbis CONSTANT boolean := true;
  tasa CONSTANT numeric(5,2) := 18.00;
BEGIN
  IF NOT aplicar THEN RETURN; END IF;
  IF (SELECT count(*) FROM menu_excel) <> 34 THEN
    RAISE EXCEPTION 'Se esperaban 34 productos del Excel';
  END IF;

  INSERT INTO public.categorias(nombre)
  SELECT DISTINCT categoria FROM menu_excel
  ON CONFLICT (nombre) DO NOTHING;

  IF EXISTS (
    SELECT 1 FROM menu_excel m JOIN public.categorias c ON c.nombre = m.categoria
    WHERE c.activa IS DISTINCT FROM true OR c.deleted_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Una categoría del nuevo menú está inactiva o borrada';
  END IF;

  INSERT INTO public.productos
    (codigo, categoria_id, descripcion, nombre, precio, activo, disponible, itbis_incluido, tasa_itbis)
  SELECT m.codigo, c.id, m.categoria, m.nombre, m.precio, true, true, incluye_itbis, tasa
  FROM menu_excel m JOIN public.categorias c ON c.nombre = m.categoria
  ON CONFLICT (codigo) DO UPDATE SET
    categoria_id = EXCLUDED.categoria_id,
    descripcion = EXCLUDED.descripcion,
    nombre = EXCLUDED.nombre,
    precio = EXCLUDED.precio,
    activo = true,
    disponible = true,
    deleted_at = NULL,
    itbis_incluido = EXCLUDED.itbis_incluido,
    tasa_itbis = EXCLUDED.tasa_itbis,
    updated_at = now();

  UPDATE public.productos p
  SET disponible = false, updated_at = now()
  WHERE p.disponible IS DISTINCT FROM false AND p.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM menu_excel m WHERE m.codigo = p.codigo);
END $$;

COMMIT;
