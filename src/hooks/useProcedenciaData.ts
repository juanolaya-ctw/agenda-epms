import {
  listarCambiosSpeaker,
  listarNombresEventos,
} from '@/hooks/useActividadData'
import { isUuid } from '@/lib/isUuid'
import {
  origenFicha,
  resolverOrigenCampo,
  type CambioProcedencia,
  type EnvioAceptadoProcedencia,
  type OrigenCampoResult,
  type OrigenFichaLabel,
  CAMPOS_PROCEDENCIA,
} from '@/lib/procedencia'
import { supabase } from '@/lib/supabase'

const ENVIO_COLS =
  'id, speaker_id, evento_id, estado, campos, respuestas, payload_raw, submitted_at, created_at, tally_form_id, razon, confianza'

export type TallyEnvioPerfil = EnvioAceptadoProcedencia & {
  respuestas?: unknown
  payload_raw?: unknown
  razon?: string | null
  confianza?: string | null
}

function mapEnvio(row: Record<string, unknown>): TallyEnvioPerfil {
  const campos = row.campos
  return {
    id: String(row.id),
    speaker_id: (row.speaker_id as string | null) ?? null,
    evento_id: (row.evento_id as string | null) ?? null,
    estado: String(row.estado ?? ''),
    campos:
      campos && typeof campos === 'object' && !Array.isArray(campos)
        ? (campos as Record<string, unknown>)
        : null,
    submitted_at: (row.submitted_at as string | null) ?? null,
    created_at: String(row.created_at),
    tally_form_id: (row.tally_form_id as string | null) ?? null,
    respuestas: row.respuestas ?? null,
    payload_raw: row.payload_raw ?? null,
    razon: (row.razon as string | null) ?? null,
    confianza: (row.confianza as string | null) ?? null,
  }
}

function mapCambio(c: {
  speaker_id: string
  campo: string
  origen: string
  evento_id: string | null
  created_at: string
  valor_anterior: unknown
  valor_nuevo: unknown
  actor_id: string | null
  tally_envio_id: string | null
}): CambioProcedencia {
  return {
    speaker_id: c.speaker_id,
    campo: c.campo,
    origen: c.origen,
    evento_id: c.evento_id,
    created_at: c.created_at,
    valor_anterior: c.valor_anterior,
    valor_nuevo: c.valor_nuevo,
    actor_id: c.actor_id,
    tally_envio_id: c.tally_envio_id,
  }
}

export type ProcedenciaPerfilCarga = {
  cambios: CambioProcedencia[]
  envios: TallyEnvioPerfil[]
  nombresEvento: Map<string, string>
}

/** Carga insumos de procedencia + Tally para un speaker (drawer). */
export async function cargarProcedenciaPerfil(
  speakerId: string,
): Promise<ProcedenciaPerfilCarga> {
  if (!isUuid(speakerId)) throw new Error('speakerId inválido')

  const [cambiosRaw, enviosRes] = await Promise.all([
    listarCambiosSpeaker(speakerId),
    supabase
      .from('tally_envios')
      .select(ENVIO_COLS)
      .eq('speaker_id', speakerId)
      .order('created_at', { ascending: false }),
  ])

  if (enviosRes.error) throw new Error('No se pudieron cargar los envíos Tally')

  const envios = ((enviosRes.data ?? []) as Record<string, unknown>[]).map(
    mapEnvio,
  )
  const cambios = cambiosRaw.map(mapCambio)
  const evIds = [
    ...cambios.map((c) => c.evento_id),
    ...envios.map((e) => e.evento_id),
  ].filter((id): id is string => Boolean(id))
  const nombresEvento = await listarNombresEventos(evIds)
  return { cambios, envios, nombresEvento }
}

export type InsumosListado = {
  cambios: CambioProcedencia[]
  envios: EnvioAceptadoProcedencia[]
}

