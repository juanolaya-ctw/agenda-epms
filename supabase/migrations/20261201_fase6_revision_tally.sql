-- EPMS — Fase 6: cola de revisión Tally + fusión de speakers
-- NO aplicar en producción sin leer este encabezado.
-- NO ejecutar contra la base desde el repo: el owner lo corre en el SQL Editor.
-- El agente NUNCA ejecuta esto contra la BD.
--
-- Statements sueltos (sin BEGIN/COMMIT de transacción). DO blocks OK.
-- Idempotente donde aplica (IF NOT EXISTS, CREATE OR REPLACE).
-- Rollback comentado al final.
--
-- Hotfix 1a (grants service_role Fase 5) ya está en prod — NO reaplicar.
-- Documentación: 20261130_fase5_tally_inmutable_search_path.sql.
--
-- Cambio de producto vs Fase 5: sin match de email PERO con candidatos por
-- nombre → pendiente_revision sin crear speaker, sin membresía ni gestión.

-- ═══════════════════════════════════════════════════════════════════════════
-- a) Endurecer search_path de mi_area / mi_rol
-- ═══════════════════════════════════════════════════════════════════════════
ALTER FUNCTION epms.mi_area() SET search_path = epms, pg_temp;
ALTER FUNCTION epms.mi_rol() SET search_path = epms, pg_temp;

-- ═══════════════════════════════════════════════════════════════════════════
-- b) Columnas mutables en tally_envios + índice de cola
-- ═══════════════════════════════════════════════════════════════════════════
ALTER TABLE epms.tally_envios
  ADD COLUMN IF NOT EXISTS confianza text;

ALTER TABLE epms.tally_envios
  ADD COLUMN IF NOT EXISTS resuelto_por uuid
    REFERENCES epms.usuarios(id) ON DELETE SET NULL;

ALTER TABLE epms.tally_envios
  ADD COLUMN IF NOT EXISTS resuelto_at timestamptz;

ALTER TABLE epms.tally_envios
  ADD COLUMN IF NOT EXISTS resolucion jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'tally_envios_confianza_check'
      AND conrelid = 'epms.tally_envios'::regclass
  ) THEN
    ALTER TABLE epms.tally_envios
      ADD CONSTRAINT tally_envios_confianza_check
      CHECK (
        confianza IS NULL
        OR confianza IN ('alta', 'media', 'baja', 'ambigua', 'ninguna')
      );
  END IF;
END $$;

COMMENT ON COLUMN epms.tally_envios.confianza IS
  'Señal de match: alta|media|baja|ambigua|ninguna. NULL en modos terminales.';
COMMENT ON COLUMN epms.tally_envios.resuelto_por IS
  'Usuario Agenda que resolvió el envío (vincular/crear/rechazar/fusion).';
COMMENT ON COLUMN epms.tally_envios.resuelto_at IS
  'Timestamp de resolución manual.';
COMMENT ON COLUMN epms.tally_envios.resolucion IS
  'Snapshot de la acción de resolución (accion, decisiones, campos_aplicados, …).';

-- Backfill confianza desde razon (solo filas aún null)
UPDATE epms.tally_envios
SET confianza = CASE razon
  WHEN 'email_exacto' THEN 'alta'
  WHEN 'email_exacto_con_conflictos' THEN 'alta'
  WHEN 'email_otra_persona' THEN 'ambigua'
  WHEN 'nombre+empresa' THEN 'media'
  WHEN 'nombre_solo' THEN 'baja'
  WHEN 'multiples_candidatos' THEN 'ambigua'
  WHEN 'sin_coincidencia' THEN 'ninguna'
  ELSE NULL
END
WHERE confianza IS NULL
  AND razon IS NOT NULL;

DROP INDEX IF EXISTS epms.idx_tally_envios_pendiente_revision;
CREATE INDEX IF NOT EXISTS idx_tally_envios_cola_revision
  ON epms.tally_envios (evento_id, created_at DESC)
  WHERE estado IN ('pendiente_revision', 'formulario_desconocido');

