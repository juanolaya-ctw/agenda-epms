/**
 * Procedencia de campos de la ficha (Fase 7).
 * Evidencia estricta: speaker_cambios por campo o envío aceptado equivalente.
 * Nunca usa speakers.fuente ni datos_prospeccion.
 */
import { timestampAFechaHoraBogota } from '@/lib/bogotaDate'
import { normalizarTextoMatch } from '@/lib/importSpeakers/normalize'

export const CAMPOS_PROCEDENCIA = [
  'nombre',
  'cargo',
  'empresa',
  'email',
  'pais',
  'ciudad',
  'telefono',
  'linkedin_url',
  'foto_url',
  'bio',
  'tipo_documento',
  'numero_documento',
  'email_secundario',
] as const

export type CampoProcedencia = (typeof CAMPOS_PROCEDENCIA)[number]

export type OrigenProcedencia =
  | 'edicion_equipo'
  | 'tally'
  | 'merge'
  | 'import_excel'
  | 'sistema'

export type OrigenFichaLabel =
  | 'Equipo'
  | 'Tally'
  | 'Import Excel'
  | 'Merge'
  | 'Mixto'

export type CambioProcedencia = {
  speaker_id: string
  campo: string
  origen: string
  evento_id: string | null
  created_at: string
  valor_anterior?: unknown
  valor_nuevo?: unknown
  actor_id?: string | null
  tally_envio_id?: string | null
}

export type EnvioAceptadoProcedencia = {
  id: string
  speaker_id: string | null
  evento_id: string | null
  estado: string
  campos: Record<string, unknown> | null
  submitted_at?: string | null
  created_at: string
  tally_form_id?: string | null
}

export type OrigenCampoResult = {
  etiqueta: string
  origen: OrigenProcedencia
  eventoId: string | null
  eventoNombre: string | null
  createdAt: string
  valorAnterior: string | null
  actor: string | null
  fuenteEvidencia: 'speaker_cambios' | 'tally_envio'
  tallyEnvioId?: string | null
}

function soloDigitos(v: string): string {
  return v.replace(/[^0-9]/g, '')
}

function normalizarUrlCmp(v: string): string {
  return v.trim().toLowerCase().replace(/\/+$/, '')
}

function strOrNull(v: unknown): string | null {
  if (v == null) return null
  const s = String(v).trim()
  return s === '' ? null : s
}

/** Misma normalización que construirDiff / SQL de Tally. */
export function equivalentes(
  campo: string,
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const ha = strOrNull(a)
  const hb = strOrNull(b)
  if (ha == null && hb == null) return true
  if (ha == null || hb == null) return false
  if (campo === 'foto_url') {
    return ha === hb
  }
  if (campo === 'telefono') {
    return soloDigitos(ha) === soloDigitos(hb)
  }
  if (
    campo === 'linkedin_url' ||
    campo === 'email_secundario' ||
    campo === 'email'
  ) {
    return normalizarUrlCmp(ha) === normalizarUrlCmp(hb)
  }
  return normalizarTextoMatch(ha) === normalizarTextoMatch(hb)
}

function mapOrigenDb(raw: string): OrigenProcedencia {
  if (raw === 'tally') return 'tally'
  if (raw === 'merge') return 'merge'
  if (raw === 'import_excel') return 'import_excel'
  if (raw === 'sistema') return 'sistema'
  return 'edicion_equipo'
}

export function labelOrigen(
  origen: OrigenProcedencia,
  eventoNombre?: string | null,
): string {
  switch (origen) {
    case 'tally':
      return eventoNombre?.trim()
        ? `Tally (${eventoNombre.trim()})`
        : 'Tally'
    case 'merge':
      return 'Merge'
    case 'import_excel':
      return 'Import Excel'
    case 'sistema':
      return 'Sistema'
    default:
      return 'Equipo'
  }
}

function valorJsonATexto(v: unknown): string | null {
  if (v == null) return null
  if (typeof v === 'string') return strOrNull(v)
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (typeof v === 'object' && v !== null && 'valor' in v) {
    return strOrNull((v as { valor: unknown }).valor)
  }
  try {
    return JSON.stringify(v)
  } catch {
    return null
  }
}

