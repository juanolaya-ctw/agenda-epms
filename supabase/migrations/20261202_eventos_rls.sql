-- 20261202_eventos_rls
-- Activa RLS en epms.eventos y ajusta permisos.
--
-- Estado previo (prod): RLS DESACTIVADO aunque existían las políticas
-- agenda_all_eventos (ALL, Agenda) y sales_cs_read_eventos (SELECT, Sales/CS).
-- Cualquier usuario autenticado podía INSERT/SELECT/UPDATE/DELETE por la API.
--
-- Después:
--   * authenticated Agenda (admin y colaborador): SELECT/INSERT/UPDATE/DELETE
--     (la app crea eventos, edita Settings/cover y elimina workspaces).
--   * authenticated Sales/CS: solo SELECT (selector de workspaces, /crm,
--     joins evento:eventos(nombre)).
--   * authenticated sin fila en epms.usuarios o con otra área: nada.
--   * anon: nada (la agenda pública usa RPC SECURITY DEFINER agenda_publica /
--     agenda_foto_publica, propiedad de postgres, que no pasan por RLS).
--   * service_role: sin cambios (bypass RLS; grants existentes).
--   * Funciones SECURITY DEFINER (registrar_tally_envio, resolver_tally_envio,
--     importar_speakers_lote, crear_import_lote, triggers) son de postgres,
--     dueño de la tabla, y no se ven afectadas (no se usa FORCE RLS).
--
-- Idempotente. Sin BEGIN/COMMIT (apply_migration envuelve en transacción).

ALTER TABLE epms.eventos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS agenda_all_eventos ON epms.eventos;
CREATE POLICY agenda_all_eventos ON epms.eventos
  AS PERMISSIVE
  FOR ALL
  TO authenticated
  USING ((SELECT epms.mi_area()) = 'Agenda')
  WITH CHECK ((SELECT epms.mi_area()) = 'Agenda');

DROP POLICY IF EXISTS sales_cs_read_eventos ON epms.eventos;
CREATE POLICY sales_cs_read_eventos ON epms.eventos
  AS PERMISSIVE
  FOR SELECT
  TO authenticated
  USING ((SELECT epms.mi_area()) = ANY (ARRAY['Sales', 'CS']));

-- Permisos de tabla: nada para anon; solo DML para authenticated
-- (quita TRUNCATE/REFERENCES/TRIGGER/MAINTAIN si existieran).
REVOKE ALL ON TABLE epms.eventos FROM anon;
REVOKE ALL ON TABLE epms.eventos FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE epms.eventos TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE epms.eventos TO service_role;
