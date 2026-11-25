-- Ejecutar primero en un proyecto de pruebas.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.productos WHERE precio < 0) THEN
    RAISE EXCEPTION 'Existen productos con precio negativo. Conciliar antes de migrar.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.productos'::regclass
      AND conname = 'productos_precio_no_negativo'
  ) THEN
    ALTER TABLE public.productos
      ADD CONSTRAINT productos_precio_no_negativo CHECK (precio >= 0);
  END IF;
END $$;

ALTER TABLE public.productos VALIDATE CONSTRAINT productos_precio_no_negativo;

CREATE OR REPLACE FUNCTION public.es_admin() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, auth, extensions AS $fn$
BEGIN
  RETURN COALESCE(
    (SELECT rol = 'admin'::public.rol_usuario FROM public.perfiles
     WHERE id = auth.uid() AND activo IS TRUE AND deleted_at IS NULL),
    false
  );
END $fn$;

COMMIT;
