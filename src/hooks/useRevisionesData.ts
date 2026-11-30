import { supabase } from '@/lib/supabase'
import { generarToolkitSlug } from '@/lib/toolkitSlug'
import type { DecisionCampo } from '@/lib/tallyRevision'

export type TallyEnvioRevision = {
  id: string
  created_at: string
  estado: string
  razon: string | null
  confianza: string | null
  speaker_id: string | null
  evento_id: string | null
  candidatos: Array<{ speaker_id: string; razon?: string }> | null
  conflictos: Array<{
    campo: string
    valor_actual?: string
    valor_tally?: string
  }> | null
  nombre: string | null
  campos: Record<string, string | null> | null
  respuestas: Array<{ label?: string; tipo?: string; valor?: unknown }> | null
}

const LIST_SELECT =
  'id, created_at, estado, razon, confianza, speaker_id, evento_id, candidatos, ' +
  'nombre:campos->>nombre'

const CASO_SELECT =
  'id, created_at, estado, razon, confianza, speaker_id, evento_id, candidatos, conflictos, ' +
  'campos, respuestas, nombre:campos->>nombre'

function mapCandidatos(raw: unknown): TallyEnvioRevision['candidatos'] {
  if (!Array.isArray(raw)) return null
  const out: Array<{ speaker_id: string; razon?: string }> = []
  for (const c of raw) {
    if (!c || typeof c !== 'object') continue
    const o = c as Record<string, unknown>
    const id = typeof o.speaker_id === 'string' ? o.speaker_id : null
    if (!id) continue
    out.push({
      speaker_id: id,
      ...(typeof o.razon === 'string' ? { razon: o.razon } : {}),
    })
  }
  return out
}

export async function contarPendientesEvento(eventoId: string): Promise<number> {
  const { count, error } = await supabase
    .from('tally_envios')
    .select('id', { count: 'exact', head: true })
    .eq('evento_id', eventoId)
    .eq('estado', 'pendiente_revision')
  if (error) throw new Error(error.message)
  return count ?? 0
}

export async function listarPendientesEvento(
  eventoId: string,
): Promise<TallyEnvioRevision[]> {
  const { data, error } = await supabase
    .from('tally_envios')
    .select(LIST_SELECT)
    .eq('evento_id', eventoId)
    .eq('estado', 'pendiente_revision')
    .order('created_at', { ascending: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
    id: String(row.id),
    created_at: String(row.created_at),
    estado: String(row.estado),
    razon: (row.razon as string | null) ?? null,
    confianza: (row.confianza as string | null) ?? null,
    speaker_id: (row.speaker_id as string | null) ?? null,
    evento_id: (row.evento_id as string | null) ?? null,
    candidatos: mapCandidatos(row.candidatos),
    conflictos: null,
    nombre: (row.nombre as string | null) ?? null,
    campos: null,
    respuestas: null,
  }))
}

export async function listarColaGlobal(): Promise<TallyEnvioRevision[]> {
  const { data, error } = await supabase
    .from('tally_envios')
    .select(LIST_SELECT)
    .in('estado', ['pendiente_revision', 'formulario_desconocido'])
    .order('created_at', { ascending: false })
    .limit(100)
  if (error) throw new Error(error.message)
  return ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
    id: String(row.id),
    created_at: String(row.created_at),
    estado: String(row.estado),
    razon: (row.razon as string | null) ?? null,
    confianza: (row.confianza as string | null) ?? null,
    speaker_id: (row.speaker_id as string | null) ?? null,
    evento_id: (row.evento_id as string | null) ?? null,
    candidatos: mapCandidatos(row.candidatos),
    conflictos: null,
    nombre: (row.nombre as string | null) ?? null,
    campos: null,
    respuestas: null,
  }))
}

