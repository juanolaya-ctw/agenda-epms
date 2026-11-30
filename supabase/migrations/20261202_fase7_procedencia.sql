-- EPMS — Fase 7: procedencia de insumos (Tally / equipo) para Agenda, Sales y CS
-- NO aplicar en producción sin leer este encabezado.
-- NO ejecutar contra la base desde el repo: el owner lo corre en el SQL Editor.
-- El agente NUNCA ejecuta esto contra la BD.
--
-- Statements sueltos (sin BEGIN/COMMIT de transacción). DO blocks OK.
-- Idempotente donde aplica (IF NOT EXISTS, DROP POLICY IF EXISTS, CREATE OR REPLACE).
-- Rollback comentado al final.
--
-- Hotfix 1a (grants service_role Fase 5) y Fase 6 (20261201_fase6_revision_tally.sql)
-- ya están en prod — NO reaplicar ni editar esas migraciones. Esta migración solo
-- redefine _tally_procesar_envio y _resolver_tally_envio_core (CREATE OR REPLACE,
-- mismas firmas y retornos) añadiendo el snapshot de ficha previa.
--
-- Qué agrega
--   1) Índice parcial tally_envios (speaker_id, estado).
--   2) RLS SELECT adicional para Sales/CS en tally_envios y speaker_cambios
--      (speaker_cambios restringido a ambito='speaker' y campos de ficha / alta).
--      Se conservan agenda_select_*. Sales/CS NO acceden a gestiones.
--   3) Helper epms._tally_guardar_snapshot_prospeccion (solo desde funciones DEFINER).
--   4) _tally_procesar_envio / _resolver_tally_envio_core guardan en
--      evento_speakers.datos_prospeccion la ficha previa al fill (solo si estaba vacío).
--   5) RPC epms.insumos_procedencia_listado(p_speaker_ids uuid[]).

-- ═══════════════════════════════════════════════════════════════════════════
-- a) Índice
-- ═══════════════════════════════════════════════════════════════════════════
CREATE INDEX IF NOT EXISTS idx_tally_envios_speaker_estado
  ON epms.tally_envios (speaker_id, estado)
  WHERE speaker_id IS NOT NULL;

-- ═══════════════════════════════════════════════════════════════════════════
-- b) RLS: lectura Sales/CS (se mantienen las políticas agenda_select_*)
-- ═══════════════════════════════════════════════════════════════════════════
DROP POLICY IF EXISTS "sales_cs_select_tally_envios" ON epms.tally_envios;
CREATE POLICY "sales_cs_select_tally_envios"
  ON epms.tally_envios
  FOR SELECT TO authenticated
  USING (epms.mi_area() IN ('Sales', 'CS'));

DROP POLICY IF EXISTS "sales_cs_select_speaker_cambios" ON epms.speaker_cambios;
CREATE POLICY "sales_cs_select_speaker_cambios"
  ON epms.speaker_cambios
  FOR SELECT TO authenticated
  USING (
    epms.mi_area() IN ('Sales', 'CS')
    AND ambito = 'speaker'
    AND (
      campo = 'alta'
      OR campo IN (
        'nombre', 'cargo', 'empresa', 'email', 'pais', 'ciudad', 'telefono',
        'linkedin_url', 'foto_url', 'bio', 'tipo_documento', 'numero_documento',
        'email_secundario'
      )
    )
  );

GRANT SELECT ON epms.tally_envios TO authenticated;
REVOKE ALL ON epms.tally_envios FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON epms.tally_envios FROM authenticated;