-- ═══════════════════════════════════════════════════════════════════════════
-- c) Helpers + _tally_procesar_envio + rewrite registrar_tally_envio
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION epms._tally_confianza_de_razon(p_razon text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SECURITY DEFINER
SET search_path = epms, pg_temp
AS $$
  SELECT CASE p_razon
    WHEN 'email_exacto' THEN 'alta'
    WHEN 'email_exacto_con_conflictos' THEN 'alta'
    WHEN 'email_otra_persona' THEN 'ambigua'
    WHEN 'nombre+empresa' THEN 'media'
    WHEN 'nombre_solo' THEN 'baja'
    WHEN 'multiples_candidatos' THEN 'ambigua'
    WHEN 'sin_coincidencia' THEN 'ninguna'
    ELSE NULL
  END;
$$;

REVOKE ALL ON FUNCTION epms._tally_confianza_de_razon(text)
  FROM PUBLIC, anon, authenticated, service_role;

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

CREATE OR REPLACE FUNCTION epms.registrar_tally_envio(
  p_clave text,
  p_form_id text,
  p_evento_id uuid,
  p_submission_id text,
  p_submitted_at timestamptz,
  p_payload jsonb,
  p_campos jsonb,
  p_respuestas jsonb,
  p_toolkit_slug text,
  p_modo text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = epms, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_exist epms.tally_envios%ROWTYPE;
  v_campos jsonb := coalesce(p_campos, '{}'::jsonb);
  v_respuestas jsonb := coalesce(p_respuestas, '[]'::jsonb);
  v_nombre text;
  v_email text;
BEGIN
  IF p_modo IS NULL OR p_modo NOT IN ('procesar', 'invalido', 'desconocido') THEN
    RAISE EXCEPTION 'p_modo inválido';
  END IF;

  IF p_clave IS NULL OR btrim(p_clave) = '' THEN
    RAISE EXCEPTION 'p_clave obligatorio';
  END IF;

  IF p_payload IS NULL THEN
    RAISE EXCEPTION 'p_payload obligatorio';
  END IF;

  INSERT INTO epms.tally_envios (
    clave,
    tally_form_id,
    tally_submission_id,
    evento_id,
    estado,
    campos,
    respuestas,
    payload_raw,
    submitted_at
  ) VALUES (
    btrim(p_clave),
    nullif(btrim(coalesce(p_form_id, '')), ''),
    nullif(btrim(coalesce(p_submission_id, '')), ''),
    CASE WHEN p_modo = 'desconocido' THEN NULL ELSE p_evento_id END,
    'recibido',
    v_campos,
    v_respuestas,
    p_payload,
    p_submitted_at
  )
  ON CONFLICT (clave) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT * INTO v_exist
    FROM epms.tally_envios
    WHERE clave = btrim(p_clave);

    RETURN jsonb_build_object(
      'envio_id', v_exist.id,
      'estado', v_exist.estado,
      'razon', v_exist.razon,
      'speaker_id', v_exist.speaker_id,
      'evento_id', v_exist.evento_id,
      'replay', true
    );
  END IF;

  IF p_modo = 'desconocido' THEN
    UPDATE epms.tally_envios
    SET
      estado = 'formulario_desconocido',
      razon = 'formulario_desconocido',
      confianza = NULL,
      evento_id = NULL,
      procesado_at = now()
    WHERE id = v_id;

    RETURN jsonb_build_object(
      'envio_id', v_id,
      'estado', 'formulario_desconocido',
      'razon', 'formulario_desconocido',
      'speaker_id', NULL,
      'evento_id', NULL,
      'replay', false,
      'speaker_creado', false
    );
  END IF;

  IF p_modo = 'invalido' THEN
    UPDATE epms.tally_envios
    SET
      estado = 'invalido',
      razon = 'payload_invalido',
      confianza = NULL,
      evento_id = p_evento_id,
      procesado_at = now()
    WHERE id = v_id;

    RETURN jsonb_build_object(
      'envio_id', v_id,
      'estado', 'invalido',
      'razon', 'payload_invalido',
      'speaker_id', NULL,
      'evento_id', p_evento_id,
      'replay', false,
      'speaker_creado', false
    );
  END IF;

  -- procesar: misma validación; luego delega
  v_nombre := nullif(btrim(coalesce(v_campos->>'nombre', '')), '');
  v_email := nullif(lower(btrim(coalesce(v_campos->>'email', ''))), '');

  IF p_evento_id IS NULL OR v_nombre IS NULL OR v_email IS NULL THEN
    UPDATE epms.tally_envios
    SET
      estado = 'invalido',
      razon = 'payload_invalido',
      confianza = NULL,
      evento_id = p_evento_id,
      procesado_at = now()
    WHERE id = v_id;

    RETURN jsonb_build_object(
      'envio_id', v_id,
      'estado', 'invalido',
      'razon', 'payload_invalido',
      'speaker_id', NULL,
      'evento_id', p_evento_id,
      'replay', false,
      'speaker_creado', false
    );
  END IF;

  -- Asegurar evento_id en el envío antes de procesar
  UPDATE epms.tally_envios
  SET evento_id = p_evento_id
  WHERE id = v_id
    AND evento_id IS DISTINCT FROM p_evento_id;

  RETURN epms._tally_procesar_envio(v_id, p_toolkit_slug);
END;
$$;

REVOKE ALL ON FUNCTION epms.registrar_tally_envio(
  text, text, uuid, text, timestamptz, jsonb, jsonb, jsonb, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION epms.registrar_tally_envio(
  text, text, uuid, text, timestamptz, jsonb, jsonb, jsonb, text, text
) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- d) resolver_tally_envio (core + wrapper Agenda)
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

CREATE OR REPLACE FUNCTION epms.resolver_tally_envio(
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
BEGIN
  IF epms.mi_area() IS DISTINCT FROM 'Agenda' THEN
    RAISE EXCEPTION 'no_autorizado';
  END IF;

  RETURN epms._resolver_tally_envio_core(
    auth.uid(),
    p_envio_id,
    p_accion,
    p_speaker_id,
    p_decisiones,
    p_toolkit_slug,
    p_evento_id
  );
END;
$$;

REVOKE ALL ON FUNCTION epms.resolver_tally_envio(
  uuid, text, uuid, jsonb, text, uuid
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION epms.resolver_tally_envio(
  uuid, text, uuid, jsonb, text, uuid
) TO authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- e) fusionar_speakers (core + wrapper Agenda)
-- ═══════════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION epms._fusionar_speakers_core(
  p_actor uuid,
  p_ganador uuid,
  p_perdedor uuid,
  p_decisiones jsonb DEFAULT '[]'::jsonb,
  p_envio_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = epms, pg_temp
AS $$
DECLARE
  v_gan epms.speakers%ROWTYPE;
  v_per epms.speakers%ROWTYPE;
  v_snap jsonb;
  v_campo text;
  v_dec jsonb;
  v_decision text;
  v_valor_manual text;
  v_set jsonb := '{}'::jsonb;
  v_campos_aplicados text[] := ARRAY[]::text[];
  v_globales text[] := ARRAY[
    'nombre', 'email', 'email_secundario', 'telefono', 'linkedin_url',
    'foto_url', 'tipo_documento', 'numero_documento', 'bio',
    'pais', 'ciudad', 'cargo', 'empresa'
  ];
  v_val_gan text;
  v_val_per text;
  v_memb_per epms.evento_speakers%ROWTYPE;
  v_memb_gan epms.evento_speakers%ROWTYPE;
  v_estado_decision text;
  v_notas text;
  v_slug_per text;
  v_gan_en_evento boolean;
  v_vp record;
  v_envio epms.tally_envios%ROWTYPE;
BEGIN
  IF p_ganador IS NULL OR p_perdedor IS NULL OR p_ganador = p_perdedor THEN
    RAISE EXCEPTION 'speaker_requerido';
  END IF;

  SELECT * INTO v_gan FROM epms.speakers WHERE id = p_ganador FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'speaker_requerido';
  END IF;
  SELECT * INTO v_per FROM epms.speakers WHERE id = p_perdedor FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'speaker_requerido';
  END IF;

  IF EXISTS (
    SELECT 1 FROM epms.sesion_speakers ss WHERE ss.speaker_id = p_perdedor
  ) OR EXISTS (
    SELECT 1 FROM epms.toolkit_speakers ts WHERE ts.speaker_id = p_perdedor
  ) OR EXISTS (
    SELECT 1 FROM epms.toolkit_quotes tq WHERE tq.speaker_id = p_perdedor
  ) THEN
    RAISE EXCEPTION 'fusion_bloqueada';
  END IF;

  v_snap := to_jsonb(v_per);

  PERFORM set_config('epms.cambio_origen', 'merge', true);
  IF p_envio_id IS NOT NULL THEN
    PERFORM set_config('epms.tally_envio_id', p_envio_id::text, true);
  ELSE
    PERFORM set_config('epms.tally_envio_id', '', true);
  END IF;

  -- Validar decisiones de campos globales
  IF p_decisiones IS NOT NULL AND jsonb_typeof(p_decisiones) = 'array' THEN
    FOR v_dec IN SELECT * FROM jsonb_array_elements(p_decisiones)
    LOOP
      v_campo := nullif(btrim(coalesce(v_dec->>'campo', '')), '');
      IF v_campo IS NULL THEN
        CONTINUE;
      END IF;
      -- estado por evento se valida aparte
      IF v_campo = 'estado' THEN
        CONTINUE;
      END IF;
      IF NOT (v_campo = ANY (v_globales)) THEN
        RAISE EXCEPTION 'campo_no_permitido';
      END IF;
    END LOOP;
  END IF;

  -- Construir valores finales: decisiones + fill vacío desde perdedor
  FOREACH v_campo IN ARRAY v_globales
  LOOP
    EXECUTE format('SELECT ($1).%I::text', v_campo) INTO v_val_gan USING v_gan;
    EXECUTE format('SELECT ($1).%I::text', v_campo) INTO v_val_per USING v_per;

    v_decision := NULL;
    v_valor_manual := NULL;
    IF p_decisiones IS NOT NULL AND jsonb_typeof(p_decisiones) = 'array' THEN
      SELECT d->>'decision', nullif(btrim(coalesce(d->>'valor', '')), '')
      INTO v_decision, v_valor_manual
      FROM jsonb_array_elements(p_decisiones) d
      WHERE btrim(coalesce(d->>'campo', '')) = v_campo
      LIMIT 1;
      IF v_decision IS NOT NULL THEN
        v_decision := lower(btrim(v_decision));
      END IF;
    END IF;

    IF v_decision = 'ganador' THEN
      CONTINUE;
    ELSIF v_decision = 'perdedor' THEN
      IF v_val_per IS NOT NULL THEN
        v_set := v_set || jsonb_build_object(v_campo, v_val_per);
      END IF;
    ELSIF v_decision = 'manual' THEN
      IF v_valor_manual IS NOT NULL THEN
        v_set := v_set || jsonb_build_object(
          v_campo,
          CASE WHEN v_campo = 'email' THEN lower(v_valor_manual) ELSE v_valor_manual END
        );
      END IF;
    ELSE
      -- fill vacío desde perdedor
      IF (v_val_gan IS NULL OR btrim(v_val_gan) = '')
         AND v_val_per IS NOT NULL AND btrim(v_val_per) <> '' THEN
        v_set := v_set || jsonb_build_object(v_campo, v_val_per);
      END IF;
    END IF;
  END LOOP;

  -- Email: anular perdedor primero para no chocar el índice único
  UPDATE epms.speakers SET email = NULL WHERE id = p_perdedor;

  IF v_set <> '{}'::jsonb THEN
    BEGIN
      UPDATE epms.speakers s SET
        nombre = CASE WHEN v_set ? 'nombre' THEN v_set->>'nombre' ELSE s.nombre END,
        email = CASE WHEN v_set ? 'email' THEN v_set->>'email' ELSE s.email END,
        email_secundario = CASE WHEN v_set ? 'email_secundario' THEN v_set->>'email_secundario' ELSE s.email_secundario END,
        telefono = CASE WHEN v_set ? 'telefono' THEN v_set->>'telefono' ELSE s.telefono END,
        linkedin_url = CASE WHEN v_set ? 'linkedin_url' THEN v_set->>'linkedin_url' ELSE s.linkedin_url END,
        foto_url = CASE WHEN v_set ? 'foto_url' THEN v_set->>'foto_url' ELSE s.foto_url END,
        tipo_documento = CASE WHEN v_set ? 'tipo_documento' THEN v_set->>'tipo_documento' ELSE s.tipo_documento END,
        numero_documento = CASE WHEN v_set ? 'numero_documento' THEN v_set->>'numero_documento' ELSE s.numero_documento END,
        bio = CASE WHEN v_set ? 'bio' THEN v_set->>'bio' ELSE s.bio END,
        pais = CASE WHEN v_set ? 'pais' THEN v_set->>'pais' ELSE s.pais END,
        ciudad = CASE WHEN v_set ? 'ciudad' THEN v_set->>'ciudad' ELSE s.ciudad END,
        cargo = CASE WHEN v_set ? 'cargo' THEN v_set->>'cargo' ELSE s.cargo END,
        empresa = CASE WHEN v_set ? 'empresa' THEN v_set->>'empresa' ELSE s.empresa END
      WHERE s.id = p_ganador;
    EXCEPTION
      WHEN unique_violation THEN
        RAISE EXCEPTION 'email_ya_existe';
    END;

    SELECT coalesce(array_agg(k), ARRAY[]::text[])
    INTO v_campos_aplicados
    FROM jsonb_object_keys(v_set) AS k;
  END IF;

  -- Membresías del perdedor (liberar toolkit_slug antes de insertar/heredar)
  FOR v_memb_per IN
    SELECT * FROM epms.evento_speakers WHERE speaker_id = p_perdedor
  LOOP
    v_slug_per := v_memb_per.toolkit_slug;

    SELECT * INTO v_memb_gan
    FROM epms.evento_speakers
    WHERE evento_id = v_memb_per.evento_id
      AND speaker_id = p_ganador;
    v_gan_en_evento := FOUND;

    -- Re-point gestiones del evento hacia el ganador ANTES de borrar
    UPDATE epms.evento_speaker_gestiones
    SET speaker_id = p_ganador
    WHERE evento_id = v_memb_per.evento_id
      AND speaker_id = p_perdedor;

    IF NOT v_gan_en_evento THEN
      -- Ganador no está en el evento: borrar perdedor (libera slug) e insertar
      DELETE FROM epms.evento_speakers
      WHERE evento_id = v_memb_per.evento_id
        AND speaker_id = p_perdedor;

      INSERT INTO epms.evento_speakers (
        evento_id, speaker_id, estado, estado_motivo,
        responsable_id, responsable_texto,
        proximo_seguimiento_at, proximo_seguimiento_nota,
        requiere_viaticos, viaticos_nota, pista_espacio,
        notas_internas, datos_prospeccion, toolkit_slug
      ) VALUES (
        v_memb_per.evento_id, p_ganador, v_memb_per.estado, v_memb_per.estado_motivo,
        v_memb_per.responsable_id, v_memb_per.responsable_texto,
        v_memb_per.proximo_seguimiento_at, v_memb_per.proximo_seguimiento_nota,
        v_memb_per.requiere_viaticos, v_memb_per.viaticos_nota, v_memb_per.pista_espacio,
        v_memb_per.notas_internas, v_memb_per.datos_prospeccion, v_slug_per
      );
    ELSE
      v_estado_decision := NULL;
      IF p_decisiones IS NOT NULL AND jsonb_typeof(p_decisiones) = 'array' THEN
        SELECT lower(btrim(coalesce(d->>'decision', '')))
        INTO v_estado_decision
        FROM jsonb_array_elements(p_decisiones) d
        WHERE btrim(coalesce(d->>'campo', '')) = 'estado'
          AND (d->>'evento_id')::uuid IS NOT DISTINCT FROM v_memb_per.evento_id
        LIMIT 1;
      END IF;

      v_notas := CASE
        WHEN nullif(btrim(coalesce(v_memb_gan.notas_internas, '')), '') IS NULL
        THEN v_memb_per.notas_internas
        WHEN nullif(btrim(coalesce(v_memb_per.notas_internas, '')), '') IS NULL
        THEN v_memb_gan.notas_internas
        ELSE v_memb_gan.notas_internas || E'\n' || v_memb_per.notas_internas
      END;

      -- Liberar slug del perdedor si el ganador lo va a heredar
      IF v_memb_gan.toolkit_slug IS NULL AND v_slug_per IS NOT NULL THEN
        UPDATE epms.evento_speakers
        SET toolkit_slug = NULL
        WHERE evento_id = v_memb_per.evento_id
          AND speaker_id = p_perdedor;
      END IF;

      UPDATE epms.evento_speakers es SET
        estado = CASE
          WHEN v_estado_decision = 'perdedor' THEN v_memb_per.estado
          ELSE es.estado
        END,
        responsable_id = CASE
          WHEN es.responsable_id IS NULL THEN v_memb_per.responsable_id
          ELSE es.responsable_id
        END,
        responsable_texto = CASE
          WHEN nullif(btrim(coalesce(es.responsable_texto, '')), '') IS NULL
          THEN v_memb_per.responsable_texto ELSE es.responsable_texto
        END,
        proximo_seguimiento_at = CASE
          WHEN es.proximo_seguimiento_at IS NULL THEN v_memb_per.proximo_seguimiento_at
          ELSE es.proximo_seguimiento_at
        END,
        proximo_seguimiento_nota = CASE
          WHEN nullif(btrim(coalesce(es.proximo_seguimiento_nota, '')), '') IS NULL
          THEN v_memb_per.proximo_seguimiento_nota ELSE es.proximo_seguimiento_nota
        END,
        requiere_viaticos = CASE
          WHEN es.requiere_viaticos IS NULL THEN v_memb_per.requiere_viaticos
          ELSE es.requiere_viaticos
        END,
        viaticos_nota = CASE
          WHEN nullif(btrim(coalesce(es.viaticos_nota, '')), '') IS NULL
          THEN v_memb_per.viaticos_nota ELSE es.viaticos_nota
        END,
        pista_espacio = CASE
          WHEN nullif(btrim(coalesce(es.pista_espacio, '')), '') IS NULL
          THEN v_memb_per.pista_espacio ELSE es.pista_espacio
        END,
        notas_internas = v_notas,
        datos_prospeccion = CASE
          WHEN es.datos_prospeccion IS NULL THEN v_memb_per.datos_prospeccion
          ELSE es.datos_prospeccion
        END,
        toolkit_slug = CASE
          WHEN es.toolkit_slug IS NULL THEN v_slug_per
          ELSE es.toolkit_slug
        END
      WHERE es.evento_id = v_memb_per.evento_id
        AND es.speaker_id = p_ganador;

      DELETE FROM epms.evento_speakers
      WHERE evento_id = v_memb_per.evento_id
        AND speaker_id = p_perdedor;
    END IF;
  END LOOP;

  -- Gestiones huérfanas (sin membresía residual) también re-apuntan
  UPDATE epms.evento_speaker_gestiones
  SET speaker_id = p_ganador
  WHERE speaker_id = p_perdedor;

  -- Re-point FKs
  UPDATE epms.tally_envios
  SET speaker_id = p_ganador
  WHERE speaker_id = p_perdedor;

  UPDATE epms.requests
  SET speaker_id = p_ganador
  WHERE speaker_id = p_perdedor;

  -- valores_propiedades: mover si el ganador no tiene esa propiedad; si no, descartar
  FOR v_vp IN
    SELECT id, propiedad_id
    FROM epms.valores_propiedades
    WHERE speaker_id = p_perdedor
  LOOP
    IF EXISTS (
      SELECT 1 FROM epms.valores_propiedades
      WHERE speaker_id = p_ganador
        AND propiedad_id = v_vp.propiedad_id
    ) THEN
      DELETE FROM epms.valores_propiedades WHERE id = v_vp.id;
    ELSE
      UPDATE epms.valores_propiedades
      SET speaker_id = p_ganador
      WHERE id = v_vp.id;
    END IF;
  END LOOP;

  -- Re-point historial DESPUÉS de borrar membresías
  UPDATE epms.speaker_cambios
  SET speaker_id = p_ganador
  WHERE speaker_id = p_perdedor;

  INSERT INTO epms.speaker_cambios (
    speaker_id, evento_id, ambito, campo,
    valor_anterior, valor_nuevo, origen, actor_id, tally_envio_id
  ) VALUES (
    p_ganador,
    NULL,
    'merge',
    'fusion',
    v_snap,
    jsonb_build_object('ganador_id', p_ganador),
    'merge',
    p_actor,
    p_envio_id
  );

  DELETE FROM epms.speakers WHERE id = p_perdedor;

  -- Cerrar envío opcional
  IF p_envio_id IS NOT NULL THEN
    SELECT * INTO v_envio
    FROM epms.tally_envios
    WHERE id = p_envio_id
    FOR UPDATE;

    IF FOUND AND v_envio.estado IN ('pendiente_revision', 'formulario_desconocido') THEN
      UPDATE epms.tally_envios
      SET
        estado = 'aceptado',
        speaker_id = p_ganador,
        resuelto_por = p_actor,
        resuelto_at = now(),
        resolucion = jsonb_build_object(
          'accion', 'fusionar',
          'ganador_id', p_ganador,
          'perdedor_id', p_perdedor,
          'campos_aplicados', to_jsonb(v_campos_aplicados)
        )
      WHERE id = p_envio_id;

      IF v_envio.evento_id IS NOT NULL THEN
        INSERT INTO epms.evento_speakers (evento_id, speaker_id, estado)
        VALUES (v_envio.evento_id, p_ganador, 'PENDIENTE_CONTACTAR')
        ON CONFLICT (evento_id, speaker_id) DO NOTHING;

        UPDATE epms.evento_speakers
        SET tally_envio_aceptado_id = p_envio_id
        WHERE evento_id = v_envio.evento_id
          AND speaker_id = p_ganador;

        BEGIN
          INSERT INTO epms.evento_speaker_gestiones (
            evento_id, speaker_id, tipo, nota, ocurrida_at, creado_por, tally_envio_id
          ) VALUES (
            v_envio.evento_id,
            p_ganador,
            'otro',
            'Formulario Tally aceptado (fusionar)',
            coalesce(v_envio.submitted_at, now()),
            p_actor,
            p_envio_id
          );
        EXCEPTION
          WHEN unique_violation THEN
            NULL;
        END;
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'ganador_id', p_ganador,
    'perdedor_id', p_perdedor,
    'campos_aplicados', to_jsonb(v_campos_aplicados),
    'envio_id', p_envio_id,
    'estado', CASE WHEN p_envio_id IS NOT NULL THEN 'aceptado' ELSE NULL END
  );
END;
$$;

REVOKE ALL ON FUNCTION epms._fusionar_speakers_core(
  uuid, uuid, uuid, jsonb, uuid
) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION epms.fusionar_speakers(
  p_ganador uuid,
  p_perdedor uuid,
  p_decisiones jsonb DEFAULT '[]'::jsonb,
  p_envio_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = epms, pg_temp
AS $$
BEGIN
  IF epms.mi_area() IS DISTINCT FROM 'Agenda' THEN
    RAISE EXCEPTION 'no_autorizado';
  END IF;

  RETURN epms._fusionar_speakers_core(
    auth.uid(),
    p_ganador,
    p_perdedor,
    p_decisiones,
    p_envio_id
  );
END;
$$;

REVOKE ALL ON FUNCTION epms.fusionar_speakers(
  uuid, uuid, jsonb, uuid
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION epms.fusionar_speakers(
  uuid, uuid, jsonb, uuid
) TO authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- f) Migrar tally_duplicados_pendientes → tally_envios
-- ═══════════════════════════════════════════════════════════════════════════
DO $$
DECLARE
  d record;
  v_sub text;
  v_form text;
  v_clave text;
  v_evento uuid;
  v_campos jsonb;
  v_respuestas jsonb;
  v_nombre text;
  v_email text;
  v_cargo text;
  v_empresa text;
  v_field jsonb;
  v_label_raw text;
  v_label_norm text;
  v_label_clean text;
  v_tipo text;
  v_valor jsonb;
  v_opts jsonb;
  v_opt_texts text[];
  v_id_opt text;
  v_text_opt text;
  v_speaker uuid;
  v_confianza text;
  v_submitted timestamptz;
  v_inserted uuid;
BEGIN
  FOR d IN
    SELECT *
    FROM epms.tally_duplicados_pendientes
    WHERE payload_raw IS NOT NULL
  LOOP
    v_sub := nullif(btrim(coalesce(
      d.payload_raw#>>'{data,submissionId}',
      ''
    )), '');
    IF v_sub IS NULL THEN
      CONTINUE;
    END IF;

    v_clave := 'sub:' || v_sub;
    v_form := nullif(btrim(coalesce(
      d.payload_raw#>>'{data,formId}',
      d.payload_raw#>>'{formId}',
      ''
    )), '');

    v_evento := d.evento_id;
    IF v_evento IS NULL AND v_form IS NOT NULL THEN
      SELECT tf.evento_id INTO v_evento
      FROM epms.tally_formularios tf
      WHERE tf.tally_form_id = v_form
      LIMIT 1;
    END IF;

    v_email := nullif(lower(btrim(coalesce(d.email, ''))), '');
    v_nombre := NULL;
    v_cargo := NULL;
    v_empresa := NULL;
    v_respuestas := '[]'::jsonb;

    IF jsonb_typeof(d.payload_raw->'data'->'fields') = 'array' THEN
      FOR v_field IN
        SELECT * FROM jsonb_array_elements(d.payload_raw->'data'->'fields')
      LOOP
        v_tipo := coalesce(v_field->>'type', 'UNKNOWN');
        v_label_raw := v_field->>'label';

        -- Nombre: INPUT_TEXT con label vacío
        IF v_nombre IS NULL
           AND v_tipo = 'INPUT_TEXT'
           AND (v_label_raw IS NULL OR btrim(v_label_raw) = '')
           AND nullif(btrim(coalesce(v_field->>'value', '')), '') IS NOT NULL
        THEN
          v_nombre := btrim(v_field->>'value');
        END IF;

        -- Email desde campo si d.email vacío
        IF v_email IS NULL AND v_tipo = 'INPUT_EMAIL' THEN
          v_email := nullif(lower(btrim(coalesce(v_field->>'value', ''))), '');
        END IF;

        -- Label normalizado (paridad normalizarLabel: &nbsp; literal + NBSP + NFKC)
        IF v_label_raw IS NOT NULL AND btrim(v_label_raw) <> '' THEN
          v_label_norm := lower(btrim(
            regexp_replace(
              normalize(
                regexp_replace(
                  regexp_replace(
                    replace(v_label_raw, E'\u00a0', ' '),
                    '&nbsp;', ' ', 'gi'
                  ),
                  '&amp;', '&', 'gi'
                ),
                NFKC
              ),
              '\s+', ' ', 'g'
            )
          ));

          IF v_cargo IS NULL AND v_label_norm = 'cargo / rol actual - job title / current role'
             AND nullif(btrim(coalesce(v_field->>'value', '')), '') IS NOT NULL
          THEN
            v_cargo := btrim(v_field->>'value');
          END IF;
          IF v_empresa IS NULL AND v_label_norm = 'empresa / organización - company / organization'
             AND nullif(btrim(coalesce(v_field->>'value', '')), '') IS NOT NULL
          THEN
            v_empresa := btrim(v_field->>'value');
          END IF;
        END IF;

        -- respuestas[]
        IF v_label_raw IS NOT NULL AND btrim(v_label_raw) <> '' THEN
          v_label_clean := btrim(
            regexp_replace(
              normalize(
                regexp_replace(
                  regexp_replace(
                    replace(v_label_raw, E'\u00a0', ' '),
                    '&nbsp;', ' ', 'gi'
                  ),
                  '&amp;', '&', 'gi'
                ),
                NFKC
              ),
              '\s+', ' ', 'g'
            )
          );
        ELSIF v_tipo = 'INPUT_TEXT' THEN
          v_label_clean := 'Nombre';
        ELSIF v_tipo = 'INPUT_EMAIL' THEN
          v_label_clean := 'Email';
        ELSIF v_tipo = 'INPUT_PHONE_NUMBER' THEN
          v_label_clean := 'Teléfono';
        ELSE
          v_label_clean := NULL;
        END IF;

        IF v_label_clean IS NULL THEN
          CONTINUE;
        END IF;

        -- Resolver valor (archivos / opciones / escalar)
        v_valor := NULL;
        IF v_field->'value' IS NULL OR v_field->'value' = 'null'::jsonb THEN
          CONTINUE;
        ELSIF jsonb_typeof(v_field->'value') = 'array' THEN
          -- archivos url
          SELECT coalesce(jsonb_agg(elem->>'url'), '[]'::jsonb)
          INTO v_valor
          FROM jsonb_array_elements(v_field->'value') elem
          WHERE nullif(btrim(coalesce(elem->>'url', '')), '') IS NOT NULL;

          IF v_valor IS NOT NULL AND jsonb_array_length(v_valor) > 0 THEN
            IF jsonb_array_length(v_valor) = 1 THEN
              v_valor := v_valor->0;
            END IF;
          ELSE
            -- opciones por id
            v_opts := v_field->'options';
            v_opt_texts := ARRAY[]::text[];
            IF jsonb_typeof(v_opts) = 'array' THEN
              FOR v_id_opt IN
                SELECT jsonb_array_elements_text(v_field->'value')
              LOOP
                SELECT nullif(btrim(o->>'text'), '')
                INTO v_text_opt
                FROM jsonb_array_elements(v_opts) o
                WHERE o->>'id' = v_id_opt
                   OR (o->>'id') IS NOT DISTINCT FROM v_id_opt
                LIMIT 1;
                -- comparar id numérico/texto
                IF v_text_opt IS NULL THEN
                  SELECT nullif(btrim(o->>'text'), '')
                  INTO v_text_opt
                  FROM jsonb_array_elements(v_opts) o
                  WHERE o->>'id' IS NOT DISTINCT FROM v_id_opt
                     OR trim(both '"' from o->>'id') = v_id_opt
                     OR (jsonb_typeof(o->'id') = 'number' AND (o->>'id') = v_id_opt)
                  LIMIT 1;
                END IF;
                IF v_text_opt IS NOT NULL THEN
                  v_opt_texts := array_append(v_opt_texts, v_text_opt);
                END IF;
              END LOOP;
            END IF;
            IF array_length(v_opt_texts, 1) IS NULL THEN
              CONTINUE;
            END IF;
            v_valor := to_jsonb(v_opt_texts);
          END IF;
        ELSIF jsonb_typeof(v_field->'value') = 'string' THEN
          IF nullif(btrim(v_field->>'value'), '') IS NULL THEN
            CONTINUE;
          END IF;
          v_valor := to_jsonb(btrim(v_field->>'value'));
        ELSE
          v_valor := v_field->'value';
        END IF;

        IF v_valor IS NULL THEN
          CONTINUE;
        END IF;

        v_respuestas := v_respuestas || jsonb_build_array(
          jsonb_build_object(
            'label', v_label_clean,
            'tipo', v_tipo,
            'valor', v_valor
          )
        );
      END LOOP;
    END IF;

    v_campos := jsonb_strip_nulls(jsonb_build_object(
      'nombre', v_nombre,
      'email', v_email,
      'cargo', v_cargo,
      'empresa', v_empresa
    ));

    v_speaker := NULL;
    v_confianza := 'ninguna';
    IF v_email IS NOT NULL THEN
      SELECT s.id INTO v_speaker
      FROM epms.speakers s
      WHERE s.email IS NOT NULL
        AND lower(btrim(s.email)) = v_email
      LIMIT 1;
      IF v_speaker IS NOT NULL THEN
        v_confianza := 'alta';
      END IF;
    END IF;

    BEGIN
      v_submitted := (d.payload_raw#>>'{data,createdAt}')::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      v_submitted := NULL;
    END;

    INSERT INTO epms.tally_envios (
      clave,
      tally_form_id,
      tally_submission_id,
      evento_id,
      speaker_id,
      estado,
      razon,
      confianza,
      candidatos,
      conflictos,
      campos,
      respuestas,
      payload_raw,
      submitted_at,
      created_at,
      procesado_at
    ) VALUES (
      v_clave,
      v_form,
      v_sub,
      v_evento,
      v_speaker,
      'pendiente_revision',
      'duplicado_legado',
      v_confianza,
      NULL,
      NULL,
      v_campos,
      v_respuestas,
      d.payload_raw,
      v_submitted,
      d.created_at,
      now()
    )
    ON CONFLICT (clave) DO NOTHING
    RETURNING id INTO v_inserted;

    -- Marcar revisado si el envío existe (insertado ahora o ya migrado)
    IF EXISTS (
      SELECT 1 FROM epms.tally_envios e WHERE e.clave = v_clave
    ) THEN
      UPDATE epms.tally_duplicados_pendientes
      SET revisado = true
      WHERE id = d.id
        AND coalesce(revisado, false) IS DISTINCT FROM true;
    END IF;
  END LOOP;
END $$;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE
  ON epms.tally_duplicados_pendientes
  FROM authenticated, service_role;

COMMENT ON TABLE epms.tally_duplicados_pendientes IS
  'Obsoleta. Filas migradas a tally_envios (razon=duplicado_legado) en Fase 6. '
  'Solo lectura histórica; sin INSERT/UPDATE/DELETE para authenticated ni service_role. No DROP.';

-- ═══════════════════════════════════════════════════════════════════════════
-- g) Grants (reafirmar) + verificación comentada
-- ═══════════════════════════════════════════════════════════════════════════
-- Wrappers: authenticated EXECUTE (ya GRANT arriba). Cores y _tally_*: sin EXECUTE.
REVOKE ALL ON FUNCTION epms._tally_procesar_envio(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION epms._tally_confianza_de_razon(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION epms._resolver_tally_envio_core(
  uuid, uuid, text, uuid, jsonb, text, uuid
) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION epms._fusionar_speakers_core(
  uuid, uuid, uuid, jsonb, uuid
) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION epms.resolver_tally_envio(
  uuid, text, uuid, jsonb, text, uuid
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION epms.resolver_tally_envio(
  uuid, text, uuid, jsonb, text, uuid
) TO authenticated;

REVOKE ALL ON FUNCTION epms.fusionar_speakers(
  uuid, uuid, jsonb, uuid
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION epms.fusionar_speakers(
  uuid, uuid, jsonb, uuid
) TO authenticated;

REVOKE ALL ON FUNCTION epms.registrar_tally_envio(
  text, text, uuid, text, timestamptz, jsonb, jsonb, jsonb, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION epms.registrar_tally_envio(
  text, text, uuid, text, timestamptz, jsonb, jsonb, jsonb, text, text
) TO service_role;

-- tally_envios: authenticated solo SELECT (default privileges no deben ampliar)
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON epms.tally_envios FROM authenticated;
GRANT SELECT ON epms.tally_envios TO authenticated;
GRANT SELECT, INSERT, UPDATE ON epms.tally_envios TO service_role;

-- ── Verificación (correr a mano tras aplicar) ──────────────────────────────
-- SELECT
--   p.proname AS fn,
--   pg_get_function_identity_arguments(p.oid) AS args,
--   has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
--   has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
--   has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role_exec
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'epms'
--   AND p.proname IN (
--     'registrar_tally_envio',
--     '_tally_procesar_envio',
--     '_tally_confianza_de_razon',
--     'resolver_tally_envio',
--     '_resolver_tally_envio_core',
--     'fusionar_speakers',
--     '_fusionar_speakers_core'
--   )
-- ORDER BY p.proname;
--
-- Esperado:
--   registrar_tally_envio          → solo service_role
--   resolver_tally_envio           → solo authenticated
--   fusionar_speakers              → solo authenticated
--   _tally_procesar_envio          → ninguno de anon/authenticated/service_role
--   _tally_confianza_de_razon      → ninguno
--   _resolver_tally_envio_core     → ninguno
--   _fusionar_speakers_core        → ninguno

-- ═══════════════════════════════════════════════════════════════════════════
-- ROLLBACK (ejecutar a mano solo si hay que deshacer).
-- ═══════════════════════════════════════════════════════════════════════════
-- DROP FUNCTION IF EXISTS epms.fusionar_speakers(uuid, uuid, jsonb, uuid);
-- DROP FUNCTION IF EXISTS epms._fusionar_speakers_core(uuid, uuid, uuid, jsonb, uuid);
-- DROP FUNCTION IF EXISTS epms.resolver_tally_envio(uuid, text, uuid, jsonb, text, uuid);
-- DROP FUNCTION IF EXISTS epms._resolver_tally_envio_core(uuid, uuid, text, uuid, jsonb, text, uuid);
-- DROP FUNCTION IF EXISTS epms._tally_procesar_envio(uuid, text);
-- DROP FUNCTION IF EXISTS epms._tally_confianza_de_razon(text);
-- -- Restaurar registrar_tally_envio desde 20261129_fase5_tally.sql (CREATE OR REPLACE).
-- DROP INDEX IF EXISTS epms.idx_tally_envios_cola_revision;
-- CREATE INDEX IF NOT EXISTS idx_tally_envios_pendiente_revision
--   ON epms.tally_envios (evento_id) WHERE estado = 'pendiente_revision';
-- ALTER TABLE epms.tally_envios DROP CONSTRAINT IF EXISTS tally_envios_confianza_check;
-- ALTER TABLE epms.tally_envios
--   DROP COLUMN IF EXISTS confianza,
--   DROP COLUMN IF EXISTS resuelto_por,
--   DROP COLUMN IF EXISTS resuelto_at,
--   DROP COLUMN IF EXISTS resolucion;
-- -- Filas duplicado_legado en tally_envios: borrar a mano si se desea.
-- -- GRANT INSERT, UPDATE, DELETE ON epms.tally_duplicados_pendientes TO authenticated, service_role;
-- COMMENT ON TABLE epms.tally_duplicados_pendientes IS
--   'Obsoleta desde la Fase 5; los envíos nuevos viven en tally_envios. Migración de filas pendientes: Fase 6.';
-- -- ALTER FUNCTION epms.mi_area() RESET search_path;
-- -- ALTER FUNCTION epms.mi_rol() RESET search_path;
