import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  FileSpreadsheet,
  Loader2,
  Pencil,
  UserPlus,
  Zap,
} from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/contexts/AuthContext'
import { useWorkspace } from '@/contexts/WorkspaceContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type { DeferredSelectOption } from '@/components/DeferredSelect'
import {
  actualizarEstadoEventoSpeaker,
  actualizarMembresiaEventoSpeaker,
  actualizarSpeaker,
  guardarValorPropiedad,
  listarUsuariosAgenda,
  type MembresiaProspeccionPatch,
  type PropiedadCustom,
  type Speaker,
  type SpeakerEditable,
  type UsuarioAgenda,
  useSpeakersData,
} from '@/hooks/useSpeakersData'
import {
  ESTADO_LABELS,
  EVENTO_SPEAKER_ESTADOS,
  type EventoSpeakerEstado,
} from '@/lib/eventoSpeakerEstado'
import { timestampAYmdBogota, ymdATimestampBogota } from '@/lib/bogotaDate'
import { listarUltimasGestionesEvento } from '@/hooks/useGestionesData'
import type { UltimaGestionResumen } from '@/lib/gestionResumen'
import { GESTION_TIPO_LABELS } from '@/lib/gestionTipos'
import { ReportarRequestDialog } from '@/components/requests/ReportarRequestDialog'
import {
  TableFilters,
  type FiltroActivo,
  type FiltroColumna,
} from '@/components/table-filters/TableFilters'
import { useNavigate } from 'react-router-dom'
import { contarPendientesEvento } from '@/hooks/useRevisionesData'
import { AsociarSpeakerDialog } from './AsociarSpeakerDialog'
import { AltaRapidaProspectoDialog } from './AltaRapidaProspectoDialog'
import { ImportSpeakersDialog } from './ImportSpeakersDialog'
import { DesasociarSpeakerDialog } from './DesasociarSpeakerDialog'
import { RegistrarGestionDialog } from './RegistrarGestionDialog'
import { SpeakerPerfilDialog } from './SpeakerPerfilDialog'
import { PropiedadEditarDialog } from './PropiedadEditarDialog'
import { NuevaPropiedadDialog } from './NuevaPropiedadDialog'
import { EliminarSpeakerDialog } from './EliminarSpeakerDialog'
import { ColumnOrderPopover } from './ColumnOrderPopover'
import {
  FUENTES_SPEAKER,
  ORIGEN_FICHA_FILTRO,
  opcionesResponsable,
  opcionesUnicas,
  propiedadFiltroColumna,
} from './speakerFiltros'
import {
  SPEAKERS_ACCIONES_ID,
  SPEAKERS_FIXED_COLUMNS,
  defaultSpeakersColumnOrder,
  loadColumnOrder,
  loadHiddenColumns,
  mergeColumnOrder,
  propiedadIdFromColumn,
  saveColumnOrder,
  saveHiddenColumns,
  visibleColumnIds,
} from './speakersColumnOrder'
import { filtrarSpeakersTabla } from './filtrarSpeakersTabla'
import { useOrigenFichaListado } from './useOrigenFichaListado'
import {
  CELL_EMAIL,
  CELL_URL,
  RESPONSABLE_NONE,
  RESPONSABLE_OTRO,
  SpeakerTableRow,
  toStr,
  type CampoTexto,
  type SpeakerRowActions,
} from './SpeakerTableRow'
import { cn } from '@/lib/utils'

const ROW_ESTIMATE_PX = 48
const ROW_OVERSCAN = 10

type SpeakersTableProps = {
  eventoId: string
  /** Vista CS / Sales: sin edición ni administración de propiedades. */
  readOnly?: boolean
}

function ChipToggle({
  active,
  onClick,
  label,
  disabled,
  title,
}: {
  active: boolean
  onClick: () => void
  label: string
  disabled?: boolean
  title?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      disabled={disabled}
      title={title}
      className={cn(
        'rounded-md border px-2 py-0.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        active
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-border bg-background text-muted-foreground hover:bg-muted',
      )}
    >
      {label}
    </button>
  )
}

function headClassName(columnId: string): string | undefined {
  if (columnId === 'foto') return 'w-12'
  if (columnId === 'linkedin' || columnId === 'foto_url') return CELL_URL
  if (columnId === 'email' || columnId === 'email_secundario') return CELL_EMAIL
  if (columnId === SPEAKERS_ACCIONES_ID) return 'text-right'
  return undefined
}