GRANT SELECT ON epms.speaker_cambios TO authenticated;
REVOKE ALL ON epms.speaker_cambios FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON epms.speaker_cambios FROM authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- c) Helper: snapshot de ficha previa en evento_speakers.datos_prospeccion
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION epms._tally_guardar_snapshot_prospeccion(
  p_evento_id uuid,
  p_speaker_id uuid,
  p_snap jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = epms, pg_temp
AS $$
BEGIN
  IF p_snap IS NULL
     OR jsonb_typeof(p_snap) <> 'object'
     OR p_snap = '{}'::jsonb THEN
    RETURN;
  END IF;

  UPDATE epms.evento_speakers
  SET datos_prospeccion = p_snap
  WHERE evento_id = p_evento_id
    AND speaker_id = p_speaker_id
    AND (datos_prospeccion IS NULL OR datos_prospeccion = '{}'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION epms._tally_guardar_snapshot_prospeccion(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- d) _tally_procesar_envio (cuerpo Fase 6 + snapshot previo al fill)
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION epms._tally_procesar_envio(
  p_envio_id uuid,
  p_toolkit_slug text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = epms, pg_temp
AS $$
DECLARE
  v_envio epms.tally_envios%ROWTYPE;
  v_campos jsonb;
  v_nombre text;
  v_email text;
  v_empresa text;
  v_speaker_id uuid;
  v_email_match uuid;
  v_estado text;
  v_razon text;
  v_confianza text;
  v_candidatos jsonb := '[]'::jsonb;
  v_conflictos jsonb := '[]'::jsonb;
  v_speaker_creado boolean := false;
  v_cand_count int := 0;
  v_cand_razon text;
  v_nombre_norm text;
  v_empresa_norm text;
  v_sp epms.speakers%ROWTYPE;
  v_sp_nombre_norm text;
  v_campo text;
  v_val_tally text;
  v_val_hub text;
  v_hub_cmp text;
  v_tal_cmp text;
  v_fill jsonb := '{}'::jsonb;
  v_evento_id uuid;
  v_snap_prev jsonb := NULL;
BEGIN
  SELECT * INTO v_envio
  FROM epms.tally_envios
  WHERE id = p_envio_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'envio_no_encontrado';
  END IF;

  v_campos := coalesce(v_envio.campos, '{}'::jsonb);
  v_evento_id := v_envio.evento_id;
  v_nombre := nullif(btrim(coalesce(v_campos->>'nombre', '')), '');
  v_email := nullif(lower(btrim(coalesce(v_campos->>'email', ''))), '');
  v_empresa := nullif(btrim(coalesce(v_campos->>'empresa', '')), '');

  IF v_evento_id IS NULL OR v_nombre IS NULL OR v_email IS NULL THEN
    UPDATE epms.tally_envios
    SET
      estado = 'invalido',
      razon = 'payload_invalido',
      confianza = NULL,
      procesado_at = now()
    WHERE id = p_envio_id;

    RETURN jsonb_build_object(
      'envio_id', p_envio_id,
      'estado', 'invalido',
      'razon', 'payload_invalido',
      'speaker_id', NULL,
      'evento_id', v_evento_id,
      'replay', false,
      'speaker_creado', false
    );
  END IF;

  PERFORM set_config('epms.cambio_origen', 'tally', true);
  PERFORM set_config('epms.tally_envio_id', p_envio_id::text, true);

  v_nombre_norm := epms.normalizar_texto_match(v_nombre);
  v_empresa_norm := epms.normalizar_texto_match(v_empresa);

  SELECT s.id INTO v_email_match
  FROM epms.speakers s
  WHERE s.email IS NOT NULL
    AND lower(btrim(s.email)) = v_email
  LIMIT 1;

  SELECT
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'speaker_id', x.id,
          'razon', x.razon_match
        )
        ORDER BY x.razon_match, x.id
      ) FILTER (WHERE x.rn <= 5),
      '[]'::jsonb
    ),
    count(*)::int,
    CASE
      WHEN count(*) >= 2 THEN 'multiples_candidatos'
      WHEN count(*) = 1 AND bool_or(x.razon_match = 'nombre+empresa') THEN 'nombre+empresa'
      WHEN count(*) = 1 THEN 'nombre_solo'
      ELSE NULL
    END
  INTO v_candidatos, v_cand_count, v_cand_razon
  FROM (
    SELECT
      s.id,
      CASE
        WHEN v_empresa_norm IS NOT NULL
          AND epms.normalizar_texto_match(s.empresa) IS NOT DISTINCT FROM v_empresa_norm
        THEN 'nombre+empresa'
        ELSE 'nombre_solo'
      END AS razon_match,
      row_number() OVER (
        ORDER BY
          CASE
            WHEN v_empresa_norm IS NOT NULL
              AND epms.normalizar_texto_match(s.empresa) IS NOT DISTINCT FROM v_empresa_norm
            THEN 0 ELSE 1
          END,
          s.id
      ) AS rn
    FROM epms.speakers s
    WHERE epms.normalizar_texto_match(s.nombre) IS NOT DISTINCT FROM v_nombre_norm
      AND (v_email_match IS NULL OR s.id IS DISTINCT FROM v_email_match)
  ) x;

  IF v_email_match IS NOT NULL THEN
    -- ── Vinculación por email exacto (igual Fase 5) ──────────────────────
    v_speaker_id := v_email_match;
    SELECT * INTO v_sp FROM epms.speakers WHERE id = v_speaker_id;

    FOREACH v_campo IN ARRAY ARRAY[
      'telefono',
      'linkedin_url',
      'tipo_documento',
      'numero_documento',
      'pais',
      'ciudad',
      'cargo',
      'empresa',
      'email_secundario',
      'foto_url'
    ]
    LOOP
      v_val_tally := nullif(btrim(coalesce(v_campos->>v_campo, '')), '');
      IF v_val_tally IS NULL THEN
        CONTINUE;
      END IF;

      EXECUTE format('SELECT ($1).%I', v_campo)
        INTO v_val_hub
        USING v_sp;

      IF v_val_hub IS NULL OR btrim(v_val_hub) = '' THEN
        v_fill := v_fill || jsonb_build_object(v_campo, v_val_tally);
        CONTINUE;
      END IF;

      IF v_campo = 'foto_url' THEN
        CONTINUE;
      END IF;

      IF v_campo = 'telefono' THEN
        v_hub_cmp := regexp_replace(v_val_hub, '[^0-9]', '', 'g');
        v_tal_cmp := regexp_replace(v_val_tally, '[^0-9]', '', 'g');
      ELSIF v_campo IN ('linkedin_url', 'email_secundario') THEN
        v_hub_cmp := lower(btrim(v_val_hub));
        v_hub_cmp := regexp_replace(v_hub_cmp, '/+$', '');
        v_tal_cmp := lower(btrim(v_val_tally));
        v_tal_cmp := regexp_replace(v_tal_cmp, '/+$', '');
      ELSE
        v_hub_cmp := epms.normalizar_texto_match(v_val_hub);
        v_tal_cmp := epms.normalizar_texto_match(v_val_tally);
      END IF;

      IF v_hub_cmp IS DISTINCT FROM v_tal_cmp THEN
        v_conflictos := v_conflictos || jsonb_build_array(
          jsonb_build_object(
            'campo', v_campo,
            'valor_actual', v_val_hub,
            'valor_tally', v_val_tally
          )
        );
      END IF;
    END LOOP;

    v_sp_nombre_norm := epms.normalizar_texto_match(v_sp.nombre);

    IF v_cand_count > 0 AND v_sp_nombre_norm IS DISTINCT FROM v_nombre_norm THEN
      -- email de A + nombre de B: no rellenar vacíos (datos podrían ser de otra persona)
      v_estado := 'pendiente_revision';
      v_razon := 'email_otra_persona';
    ELSE
      -- Fase 7: snapshot de la ficha ANTES de rellenar vacíos (procedencia)
      v_snap_prev := jsonb_strip_nulls(jsonb_build_object(
          'nombre', nullif(btrim(coalesce(v_sp.nombre, '')), ''),
          'empresa', nullif(btrim(coalesce(v_sp.empresa, '')), ''),
          'cargo', nullif(btrim(coalesce(v_sp.cargo, '')), ''),
          'pais', nullif(btrim(coalesce(v_sp.pais, '')), ''),
          'email', nullif(btrim(coalesce(v_sp.email, '')), ''),
          'telefono', nullif(btrim(coalesce(v_sp.telefono, '')), ''),
          'linkedin_url', nullif(btrim(coalesce(v_sp.linkedin_url, '')), ''),
          'foto_url', nullif(btrim(coalesce(v_sp.foto_url, '')), ''),
          'ciudad', nullif(btrim(coalesce(v_sp.ciudad, '')), '')
        ));

      IF v_fill <> '{}'::jsonb THEN
        UPDATE epms.speakers s SET
          telefono = CASE
            WHEN v_fill ? 'telefono' AND (s.telefono IS NULL OR btrim(s.telefono) = '')
            THEN v_fill->>'telefono' ELSE s.telefono END,
          linkedin_url = CASE
            WHEN v_fill ? 'linkedin_url' AND (s.linkedin_url IS NULL OR btrim(s.linkedin_url) = '')
            THEN v_fill->>'linkedin_url' ELSE s.linkedin_url END,
          tipo_documento = CASE
            WHEN v_fill ? 'tipo_documento' AND (s.tipo_documento IS NULL OR btrim(s.tipo_documento) = '')
            THEN v_fill->>'tipo_documento' ELSE s.tipo_documento END,
          numero_documento = CASE
            WHEN v_fill ? 'numero_documento' AND (s.numero_documento IS NULL OR btrim(s.numero_documento) = '')
            THEN v_fill->>'numero_documento' ELSE s.numero_documento END,
          pais = CASE
            WHEN v_fill ? 'pais' AND (s.pais IS NULL OR btrim(s.pais) = '')
            THEN v_fill->>'pais' ELSE s.pais END,
          ciudad = CASE
            WHEN v_fill ? 'ciudad' AND (s.ciudad IS NULL OR btrim(s.ciudad) = '')
            THEN v_fill->>'ciudad' ELSE s.ciudad END,
          cargo = CASE
            WHEN v_fill ? 'cargo' AND (s.cargo IS NULL OR btrim(s.cargo) = '')
            THEN v_fill->>'cargo' ELSE s.cargo END,
          empresa = CASE
            WHEN v_fill ? 'empresa' AND (s.empresa IS NULL OR btrim(s.empresa) = '')
            THEN v_fill->>'empresa' ELSE s.empresa END,
          email_secundario = CASE
            WHEN v_fill ? 'email_secundario' AND (s.email_secundario IS NULL OR btrim(s.email_secundario) = '')
            THEN v_fill->>'email_secundario' ELSE s.email_secundario END,
          foto_url = CASE
            WHEN v_fill ? 'foto_url' AND (s.foto_url IS NULL OR btrim(s.foto_url) = '')
            THEN v_fill->>'foto_url' ELSE s.foto_url END
        WHERE s.id = v_speaker_id;
      END IF;

      IF jsonb_array_length(v_conflictos) > 0 THEN
        v_estado := 'pendiente_revision';
        v_razon := 'email_exacto_con_conflictos';
      ELSE
        v_estado := 'auto_vinculado';
        v_razon := 'email_exacto';
      END IF;
    END IF;

  ELSIF v_cand_count > 0 THEN
    -- ── Fase 6: candidatos por nombre → cola, SIN crear speaker ──────────
    v_speaker_id := NULL;
    v_speaker_creado := false;
    v_estado := 'pendiente_revision';
    v_razon := coalesce(v_cand_razon, 'nombre_solo');
    v_confianza := epms._tally_confianza_de_razon(v_razon);

    UPDATE epms.tally_envios
    SET
      speaker_id = NULL,
      evento_id = v_evento_id,
      estado = v_estado,
      razon = v_razon,
      confianza = v_confianza,
      candidatos = v_candidatos,
      conflictos = NULL,
      procesado_at = now()
    WHERE id = p_envio_id;

    RETURN jsonb_build_object(
      'envio_id', p_envio_id,
      'estado', v_estado,
      'razon', v_razon,
      'speaker_id', NULL,
      'evento_id', v_evento_id,
      'replay', false,
      'speaker_creado', false
    );

  ELSE
    -- ── Sin email ni candidatos: crear speaker (como Fase 5) ─────────────
    BEGIN
      INSERT INTO epms.speakers (
        nombre,
        email,
        telefono,
        linkedin_url,
        tipo_documento,
        numero_documento,
        pais,
        ciudad,
        cargo,
        empresa,
        email_secundario,
        foto_url,
        fuente
      ) VALUES (
        v_nombre,
        v_email,
        nullif(btrim(coalesce(v_campos->>'telefono', '')), ''),
        nullif(btrim(coalesce(v_campos->>'linkedin_url', '')), ''),
        nullif(btrim(coalesce(v_campos->>'tipo_documento', '')), ''),
        nullif(btrim(coalesce(v_campos->>'numero_documento', '')), ''),
        nullif(btrim(coalesce(v_campos->>'pais', '')), ''),
        nullif(btrim(coalesce(v_campos->>'ciudad', '')), ''),
        nullif(btrim(coalesce(v_campos->>'cargo', '')), ''),
        nullif(btrim(coalesce(v_campos->>'empresa', '')), ''),
        nullif(btrim(coalesce(v_campos->>'email_secundario', '')), ''),
        nullif(btrim(coalesce(v_campos->>'foto_url', '')), ''),
        'tally'
      )
      RETURNING id INTO v_speaker_id;
      v_speaker_creado := true;
      v_estado := 'creado';
      v_razon := 'sin_coincidencia';
    EXCEPTION
      WHEN unique_violation THEN
        SELECT s.id INTO v_email_match
        FROM epms.speakers s
        WHERE s.email IS NOT NULL
          AND lower(btrim(s.email)) = v_email
        LIMIT 1;
        IF v_email_match IS NULL THEN
          RAISE;
        END IF;
        v_speaker_id := v_email_match;
        v_speaker_creado := false;
        v_estado := 'auto_vinculado';
        v_razon := 'email_exacto';
    END;
  END IF;

  -- Membresía + gestión solo cuando hay speaker_id
  INSERT INTO epms.evento_speakers (evento_id, speaker_id, estado, toolkit_slug)
  VALUES (
    v_evento_id,
    v_speaker_id,
    'PENDIENTE_CONTACTAR',
    CASE
      WHEN v_speaker_creado THEN nullif(btrim(coalesce(p_toolkit_slug, '')), '')
      ELSE NULL
    END
  )
  ON CONFLICT (evento_id, speaker_id) DO NOTHING;

  IF v_estado IN ('auto_vinculado', 'creado') THEN
    UPDATE epms.evento_speakers
    SET tally_envio_aceptado_id = p_envio_id
    WHERE evento_id = v_evento_id
      AND speaker_id = v_speaker_id;
  END IF;

  IF v_snap_prev IS NOT NULL AND v_speaker_id IS NOT NULL THEN
    PERFORM epms._tally_guardar_snapshot_prospeccion(
      v_evento_id, v_speaker_id, v_snap_prev
    );
  END IF;

  BEGIN
    INSERT INTO epms.evento_speaker_gestiones (
      evento_id,
      speaker_id,
      tipo,
      nota,
      ocurrida_at,
      creado_por,
      tally_envio_id
    ) VALUES (
      v_evento_id,
      v_speaker_id,
      'otro',
      'Formulario Tally recibido',
      coalesce(v_envio.submitted_at, now()),
      NULL,
      p_envio_id
    );
  EXCEPTION
    WHEN unique_violation THEN
      NULL;
  END;

  v_confianza := epms._tally_confianza_de_razon(v_razon);

  UPDATE epms.tally_envios
  SET
    speaker_id = v_speaker_id,
    evento_id = v_evento_id,
    estado = v_estado,
    razon = v_razon,
    confianza = v_confianza,
    candidatos = CASE WHEN v_cand_count > 0 THEN v_candidatos ELSE NULL END,
    conflictos = CASE
      WHEN jsonb_array_length(v_conflictos) > 0 THEN v_conflictos
      ELSE NULL
    END,
    procesado_at = now()
  WHERE id = p_envio_id;

  RETURN jsonb_build_object(
    'envio_id', p_envio_id,
    'estado', v_estado,
    'razon', v_razon,
    'speaker_id', v_speaker_id,
    'evento_id', v_evento_id,
    'replay', false,
    'speaker_creado', v_speaker_creado
  );