export async function cargarEnvioCaso(
  envioId: string,
): Promise<TallyEnvioRevision> {
  const { data, error } = await supabase
    .from('tally_envios')
    .select(CASO_SELECT)
    .eq('id', envioId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new Error('envio_no_encontrado')
  const row = data as unknown as Record<string, unknown>
  return {
    id: String(row.id),
    created_at: String(row.created_at),
    estado: String(row.estado),
    razon: (row.razon as string | null) ?? null,
    confianza: (row.confianza as string | null) ?? null,
    speaker_id: (row.speaker_id as string | null) ?? null,
    evento_id: (row.evento_id as string | null) ?? null,
    candidatos: mapCandidatos(row.candidatos),
    conflictos: Array.isArray(row.conflictos)
      ? (row.conflictos as TallyEnvioRevision['conflictos'])
      : null,
    nombre: (row.nombre as string | null) ?? null,
    campos:
      row.campos && typeof row.campos === 'object'
        ? (row.campos as Record<string, string | null>)
        : null,
    respuestas: Array.isArray(row.respuestas)
      ? (row.respuestas as TallyEnvioRevision['respuestas'])
      : null,
  }
}

export async function resolverTallyEnvio(opts: {
  envioId: string
  accion: 'vincular' | 'crear_nuevo' | 'rechazar' | 'asignar_evento'
  speakerId?: string | null
  decisiones?: DecisionCampo[]
  eventoId?: string | null
  nombreParaSlug?: string | null
}): Promise<Record<string, unknown>> {
  const toolkitSlug =
    opts.accion === 'crear_nuevo' || opts.accion === 'asignar_evento'
      ? generarToolkitSlug(
          opts.nombreParaSlug?.trim() || 'speaker',
          crypto.randomUUID().slice(0, 6),
        )
      : null
  const { data, error } = await supabase.schema('epms').rpc('resolver_tally_envio', {
    p_envio_id: opts.envioId,
    p_accion: opts.accion,
    p_speaker_id: opts.speakerId ?? null,
    p_decisiones: opts.decisiones ?? [],
    p_toolkit_slug: toolkitSlug,
    p_evento_id: opts.eventoId ?? null,
  })
  if (error) throw error
  return (data ?? {}) as Record<string, unknown>
}

export async function fusionarSpeakers(opts: {
  ganadorId: string
  perdedorId: string
  decisiones?: Array<{
    campo: string
    decision: 'ganador' | 'perdedor' | 'manual'
    valor?: string
  }>
  envioId?: string | null
}): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.schema('epms').rpc('fusionar_speakers', {
    p_ganador: opts.ganadorId,
    p_perdedor: opts.perdedorId,
    p_decisiones: opts.decisiones ?? [],
    p_envio_id: opts.envioId ?? null,
  })
  if (error) throw error
  return (data ?? {}) as Record<string, unknown>
}

export async function cargarSpeakersPorIds(
  ids: string[],
): Promise<
  Array<{
    id: string
    nombre: string
    email: string | null
    cargo: string | null
    empresa: string | null
    telefono: string | null
    pais: string | null
    ciudad: string | null
    linkedin_url: string | null
    foto_url: string | null
  }>
> {
  if (ids.length === 0) return []
  const { data, error } = await supabase
    .from('speakers')
    .select(
      'id, nombre, email, cargo, empresa, telefono, pais, ciudad, linkedin_url, foto_url',
    )
    .in('id', ids)
  if (error) throw new Error(error.message)
  return (data ?? []) as Array<{
    id: string
    nombre: string
    email: string | null
    cargo: string | null
    empresa: string | null
    telefono: string | null
    pais: string | null
    ciudad: string | null
    linkedin_url: string | null
    foto_url: string | null
  }>
}

export async function cargarMembresiasSpeakers(
  speakerIds: string[],
): Promise<
  Array<{
    evento_id: string
    speaker_id: string
    estado: string
    evento_nombre?: string | null
  }>
> {
  if (speakerIds.length === 0) return []
  const { data, error } = await supabase
    .from('evento_speakers')
    .select('evento_id, speaker_id, estado, evento:eventos(nombre)')
    .in('speaker_id', speakerIds)
  if (error) throw new Error(error.message)
  return ((data ?? []) as Record<string, unknown>[]).map((row) => {
    const ev = row.evento as { nombre?: string } | null
    return {
      evento_id: String(row.evento_id),
      speaker_id: String(row.speaker_id),
      estado: String(row.estado),
      evento_nombre: ev?.nombre ?? null,
    }
  })
}

export async function cargarNombresEventos(
  ids: string[],
): Promise<Record<string, string>> {
  if (ids.length === 0) return {}
  const { data, error } = await supabase
    .from('eventos')
    .select('id, nombre')
    .in('id', ids)
  if (error) throw new Error(error.message)
  const map: Record<string, string> = {}
  for (const row of data ?? []) {
    const r = row as { id: string; nombre: string }
    map[r.id] = r.nombre
  }
  return map
}
