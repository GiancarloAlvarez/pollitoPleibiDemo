-- ============================================================================
-- Migración: auth de usuarios → perfiles de la app
-- Idempotente. Aplicar después de schema_completo.sql en proyectos existentes.
--
-- Crea el perfil al insertar un usuario en auth.users.
-- - Rol explícito en raw_app_meta_data.role: admin | cajero | cocina | cocinero
--   => perfil activo con ese rol.
-- - Sin rol explícito => perfil inactivo (cajero). No se autoasigna acceso.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.pollito_provisionar_perfil_auth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text := lower(coalesce(NEW.raw_app_meta_data->>'role', ''));
BEGIN
  INSERT INTO public.perfiles (id, nombre, rol, activo)
  VALUES (
    NEW.id,
    left(coalesce(
      nullif(NEW.raw_user_meta_data->>'full_name', ''),
      nullif(NEW.raw_user_meta_data->>'name', ''),
      nullif(split_part(coalesce(NEW.email, ''), '@', 1), ''),
      'Usuario'
    ), 100),
    CASE v_role
      WHEN 'admin' THEN 'admin'::public.rol_usuario
      WHEN 'cajero' THEN 'cajero'::public.rol_usuario
      WHEN 'cocina' THEN 'cocinero'::public.rol_usuario
      WHEN 'cocinero' THEN 'cocinero'::public.rol_usuario
      ELSE 'cajero'::public.rol_usuario
    END,
    v_role IN ('admin', 'cajero', 'cocina', 'cocinero')
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS pollito_perfil_auth_alta ON auth.users;
CREATE TRIGGER pollito_perfil_auth_alta
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.pollito_provisionar_perfil_auth();

REVOKE EXECUTE ON FUNCTION public.pollito_provisionar_perfil_auth() FROM PUBLIC, anon, authenticated;

-- Verificación
SELECT
  EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'pollito_provisionar_perfil_auth'
  ) AS funcion_creada,
  EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'auth.users'::regclass AND tgname = 'pollito_perfil_auth_alta' AND NOT tgisinternal
  ) AS trigger_creado;

COMMIT;

-- ----------------------------------------------------------------------------
-- Usuarios de Auth existentes:
-- 1) Admin: ejecutar seed_admin.sql (hace upsert y sobrescribe el perfil).
-- 2) Otros usuarios: insertar/actualizar su perfil manualmente.
--    Opcional, para crear perfiles inactivos en lote (revisar antes):
--
-- INSERT INTO public.perfiles (id, nombre, rol, activo)
-- SELECT u.id,
--        coalesce(nullif(u.raw_user_meta_data->>'full_name', ''), split_part(u.email, '@', 1), 'Usuario'),
--        'cajero',
--        false
-- FROM auth.users u
-- LEFT JOIN public.perfiles p ON p.id = u.id
-- WHERE p.id IS NULL
-- ON CONFLICT (id) DO NOTHING;
-- ----------------------------------------------------------------------------
