/**
 * Lógica pura de la cola de revisión Tally (Fase 6).
 * Solo pinta diffs y arma p_decisiones; la escritura vive en las RPC.
 */
import { normalizeSpeakerEmail } from '@/lib/speakerEmail'
import { normalizarTextoMatch } from '@/lib/importSpeakers/normalize'

/** Campos fill / conflicto (paridad con registrar_tally_envio). */
export const TALLY_CAMPOS_WHITELIST = [
  'telefono',
  'linkedin_url',
  'tipo_documento',
  'numero_documento',
  'pais',
  'ciudad',
  'cargo',
  'empresa',
  'email_secundario',
  'foto_url',
] as const

export type TallyCampoWhitelist = (typeof TALLY_CAMPOS_WHITELIST)[number]

export const TALLY_CAMPOS_EDITABLES = [
  ...TALLY_CAMPOS_WHITELIST,
  'email',
  'nombre',
] as const

export type TallyCampoEditable = (typeof TALLY_CAMPOS_EDITABLES)[number]

export type DiffAmbito = 'global' | 'evento'

export type DiffTipo = 'igual' | 'rellenar' | 'conflicto' | 'solo_evento'

export type DiffCampo = {
  campo: string
  ambito: DiffAmbito
  tipo: DiffTipo
  valorActual: string | null
  valorTally: string | null
  label?: string
}

export type DecisionCampo = {
  campo: string
  decision: 'equipo' | 'tally' | 'manual'
  valor?: string
}

export type UsuarioArea = { area?: string | null; rol?: string | null }

export const TALLY_CONFIANZA_LABELS: Record<string, string> = {
  alta: 'Alta',
  media: 'Media',
  baja: 'Baja',
  ambigua: 'Ambigua',
  ninguna: 'Ninguna',
}

export const TALLY_ACCION_LABELS: Record<string, string> = {
  vincular: 'Vincular',
  crear_nuevo: 'Crear persona nueva',
  rechazar: 'Rechazar',
  asignar_evento: 'Asignar a evento',
  fusionar: 'Fusionar',
}

const ERR_LABELS: Record<string, string> = {
  no_autorizado: 'No tienes permiso para esta acción.',
  envio_no_encontrado: 'No se encontró el envío.',
  envio_ya_resuelto: 'Este envío ya fue resuelto.',
  accion_invalida: 'Acción no válida.',
  speaker_requerido: 'Debes elegir un speaker.',
  evento_requerido: 'Debes elegir un evento.',
  email_ya_existe: 'Ese email ya pertenece a otra persona. Vincula en su lugar.',
  requiere_fusion: 'Hay que fusionar con el candidato (ya existe una persona creada).',
  campo_no_permitido: 'Uno de los campos no se puede aplicar.',
  fusion_bloqueada:
    'No se puede fusionar: el registro tiene sesiones, toolkit o quotes.',
}

function soloDigitos(v: string): string {
  return v.replace(/[^0-9]/g, '')
}

function normalizarUrlCmp(v: string): string {
  return v.trim().toLowerCase().replace(/\/+$/, '')
}

function valoresEquivalentes(
  campo: string,
  hub: string,
  tally: string,
): boolean {
  if (campo === 'foto_url') return true
  if (campo === 'telefono') {
    return soloDigitos(hub) === soloDigitos(tally)
  }
  if (campo === 'linkedin_url' || campo === 'email_secundario' || campo === 'email') {
    return normalizarUrlCmp(hub) === normalizarUrlCmp(tally)
  }
  return normalizarTextoMatch(hub) === normalizarTextoMatch(tally)
}

function strOrNull(v: unknown): string | null {
  if (v == null) return null
  const s = String(v).trim()
  return s === '' ? null : s
}

type FichaLike = Record<string, unknown> | null | undefined
type CamposLike = Record<string, string | null | undefined> | null | undefined

/**
 * Diff ficha global vs campos Tally (lista blanca + email/nombre).
 * foto_url nunca es conflicto. Teléfono/URL con normalización SQL.
 */