export function textoTooltipProcedencia(o: OrigenCampoResult): string {
  const cuando = timestampAFechaHoraBogota(o.createdAt) ?? o.createdAt
  const prev = o.valorAnterior
  const actor =
    o.actor?.trim() ||
    (o.origen === 'tally' ? 'Tally' : o.origen === 'sistema' ? 'Sistema' : 'el equipo')

  if (o.fuenteEvidencia === 'tally_envio') {
    const ev = o.eventoNombre?.trim()
    return ev
      ? `Actualizado vía Tally (${ev}) el ${cuando}`
      : `Actualizado vía Tally el ${cuando}`
  }

  if (o.origen === 'tally') {
    const ev = o.eventoNombre?.trim()
    const base = ev
      ? `El speaker lo actualizó vía Tally (${ev}) el ${cuando}`
      : `El speaker lo actualizó vía Tally el ${cuando}`
    if (prev) return `Antes: ${prev}. ${base}`
    return base
  }

  if (o.origen === 'merge') {
    return prev
      ? `Fusión el ${cuando} (antes: ${prev})`
      : `Fusión el ${cuando}`
  }

  if (o.origen === 'import_excel') {
    return prev
      ? `Import Excel el ${cuando} (antes: ${prev}) · ${actor}`
      : `Import Excel el ${cuando} · ${actor}`
  }

  return prev
    ? `Ingresado por el equipo el ${cuando} (antes: ${prev}) · ${actor}`
    : `Ingresado por el equipo el ${cuando} · ${actor}`
}

function esCampoFicha(campo: string): boolean {
  return (CAMPOS_PROCEDENCIA as readonly string[]).includes(campo)
}

/**
 * Evidencia estricta por campo. Devuelve null → sin badge en la UI.
 */
export function resolverOrigenCampo(opts: {
  campo: string
  valorActual: string | null | undefined
  cambios: ReadonlyArray<CambioProcedencia>
  enviosAceptados: ReadonlyArray<EnvioAceptadoProcedencia>
  modo: 'evento' | 'crm'
  /** Membresía del workspace; solo modo evento. */
  tallyEnvioAceptadoId?: string | null
  eventoId?: string | null
  nombresEvento?: ReadonlyMap<string, string> | Record<string, string>
  nombresActor?: Readonly<Record<string, string>>
}): OrigenCampoResult | null {
  const campo = opts.campo
  if (!esCampoFicha(campo)) return null
  const valor = strOrNull(opts.valorActual)
  if (valor == null) return null

  const nombreEv = (id: string | null | undefined): string | null => {
    if (!id || !opts.nombresEvento) return null
    const map = opts.nombresEvento
    if (map instanceof Map) return map.get(id) ?? null
    return (map as Readonly<Record<string, string>>)[id] ?? null
  }

  const porCampo = opts.cambios
    .filter(
      (c) =>
        c.campo === campo &&
        c.campo !== 'alta' &&
        c.campo !== 'membresia',
    )
    .slice()
    .sort(
      (a, b) =>
        new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    )

  const ultimo = porCampo[0]
  if (ultimo) {
    const origen = mapOrigenDb(ultimo.origen)
    const actorNombre = ultimo.actor_id
      ? (opts.nombresActor?.[ultimo.actor_id] ?? null)
      : null
    return {
      etiqueta: labelOrigen(origen, nombreEv(ultimo.evento_id)),
      origen,
      eventoId: ultimo.evento_id,
      eventoNombre: nombreEv(ultimo.evento_id),
      createdAt: ultimo.created_at,
      valorAnterior: valorJsonATexto(ultimo.valor_anterior),
      actor: actorNombre,
      fuenteEvidencia: 'speaker_cambios',
      tallyEnvioId: ultimo.tally_envio_id ?? null,
    }
  }

  // Fallback: envío aceptado con valor equivalente
  let candidatos = opts.enviosAceptados.filter((e) =>
    ['aceptado', 'auto_vinculado', 'creado'].includes(e.estado),
  )

  if (opts.modo === 'evento') {
    const id = opts.tallyEnvioAceptadoId
    if (!id) return null
    candidatos = candidatos.filter((e) => e.id === id)
  } else {
    // CRM: no filtrar por un evento arbitrario; elegir el más reciente que coincida
    candidatos = candidatos.slice().sort(
      (a, b) =>
        new Date(b.submitted_at ?? b.created_at).getTime() -
        new Date(a.submitted_at ?? a.created_at).getTime(),
    )
  }

  for (const env of candidatos) {
    const raw = env.campos?.[campo]
    const valTally = strOrNull(raw)
    if (valTally == null) continue
    if (!equivalentes(campo, valor, valTally)) continue
    const evNombre = nombreEv(env.evento_id)
    return {
      etiqueta: labelOrigen('tally', evNombre),
      origen: 'tally',
      eventoId: env.evento_id,
      eventoNombre: evNombre,
      createdAt: env.submitted_at ?? env.created_at,
      valorAnterior: null,
      actor: 'Tally',
      fuenteEvidencia: 'tally_envio',
      tallyEnvioId: env.id,
    }
  }

  return null
}

