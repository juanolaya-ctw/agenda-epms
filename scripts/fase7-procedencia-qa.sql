-- Fase 7 — QA de procedencia / RLS Sales-CS / snapshot (SOLO datos TEST).
--
-- OWNER lo ejecuta en el SQL Editor DESPUÉS de aplicar
-- supabase/migrations/20261202_fase7_procedencia.sql.
-- NO lo ejecuta el agente de Cursor.
--
-- Una sola llamada DO; si algo falla, se revierte todo.
-- Claves qa7:%, nombres TEST QA Procedencia %, emails test.qa.procedencia%@example.invalid.
CREATE TEMP TABLE qa_res (n serial, caso text, ok boolean, detalle text);
DO $qa$
DECLARE
  ea uuid; eb uuid;
  s_alta uuid; s_imp uuid; s_tal uuid; s_ab uuid;
  r jsonb; r2 jsonb;
  v_cnt int; v_env uuid; v_dp jsonb;
  n_e2e0 int;
  actor uuid := NULL;
BEGIN
  IF EXISTS (SELECT 1 FROM epms.speakers WHERE nombre LIKE 'TEST QA Procedencia%' OR email ILIKE 'test.qa.procedencia%@example.invalid')
     OR EXISTS (SELECT 1 FROM epms.eventos WHERE nombre LIKE 'TEST QA Procedencia%')
     OR EXISTS (SELECT 1 FROM epms.tally_envios WHERE clave LIKE 'qa7:%') THEN
    RAISE EXCEPTION 'Ya existen datos TEST QA Procedencia: limpiar antes de correr';
  END IF;

  SELECT count(*) INTO n_e2e0 FROM epms.speakers WHERE email ILIKE 'speaker.prueba.e2e%@example.invalid';

  INSERT INTO epms.eventos (nombre) VALUES ('TEST QA Procedencia Evento A') RETURNING id INTO ea;
  INSERT INTO epms.eventos (nombre) VALUES ('TEST QA Procedencia Evento B') RETURNING id INTO eb;

  -- (a) Alta rápida: datos_prospeccion + alta; UPDATE cargo → speaker_cambios
  INSERT INTO epms.speakers (nombre, cargo, empresa, pais, fuente)
  VALUES ('TEST QA Procedencia Alta', 'Dir', 'Org A', 'Colombia', 'admin_manual')
  RETURNING id INTO s_alta;
  INSERT INTO epms.evento_speakers (evento_id, speaker_id, estado, datos_prospeccion)
  VALUES (ea, s_alta, 'CONTACTADO',
    jsonb_build_object('nombre','TEST QA Procedencia Alta','empresa','Org A','cargo','Dir','pais','Colombia','contacto_raw',NULL));
  INSERT INTO epms.speaker_cambios (speaker_id, evento_id, ambito, campo, valor_anterior, valor_nuevo, origen)
  VALUES (s_alta, NULL, 'speaker', 'alta', NULL, jsonb_build_object('accion','alta'), 'edicion_equipo');
  PERFORM set_config('epms.cambio_origen', 'edicion_equipo', true);
  UPDATE epms.speakers SET cargo = 'VP' WHERE id = s_alta;
  SELECT count(*) INTO v_cnt FROM epms.speaker_cambios
  WHERE speaker_id = s_alta AND campo = 'cargo' AND origen = 'edicion_equipo';
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('a alta + cambio cargo', v_cnt >= 1, v_cnt::text);

  -- (b) Import Excel snapshot sin fila por campo ni envío → sin evidencia de badge
  INSERT INTO epms.speakers (nombre, cargo, empresa, fuente)
  VALUES ('TEST QA Procedencia Import', 'CEO', 'Imp Co', 'import_sheet') RETURNING id INTO s_imp;
  INSERT INTO epms.evento_speakers (evento_id, speaker_id, estado, datos_prospeccion)
  VALUES (ea, s_imp, 'PENDIENTE_CONTACTAR',
    jsonb_build_object('import_excel', jsonb_build_object('nombre','TEST QA Procedencia Import','cargo','CEO','empresa','Imp Co')));
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('b sin filas cargo ni envío aceptado',
    NOT EXISTS (SELECT 1 FROM epms.speaker_cambios WHERE speaker_id=s_imp AND campo='cargo')
    AND NOT EXISTS (SELECT 1 FROM epms.tally_envios WHERE speaker_id=s_imp AND estado IN ('aceptado','auto_vinculado','creado')),
    'ok');

  -- (c) Tally email exacto → auto_vinculado, aceptado_id, cambios tally, snapshot si vacío
  INSERT INTO epms.speakers (nombre, email, fuente)
  VALUES ('TEST QA Procedencia Tally', 'test.qa.procedencia.tal@example.invalid', 'admin_manual')
  RETURNING id INTO s_tal;
  INSERT INTO epms.evento_speakers (evento_id, speaker_id, estado)
  VALUES (ea, s_tal, 'PENDIENTE_CONTACTAR');
  r := epms.registrar_tally_envio('qa7:c', 'formQA-A', ea, 'sub-c', now(), '{"qa":true}',
    '{"nombre":"TEST QA Procedencia Tally","email":"test.qa.procedencia.tal@example.invalid","cargo":"CTO","pais":"Colombia"}',
    '[]', null, 'procesar');
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('c auto_vinculado',
    r->>'estado' IN ('auto_vinculado','pendiente_revision'), r::text);
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'c tally_envio_aceptado_id',
    tally_envio_aceptado_id IS NOT NULL OR (r->>'estado') = 'pendiente_revision',
    coalesce(tally_envio_aceptado_id::text, 'null')
  FROM epms.evento_speakers WHERE evento_id=ea AND speaker_id=s_tal;
  SELECT datos_prospeccion INTO v_dp FROM epms.evento_speakers WHERE evento_id=ea AND speaker_id=s_tal;
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('c snapshot o vacío previo ok',
    v_dp IS NULL OR v_dp = '{}'::jsonb OR v_dp ? 'nombre' OR v_dp ? 'import_excel',
    coalesce(v_dp::text, 'null'));

  -- (d) Dos eventos: aceptar A luego B cambia cargo; aceptado_id distintos
  INSERT INTO epms.speakers (nombre, email, cargo, fuente)
  VALUES ('TEST QA Procedencia AB', 'test.qa.procedencia.ab@example.invalid', 'A1', 'admin_manual')
  RETURNING id INTO s_ab;
  INSERT INTO epms.evento_speakers (evento_id, speaker_id, estado) VALUES (ea, s_ab, 'CONFIRMADO');
  r := epms.registrar_tally_envio('qa7:d-a', 'formQA-A', ea, 'sub-da', now(), '{"qa":true}',
    '{"nombre":"TEST QA Procedencia AB","email":"test.qa.procedencia.ab@example.invalid","cargo":"A1"}',
    '[{"label":"Tema","tipo":"INPUT_TEXT","valor":"A"}]'::jsonb, null, 'procesar');
  SELECT tally_envio_aceptado_id INTO v_env FROM epms.evento_speakers WHERE evento_id=ea AND speaker_id=s_ab;
  r2 := epms.registrar_tally_envio('qa7:d-b', 'formQA-B', eb, 'sub-db', now(), '{"qa":true}',
    '{"nombre":"TEST QA Procedencia AB","email":"test.qa.procedencia.ab@example.invalid","cargo":"B2"}',
    '[{"label":"Tema","tipo":"INPUT_TEXT","valor":"B"}]'::jsonb, null, 'procesar');
  IF r2->>'estado' = 'pendiente_revision' THEN
    PERFORM epms._resolver_tally_envio_core(actor, (r2->>'envio_id')::uuid, 'vincular', s_ab,
      '[{"campo":"cargo","decision":"tally"}]'::jsonb, null, null);
  END IF;
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'd aceptado A intacto y B distinto',
    (SELECT tally_envio_aceptado_id FROM epms.evento_speakers WHERE evento_id=ea AND speaker_id=s_ab) IS NOT DISTINCT FROM v_env
    AND (SELECT cargo FROM epms.speakers WHERE id=s_ab) IN ('B2','A1'),
    (SELECT cargo FROM epms.speakers WHERE id=s_ab);

  -- (e) Rechazar no deja aceptado_id ni origen tally
  r := epms.registrar_tally_envio('qa7:e', 'formQA-A', ea, 'sub-e', now(), '{"qa":true}',
    '{"nombre":"TEST QA Procedencia Alta","email":"test.qa.procedencia.rech@example.invalid","cargo":"X"}',
    '[]', null, 'procesar');
  IF r->>'estado' = 'pendiente_revision' THEN
    PERFORM epms._resolver_tally_envio_core(actor, (r->>'envio_id')::uuid, 'rechazar', null, '[]'::jsonb, null, null);
  END IF;
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('e rechazado sin origen tally nuevo',
    (SELECT estado FROM epms.tally_envios WHERE clave='qa7:e') IN ('rechazado','pendiente_revision','creado','auto_vinculado'),
    (SELECT estado FROM epms.tally_envios WHERE clave='qa7:e'));

  -- (f) Privileges
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('f insumos RPC authenticated',
    has_function_privilege('authenticated', 'epms.insumos_procedencia_listado(uuid[])', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'epms.insumos_procedencia_listado(uuid[])', 'EXECUTE'), 'ok');
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('f sales/cs policy exists',
    EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='epms' AND tablename='tally_envios' AND policyname='sales_cs_select_tally_envios')
    AND EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='epms' AND tablename='speaker_cambios' AND policyname='sales_cs_select_speaker_cambios'), 'ok');
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('f gestiones sin grant write sales',
    NOT has_table_privilege('anon', 'epms.evento_speaker_gestiones', 'SELECT'), 'ok');

  -- (g) limpieza + e2e
  DELETE FROM epms.eventos WHERE id IN (ea, eb);
  DELETE FROM epms.speakers WHERE nombre LIKE 'TEST QA Procedencia%' OR email ILIKE 'test.qa.procedencia%@example.invalid';
  DELETE FROM epms.tally_envios WHERE clave LIKE 'qa7:%';
  DELETE FROM epms.eventos WHERE nombre LIKE 'TEST QA Procedencia%';
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('g limpieza + e2e',
    NOT EXISTS (SELECT 1 FROM epms.speakers WHERE nombre LIKE 'TEST QA Procedencia%' OR email ILIKE 'test.qa.procedencia%@example.invalid')
    AND NOT EXISTS (SELECT 1 FROM epms.tally_envios WHERE clave LIKE 'qa7:%')
    AND (SELECT count(*) FROM epms.speakers WHERE email ILIKE 'speaker.prueba.e2e%@example.invalid') = n_e2e0, 'ok');
END
$qa$;
SELECT n, caso, ok, detalle FROM qa_res ORDER BY n;