END;
$$;

REVOKE ALL ON FUNCTION epms._tally_procesar_envio(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- e) _resolver_tally_envio_core (cuerpo Fase 6 + snapshot previo en vincular)
--    crear_nuevo no guarda snapshot (speaker recién creado, sin ficha previa).
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION epms._resolver_tally_envio_core(
  p_actor uuid,
  p_envio_id uuid,
  p_accion text,
  p_speaker_id uuid DEFAULT NULL,
  p_decisiones jsonb DEFAULT '[]'::jsonb,
  p_toolkit_slug text DEFAULT NULL,
  p_evento_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = epms, pg_temp
AS $$
DECLARE
  v_envio epms.tally_envios%ROWTYPE;
  v_campos jsonb;
  v_sp epms.speakers%ROWTYPE;
  v_destino uuid;
  v_accion text;
  v_campo text;
  v_val_tally text;
  v_val_hub text;
  v_dec jsonb;
  v_decision text;
  v_valor_manual text;
  v_permitidos text[] := ARRAY[
    'telefono', 'linkedin_url', 'tipo_documento', 'numero_documento',
    'pais', 'ciudad', 'cargo', 'empresa', 'email_secundario', 'foto_url',
    'email', 'nombre'
  ];
  v_whitelist text[] := ARRAY[
    'telefono', 'linkedin_url', 'tipo_documento', 'numero_documento',
    'pais', 'ciudad', 'cargo', 'empresa', 'email_secundario', 'foto_url'
  ];
  v_set jsonb := '{}'::jsonb;
  v_campos_aplicados text[] := ARRAY[]::text[];
  v_aviso text := NULL;
  v_email_tally text;
  v_email_otro uuid;
  v_nombre_tally text;
  v_resolucion jsonb;
  v_snap_prev jsonb := NULL;
BEGIN
  v_accion := lower(btrim(coalesce(p_accion, '')));

  IF v_accion NOT IN ('vincular', 'crear_nuevo', 'rechazar', 'asignar_evento') THEN
    RAISE EXCEPTION 'accion_invalida';
  END IF;

  SELECT * INTO v_envio
  FROM epms.tally_envios
  WHERE id = p_envio_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'envio_no_encontrado';
  END IF;

  IF v_envio.estado NOT IN ('pendiente_revision', 'formulario_desconocido') THEN
    RAISE EXCEPTION 'envio_ya_resuelto';
  END IF;

  PERFORM set_config('epms.cambio_origen', 'tally', true);
  PERFORM set_config('epms.tally_envio_id', p_envio_id::text, true);

  v_campos := coalesce(v_envio.campos, '{}'::jsonb);
  v_email_tally := nullif(lower(btrim(coalesce(v_campos->>'email', ''))), '');
  v_nombre_tally := nullif(btrim(coalesce(v_campos->>'nombre', '')), '');

  -- ── asignar_evento ───────────────────────────────────────────────────────
  IF v_accion = 'asignar_evento' THEN
    IF v_envio.estado IS DISTINCT FROM 'formulario_desconocido' THEN
      RAISE EXCEPTION 'accion_invalida';
    END IF;
    IF p_evento_id IS NULL THEN
      RAISE EXCEPTION 'evento_requerido';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM epms.eventos e WHERE e.id = p_evento_id) THEN
      RAISE EXCEPTION 'evento_requerido';
    END IF;

    UPDATE epms.tally_envios
    SET
      evento_id = p_evento_id,
      estado = 'recibido',
      razon = NULL,
      confianza = NULL,
      procesado_at = NULL,
      resuelto_por = p_actor,
      resuelto_at = now(),
      resolucion = jsonb_build_object(
        'accion', 'asignar_evento',
        'evento_id', p_evento_id
      )
    WHERE id = p_envio_id;

    RETURN epms._tally_procesar_envio(p_envio_id, p_toolkit_slug);
  END IF;

  -- ── rechazar ─────────────────────────────────────────────────────────────
  IF v_accion = 'rechazar' THEN
    v_resolucion := jsonb_build_object(
      'accion', 'rechazar',
      'campos_aplicados', '[]'::jsonb
    );

    UPDATE epms.tally_envios
    SET
      estado = 'rechazado',
      resuelto_por = p_actor,
      resuelto_at = now(),
      resolucion = v_resolucion
    WHERE id = p_envio_id;

    RETURN jsonb_build_object(
      'envio_id', p_envio_id,
      'estado', 'rechazado',
      'speaker_id', v_envio.speaker_id,
      'campos_aplicados', '[]'::jsonb
    );
  END IF;

  -- ── crear_nuevo ──────────────────────────────────────────────────────────
  IF v_accion = 'crear_nuevo' THEN
    IF v_envio.evento_id IS NULL THEN
      RAISE EXCEPTION 'evento_requerido';
    END IF;

    IF v_envio.speaker_id IS NOT NULL THEN
      v_destino := v_envio.speaker_id;
    ELSE
      IF v_nombre_tally IS NULL THEN
        RAISE EXCEPTION 'speaker_requerido';
      END IF;
      BEGIN
        INSERT INTO epms.speakers (
          nombre, email, telefono, linkedin_url, tipo_documento, numero_documento,
          pais, ciudad, cargo, empresa, email_secundario, foto_url, fuente
        ) VALUES (
          v_nombre_tally,
          v_email_tally,
          nullif(btrim(coalesce(v_campos->>'telefono', '')), ''),
          nullif(btrim(coalesce(v_campos->>'linkedin_url', '')), ''),
          nullif(btrim(coalesce(v_campos->>'tipo_documento', '')), ''),
          nullif(btrim(coalesce(v_campos->>'numero_documento', '')), ''),
          nullif(btrim(coalesce(v_campos->>'pais', '')), ''),
          nullif(btrim(coalesce(v_campos->>'ciudad', '')), ''),
          nullif(btrim(coalesce(v_campos->>'cargo', '')), ''),
          nullif(btrim(coalesce(v_campos->>'empresa', '')), ''),
          nullif(btrim(coalesce(v_campos->>'email_secundario', '')), ''),
          nullif(btrim(coalesce(v_campos->>'foto_url', '')), ''),
          'tally'
        )
        RETURNING id INTO v_destino;
        v_campos_aplicados := array_append(v_campos_aplicados, 'alta');
      EXCEPTION
        WHEN unique_violation THEN
          RAISE EXCEPTION 'email_ya_existe';
      END;
    END IF;

    INSERT INTO epms.evento_speakers (evento_id, speaker_id, estado, toolkit_slug)
    VALUES (
      v_envio.evento_id,
      v_destino,
      'PENDIENTE_CONTACTAR',
      CASE
        WHEN v_envio.speaker_id IS NULL
        THEN nullif(btrim(coalesce(p_toolkit_slug, '')), '')
        ELSE NULL
      END
    )
    ON CONFLICT (evento_id, speaker_id) DO NOTHING;

    UPDATE epms.evento_speakers
    SET tally_envio_aceptado_id = p_envio_id
    WHERE evento_id = v_envio.evento_id
      AND speaker_id = v_destino;

    BEGIN
      INSERT INTO epms.evento_speaker_gestiones (
        evento_id, speaker_id, tipo, nota, ocurrida_at, creado_por, tally_envio_id
      ) VALUES (
        v_envio.evento_id,
        v_destino,
        'otro',
        'Formulario Tally aceptado (crear_nuevo)',
        coalesce(v_envio.submitted_at, now()),
        p_actor,
        p_envio_id
      );
    EXCEPTION
      WHEN unique_violation THEN
        NULL;
    END;

    v_resolucion := jsonb_build_object(
      'accion', 'crear_nuevo',
      'speaker_id', v_destino,
      'campos_aplicados', to_jsonb(v_campos_aplicados)
    );

    UPDATE epms.tally_envios
    SET
      estado = 'aceptado',
      speaker_id = v_destino,
      resuelto_por = p_actor,
      resuelto_at = now(),
      resolucion = v_resolucion
    WHERE id = p_envio_id;

    RETURN jsonb_build_object(
      'envio_id', p_envio_id,
      'estado', 'aceptado',
      'speaker_id', v_destino,
      'campos_aplicados', to_jsonb(v_campos_aplicados)
    );
  END IF;

  -- ── vincular ─────────────────────────────────────────────────────────────
  IF v_accion = 'vincular' THEN
    v_destino := coalesce(p_speaker_id, v_envio.speaker_id);
    IF v_destino IS NULL THEN
      RAISE EXCEPTION 'speaker_requerido';
    END IF;
    IF v_envio.evento_id IS NULL THEN
      RAISE EXCEPTION 'evento_requerido';
    END IF;

    IF v_envio.speaker_id IS NOT NULL
       AND p_speaker_id IS NOT NULL
       AND v_envio.speaker_id IS DISTINCT FROM p_speaker_id THEN
      RAISE EXCEPTION 'requiere_fusion';
    END IF;

    SELECT * INTO v_sp
    FROM epms.speakers
    WHERE id = v_destino
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'speaker_requerido';
    END IF;

    -- Fase 7: snapshot de la ficha ANTES de cualquier UPDATE (procedencia)
    v_snap_prev := jsonb_strip_nulls(jsonb_build_object(
        'nombre', nullif(btrim(coalesce(v_sp.nombre, '')), ''),
        'empresa', nullif(btrim(coalesce(v_sp.empresa, '')), ''),
        'cargo', nullif(btrim(coalesce(v_sp.cargo, '')), ''),
        'pais', nullif(btrim(coalesce(v_sp.pais, '')), ''),
        'email', nullif(btrim(coalesce(v_sp.email, '')), ''),
        'telefono', nullif(btrim(coalesce(v_sp.telefono, '')), ''),
        'linkedin_url', nullif(btrim(coalesce(v_sp.linkedin_url, '')), ''),
        'foto_url', nullif(btrim(coalesce(v_sp.foto_url, '')), ''),
        'ciudad', nullif(btrim(coalesce(v_sp.ciudad, '')), '')
      ));

    -- Validar decisiones: solo whitelist + email + nombre
    IF p_decisiones IS NOT NULL AND jsonb_typeof(p_decisiones) = 'array' THEN
      FOR v_dec IN SELECT * FROM jsonb_array_elements(p_decisiones)
      LOOP
        v_campo := nullif(btrim(coalesce(v_dec->>'campo', '')), '');
        IF v_campo IS NULL OR NOT (v_campo = ANY (v_permitidos)) THEN
          RAISE EXCEPTION 'campo_no_permitido';
        END IF;
      END LOOP;
    END IF;

    -- Fill vacíos desde whitelist
    FOREACH v_campo IN ARRAY v_whitelist
    LOOP
      v_val_tally := nullif(btrim(coalesce(v_campos->>v_campo, '')), '');
      IF v_val_tally IS NULL THEN
        CONTINUE;
      END IF;
      EXECUTE format('SELECT ($1).%I', v_campo) INTO v_val_hub USING v_sp;
      IF v_val_hub IS NULL OR btrim(v_val_hub) = '' THEN
        v_set := v_set || jsonb_build_object(v_campo, v_val_tally);
      END IF;
    END LOOP;

    -- Email: fill si destino vacío y no lo tiene otra persona
    IF (v_sp.email IS NULL OR btrim(v_sp.email) = '') AND v_email_tally IS NOT NULL THEN
      SELECT s.id INTO v_email_otro
      FROM epms.speakers s
      WHERE s.email IS NOT NULL
        AND lower(btrim(s.email)) = v_email_tally
        AND s.id IS DISTINCT FROM v_destino
      LIMIT 1;
      IF v_email_otro IS NULL THEN
        v_set := v_set || jsonb_build_object('email', v_email_tally);
      ELSE
        v_aviso := 'email_de_otra_persona';
      END IF;
    END IF;

    -- Decisiones: equipo=no-op; tally=desde campos; manual=valor
    -- nombre solo cambia con decision=manual
    IF p_decisiones IS NOT NULL AND jsonb_typeof(p_decisiones) = 'array' THEN
      FOR v_dec IN SELECT * FROM jsonb_array_elements(p_decisiones)
      LOOP
        v_campo := btrim(v_dec->>'campo');
        v_decision := lower(btrim(coalesce(v_dec->>'decision', '')));
        IF v_decision = 'equipo' THEN
          CONTINUE;
        ELSIF v_decision = 'tally' THEN
          IF v_campo = 'nombre' THEN
            CONTINUE; -- nombre solo via manual
          END IF;
          v_val_tally := nullif(btrim(coalesce(v_campos->>v_campo, '')), '');
          IF v_val_tally IS NOT NULL THEN
            IF v_campo = 'email' THEN
              v_val_tally := lower(v_val_tally);
              SELECT s.id INTO v_email_otro
              FROM epms.speakers s
              WHERE s.email IS NOT NULL
                AND lower(btrim(s.email)) = v_val_tally
                AND s.id IS DISTINCT FROM v_destino
              LIMIT 1;
              IF v_email_otro IS NOT NULL THEN
                v_aviso := 'email_de_otra_persona';
                CONTINUE;
              END IF;
            END IF;
            v_set := v_set || jsonb_build_object(v_campo, v_val_tally);
          END IF;
        ELSIF v_decision = 'manual' THEN
          v_valor_manual := nullif(btrim(coalesce(v_dec->>'valor', '')), '');
          IF v_campo = 'email' AND v_valor_manual IS NOT NULL THEN
            v_valor_manual := lower(v_valor_manual);
            SELECT s.id INTO v_email_otro
            FROM epms.speakers s
            WHERE s.email IS NOT NULL
              AND lower(btrim(s.email)) = v_valor_manual
              AND s.id IS DISTINCT FROM v_destino
            LIMIT 1;
            IF v_email_otro IS NOT NULL THEN
              v_aviso := 'email_de_otra_persona';
              CONTINUE;
            END IF;
          END IF;
          IF v_valor_manual IS NOT NULL OR v_campo = 'nombre' THEN
            -- nombre manual puede ser el valor; si null no pisa
            IF v_valor_manual IS NOT NULL THEN
              v_set := v_set || jsonb_build_object(v_campo, v_valor_manual);
            END IF;
          END IF;
        ELSE
          RAISE EXCEPTION 'accion_invalida';
        END IF;
      END LOOP;
    END IF;

    IF v_set <> '{}'::jsonb THEN
      BEGIN
        UPDATE epms.speakers s SET
          nombre = CASE WHEN v_set ? 'nombre' THEN v_set->>'nombre' ELSE s.nombre END,
          email = CASE WHEN v_set ? 'email' THEN v_set->>'email' ELSE s.email END,
          telefono = CASE WHEN v_set ? 'telefono' THEN v_set->>'telefono' ELSE s.telefono END,
          linkedin_url = CASE WHEN v_set ? 'linkedin_url' THEN v_set->>'linkedin_url' ELSE s.linkedin_url END,
          tipo_documento = CASE WHEN v_set ? 'tipo_documento' THEN v_set->>'tipo_documento' ELSE s.tipo_documento END,
          numero_documento = CASE WHEN v_set ? 'numero_documento' THEN v_set->>'numero_documento' ELSE s.numero_documento END,
          pais = CASE WHEN v_set ? 'pais' THEN v_set->>'pais' ELSE s.pais END,
          ciudad = CASE WHEN v_set ? 'ciudad' THEN v_set->>'ciudad' ELSE s.ciudad END,
          cargo = CASE WHEN v_set ? 'cargo' THEN v_set->>'cargo' ELSE s.cargo END,
          empresa = CASE WHEN v_set ? 'empresa' THEN v_set->>'empresa' ELSE s.empresa END,
          email_secundario = CASE WHEN v_set ? 'email_secundario' THEN v_set->>'email_secundario' ELSE s.email_secundario END,
          foto_url = CASE WHEN v_set ? 'foto_url' THEN v_set->>'foto_url' ELSE s.foto_url END
        WHERE s.id = v_destino;
      EXCEPTION
        WHEN unique_violation THEN
          RAISE EXCEPTION 'email_ya_existe';
      END;

      SELECT coalesce(array_agg(k), ARRAY[]::text[])
      INTO v_campos_aplicados
      FROM jsonb_object_keys(v_set) AS k;
    END IF;

    INSERT INTO epms.evento_speakers (evento_id, speaker_id, estado)
    VALUES (v_envio.evento_id, v_destino, 'PENDIENTE_CONTACTAR')
    ON CONFLICT (evento_id, speaker_id) DO NOTHING;

    UPDATE epms.evento_speakers
    SET tally_envio_aceptado_id = p_envio_id
    WHERE evento_id = v_envio.evento_id
      AND speaker_id = v_destino;

    IF v_snap_prev IS NOT NULL THEN
      PERFORM epms._tally_guardar_snapshot_prospeccion(
        v_envio.evento_id, v_destino, v_snap_prev
      );
    END IF;

    BEGIN
      INSERT INTO epms.evento_speaker_gestiones (
        evento_id, speaker_id, tipo, nota, ocurrida_at, creado_por, tally_envio_id
      ) VALUES (
        v_envio.evento_id,
        v_destino,
        'otro',
        'Formulario Tally aceptado (vincular)',
        coalesce(v_envio.submitted_at, now()),
        p_actor,
        p_envio_id
      );
    EXCEPTION
      WHEN unique_violation THEN
        NULL;
    END;

    v_resolucion := jsonb_build_object(
      'accion', 'vincular',
      'speaker_id', v_destino,
      'decisiones', coalesce(p_decisiones, '[]'::jsonb),
      'campos_aplicados', to_jsonb(v_campos_aplicados)
    );
    IF v_aviso IS NOT NULL THEN
      v_resolucion := v_resolucion || jsonb_build_object('aviso', v_aviso);
    END IF;

    UPDATE epms.tally_envios
    SET
      estado = 'aceptado',
      speaker_id = v_destino,
      resuelto_por = p_actor,
      resuelto_at = now(),
      resolucion = v_resolucion
    WHERE id = p_envio_id;

    RETURN jsonb_build_object(
      'envio_id', p_envio_id,
      'estado', 'aceptado',
      'speaker_id', v_destino,
      'campos_aplicados', to_jsonb(v_campos_aplicados)
    ) || CASE
      WHEN v_aviso IS NOT NULL THEN jsonb_build_object('aviso', v_aviso)
      ELSE '{}'::jsonb
    END;
  END IF;

  RAISE EXCEPTION 'accion_invalida';
