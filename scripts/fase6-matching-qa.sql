-- Fase 6 — QA de registrar_tally_envio + resolver/fusionar cores (SOLO datos TEST).
--
-- Cómo correrlo: el OWNER lo ejecuta en el SQL Editor DESPUÉS de aplicar
-- supabase/migrations/20261201_fase6_revision_tally.sql.
-- NO lo ejecuta el agente de Cursor.
--
-- Una sola llamada DO; si algo falla, se revierte todo.
-- Claves qa6:%, nombres TEST QA Tally %, emails test.qa.tally%@example.invalid.
CREATE TEMP TABLE qa_res (n serial, caso text, ok boolean, detalle text);
DO $qa$
DECLARE
  ea uuid; eb uuid;
  s_fill uuid; s_prospect uuid; s_homo uuid; s_d1 uuid; s_d2 uuid;
  s_ema uuid; s_nmb uuid; s_win uuid; s_lose uuid;
  r jsonb; r2 jsonb;
  v_cnt int; v_cnt2 int; v_sp uuid; v_env uuid; v_id uuid;
  n_sp0 int; n_e2e0 int;
  actor uuid := NULL;
BEGIN
  IF EXISTS (SELECT 1 FROM epms.speakers WHERE nombre LIKE 'TEST QA Tally%' OR email ILIKE 'test.qa.tally%@example.invalid')
     OR EXISTS (SELECT 1 FROM epms.eventos WHERE nombre LIKE 'TEST QA Tally%')
     OR EXISTS (SELECT 1 FROM epms.tally_envios WHERE clave LIKE 'qa6:%') THEN
    RAISE EXCEPTION 'Ya existen datos TEST QA Tally: limpiar antes de correr';
  END IF;

  SELECT count(*) INTO n_e2e0 FROM epms.speakers WHERE email ILIKE 'speaker.prueba.e2e%@example.invalid';

  INSERT INTO epms.eventos (nombre) VALUES ('TEST QA Tally Evento A') RETURNING id INTO ea;
  INSERT INTO epms.eventos (nombre) VALUES ('TEST QA Tally Evento B') RETURNING id INTO eb;
  INSERT INTO epms.speakers (nombre, email, empresa, pais, telefono, fuente)
  VALUES ('TEST QA Tally Fill', 'test.qa.tally.fill@example.invalid', 'Org QA Fill', 'Colombia', '+57 300 111 2233', 'admin_manual')
  RETURNING id INTO s_fill;
  INSERT INTO epms.speakers (nombre, empresa, fuente)
  VALUES ('TEST QA Tally Prospecto', 'Org QA Prospect', 'admin_manual') RETURNING id INTO s_prospect;
  INSERT INTO epms.speakers (nombre, empresa, fuente)
  VALUES ('TEST QA Tally Homonimo', 'Org QA Homonimo', 'admin_manual') RETURNING id INTO s_homo;
  INSERT INTO epms.speakers (nombre, empresa, fuente) VALUES ('TEST QA Tally Doble', 'Org QA Uno', 'admin_manual') RETURNING id INTO s_d1;
  INSERT INTO epms.speakers (nombre, empresa, fuente) VALUES ('TEST QA Tally Doble', 'Org QA Dos', 'admin_manual') RETURNING id INTO s_d2;
  INSERT INTO epms.speakers (nombre, email, fuente)
  VALUES ('TEST QA Tally PersonaA', 'test.qa.tally.persona-a@example.invalid', 'admin_manual') RETURNING id INTO s_ema;
  INSERT INTO epms.speakers (nombre, fuente) VALUES ('TEST QA Tally PersonaB', 'admin_manual') RETURNING id INTO s_nmb;
  INSERT INTO epms.evento_speakers (evento_id, speaker_id, estado) VALUES (ea, s_fill, 'CONFIRMADO');
  INSERT INTO epms.evento_speakers (evento_id, speaker_id, estado) VALUES (ea, s_prospect, 'CONTACTADO');
  SELECT count(*) INTO n_sp0 FROM epms.speakers;

  -- (a) regresión Fase 5: email exacto + creado + replay
  r := epms.registrar_tally_envio('qa6:a1', 'formQA-A', ea, 'sub-a1', now(), '{"qa":true}',
    '{"nombre":"TEST QA Tally Fill","email":"test.qa.tally.fill@example.invalid","cargo":"VP"}', '[]', null, 'procesar');
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('a email exacto auto_vinculado alta',
    r->>'estado'='auto_vinculado' AND r->>'razon'='email_exacto', r::text);
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'a confianza alta',
    confianza='alta', coalesce(confianza,'null') FROM epms.tally_envios WHERE clave='qa6:a1';

  r := epms.registrar_tally_envio('qa6:a2', 'formQA-A', ea, 'sub-a2', now(), '{"qa":true}',
    '{"nombre":"TEST QA Tally Unica","email":"test.qa.tally.unica@example.invalid"}', '[]', 'slug-unica-aaaaaa', 'procesar');
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('a creado sin_coincidencia ninguna',
    r->>'estado'='creado' AND r->>'razon'='sin_coincidencia' AND (r->>'speaker_creado')::boolean, r::text);

  SELECT count(*) INTO v_cnt FROM epms.evento_speaker_gestiones;
  SELECT count(*) INTO v_cnt2 FROM epms.tally_envios;
  r2 := epms.registrar_tally_envio('qa6:a2', 'formQA-A', ea, 'sub-a2', now(), '{"qa":"x"}',
    '{"nombre":"TEST QA Tally Unica","email":"test.qa.tally.unica@example.invalid"}', '[]', 'otro', 'procesar');
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('a replay cero filas nuevas',
    (r2->>'replay')::boolean AND v_cnt=(SELECT count(*) FROM epms.evento_speaker_gestiones)
    AND v_cnt2=(SELECT count(*) FROM epms.tally_envios), r2::text);

  -- (b) conflicto cargo → vincular con tally
  UPDATE epms.speakers SET cargo='CTO' WHERE id=s_fill;
  r := epms.registrar_tally_envio('qa6:b', 'formQA-A', ea, 'sub-b', now(), '{"qa":true}',
    '{"nombre":"TEST QA Tally Fill","email":"test.qa.tally.fill@example.invalid","cargo":"VP"}', '[]', null, 'procesar');
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('b pendiente email_exacto_con_conflictos',
    r->>'estado'='pendiente_revision' AND r->>'razon'='email_exacto_con_conflictos', r::text);
  r2 := epms._resolver_tally_envio_core(actor, (r->>'envio_id')::uuid, 'vincular', s_fill,
    '[{"campo":"cargo","decision":"tally"}]'::jsonb, null, null);
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'b cargo actualizado y aceptado',
    cargo='VP' AND (SELECT estado FROM epms.tally_envios WHERE id=(r->>'envio_id')::uuid)='aceptado'
    AND (SELECT estado FROM epms.evento_speakers WHERE evento_id=ea AND speaker_id=s_fill)='CONFIRMADO',
    cargo FROM epms.speakers WHERE id=s_fill;
  SELECT count(*) INTO v_cnt FROM epms.speaker_cambios
  WHERE tally_envio_id=(r->>'envio_id')::uuid AND origen='tally' AND campo='cargo';
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('b speaker_cambios cargo tally', v_cnt>=1, v_cnt::text);

  -- (c) issue #9: prospecto sin email + nombre+empresa → no crea; vincular llena email
  SELECT count(*) INTO v_cnt FROM epms.speakers;
  r := epms.registrar_tally_envio('qa6:c', 'formQA-A', ea, 'sub-c', now(), '{"qa":true}',
    '{"nombre":"TEST QA Tally Prospecto","email":"test.qa.tally.prospect@example.invalid","empresa":"Org QA Prospect","cargo":"Dir"}',
    '[]', 'no-slug', 'procesar');
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('c pendiente media speaker_id null sin alta',
    r->>'estado'='pendiente_revision' AND r->>'razon'='nombre+empresa'
    AND r->>'speaker_id' IS NULL AND NOT (r->>'speaker_creado')::boolean
    AND v_cnt=(SELECT count(*) FROM epms.speakers), r::text);
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'c confianza media',
    confianza='media', coalesce(confianza,'null') FROM epms.tally_envios WHERE clave='qa6:c';
  r2 := epms._resolver_tally_envio_core(actor, (r->>'envio_id')::uuid, 'vincular', s_prospect, '[]'::jsonb, null, null);
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'c email llenado membresía CONTACTADO',
    email='test.qa.tally.prospect@example.invalid'
    AND (SELECT estado FROM epms.evento_speakers WHERE evento_id=ea AND speaker_id=s_prospect)='CONTACTADO'
    AND (SELECT estado FROM epms.tally_envios WHERE clave='qa6:c')='aceptado',
    coalesce(email,'null') FROM epms.speakers WHERE id=s_prospect;
  SELECT count(*) INTO v_cnt FROM epms.evento_speaker_gestiones WHERE tally_envio_id=(r->>'envio_id')::uuid;
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('c 1 gestión Formulario Tally', v_cnt=1, v_cnt::text);

  -- (d) solo nombre → baja; crear_nuevo
  r := epms.registrar_tally_envio('qa6:d', 'formQA-A', ea, 'sub-d', now(), '{"qa":true}',
    '{"nombre":"TEST QA Tally Homonimo","email":"test.qa.tally.hom2@example.invalid","empresa":"Otra Org"}',
    '[]', 'slug-hom-bbbbbb', 'procesar');
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('d baja retenido',
    r->>'estado'='pendiente_revision' AND r->>'razon'='nombre_solo' AND r->>'speaker_id' IS NULL, r::text);
  r2 := epms._resolver_tally_envio_core(actor, (r->>'envio_id')::uuid, 'crear_nuevo', null, '[]'::jsonb, 'slug-hom-bbbbbb', null);
  v_sp := (r2->>'speaker_id')::uuid;
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'd crear_nuevo PENDIENTE_CONTACTAR',
    v_sp IS DISTINCT FROM s_homo
    AND (SELECT estado FROM epms.evento_speakers WHERE evento_id=ea AND speaker_id=v_sp)='PENDIENTE_CONTACTAR'
    AND (SELECT speaker_id FROM epms.tally_envios WHERE clave='qa6:d')=v_sp, 'ok';

  -- (e) dos candidatos → ambigua; vincular al segundo
  r := epms.registrar_tally_envio('qa6:e', 'formQA-A', ea, 'sub-e', now(), '{"qa":true}',
    '{"nombre":"TEST QA Tally Doble","email":"test.qa.tally.doble@example.invalid"}', '[]', null, 'procesar');
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('e ambigua multiples',
    r->>'estado'='pendiente_revision' AND r->>'razon'='multiples_candidatos', r::text);
  r2 := epms._resolver_tally_envio_core(actor, (r->>'envio_id')::uuid, 'vincular', s_d2, '[]'::jsonb, null, null);
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'e solo segundo cambia email',
    (SELECT email FROM epms.speakers WHERE id=s_d2)='test.qa.tally.doble@example.invalid'
    AND (SELECT email FROM epms.speakers WHERE id=s_d1) IS NULL, 'ok';

  -- (f) email_otra_persona → no fill; rechazar deja cargo null
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'f cargo email speaker null pre',
    cargo IS NULL, coalesce(cargo, 'null') FROM epms.speakers WHERE id=s_ema;
  r := epms.registrar_tally_envio('qa6:f', 'formQA-A', ea, 'sub-f', now(), '{"qa":true}',
    '{"nombre":"TEST QA Tally PersonaB","email":"test.qa.tally.persona-a@example.invalid","cargo":"X"}', '[]', null, 'procesar');
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('f email_otra_persona ambigua',
    r->>'estado'='pendiente_revision' AND r->>'razon'='email_otra_persona', r::text);
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'f cargo sigue null post registrar',
    cargo IS NULL, coalesce(cargo, 'null') FROM epms.speakers WHERE id=s_ema;
  r2 := epms._resolver_tally_envio_core(actor, (r->>'envio_id')::uuid, 'rechazar', null, '[]'::jsonb, null, null);
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'f rechazado sin cambios',
    (SELECT estado FROM epms.tally_envios WHERE clave='qa6:f')='rechazado'
    AND (SELECT cargo FROM epms.speakers WHERE id=s_ema) IS NULL, 'ok';

  -- (g) segundo evento
  UPDATE epms.speakers SET cargo='VP' WHERE id=s_fill;
  r := epms.registrar_tally_envio('qa6:g', 'formQA-B', eb, 'sub-g', now(), '{"qa":true}',
    '{"nombre":"TEST QA Tally Fill","email":"test.qa.tally.fill@example.invalid","cargo":"Otro"}',
    '[{"label":"Tema","tipo":"INPUT_TEXT","valor":"B"}]'::jsonb, null, 'procesar');
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('g B pendiente conflictos',
    r->>'estado'='pendiente_revision', r::text);
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'g membresía B PENDIENTE A CONFIRMADO',
    (SELECT estado FROM epms.evento_speakers WHERE evento_id=eb AND speaker_id=s_fill)='PENDIENTE_CONTACTAR'
    AND (SELECT estado FROM epms.evento_speakers WHERE evento_id=ea AND speaker_id=s_fill)='CONFIRMADO', 'ok';
  r2 := epms._resolver_tally_envio_core(actor, (r->>'envio_id')::uuid, 'vincular', s_fill,
    '[{"campo":"cargo","decision":"equipo"}]'::jsonb, null, null);
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'g cargo global intacto VP',
    cargo='VP', cargo FROM epms.speakers WHERE id=s_fill;

  -- (h) formulario desconocido → asignar_evento
  r := epms.registrar_tally_envio('qa6:h', 'formX', NULL, 'sub-h', now(), '{"x":1}',
    '{"nombre":"TEST QA Tally Asign","email":"test.qa.tally.asign@example.invalid"}', '[]', null, 'desconocido');
  r2 := epms._resolver_tally_envio_core(actor, (r->>'envio_id')::uuid, 'asignar_evento', null, '[]'::jsonb, 'slug-asig-cccccc', ea);
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('h asignar_evento procesa',
    r2->>'estado' IN ('creado','pendiente_revision','auto_vinculado'), r2::text);

  -- (i) errores
  BEGIN
    PERFORM epms._resolver_tally_envio_core(actor, (SELECT id FROM epms.tally_envios WHERE clave='qa6:b'), 'vincular', s_fill, '[]', null, null);
    INSERT INTO qa_res(caso, ok, detalle) VALUES ('i envio_ya_resuelto', false, 'no falló');
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO qa_res(caso, ok, detalle) VALUES ('i envio_ya_resuelto', SQLERRM LIKE '%envio_ya_resuelto%', SQLERRM);
  END;
  BEGIN
    PERFORM epms._resolver_tally_envio_core(actor, (SELECT id FROM epms.tally_envios WHERE clave='qa6:c'), 'nope', null, '[]', null, null);
    INSERT INTO qa_res(caso, ok, detalle) VALUES ('i accion_invalida', false, 'no falló');
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO qa_res(caso, ok, detalle) VALUES ('i accion_invalida', SQLERRM LIKE '%accion_invalida%' OR SQLERRM LIKE '%envio_ya_resuelto%', SQLERRM);
  END;
  BEGIN
    PERFORM epms.resolver_tally_envio((SELECT id FROM epms.tally_envios WHERE clave='qa6:f'), 'rechazar');
    INSERT INTO qa_res(caso, ok, detalle) VALUES ('i wrapper sin auth no_autorizado', false, 'se ejecutó');
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO qa_res(caso, ok, detalle) VALUES ('i wrapper sin auth no_autorizado', SQLERRM LIKE '%no_autorizado%', SQLERRM);
  END;

  -- (j) fusión + toolkit_slug (colisión e herencia)
  INSERT INTO epms.speakers (nombre, fuente) VALUES ('TEST QA Tally Win', 'admin_manual') RETURNING id INTO s_win;
  INSERT INTO epms.speakers (nombre, fuente) VALUES ('TEST QA Tally Lose', 'admin_manual') RETURNING id INTO s_lose;
  INSERT INTO epms.evento_speakers (evento_id, speaker_id, estado, toolkit_slug)
  VALUES (ea, s_win, 'CONTACTADO', NULL);
  INSERT INTO epms.evento_speakers (evento_id, speaker_id, estado, toolkit_slug)
  VALUES (ea, s_lose, 'PENDIENTE_CONTACTAR', 'slug-lose-a-aaaaaa');
  INSERT INTO epms.evento_speakers (evento_id, speaker_id, estado, toolkit_slug)
  VALUES (eb, s_lose, 'PENDIENTE_CONTACTAR', 'slug-lose-b-bbbbbb');
  INSERT INTO epms.evento_speaker_gestiones (evento_id, speaker_id, tipo, nota, ocurrida_at, creado_por)
  VALUES (ea, s_win, 'otro', 'g-win', now(), NULL), (ea, s_lose, 'otro', 'g-lose', now(), NULL),
         (eb, s_lose, 'otro', 'g-lose-b', now(), NULL);
  INSERT INTO epms.tally_envios (clave, estado, speaker_id, evento_id, campos, respuestas, payload_raw)
  VALUES ('qa6:j-env', 'aceptado', s_lose, eb, '{}', '[]', '{}');
  r := epms._fusionar_speakers_core(actor, s_win, s_lose, '[]'::jsonb, NULL);
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('j fusión ok',
    (r->>'ok')::boolean IS TRUE AND r->>'ganador_id' = s_win::text, r::text);
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('j perdedor borrado',
    NOT EXISTS (SELECT 1 FROM epms.speakers WHERE id=s_lose), 'ok');
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'j membresía B en ganador + merge row',
    EXISTS (SELECT 1 FROM epms.evento_speakers WHERE evento_id=eb AND speaker_id=s_win)
    AND EXISTS (SELECT 1 FROM epms.speaker_cambios WHERE speaker_id=s_win AND ambito='merge' AND campo='fusion'), 'ok';
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'j una membresía en A',
    (SELECT count(*) FROM epms.evento_speakers WHERE evento_id=ea AND speaker_id=s_win)=1
    AND (SELECT estado FROM epms.evento_speakers WHERE evento_id=ea AND speaker_id=s_win)='CONTACTADO', 'ok';
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'j slug B transferido (sin colisión)',
    (SELECT toolkit_slug FROM epms.evento_speakers WHERE evento_id=eb AND speaker_id=s_win)='slug-lose-b-bbbbbb',
    (SELECT toolkit_slug FROM epms.evento_speakers WHERE evento_id=eb AND speaker_id=s_win);
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'j slug A heredado (ganador null)',
    (SELECT toolkit_slug FROM epms.evento_speakers WHERE evento_id=ea AND speaker_id=s_win)='slug-lose-a-aaaaaa',
    (SELECT toolkit_slug FROM epms.evento_speakers WHERE evento_id=ea AND speaker_id=s_win);
  INSERT INTO qa_res(caso, ok, detalle) SELECT 'j gestiones B en ganador',
    (SELECT count(*) FROM epms.evento_speaker_gestiones WHERE evento_id=eb AND speaker_id=s_win)=1, 'ok';

  -- bloqueo fusion
  BEGIN
    INSERT INTO epms.speakers (nombre, fuente) VALUES ('TEST QA Tally Block', 'admin_manual') RETURNING id INTO v_sp;
    INSERT INTO epms.toolkit_speakers (speaker_id) VALUES (v_sp);
    PERFORM epms._fusionar_speakers_core(actor, s_win, v_sp, '[]'::jsonb, NULL);
    INSERT INTO qa_res(caso, ok, detalle) VALUES ('j fusion_bloqueada', false, 'no falló');
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO qa_res(caso, ok, detalle) VALUES ('j fusion_bloqueada', SQLERRM LIKE '%fusion_bloqueada%', SQLERRM);
    DELETE FROM epms.toolkit_speakers WHERE speaker_id = v_sp;
    DELETE FROM epms.speakers WHERE id = v_sp;
  END;

  -- (k) privilegios
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('k wrappers authenticated',
    has_function_privilege('authenticated', 'epms.resolver_tally_envio(uuid, text, uuid, jsonb, text, uuid)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'epms.fusionar_speakers(uuid, uuid, jsonb, uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'epms.resolver_tally_envio(uuid, text, uuid, jsonb, text, uuid)', 'EXECUTE'), 'ok');
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('k cores y _procesar sin execute',
    NOT has_function_privilege('authenticated', 'epms._tally_procesar_envio(uuid, text)', 'EXECUTE')
    AND NOT has_function_privilege('service_role', 'epms._tally_procesar_envio(uuid, text)', 'EXECUTE')
    AND has_function_privilege('service_role', 'epms.registrar_tally_envio(text, text, uuid, text, timestamptz, jsonb, jsonb, jsonb, text, text)', 'EXECUTE'), 'ok');

  -- (l) agenda_publica: sin sesiones TEST (el nombre del evento TEST sí aparece en evento.nombre)
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('l agenda_publica sin sesiones TEST',
    jsonb_array_length(coalesce(epms.agenda_publica(ea, NULL, NULL)->'sesiones', '[]'::jsonb)) = 0, 'ok');

  -- (m) limpieza
  DELETE FROM epms.eventos WHERE id IN (ea, eb);
  DELETE FROM epms.speakers WHERE nombre LIKE 'TEST QA Tally%' OR email ILIKE 'test.qa.tally%@example.invalid';
  DELETE FROM epms.tally_envios WHERE clave LIKE 'qa6:%';
  DELETE FROM epms.eventos WHERE nombre LIKE 'TEST QA Tally%';
  INSERT INTO qa_res(caso, ok, detalle) VALUES ('m limpieza + e2e intactos',
    NOT EXISTS (SELECT 1 FROM epms.speakers WHERE nombre LIKE 'TEST QA Tally%' OR email ILIKE 'test.qa.tally%@example.invalid')
    AND NOT EXISTS (SELECT 1 FROM epms.tally_envios WHERE clave LIKE 'qa6:%')
    AND (SELECT count(*) FROM epms.speakers WHERE email ILIKE 'speaker.prueba.e2e%@example.invalid') = n_e2e0, 'ok');
END
$qa$;
SELECT n, caso, ok, detalle FROM qa_res ORDER BY n;

-- Verificación 1f (fuera del DO; solo conteos, sin PII):
-- SELECT count(*) AS envios_duplicado_legado FROM epms.tally_envios WHERE razon = 'duplicado_legado';
-- SELECT count(*) AS duplicados_sin_revisar FROM epms.tally_duplicados_pendientes WHERE revisado = false;