function markExists(name: string): boolean {
  return performance.getEntriesByName(name, 'mark').length > 0
}

export function SpeakersTable({
  eventoId,
  readOnly = false,
}: SpeakersTableProps) {
  const { usuario } = useAuth()
  const { workspace } = useWorkspace()
  const navigate = useNavigate()
  const esAgenda = usuario?.area === 'Agenda'
  const puedeGestiones = esAgenda && !readOnly
  const [pendientesTally, setPendientesTally] = useState(0)
  const {
    speakers,
    propiedades,
    valoresPorSpeaker,
    toolkitBaseUrl,
    loading,
    refreshing,
    error,
    refetch,
    patchSpeakerLocal,
  } = useSpeakersData(eventoId)
  const [busqueda, setBusqueda] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [asociarOpen, setAsociarOpen] = useState(false)
  const [modo, setModo] = useState<'create' | 'edit'>('create')
  const [activo, setActivo] = useState<Speaker | null>(null)
  const [propEditando, setPropEditando] = useState<PropiedadCustom | null>(null)
  const [speakerAEliminar, setSpeakerAEliminar] = useState<Speaker | null>(null)
  const [speakerADesasociar, setSpeakerADesasociar] = useState<Speaker | null>(
    null,
  )
  const [speakerAReportar, setSpeakerAReportar] = useState<Speaker | null>(null)
  const [filtros, setFiltros] = useState<FiltroActivo[]>([])
  const [storedOrder, setStoredOrder] = useState<string[] | null>(
    () => loadColumnOrder(),
  )
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(
    () => loadHiddenColumns(),
  )
  const [altaRapidaOpen, setAltaRapidaOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [estadosFiltro, setEstadosFiltro] = useState<Set<EventoSpeakerEstado>>(
    () => new Set(),
  )
  const [chipPendientesHoy, setChipPendientesHoy] = useState(false)
  const [chipVencidos, setChipVencidos] = useState(false)
  const [chipSinEmail, setChipSinEmail] = useState(false)
  const [chipSinGestiones, setChipSinGestiones] = useState(false)
  const [ultimasGestiones, setUltimasGestiones] = useState<
    Map<string, UltimaGestionResumen>
  >(() => new Map())
  const [gestionSpeaker, setGestionSpeaker] = useState<Speaker | null>(null)
  const [usuariosAgenda, setUsuariosAgenda] = useState<UsuarioAgenda[]>([])
  const [membresiaOverrides, setMembresiaOverrides] = useState<
    Record<string, MembresiaProspeccionPatch>
  >({})
  /** Speakers en modo "Otro…" aunque aún no haya texto guardado. */
  const [responsableOtroLocal, setResponsableOtroLocal] = useState<
    Set<string>
  >(() => new Set())
  const [responsableOtroDraft, setResponsableOtroDraft] = useState<
    Record<string, string>
  >({})

  // Las cargas secundarias arrancan después de la primera respuesta de
  // speakers (el latch no vuelve a false en refetch).
  const [secundariosListos, setSecundariosListos] = useState(false)
  useEffect(() => {
    if (!loading) setSecundariosListos(true)
  }, [loading])

  const {
    idsKey: speakerIdsKey,
    origenFichaMap,
    origenFichaListo,
    origenLabel,
    marcarOrigenPendiente,
  } = useOrigenFichaListado(speakers, 'evento', secundariosListos)

  useEffect(() => {
    if (!secundariosListos || readOnly) return
    let cancelled = false
    void listarUsuariosAgenda()
      .then((rows) => {
        if (!cancelled) setUsuariosAgenda(rows)
      })
      .catch(() => {
        if (!cancelled) setUsuariosAgenda([])
      })
    return () => {
      cancelled = true
    }
  }, [secundariosListos, readOnly])

  useEffect(() => {
    if (!esAgenda || readOnly) {
      setPendientesTally(0)
      return
    }
    if (!secundariosListos) return
    let cancelled = false
    void contarPendientesEvento(eventoId)
      .then((n) => {
        if (!cancelled) setPendientesTally(n)
      })
      .catch(() => {
        if (!cancelled) setPendientesTally(0)
      })
    return () => {
      cancelled = true
    }
  }, [eventoId, esAgenda, readOnly, secundariosListos, speakerIdsKey])

  const [ultimasGestionesOk, setUltimasGestionesOk] = useState(true)
  const [ultimasGestionesCargadas, setUltimasGestionesCargadas] =
    useState(false)
  const ultimasGestionesGen = useRef(0)

  const cargarUltimasGestiones = useCallback(() => {
    if (!esAgenda) {
      ultimasGestionesGen.current += 1
      setUltimasGestiones(new Map())
      setUltimasGestionesOk(true)
      setUltimasGestionesCargadas(true)
      return
    }
    const gen = ++ultimasGestionesGen.current
    void listarUltimasGestionesEvento(eventoId)
      .then((map) => {
        if (gen !== ultimasGestionesGen.current) return
        setUltimasGestiones(map)
        setUltimasGestionesOk(true)
        setUltimasGestionesCargadas(true)
      })
      .catch((err) => {
        if (gen !== ultimasGestionesGen.current) return
        toast.error(
          `No se pudieron cargar las últimas gestiones: ${
            err instanceof Error ? err.message : String(err)
          }`,
        )
        setUltimasGestiones(new Map())
        setUltimasGestionesOk(false)
        setUltimasGestionesCargadas(true)
        setChipSinGestiones(false)
      })
  }, [esAgenda, eventoId])

  useEffect(() => {
    setUltimasGestionesCargadas(false)
  }, [eventoId])

  useEffect(() => {
    if (!secundariosListos) return
    cargarUltimasGestiones()
    return () => {
      ultimasGestionesGen.current += 1
    }
  }, [cargarUltimasGestiones, secundariosListos])

  const ultimasGestionesListas = ultimasGestionesCargadas && ultimasGestionesOk

  // Tras refetch / parche local, re-sincroniza el speaker del perfil abierto.
  useEffect(() => {
    if (!activo) return
    const fresh = speakers.find((s) => s.id === activo.id)
    if (fresh) setActivo(fresh)
  }, [speakers]) // eslint-disable-line react-hooks/exhaustive-deps

  const propiedadesPorId = useMemo(
    () => new Map(propiedades.map((p) => [p.id, p])),
    [propiedades],
  )

  const defaultOrder = useMemo(
    () => defaultSpeakersColumnOrder(propiedades.map((p) => p.id)),
    [propiedades],
  )
  const columnIdsOrdered = useMemo(
    () => mergeColumnOrder(storedOrder, defaultOrder),
    [storedOrder, defaultOrder],
  )
  const columnIds = useMemo(
    () =>
      visibleColumnIds(columnIdsOrdered, hiddenColumns).filter(
        (id) =>
          esAgenda ||
          (id !== 'ultima_gestion' && id !== 'notas_internas'),
      ),
    [columnIdsOrdered, hiddenColumns, esAgenda],
  )

  const columnasPanel = useMemo(() => {
    const labels = new Map<string, string>(
      SPEAKERS_FIXED_COLUMNS.map((c) => [c.id, c.label]),
    )
    labels.set(SPEAKERS_ACCIONES_ID, 'Acciones')
    for (const prop of propiedades) {
      labels.set(`prop:${prop.id}`, prop.nombre)
    }
    return columnIdsOrdered
      .filter(
        (id) =>
          esAgenda ||
          (id !== 'ultima_gestion' && id !== 'notas_internas'),
      )
      .map((id) => ({
        id,
        label: labels.get(id) ?? id,
      }))
  }, [columnIdsOrdered, propiedades, esAgenda])

  function persistColumnOrder(ids: string[]) {
    setStoredOrder(ids)
    saveColumnOrder(ids)
  }

  function toggleHiddenColumn(id: string, hidden: boolean) {
    setHiddenColumns((prev) => {
      const next = new Set(prev)
      if (hidden) next.add(id)
      else next.delete(id)
      saveHiddenColumns(next)
      return next
    })
  }

  const filterColumns: FiltroColumna[] = useMemo(() => {
    const base: FiltroColumna[] = [
      {
        campo: '_responsable',
        etiqueta: 'Responsable',
        tipo: 'select',
        opciones: opcionesResponsable(speakers),
      },
      {
        campo: 'pais',
        etiqueta: 'País',
        tipo: 'select',
        opciones: opcionesUnicas(speakers, 'pais'),
      },
      {
        campo: 'ciudad',
        etiqueta: 'Ciudad',
        tipo: 'select',
        opciones: opcionesUnicas(speakers, 'ciudad'),
      },
      {
        campo: 'fuente',
        etiqueta: 'Fuente',
        tipo: 'select',
        opciones: FUENTES_SPEAKER,
      },
      {
        campo: '_origen_ficha',
        etiqueta: 'Origen de ficha',
        tipo: 'select',
        opciones: [...ORIGEN_FICHA_FILTRO],
      },
      { campo: '_conSesiones', etiqueta: 'Tiene sesiones', tipo: 'boolean' },
    ]
    const custom = propiedades
      .map(propiedadFiltroColumna)
      .filter((c): c is FiltroColumna => c !== null)
    return [...base, ...custom]
  }, [speakers, propiedades])

  // Overrides optimistas para edición inline (no se hace refetch por celda).
  // Campos base y propiedades custom: key externa = speakerId.
  const [fieldOverrides, setFieldOverrides] = useState<
    Record<string, Partial<Record<CampoTexto, string>>>
  >({})
  const [valorOverrides, setValorOverrides] = useState<
    Record<string, Record<string, unknown>>
  >({})

  const membresiaActual = useCallback(
    (sp: Speaker): Speaker & MembresiaProspeccionPatch => {
      const ov = membresiaOverrides[sp.id]
      if (!ov) return sp
      return { ...sp, ...ov }
    },
    [membresiaOverrides],
  )

  async function guardarMembresia(
    sp: Speaker,
    patch: MembresiaProspeccionPatch,
  ) {
    const previo = membresiaOverrides[sp.id] ?? {}
    setMembresiaOverrides((prev) => ({
      ...prev,
      [sp.id]: { ...prev[sp.id], ...patch },
    }))
    try {
      await actualizarMembresiaEventoSpeaker(eventoId, sp.id, patch)
    } catch (err) {
      setMembresiaOverrides((prev) => ({
        ...prev,
        [sp.id]: previo,
      }))
      toast.error(
        `No se pudo guardar: ${err instanceof Error ? err.message : String(err)}`,
      )
      throw err
    }
  }

  function toggleEstadoFiltro(estado: EventoSpeakerEstado) {
    setEstadosFiltro((prev) => {
      const next = new Set(prev)
      if (next.has(estado)) next.delete(estado)
      else next.add(estado)
      return next
    })
  }

  async function guardarCampo(sp: Speaker, campo: CampoTexto, valor: string) {
    const previo = toStr(sp[campo])
    setFieldOverrides((prev) => ({
      ...prev,
      [sp.id]: { ...prev[sp.id], [campo]: valor },
    }))
    try {
      await actualizarSpeaker(sp.id, { [campo]: valor } as Partial<SpeakerEditable>)
    } catch (err) {
      setFieldOverrides((prev) => ({
        ...prev,
        [sp.id]: { ...prev[sp.id], [campo]: previo },
      }))
      toast.error(
        `No se pudo guardar: ${err instanceof Error ? err.message : String(err)}`,
      )
      throw err
    }
  }

  function valorActual(speakerId: string, propId: string): unknown {
    const ov = valorOverrides[speakerId]
    if (ov && propId in ov) return ov[propId]
    return valoresPorSpeaker[speakerId]?.[propId]
  }

  async function guardarValor(
    speakerId: string,
    propId: string,
    valor: unknown,
  ) {
    const previo = valorActual(speakerId, propId)
    setValorOverrides((prev) => ({
      ...prev,
      [speakerId]: { ...prev[speakerId], [propId]: valor },
    }))
    try {
      await guardarValorPropiedad(speakerId, propId, valor)
    } catch (err) {
      setValorOverrides((prev) => ({
        ...prev,
        [speakerId]: { ...prev[speakerId], [propId]: previo },
      }))
      toast.error(
        `No se pudo guardar: ${err instanceof Error ? err.message : String(err)}`,
      )
      throw err
    }
  }

  function cambiarEstado(sp: Speaker, estado: EventoSpeakerEstado) {
    const previo = sp.estadoEnEvento
    if (previo === estado) return
    patchSpeakerLocal(sp.id, { estadoEnEvento: estado })
    void (async () => {
      try {
        const result = await actualizarEstadoEventoSpeaker(
          eventoId,
          sp.id,
          estado,
        )
        if (!result.ok) {
          patchSpeakerLocal(sp.id, { estadoEnEvento: previo })
          toast.error(
            'No se pudo actualizar: el speaker no está asociado a este evento.',
          )
        }
      } catch (err) {
        patchSpeakerLocal(sp.id, { estadoEnEvento: previo })
        toast.error(
          `No se pudo actualizar estado: ${
            err instanceof Error ? err.message : String(err)
          }`,
        )
      }
    })()
  }

  function salirModoOtro(speakerId: string) {
    setResponsableOtroLocal((prev) => {
      if (!prev.has(speakerId)) return prev
      const next = new Set(prev)
      next.delete(speakerId)
      return next
    })
    setResponsableOtroDraft((prev) => {
      if (!(speakerId in prev)) return prev
      const next = { ...prev }
      delete next[speakerId]
      return next
    })
  }

  function cambiarResponsable(sp: Speaker, v: string) {
    const m = membresiaActual(sp)
    if (v === RESPONSABLE_NONE) {
      salirModoOtro(sp.id)
      void guardarMembresia(sp, {
        responsable_id: null,
        responsable_texto: null,
      })
      return
    }
    if (v === RESPONSABLE_OTRO) {
      setResponsableOtroLocal((prev) => new Set(prev).add(sp.id))
      setResponsableOtroDraft((prev) => ({
        ...prev,
        [sp.id]: m.responsable_texto?.trim() ?? '',
      }))
      // No persiste '' : el input aparece en local hasta que haya texto.
      return
    }
    salirModoOtro(sp.id)
    const user = usuariosAgenda.find((u) => u.id === v)
    void guardarMembresia(sp, {
      responsable_id: v,
      responsable_texto: user?.nombre ?? null,
    })
  }

  async function guardarResponsableOtro(sp: Speaker, texto: string) {
    const trimmed = texto.trim()
    setResponsableOtroDraft((prev) => ({
      ...prev,
      [sp.id]: trimmed,
    }))
    if (!trimmed) {
      // No guarda cadena vacía; solo draft local.
      return
    }
    await guardarMembresia(sp, {
      responsable_id: null,
      responsable_texto: trimmed,
    })
  }

  function commitSeguimiento(sp: Speaker, committed: string, next: string) {
    if (next === committed) return
    if (next === '') {
      void guardarMembresia(sp, { proximo_seguimiento_at: null })
      return
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) {
      // Fecha incompleta: no escribe null ni basura; el input revierte su draft.
      return
    }
    void guardarMembresia(sp, {
      proximo_seguimiento_at: ymdATimestampBogota(next),
    })
  }

  const filtrados = useMemo(
    () =>
      filtrarSpeakersTabla({
        speakers,
        resolveRow: membresiaActual,
        busqueda,
        filtros,
        valoresPorSpeaker,
        estadosFiltro,
        chipPendientesHoy,
        chipVencidos,
        chipSinEmail,
        chipSinGestiones,
        ultimasGestiones,
        ultimasGestionesListas,
        origenFichaMap,
        origenFichaListo,
      }),
    [
      speakers,
      membresiaActual,
      busqueda,
      filtros,
      valoresPorSpeaker,
      estadosFiltro,
      chipPendientesHoy,
      chipVencidos,
      chipSinEmail,
      chipSinGestiones,
      ultimasGestiones,
      ultimasGestionesListas,
      origenFichaMap,
      origenFichaListo,
    ],
  )

  const totalCols = columnIds.length

  function abrirAsociar() {
    setAsociarOpen(true)
  }

  function abrirCrear() {
    setModo('create')
    setActivo(null)
    setDialogOpen(true)
  }

  function abrirEditar(speaker: Speaker) {
    setModo('edit')
    setActivo(speaker)
    setDialogOpen(true)
  }

  async function copiarToolkit(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      toast.success('Link copiado')
    } catch {
      toast.error('No se pudo copiar el link')
    }
  }

  const actionsRef = useRef<SpeakerRowActions>(
    null as unknown as SpeakerRowActions,
  )
  useLayoutEffect(() => {
    actionsRef.current = {
      abrirPerfil: abrirEditar,
      guardarCampo,
      guardarValor,
      guardarMembresia,
      cambiarEstado,
      cambiarResponsable,
      guardarResponsableOtro,
      commitSeguimiento,
      copiarToolkit: (url) => void copiarToolkit(url),
      registrarGestion: setGestionSpeaker,
      desasociar: setSpeakerADesasociar,
      eliminar: setSpeakerAEliminar,
      reportar: setSpeakerAReportar,
    }
  })

  const responsableOpciones = useMemo<DeferredSelectOption[]>(
    () => [
      { value: RESPONSABLE_NONE, label: 'Sin responsable' },
      ...usuariosAgenda.map((u) => ({
        value: u.id,
        label: u.nombre || 'Sin nombre',
      })),
      { value: RESPONSABLE_OTRO, label: 'Otro…' },
    ],
    [usuariosAgenda],
  )
  const nombreUsuarioPorId = useMemo(
    () => new Map(usuariosAgenda.map((u) => [u.id, u.nombre])),
    [usuariosAgenda],
  )

  function ultimaGestionLabel(speakerId: string): string {
    if (!esAgenda) return ''
    if (!ultimasGestionesCargadas) return '…'
    const u = ultimasGestiones.get(speakerId)
    return u
      ? `${timestampAYmdBogota(u.ocurrida_at) ?? '—'} · ${GESTION_TIPO_LABELS[u.tipo]}`
      : ''
  }

  const scrollRef = useRef<HTMLDivElement>(null)
  const getItemKey = useCallback(
    (index: number) => filtrados[index]?.id ?? index,
    [filtrados],
  )
  const rowVirtualizer = useVirtualizer({
    count: filtrados.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_ESTIMATE_PX,
    overscan: ROW_OVERSCAN,
    getItemKey,
  })
  const virtualItems = rowVirtualizer.getVirtualItems()
  const paddingTop = virtualItems.length > 0 ? virtualItems[0]!.start : 0
  const paddingBottom =
    virtualItems.length > 0
      ? rowVirtualizer.getTotalSize() - virtualItems[virtualItems.length - 1]!.end
      : 0

  // Solo búsqueda / filtros / chips vuelven arriba (abrir el perfil no).
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 })
  }, [
    busqueda,
    filtros,
    estadosFiltro,
    chipPendientesHoy,
    chipVencidos,
    chipSinEmail,
    chipSinGestiones,
  ])

  const primerasFilasMedidas = useRef(false)
  useEffect(() => {
    if (!import.meta.env.DEV) return
    if (primerasFilasMedidas.current || virtualItems.length === 0) return
    primerasFilasMedidas.current = true
    requestAnimationFrame(() => {
      performance.mark('speakers-first-rows')
      const desde = markExists('speakers-received')
        ? 'speakers-received'
        : markExists('speakers-load-start')
          ? 'speakers-load-start'
          : null
      if (!desde) return
      try {
        performance.measure('speakers-first-rows-paint', desde, 'speakers-first-rows')
        const m = performance
          .getEntriesByName('speakers-first-rows-paint')
          .at(-1)
        if (m) {
          console.info(
            `[speakers] primeras filas ${Math.round(m.duration)}ms desde ${desde}`,
          )
        }
      } catch {
        /* mark missing */
      }
    })
  }, [virtualItems.length])

  function renderHead(columnId: string) {
    const propId = propiedadIdFromColumn(columnId)
    if (propId) {
      const prop = propiedadesPorId.get(propId)
      if (!prop) return null
      return (
        <TableHead key={columnId} className="whitespace-nowrap">
          <span className="inline-flex items-center gap-1">
            {prop.nombre}
            {!readOnly && (
              <button
                type="button"
                aria-label={`Editar propiedad ${prop.nombre}`}
                onClick={() => setPropEditando(prop)}
                className="text-muted-foreground hover:text-foreground"
              >
                <Pencil className="size-3" />
              </button>
            )}
          </span>
        </TableHead>
      )
    }

    const fixed = SPEAKERS_FIXED_COLUMNS.find((c) => c.id === columnId)
    const label =
      columnId === SPEAKERS_ACCIONES_ID ? 'Acciones' : (fixed?.label ?? columnId)
    return (
      <TableHead key={columnId} className={headClassName(columnId)}>
        {label}
      </TableHead>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            placeholder="Buscar por nombre, cargo, empresa o email…"
            className="h-8 w-72"
          />
          <TableFilters
            columnas={filterColumns}
            filtros={filtros}
            onChange={setFiltros}
          />
          <ColumnOrderPopover
            columns={columnasPanel}
            hiddenIds={hiddenColumns}
            onReorder={persistColumnOrder}
            onToggleHidden={toggleHiddenColumn}
          />
          {refreshing && (
            <span
              className="inline-flex items-center gap-1 text-xs text-muted-foreground"
              role="status"
            >
              <Loader2 className="size-3 animate-spin" />
              Actualizando…
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {!readOnly && (
            <>
              <NuevaPropiedadDialog eventoId={eventoId} onCreada={refetch} />
              {esAgenda && pendientesTally > 0 && (
                <Button
                  variant="outline"
                  onClick={() =>
                    navigate(
                      `/workspace/${eventoId}/agenda/speakers/revisiones`,
                    )
                  }
                >
                  Revisiones Tally ({pendientesTally})
                </Button>
              )}
              {esAgenda && (
                <Button
                  variant="outline"
                  onClick={() => setImportOpen(true)}
                >
                  <FileSpreadsheet /> Importar Excel/CSV
                </Button>
              )}
              <Button variant="outline" onClick={() => setAltaRapidaOpen(true)}>
                <Zap /> Alta rápida
              </Button>
              <Button onClick={abrirAsociar}>
                <UserPlus /> Asociar speaker
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <ChipToggle
            active={chipPendientesHoy}
            onClick={() => setChipPendientesHoy((v) => !v)}
            label="Pendientes hoy"
          />
          <ChipToggle
            active={chipVencidos}
            onClick={() => setChipVencidos((v) => !v)}
            label="Vencidos"
          />
          <ChipToggle
            active={chipSinEmail}
            onClick={() => setChipSinEmail((v) => !v)}
            label="Sin email"
          />
          {esAgenda && (
            <ChipToggle
              active={chipSinGestiones}
              onClick={() => setChipSinGestiones((v) => !v)}
              label="Sin gestiones"
              disabled={!ultimasGestionesListas}
              title={
                ultimasGestionesListas
                  ? undefined
                  : ultimasGestionesCargadas
                    ? 'No se pudieron cargar las gestiones'
                    : 'Cargando gestiones…'
              }
            />
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {EVENTO_SPEAKER_ESTADOS.map((estado) => (
            <ChipToggle
              key={estado}
              active={estadosFiltro.has(estado)}
              onClick={() => toggleEstadoFiltro(estado)}
              label={ESTADO_LABELS[estado]}
            />
          ))}
        </div>
      </div>

      {error && (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {!loading && speakers.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border py-16 text-center text-sm text-muted-foreground">
          No hay speakers asociados a este evento. Asocia desde el
          directorio o crea uno nuevo.
        </div>
      ) : (
        <div
          ref={scrollRef}
          className="max-h-[70vh] overflow-auto rounded-lg border border-border"
        >
          <table
            data-slot="table"
            className="w-full caption-bottom text-sm"
          >
            <TableHeader className="sticky top-0 z-10 bg-background">
              <TableRow>{columnIds.map((id) => renderHead(id))}</TableRow>
            </TableHeader>
            <TableBody>
              {loading &&
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}>
                    {Array.from({ length: totalCols }).map((__, c) => (
                      <TableCell key={c}>
                        <Skeleton className="h-4 w-full" />
                      </TableCell>
                    ))}
                  </TableRow>
                ))}

              {!loading && filtrados.length === 0 && speakers.length > 0 && (
                <TableRow>
                  <TableCell
                    colSpan={totalCols}
                    className="py-10 text-center text-sm text-muted-foreground"
                  >
                    Ningún speaker coincide con la búsqueda o los filtros.
                  </TableCell>
                </TableRow>
              )}

              {!loading && paddingTop > 0 && (
                <tr aria-hidden>
                  <td
                    colSpan={columnIds.length}
                    style={{ height: paddingTop, padding: 0 }}
                  />
                </tr>
              )}
              {!loading &&
                virtualItems.map((vi) => {
                  const sp = filtrados[vi.index]
                  if (!sp) return null
                  return (
                    <SpeakerTableRow
                      key={sp.id}
                      sp={sp}
                      index={vi.index}
                      measureRef={rowVirtualizer.measureElement}
                      columnIds={columnIds}
                      propiedadesPorId={propiedadesPorId}
                      membresiaOv={membresiaOverrides[sp.id]}
                      fieldOv={fieldOverrides[sp.id]}
                      valores={valoresPorSpeaker[sp.id]}
                      valorOv={valorOverrides[sp.id]}
                      origen={origenLabel(sp.id)}
                      ultimaGestion={ultimaGestionLabel(sp.id)}
                      responsableOtroLocal={responsableOtroLocal.has(sp.id)}
                      responsableOtroDraft={responsableOtroDraft[sp.id]}
                      responsableOpciones={responsableOpciones}
                      nombreUsuarioPorId={nombreUsuarioPorId}
                      toolkitBaseUrl={toolkitBaseUrl}
                      readOnly={readOnly}
                      esAgenda={esAgenda}
                      puedeGestiones={puedeGestiones}
                      actionsRef={actionsRef}
                    />
                  )
                })}
              {!loading && paddingBottom > 0 && (
                <tr aria-hidden>
                  <td
                    colSpan={columnIds.length}
                    style={{ height: paddingBottom, padding: 0 }}
                  />
                </tr>
              )}
            </TableBody>
          </table>
        </div>
      )}

      {!readOnly && (
        <EliminarSpeakerDialog
          speaker={speakerAEliminar}
          eventoId={eventoId}
          onOpenChange={(open) => !open && setSpeakerAEliminar(null)}
          onDeleted={refetch}
        />
      )}

      {!readOnly && (
        <DesasociarSpeakerDialog
          open={!!speakerADesasociar}
          speaker={speakerADesasociar}
          eventoId={eventoId}
          onOpenChange={(open) => !open && setSpeakerADesasociar(null)}
          onDone={refetch}
        />
      )}

      {!readOnly && asociarOpen && (
        <AsociarSpeakerDialog
          open={asociarOpen}
          onOpenChange={setAsociarOpen}
          eventoId={eventoId}
          onAsociado={refetch}
          onCrearNuevo={abrirCrear}
        />
      )}

      {!readOnly && altaRapidaOpen && (
        <AltaRapidaProspectoDialog
          open={altaRapidaOpen}
          onOpenChange={setAltaRapidaOpen}
          eventoId={eventoId}
          onCreated={() => {
            setMembresiaOverrides({})
            refetch()
          }}
        />
      )}

      {esAgenda && !readOnly && importOpen && (
        <ImportSpeakersDialog
          open={importOpen}
          onOpenChange={setImportOpen}
          eventoId={eventoId}
          eventoNombre={workspace?.nombre ?? 'EVENTO'}
          onDone={() => {
            setMembresiaOverrides({})
            refetch()
          }}
        />
      )}

      {puedeGestiones && gestionSpeaker && (
        <RegistrarGestionDialog
          open={!!gestionSpeaker}
          onOpenChange={(open) => !open && setGestionSpeaker(null)}
          eventoId={eventoId}
          speakerId={gestionSpeaker.id}
          speakerNombre={gestionSpeaker.nombre}
          estadoEnEvento={
            membresiaActual(gestionSpeaker).estadoEnEvento ??
            gestionSpeaker.estadoEnEvento
          }
          onRegistered={() => {
            setMembresiaOverrides({})
            refetch()
            cargarUltimasGestiones()
          }}
        />
      )}

      {dialogOpen && (
        <SpeakerPerfilDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          mode={modo}
          speaker={activo ? membresiaActual(activo) : null}
          eventoId={eventoId}
          onSaved={() => {
            if (activo) marcarOrigenPendiente(activo.id)
            setMembresiaOverrides({})
            refetch()
            cargarUltimasGestiones()
          }}
          readOnly={readOnly}
          asociarAlCrear
          mostrarToolkit
          gestionesModo="evento"
          toolkitBaseUrl={toolkitBaseUrl}
          propiedadesEvento={propiedades}
          valoresDelSpeaker={activo ? valoresPorSpeaker[activo.id] : undefined}
        />
      )}

      {!readOnly && (
        <PropiedadEditarDialog
          propiedad={propEditando}
          onOpenChange={(open) => !open && setPropEditando(null)}
          onSaved={refetch}
        />
      )}

      {readOnly && (
        <ReportarRequestDialog
          open={speakerAReportar !== null}
          onOpenChange={(open) => !open && setSpeakerAReportar(null)}
          title={`Reportar sobre ${speakerAReportar?.nombre ?? 'speaker'}`}
          origen="speaker"
          speakerId={speakerAReportar?.id}
          successToast="Reporte enviado al equipo de Agenda"
        />
      )}
    </div>
  )
}
