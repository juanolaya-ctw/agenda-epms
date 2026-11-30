import { filaPasaFiltros, type FiltroActivo } from '@/components/table-filters/TableFilters'
import type { Speaker } from '@/hooks/useSpeakersData'
import type { EventoSpeakerEstado } from '@/lib/eventoSpeakerEstado'
import { filaSinGestiones, type UltimaGestionResumen } from '@/lib/gestionResumen'
import { filaPasaProspeccion } from '@/lib/prospeccionFiltros'
import type { OrigenFichaLabel } from '@/lib/procedencia'
import { getValSpeaker } from './speakerFiltros'

export type FiltrarSpeakersTablaOpts = {
  speakers: Speaker[]
  /** Speakers ya con overrides de membresía aplicados (opcional). */
  resolveRow?: (sp: Speaker) => Speaker
  busqueda: string
  filtros: FiltroActivo[]
  valoresPorSpeaker: Record<string, Record<string, unknown>>
  estadosFiltro: ReadonlySet<EventoSpeakerEstado>
  chipPendientesHoy: boolean
  chipVencidos: boolean
  chipSinEmail: boolean
  chipSinGestiones: boolean
  ultimasGestiones: Map<string, UltimaGestionResumen>
  /** Si false, el chip «Sin gestiones» no excluye filas. */
  ultimasGestionesListas: boolean
  /**
   * Mapa de origen de ficha. `undefined` = aún no cargó → el filtro
   * `_origen_ficha` no excluye filas.
   */
  origenFichaMap: Record<string, OrigenFichaLabel | null> | undefined
  origenFichaListo: boolean
}

/**
 * Filtrado completo de la tabla de speakers del evento.
 * Opera sobre la lista completa (no la ventana virtual).
 */
export function filtrarSpeakersTabla(opts: FiltrarSpeakersTablaOpts): Speaker[] {
  const term = opts.busqueda.trim().toLowerCase()
  const resolve = opts.resolveRow ?? ((sp: Speaker) => sp)
  const responsableFiltro =
    opts.filtros.find((f) => f.campo === '_responsable')?.valor ?? null
  const filtrosSinResponsable = opts.filtros.filter(
    (f) => f.campo !== '_responsable',
  )
  const filtrosActivos = opts.origenFichaListo
    ? filtrosSinResponsable
    : filtrosSinResponsable.filter((f) => f.campo !== '_origen_ficha')

  return opts.speakers.filter((sp) => {
    const row = resolve(sp)
    if (
      term &&
      ![sp.nombre, sp.cargo, sp.empresa, sp.email]
        .filter(Boolean)
        .some((campo) => campo!.toLowerCase().includes(term))
    ) {
      return false
    }
    if (
      !filaPasaProspeccion(
        {
          email: sp.email,
          estadoEnEvento: sp.estadoEnEvento,
          proximo_seguimiento_at: row.proximo_seguimiento_at ?? null,
          responsable_id: row.responsable_id ?? null,
          responsable_texto: row.responsable_texto ?? null,
        },
        {
          estados: opts.estadosFiltro,
          pendientesHoy: opts.chipPendientesHoy,
          vencidos: opts.chipVencidos,
          sinEmail: opts.chipSinEmail,
          responsableKey:
            typeof responsableFiltro === 'string' ? responsableFiltro : null,
        },
      )
    ) {
      return false
    }
    if (
      opts.chipSinGestiones &&
      opts.ultimasGestionesListas &&
      !filaSinGestiones(sp.id, opts.ultimasGestiones)
    ) {
      return false
    }
    return filaPasaFiltros((campo) => {
      if (campo === '_origen_ficha') {
        if (!opts.origenFichaListo || !opts.origenFichaMap) return null
        return opts.origenFichaMap[sp.id] ?? null
      }
      return getValSpeaker(row, campo, opts.valoresPorSpeaker)
    }, filtrosActivos)
  })
}