END;
$$;

REVOKE ALL ON FUNCTION epms._resolver_tally_envio_core(
  uuid, uuid, text, uuid, jsonb, text, uuid
) FROM PUBLIC, anon, authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- f) RPC insumos_procedencia_listado
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION epms.insumos_procedencia_listado(p_speaker_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = epms, pg_temp
AS $$
BEGIN
  IF epms.mi_area() IS NULL OR epms.mi_area() NOT IN ('Agenda', 'Sales', 'CS') THEN
    RAISE EXCEPTION 'no_autorizado';
  END IF;

  RETURN jsonb_build_object(
    'cambios', (
      SELECT coalesce(jsonb_agg(
        jsonb_build_object(
          'id', t.id,
          'speaker_id', t.speaker_id,
          'evento_id', t.evento_id,
          'ambito', t.ambito,
          'campo', t.campo,
          'valor_anterior', t.valor_anterior,
          'valor_nuevo', t.valor_nuevo,
          'origen', t.origen,
          'actor_id', t.actor_id,
          'tally_envio_id', t.tally_envio_id,
          'created_at', t.created_at
        )
        ORDER BY t.speaker_id, t.campo
      ), '[]'::jsonb)
      FROM (
        SELECT DISTINCT ON (c.speaker_id, c.campo)
          c.id, c.speaker_id, c.evento_id, c.ambito, c.campo,
          c.valor_anterior, c.valor_nuevo, c.origen, c.actor_id,
          c.tally_envio_id, c.created_at
        FROM epms.speaker_cambios c
        WHERE c.speaker_id = ANY (p_speaker_ids)
          AND c.ambito = 'speaker'
          AND c.campo IN (
            'nombre', 'cargo', 'empresa', 'email', 'pais', 'ciudad', 'telefono',
            'linkedin_url', 'foto_url', 'bio', 'tipo_documento',
            'numero_documento', 'email_secundario'
          )
        ORDER BY c.speaker_id, c.campo, c.created_at DESC
      ) t
    ),
    'envios', (
      SELECT coalesce(jsonb_agg(
        jsonb_build_object(
          'id', e.id,
          'speaker_id', e.speaker_id,
          'evento_id', e.evento_id,
          'estado', e.estado,
          'campos', e.campos,
          'submitted_at', e.submitted_at,
          'created_at', e.created_at,
          'tally_form_id', e.tally_form_id
        )
        ORDER BY e.created_at DESC
      ), '[]'::jsonb)
      FROM epms.tally_envios e
      WHERE e.speaker_id = ANY (p_speaker_ids)
        AND e.estado IN ('aceptado', 'auto_vinculado', 'creado')
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION epms.insumos_procedencia_listado(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION epms.insumos_procedencia_listado(uuid[]) TO authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- g) Verificación de privilegios (comentada; correr a mano tras aplicar)
-- ═══════════════════════════════════════════════════════════════════════════
-- SELECT grantee, privilege_type
-- FROM information_schema.role_table_grants
-- WHERE table_schema = 'epms' AND table_name IN ('tally_envios', 'speaker_cambios')
--   AND grantee IN ('authenticated', 'anon', 'PUBLIC')
-- ORDER BY table_name, grantee, privilege_type;
-- -- Esperado: authenticated solo SELECT; anon/PUBLIC sin filas.
--
-- SELECT policyname, tablename, cmd, roles FROM pg_policies
-- WHERE schemaname = 'epms' AND tablename IN ('tally_envios', 'speaker_cambios')
-- ORDER BY tablename, policyname;
--
-- SELECT p.proname,
--   has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
--   has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
--   has_function_privilege('service_role', p.oid, 'EXECUTE') AS svc_exec
-- FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'epms'
--   AND p.proname IN ('_tally_guardar_snapshot_prospeccion', 'insumos_procedencia_listado',
--                     '_tally_procesar_envio', '_resolver_tally_envio_core');
-- -- Esperado: helper y cores sin EXECUTE para nadie; RPC solo authenticated.

-- ═══════════════════════════════════════════════════════════════════════════
-- Rollback (comentado)
-- ═══════════════════════════════════════════════════════════════════════════
-- DROP FUNCTION IF EXISTS epms.insumos_procedencia_listado(uuid[]);
-- DROP POLICY IF EXISTS "sales_cs_select_speaker_cambios" ON epms.speaker_cambios;
-- DROP POLICY IF EXISTS "sales_cs_select_tally_envios" ON epms.tally_envios;
-- DROP INDEX IF EXISTS epms.idx_tally_envios_speaker_estado;
-- -- Restaurar _tally_procesar_envio y _resolver_tally_envio_core re-ejecutando sus
-- -- definiciones de 20261201_fase6_revision_tally.sql (secciones c y d), y luego:
-- DROP FUNCTION IF EXISTS epms._tally_guardar_snapshot_prospeccion(uuid, uuid, jsonb);
-- -- Los datos_prospeccion ya guardados quedan (son datos de negocio, no se revierten).
