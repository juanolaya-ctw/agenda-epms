import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Speaker } from '@/hooks/useSpeakersData'
import {
  cargarInsumosProcedenciaListado,
  origenesFichaPorSpeaker,
  type InsumosListado,
} from '@/hooks/useProcedenciaData'
import type { OrigenFichaLabel } from '@/lib/procedencia'

export type OrigenFichaModo = 'evento' | 'crm'

/** Clave estable de ids: no cambia con refetch si el conjunto es el mismo. */
export function speakerIdsKey(speakers: readonly { id: string }[]): string {
  return speakers
    .map((s) => s.id)
    .sort()
    .join(',')
}

function calcularOrigenes(
  speakers: Speaker[],
  insumos: InsumosListado,
  modo: OrigenFichaModo,
): Record<string, OrigenFichaLabel | null> {
  if (modo === 'crm') {
    return origenesFichaPorSpeaker({
      speakers,
      cambios: insumos.cambios,
      envios: insumos.envios,
      modo: 'crm',
    })
  }
  const aceptado: Record<string, string | null> = {}
  for (const sp of speakers) aceptado[sp.id] = sp.tally_envio_aceptado_id
  return origenesFichaPorSpeaker({
    speakers,
    cambios: insumos.cambios,
    envios: insumos.envios,
    modo: 'evento',
    aceptadoPorSpeaker: aceptado,
  })
}

/**
 * Carga diferida de «Origen de ficha» para el listado. Se dispara cuando
 * cambia el conjunto de ids (no en cada refetch).
 */
export function useOrigenFichaListado(
  speakers: Speaker[],
  modo: OrigenFichaModo,
  enabled: boolean,
) {
  const idsKey = useMemo(() => speakerIdsKey(speakers), [speakers])
  const [state, setState] = useState<{
    key: string | null
    map: Record<string, OrigenFichaLabel | null>
  }>({ key: null, map: {} })
  const pendientesRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    if (!enabled) return
    if (idsKey === '') {
      setState({ key: '', map: {} })
      return
    }
    let cancelled = false
    const lista = speakers
    void cargarInsumosProcedenciaListado(lista.map((s) => s.id))
      .then((insumos) => {
        if (cancelled) return
        setState({ key: idsKey, map: calcularOrigenes(lista, insumos, modo) })
      })
      .catch(() => {
        if (!cancelled) setState({ key: idsKey, map: {} })
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey, enabled, modo])

  // Recalcula solo los speakers marcados, con los datos frescos tras refetch.
  useEffect(() => {
    if (!enabled || pendientesRef.current.size === 0) return
    const ids = new Set(pendientesRef.current)
    pendientesRef.current.clear()
    const lista = speakers.filter((s) => ids.has(s.id))
    if (lista.length === 0) return
    void cargarInsumosProcedenciaListado(lista.map((s) => s.id))
      .then((insumos) => {
        const parcial = calcularOrigenes(lista, insumos, modo)
        setState((prev) => ({ ...prev, map: { ...prev.map, ...parcial } }))
      })
      .catch(() => {})
  }, [speakers, enabled, modo])

  /** Marca un speaker para recalcular su origen cuando llegue el próximo refetch. */
  const marcarOrigenPendiente = useCallback((speakerId: string) => {
    pendientesRef.current.add(speakerId)
  }, [])

  const origenFichaListo = state.key !== null && state.key === idsKey
  const cargoAlgunaVez = state.key !== null
  const map = state.map

  const origenLabel = useCallback(
    (speakerId: string): string => {
      if (speakerId in map) return map[speakerId] ?? '—'
      return cargoAlgunaVez && origenFichaListo ? '—' : '…'
    },
    [map, cargoAlgunaVez, origenFichaListo],
  )

  return {
    idsKey,
    origenFichaMap: map,
    origenFichaListo,
    origenLabel,
    marcarOrigenPendiente,
  }
}