export function construirDiff(
  ficha: FichaLike,
  campos: CamposLike,
  respuestas?: ReadonlyArray<{ label?: string; valor?: unknown }> | null,
): DiffCampo[] {
  const out: DiffCampo[] = []
  const hub = ficha ?? {}
  const tal = campos ?? {}

  for (const campo of TALLY_CAMPOS_EDITABLES) {
    const valorActual = strOrNull(hub[campo])
    const valorTally = strOrNull(tal[campo])
    if (valorTally == null && valorActual == null) continue
    if (valorTally == null) {
      out.push({
        campo,
        ambito: 'global',
        tipo: 'igual',
        valorActual,
        valorTally: null,
      })
      continue
    }
    if (valorActual == null) {
      out.push({
        campo,
        ambito: 'global',
        tipo: 'rellenar',
        valorActual: null,
        valorTally,
      })
      continue
    }
    if (campo === 'foto_url' || valoresEquivalentes(campo, valorActual, valorTally)) {
      out.push({
        campo,
        ambito: 'global',
        tipo: 'igual',
        valorActual,
        valorTally,
      })
    } else {
      out.push({
        campo,
        ambito: 'global',
        tipo: 'conflicto',
        valorActual,
        valorTally,
      })
    }
  }

  for (const r of respuestas ?? []) {
    const label = (r.label ?? '').trim() || 'Respuesta'
    const valorTally =
      r.valor == null
        ? null
        : typeof r.valor === 'string'
          ? strOrNull(r.valor)
          : strOrNull(JSON.stringify(r.valor))
    out.push({
      campo: `respuesta:${label}`,
      ambito: 'evento',
      tipo: 'solo_evento',
      valorActual: null,
      valorTally,
      label,
    })
  }

  return out
}

/**
 * Arma p_decisiones. Solo campos permitidos.
 * manual exige valor no vacío.
 */
export function construirDecisiones(
  input: ReadonlyArray<{
    campo: string
    decision: 'equipo' | 'tally' | 'manual'
    valor?: string | null
  }>,
): DecisionCampo[] {
  const allowed = new Set<string>(TALLY_CAMPOS_EDITABLES)
  const out: DecisionCampo[] = []
  for (const row of input) {
    if (!allowed.has(row.campo)) continue
    if (row.decision === 'manual') {
      const v = strOrNull(row.valor)
      if (v == null) continue
      out.push({ campo: row.campo, decision: 'manual', valor: v })
      continue
    }
    out.push({ campo: row.campo, decision: row.decision })
  }
  return out
}

/** Mapea códigos de RPC a español. Nunca expone error.message crudo. */
export function mensajeErrorRevision(error: unknown): string {
  const raw =
    typeof error === 'string'
      ? error
      : error && typeof error === 'object' && 'message' in error
        ? String((error as { message: unknown }).message ?? '')
        : ''
  for (const code of Object.keys(ERR_LABELS)) {
    if (raw.includes(code)) return ERR_LABELS[code]!
  }
  return 'No se pudo completar la acción. Intenta de nuevo.'
}

export function labelConfianzaTally(confianza: string | null | undefined): string {
  if (!confianza) return '—'
  return TALLY_CONFIANZA_LABELS[confianza] ?? confianza
}

export function labelAccionTally(accion: string): string {
  return TALLY_ACCION_LABELS[accion] ?? accion
}

export function puedeResolverRevision(usuario: UsuarioArea | null | undefined): boolean {
  return usuario?.area === 'Agenda'
}

export function puedeFusionar(usuario: UsuarioArea | null | undefined): boolean {
  return usuario?.area === 'Agenda'
}

/** Texto de Actividad para fusión. */
export function textoActividadMerge(): string {
  return 'Fusión: se unió otro registro a esta ficha'
}

/** Texto de Actividad para un campo aceptado desde la cola Tally. */
export function textoActividadTallyAceptado(opts: {
  eventoNombre: string | null | undefined
  campo: string
  valorAnterior: string | null
  valorNuevo: string | null
  actorNombre: string | null | undefined
}): string {
  const evento = opts.eventoNombre?.trim() || 'evento'
  const campo = opts.campo
  const a = opts.valorAnterior ?? '—'
  const b = opts.valorNuevo ?? '—'
  const quien = opts.actorNombre?.trim() || 'Equipo'
  return `Tally (${evento}) actualizó ${campo}: ${a} → ${b} · aceptado por ${quien}`
}

export function normalizeEmailForDiff(email: string | null | undefined): string | null {
  return normalizeSpeakerEmail(email)
}