/** RPC batch para columna Origen de ficha (sin N+1 / tope 1000). */
export async function cargarInsumosProcedenciaListado(
  speakerIds: string[],
): Promise<InsumosListado> {
  const ids = [...new Set(speakerIds.filter((id) => isUuid(id)))]
  if (ids.length === 0) return { cambios: [], envios: [] }

  const { data, error } = await supabase.schema('epms').rpc(
    'insumos_procedencia_listado',
    { p_speaker_ids: ids },
  )
  if (error) throw new Error('No se pudo cargar la procedencia del listado')

  const raw = (data ?? {}) as Record<string, unknown>
  const cambiosRaw = Array.isArray(raw.cambios) ? raw.cambios : []
  const enviosRaw = Array.isArray(raw.envios) ? raw.envios : []

  const cambios: CambioProcedencia[] = []
  for (const row of cambiosRaw) {
    if (!row || typeof row !== 'object') continue
    const o = row as Record<string, unknown>
    if (typeof o.speaker_id !== 'string' || typeof o.campo !== 'string') continue
    cambios.push({
      speaker_id: o.speaker_id,
      campo: o.campo,
      origen: String(o.origen ?? 'sistema'),
      evento_id: (o.evento_id as string | null) ?? null,
      created_at: String(o.created_at ?? ''),
      valor_anterior: o.valor_anterior ?? null,
      valor_nuevo: o.valor_nuevo ?? null,
      actor_id: (o.actor_id as string | null) ?? null,
      tally_envio_id: (o.tally_envio_id as string | null) ?? null,
    })
  }

  const envios: EnvioAceptadoProcedencia[] = []
  for (const row of enviosRaw) {
    if (!row || typeof row !== 'object') continue
    const o = row as Record<string, unknown>
    if (typeof o.id !== 'string') continue
    const campos = o.campos
    envios.push({
      id: o.id,
      speaker_id: (o.speaker_id as string | null) ?? null,
      evento_id: (o.evento_id as string | null) ?? null,
      estado: String(o.estado ?? ''),
      campos:
        campos && typeof campos === 'object' && !Array.isArray(campos)
          ? (campos as Record<string, unknown>)
          : null,
      submitted_at: (o.submitted_at as string | null) ?? null,
      created_at: String(o.created_at ?? ''),
      tally_form_id: (o.tally_form_id as string | null) ?? null,
    })
  }

  return { cambios, envios }
}

export function origenesFichaPorSpeaker(opts: {
  speakers: Array<{
    id: string
    [k: string]: unknown
  }>
  cambios: CambioProcedencia[]
  envios: EnvioAceptadoProcedencia[]
  modo: 'evento' | 'crm'
  /** speakerId → tally_envio_aceptado_id (solo evento) */
  aceptadoPorSpeaker?: Record<string, string | null | undefined>
  nombresEvento?: Map<string, string>
}): Record<string, OrigenFichaLabel | null> {
  const out: Record<string, OrigenFichaLabel | null> = {}
  for (const sp of opts.speakers) {
    const cambiosSp = opts.cambios.filter((c) => c.speaker_id === sp.id)
    const enviosSp = opts.envios.filter((e) => e.speaker_id === sp.id)
    const resultados: Array<OrigenCampoResult | null> = []
    for (const campo of CAMPOS_PROCEDENCIA) {
      resultados.push(
        resolverOrigenCampo({
          campo,
          valorActual: sp[campo] as string | null,
          cambios: cambiosSp,
          enviosAceptados: enviosSp,
          modo: opts.modo,
          tallyEnvioAceptadoId: opts.aceptadoPorSpeaker?.[sp.id] ?? null,
          nombresEvento: opts.nombresEvento,
        }),
      )
    }
    out[sp.id] = origenFicha(resultados)
  }
  return out
}

export async function contarColaRevisionesGlobal(): Promise<number> {
  const { count, error } = await supabase
    .from('tally_envios')
    .select('id', { count: 'exact', head: true })
    .in('estado', ['pendiente_revision', 'formulario_desconocido'])
  if (error) throw new Error('conteo_revisiones')
  return count ?? 0
}
