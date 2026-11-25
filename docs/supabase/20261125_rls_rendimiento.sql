-- Migración de rendimiento para las políticas reportadas por Supabase.
-- Guardar antes las definiciones de pg_policies para las tablas afectadas.
-- Probar en un proyecto de pruebas antes de aplicar al destino.
BEGIN;

DO $$
DECLARE
  objetivo record;
  regla pg_policies%ROWTYPE;
  filtro text;
  comprobacion text;
BEGIN
  FOR objetivo IN SELECT * FROM (VALUES
    ('categorias', 'admin_categorias'),
    ('cocina_tickets', 'operativo_tickets'),
    ('compra_detalles', 'admin_compra_detalles'),
    ('compras', 'admin_compras'),
    ('configuracion', 'admin_configuracion'),
    ('gastos', 'operativo_gastos'),
    ('inventario', 'admin_inventario'),
    ('inventario_movimientos', 'operativo_movs'),
    ('movimientos_caja', 'operativo_caja_movs'),
    ('orden_detalles', 'operativo_detalles'),
    ('ordenes', 'operativo_ordenes'),
    ('pagos', 'operativo_pagos'),
    ('perfiles', 'admin_perfiles'),
    ('price_history', 'admin_price_history'),
    ('price_list_items', 'admin_price_list_items'),
    ('price_lists', 'admin_price_lists'),
    ('productos', 'admin_productos'),
    ('proveedores', 'admin_proveedores'),
    ('recetas', 'admin_recetas')
  ) AS lista(tabla, politica)
  LOOP
    -- Solo separar la escritura si la lectura ya está cubierta por una
    -- política permisiva incondicional para el mismo rol.
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = objetivo.tabla
        AND policyname = 'leer_' || objetivo.tabla
        AND permissive = 'PERMISSIVE' AND cmd = 'SELECT'
        AND roles = ARRAY['authenticated']::name[] AND qual = 'true'
    ) THEN
      RAISE EXCEPTION 'La política de lectura de % difiere del esquema esperado', objetivo.tabla;
    END IF;

    SELECT * INTO STRICT regla FROM pg_policies
    WHERE schemaname = 'public' AND tablename = objetivo.tabla
      AND policyname = objetivo.politica AND cmd = 'ALL'
      AND permissive = 'PERMISSIVE' AND roles = ARRAY['authenticated']::name[];

    filtro := COALESCE(regla.qual, 'true');
    comprobacion := COALESCE(regla.with_check, filtro);
    IF objetivo.tabla IN ('gastos', 'movimientos_caja') THEN
      filtro := replace(filtro, 'auth.uid()', '(SELECT auth.uid())');
      comprobacion := replace(comprobacion, 'auth.uid()', '(SELECT auth.uid())');
    END IF;

    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (%s)',
      objetivo.politica || '_insert', objetivo.tabla, comprobacion);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (%s) WITH CHECK (%s)',
      objetivo.politica || '_update', objetivo.tabla, filtro, comprobacion);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (%s)',
      objetivo.politica || '_delete', objetivo.tabla, filtro);
    EXECUTE format('DROP POLICY %I ON public.%I', objetivo.politica, objetivo.tabla);
  END LOOP;

  -- leer_perfiles ya concede SELECT al mismo rol y fue comprobada arriba.
  PERFORM 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'perfiles'
      AND policyname = 'perfiles_lectura' AND cmd = 'SELECT'
      AND permissive = 'PERMISSIVE' AND roles = ARRAY['authenticated']::name[];
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La política perfiles_lectura difiere del esquema esperado';
  END IF;
  DROP POLICY perfiles_lectura ON public.perfiles;

  SELECT * INTO STRICT regla FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'caja_sesiones'
    AND policyname = 'caja_lectura_propia' AND cmd = 'SELECT'
    AND roles = ARRAY['authenticated']::name[];
  EXECUTE format('ALTER POLICY caja_lectura_propia ON public.caja_sesiones USING (%s)',
    replace(regla.qual, 'auth.uid()', '(SELECT auth.uid())'));
END $$;

COMMIT;
