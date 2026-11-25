--
-- Perfil del ADMIN en Supabase (ejecutar después de crear el usuario en Auth).
-- Sustituye '<uuid-del-usuario>' por el UUID copiado después de Authentication → Users → Add.
-- Idempotente: ON CONFLICT DO UPDATE corrige el perfil inactivo que crea el trigger
-- de auth (20261119_auth_perfiles.sql) y permite re-ejecutarlo sin duplicar.
-- Ejecutar solo para el UUID de la cuenta que debe tener acceso administrativo.
--
INSERT INTO public.perfiles (id, nombre, rol, activo, deleted_at)
VALUES ('809c730a-e409-4186-81e2-4b6bce18bd74'::uuid, 'Admin Pollit', 'admin', true, NULL)
ON CONFLICT (id) DO UPDATE SET
  nombre = EXCLUDED.nombre,
  rol = EXCLUDED.rol,
  activo = EXCLUDED.activo,
  deleted_at = NULL,
  updated_at = NOW()
RETURNING id, nombre, rol, activo;