/** Agrega etiqueta de ficha a partir de orígenes de campos con badge. */
export function origenFicha(
  origenes: ReadonlyArray<OrigenCampoResult | null | undefined>,
): OrigenFichaLabel | null {
  const labels = new Set<string>()
  for (const o of origenes) {
    if (!o) continue
    switch (o.origen) {
      case 'tally':
        labels.add('Tally')
        break
      case 'merge':
        labels.add('Merge')
        break
      case 'import_excel':
        labels.add('Import Excel')
        break
      case 'sistema':
      case 'edicion_equipo':
        labels.add('Equipo')
        break
    }
  }
  if (labels.size === 0) return null
  if (labels.size > 1) return 'Mixto'
  return [...labels][0] as OrigenFichaLabel
}

export type DiffSnapshotCampo = {
  campo: string
  valorSnapshot: string
  valorFicha: string
}

/**
 * Campos del snapshot aceptado del evento que difieren de la ficha global.
 * foto_url: compara string exacto (equivalentes usa igualdad).
 */
export function diffSnapshotEvento(
  snapshotCampos: Record<string, unknown> | null | undefined,
  fichaActual: Record<string, unknown> | null | undefined,
): DiffSnapshotCampo[] {
  if (!snapshotCampos) return []
  const ficha = fichaActual ?? {}
  const out: DiffSnapshotCampo[] = []
  for (const campo of CAMPOS_PROCEDENCIA) {
    const snap = strOrNull(snapshotCampos[campo])
    if (snap == null) continue
    const actual = strOrNull(ficha[campo])
    if (equivalentes(campo, snap, actual)) continue
    out.push({
      campo,
      valorSnapshot: snap,
      valorFicha: actual ?? '—',
    })
  }
  return out
}

export const ORIGEN_FICHA_FILTRO_OPCIONES: OrigenFichaLabel[] = [
  'Equipo',
  'Tally',
  'Import Excel',
  'Merge',
  'Mixto',
]

/**
 * Columna «Origen de ficha» por speaker.
 * Agrupa cambios/envíos en Maps (O(n+m)) antes de resolver por campo.
 */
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
  const cambiosPor = new Map<string, CambioProcedencia[]>()
  for (const c of opts.cambios) {
    const list = cambiosPor.get(c.speaker_id)
    if (list) list.push(c)
    else cambiosPor.set(c.speaker_id, [c])
  }
  const enviosPor = new Map<string, EnvioAceptadoProcedencia[]>()
  for (const e of opts.envios) {
    if (!e.speaker_id) continue
    const list = enviosPor.get(e.speaker_id)
    if (list) list.push(e)
    else enviosPor.set(e.speaker_id, [e])
  }

  const out: Record<string, OrigenFichaLabel | null> = {}
  for (const sp of opts.speakers) {
    const cambiosSp = cambiosPor.get(sp.id) ?? []
    const enviosSp = enviosPor.get(sp.id) ?? []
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
