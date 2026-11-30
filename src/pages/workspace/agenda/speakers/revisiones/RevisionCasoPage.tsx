import { useEffect, useMemo, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAuth } from '@/contexts/AuthContext'
import {
  buscarSpeakersGlobales,
  type SpeakerBusqueda,
} from '@/hooks/useSpeakersData'
import {
  cargarEnvioCaso,
  cargarMembresiasSpeakers,
  cargarSpeakersPorIds,
  fusionarSpeakers,
  resolverTallyEnvio,
  type TallyEnvioRevision,
} from '@/hooks/useRevisionesData'
import { labelCampoActividad } from '@/lib/actividadLabels'
import { timestampAFechaHoraBogota } from '@/lib/bogotaDate'
import {
  construirDecisiones,
  construirDiff,
  labelConfianzaTally,
  mensajeErrorRevision,
  puedeFusionar,
  puedeResolverRevision,
  type DiffCampo,
} from '@/lib/tallyRevision'
import { labelRazonTallyEnvio } from '@/lib/tallyEnvioLabels'
import { isUuid } from '@/lib/isUuid'
import { cn } from '@/lib/utils'

type DecisionUi = 'equipo' | 'tally' | 'manual'

export function RevisionCasoPage() {
  const { id: eventoId, envioId } = useParams<{
    id: string
    envioId: string
  }>()
  const { usuario } = useAuth()
  const navigate = useNavigate()
  const [envio, setEnvio] = useState<TallyEnvioRevision | null>(null)
  const [fichas, setFichas] = useState<
    Awaited<ReturnType<typeof cargarSpeakersPorIds>>
  >([])
  const [membresias, setMembresias] = useState<
    Awaited<ReturnType<typeof cargarMembresiasSpeakers>>
  >([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [destinoId, setDestinoId] = useState<string | null>(null)
  const [decisiones, setDecisiones] = useState<
    Record<string, { decision: DecisionUi; valor?: string }>
  >({})
  const [confirmAccion, setConfirmAccion] = useState<
    null | 'vincular' | 'crear_nuevo' | 'rechazar' | 'fusionar'
  >(null)
  const [busy, setBusy] = useState(false)
  const [buscarOpen, setBuscarOpen] = useState(false)
  const [q, setQ] = useState('')
  const [resultados, setResultados] = useState<SpeakerBusqueda[]>([])

  const okAgenda = puedeResolverRevision(usuario)
  const valid =
    eventoId &&
    envioId &&
    isUuid(eventoId) &&
    isUuid(envioId)

  useEffect(() => {
    if (!valid || !okAgenda) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void (async () => {
      try {
        const e = await cargarEnvioCaso(envioId!)
        if (cancelled) return
        setEnvio(e)
        const ids = new Set<string>()
        if (e.speaker_id) ids.add(e.speaker_id)
        for (const c of e.candidatos ?? []) ids.add(c.speaker_id)
        const [sps, mems] = await Promise.all([
          cargarSpeakersPorIds([...ids]),
          cargarMembresiasSpeakers([...ids]),
        ])
        if (cancelled) return
        setFichas(sps)
        setMembresias(mems)
        const prefer =
          e.speaker_id ?? e.candidatos?.[0]?.speaker_id ?? null
        setDestinoId(prefer)
        const init: Record<string, { decision: DecisionUi; valor?: string }> =
          {}
        for (const c of e.conflictos ?? []) {
          init[c.campo] = { decision: 'equipo' }
        }
        setDecisiones(init)
      } catch {
        if (!cancelled) {
          setError('No se pudo cargar el caso.')
          toast.error('No se pudo cargar el caso.')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [envioId, valid, okAgenda])

  useEffect(() => {
    if (!buscarOpen) return
    const term = q.trim()
    if (term.length < 2) {
      setResultados([])
      return
    }
    let cancelled = false
    const t = window.setTimeout(() => {
      void buscarSpeakersGlobales(term, { eventoId: eventoId! })
        .then((rows) => {
          if (!cancelled) setResultados(rows)
        })
        .catch(() => {
          if (!cancelled) toast.error('No se pudo buscar speakers.')
        })
    }, 300)
    return () => {
      cancelled = true
      window.clearTimeout(t)
    }
  }, [q, buscarOpen, eventoId])

  const fichaDestino = useMemo(
    () => fichas.find((f) => f.id === destinoId) ?? null,
    [fichas, destinoId],
  )

  const diffs: DiffCampo[] = useMemo(() => {
    if (!envio) return []
    return construirDiff(fichaDestino, envio.campos, envio.respuestas)
  }, [envio, fichaDestino])

  const resumenCambios = useMemo(() => {
    const lines: string[] = []
    for (const d of diffs) {
      if (d.ambito !== 'global') continue
      if (d.tipo === 'rellenar' && d.valorTally) {
        lines.push(`${labelCampoActividad(d.campo)}: (vacío) → ${d.valorTally}`)
      } else if (d.tipo === 'conflicto') {
        const dec = decisiones[d.campo]?.decision ?? 'equipo'
        if (dec === 'tally') {
          lines.push(
            `${labelCampoActividad(d.campo)}: ${d.valorActual} → ${d.valorTally}`,
          )
        } else if (dec === 'manual' && decisiones[d.campo]?.valor) {
          lines.push(
            `${labelCampoActividad(d.campo)}: ${d.valorActual} → ${decisiones[d.campo]?.valor}`,
          )
        }
      }
    }
    if (confirmAccion === 'vincular' || confirmAccion === 'crear_nuevo') {
      const yaMemb = membresias.some(
        (m) =>
          m.evento_id === eventoId &&
          m.speaker_id === (confirmAccion === 'crear_nuevo' ? null : destinoId),
      )
      if (confirmAccion === 'crear_nuevo' || (!yaMemb && destinoId)) {
        lines.push('Se crea o confirma la membresía en este evento (PENDIENTE_CONTACTAR si es nueva).')
      }
      if (
        fichaDestino &&
        !fichaDestino.email &&
        envio?.campos?.email
      ) {
        lines.push(`Se llena el email: ${envio.campos.email}`)
      }
    }
    if (confirmAccion === 'rechazar') {
      lines.push('No se aplica ningún campo. El envío queda rechazado.')
    }
    if (confirmAccion === 'fusionar') {
      lines.push('Se re-apuntan membresías y gestiones al ganador y se elimina el otro registro.')
    }
    return lines
  }, [
    diffs,
    decisiones,
    confirmAccion,
    membresias,
    eventoId,
    destinoId,
    fichaDestino,
    envio,
  ])

  if (!valid) {
    return <p className="p-4 text-sm text-muted-foreground">Caso inválido.</p>
  }
  if (!okAgenda) {
    return <Navigate to={`/workspace/${eventoId}/agenda/speakers`} replace />
  }

  async function ejecutar() {
    if (!envio || !confirmAccion) return
    setBusy(true)
    try {
      const decs = construirDecisiones(
        Object.entries(decisiones).map(([campo, v]) => ({
          campo,
          decision: v.decision,
          valor: v.valor,
        })),
      )
      if (confirmAccion === 'fusionar') {
        if (!envio.speaker_id || !destinoId) {
          throw new Error('requiere_fusion')
        }
        await fusionarSpeakers({
          ganadorId: destinoId,
          perdedorId: envio.speaker_id,
          decisiones: decs.map((d) => ({
            campo: d.campo,
            decision: (d.decision === 'tally'
              ? 'perdedor'
              : d.decision === 'equipo'
                ? 'ganador'
                : 'manual') as 'ganador' | 'perdedor' | 'manual',
            valor: d.valor,
          })) as Array<{
            campo: string
            decision: 'ganador' | 'perdedor' | 'manual'
            valor?: string
          }>,
          envioId: envio.id,
        })
      } else {
        await resolverTallyEnvio({
          envioId: envio.id,
          accion: confirmAccion,
          speakerId: destinoId,
          decisiones: decs,
          nombreParaSlug: envio.campos?.nombre ?? envio.nombre,
        })
      }
      toast.success('Revisión resuelta')
      navigate(`/workspace/${eventoId}/agenda/speakers/revisiones`)
    } catch (err) {
      toast.error(mensajeErrorRevision(err))
    } finally {
      setBusy(false)
      setConfirmAccion(null)
    }
  }

  const emailOtra = envio?.razon === 'email_otra_persona'
  const puedeFus =
    puedeFusionar(usuario) &&
    Boolean(envio?.speaker_id) &&
    Boolean(destinoId) &&
    envio?.speaker_id !== destinoId

  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="ghost" size="sm" asChild>
          <Link to={`/workspace/${eventoId}/agenda/speakers/revisiones`}>
            <ArrowLeft className="size-4" /> Lista
          </Link>
        </Button>
        <h1 className="text-lg font-semibold">Caso Tally</h1>
        {envio && (
          <Badge variant="outline">
            {labelConfianzaTally(envio.confianza)}
          </Badge>
        )}
      </div>

      {loading ? (
        <p className="text-sm text-muted-foreground">Cargando…</p>
      ) : error || !envio ? (
        <p className="text-sm text-destructive" role="alert">
          {error ?? 'Sin datos'}
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            {timestampAFechaHoraBogota(envio.created_at)} ·{' '}
            {labelRazonTallyEnvio(envio.razon)}
          </p>

          {emailOtra && (
            <div
              className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              role="alert"
            >
              <p className="font-medium">Email de otra persona</p>
              <p>
                El email pertenece a otra persona distinta del candidato por
                nombre.
              </p>
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="space-y-3 rounded-md border border-border p-3">
              <h2 className="text-sm font-semibold">Candidatos / ficha</h2>
              {(envio.candidatos ?? []).length === 0 && !envio.speaker_id && (
                <p className="text-xs text-muted-foreground">
                  Sin candidatos. Puedes crear persona nueva o buscar otra.
                </p>
              )}
              <ul className="flex flex-col gap-2">
                {[
                  ...(envio.speaker_id
                    ? [{ speaker_id: envio.speaker_id, razon: 'envio' }]
                    : []),
                  ...(envio.candidatos ?? []),
                ].map((c) => {
                  const sp = fichas.find((f) => f.id === c.speaker_id)
                  const mems = membresias.filter(
                    (m) => m.speaker_id === c.speaker_id,
                  )
                  const selected = destinoId === c.speaker_id
                  return (
                    <li key={`${c.speaker_id}-${c.razon}`}>
                      <button
                        type="button"
                        className={cn(
                          'w-full rounded-md border px-3 py-2 text-left text-xs',
                          selected
                            ? 'border-secondary bg-secondary/10'
                            : 'border-border',
                        )}
                        onClick={() => setDestinoId(c.speaker_id)}
                      >
                        <p className="font-medium">
                          {sp?.nombre ?? c.speaker_id}
                        </p>
                        <p className="text-muted-foreground">
                          {[sp?.cargo, sp?.empresa, sp?.email || 'sin email']
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                        <ul className="mt-1 text-muted-foreground">
                          {mems.map((m) => (
                            <li key={`${m.evento_id}-${m.speaker_id}`}>
                              {m.evento_nombre ?? m.evento_id}: {m.estado}
                              {m.evento_id === eventoId
                                ? ' (este evento)'
                                : ''}
                            </li>
                          ))}
                        </ul>
                      </button>
                    </li>
                  )
                })}
              </ul>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setBuscarOpen(true)}
              >
                Elegir otro speaker
              </Button>
            </section>

            <section className="space-y-3 rounded-md border border-border p-3">
              <h2 className="text-sm font-semibold">Tally</h2>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                {Object.entries(envio.campos ?? {}).map(([k, v]) =>
                  v ? (
                    <div key={k} className="contents">
                      <dt className="text-muted-foreground">
                        {labelCampoActividad(k)}
                      </dt>
                      <dd className="min-w-0 truncate">{v}</dd>
                    </div>
                  ) : null,
                )}
              </dl>
              {(envio.respuestas?.length ?? 0) > 0 && (
                <div className="border-t border-border pt-2">
                  <p className="mb-1 text-xs font-medium">
                    Respuestas del evento (solo lectura)
                  </p>
                  <ul className="space-y-1 text-xs text-muted-foreground">
                    {envio.respuestas!.map((r, i) => (
                      <li key={i}>
                        {(r.label || 'Campo').trim()}:{' '}
                        {typeof r.valor === 'string'
                          ? r.valor
                          : JSON.stringify(r.valor)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          </div>

          <section className="space-y-2 rounded-md border border-border p-3">
            <h2 className="text-sm font-semibold">Diff</h2>
            {diffs.filter((d) => d.ambito === 'global' && d.tipo !== 'igual')
              .length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Sin conflictos ni campos por rellenar en la ficha elegida.
              </p>
            ) : (
              <ul className="space-y-3">
                {diffs
                  .filter((d) => d.ambito === 'global' && d.tipo !== 'igual')
                  .map((d) => (
                    <li key={d.campo} className="text-xs">
                      <p className="font-medium">
                        {labelCampoActividad(d.campo)} · {d.tipo}
                      </p>
                      <p className="text-muted-foreground">
                        Equipo: {d.valorActual ?? '—'} · Tally:{' '}
                        {d.valorTally ?? '—'}
                      </p>
                      {d.tipo === 'conflicto' && (
                        <div className="mt-1 flex flex-wrap gap-3">
                          {(
                            [
                              ['equipo', 'Conservar equipo'],
                              ['tally', 'Tomar Tally'],
                              ['manual', 'Editar a mano'],
                            ] as const
                          ).map(([val, lab]) => (
                            <label
                              key={val}
                              className="flex items-center gap-1.5"
                            >
                              <input
                                type="radio"
                                name={`dec-${d.campo}`}
                                value={val}
                                checked={
                                  (decisiones[d.campo]?.decision ?? 'equipo') ===
                                  val
                                }
                                onChange={() =>
                                  setDecisiones((prev) => ({
                                    ...prev,
                                    [d.campo]: {
                                      decision: val,
                                      valor: prev[d.campo]?.valor,
                                    },
                                  }))
                                }
                              />
                              <span>{lab}</span>
                            </label>
                          ))}
                        </div>
                      )}
                      {decisiones[d.campo]?.decision === 'manual' && (
                        <Input
                          className="mt-1 h-8"
                          value={decisiones[d.campo]?.valor ?? ''}
                          onChange={(ev) =>
                            setDecisiones((prev) => ({
                              ...prev,
                              [d.campo]: {
                                decision: 'manual',
                                valor: ev.target.value,
                              },
                            }))
                          }
                        />
                      )}
                    </li>
                  ))}
              </ul>
            )}
          </section>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={!destinoId}
              onClick={() => setConfirmAccion('vincular')}
            >
              Vincular a este candidato
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setConfirmAccion('crear_nuevo')}
            >
              Crear persona nueva
            </Button>
            {puedeFus && (
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmAccion('fusionar')}
              >
                Fusionar con este candidato
              </Button>
            )}
            <Button
              type="button"
              variant="destructive"
              onClick={() => setConfirmAccion('rechazar')}
            >
              Rechazar
            </Button>
          </div>
        </>
      )}

      <Dialog
        open={confirmAccion != null}
        onOpenChange={(o) => {
          if (!o) setConfirmAccion(null)
        }}
      >
        <DialogContent className="min-w-0">
          <DialogHeader>
            <DialogTitle>Confirmar acción</DialogTitle>
            <DialogDescription>
              Revisa los cambios antes de continuar.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-60 list-disc space-y-1 overflow-y-auto pl-4 text-xs">
            {resumenCambios.length === 0 ? (
              <li>Sin cambios de campos.</li>
            ) : (
              resumenCambios.map((l) => <li key={l}>{l}</li>)
            )}
          </ul>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setConfirmAccion(null)}
              disabled={busy}
            >
              Cancelar
            </Button>
            <Button type="button" onClick={() => void ejecutar()} disabled={busy}>
              {busy ? 'Aplicando…' : 'Confirmar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={buscarOpen} onOpenChange={setBuscarOpen}>
        <DialogContent className="min-w-0">
          <DialogHeader>
            <DialogTitle>Elegir otro speaker</DialogTitle>
          </DialogHeader>
          <Label htmlFor="busq-rev">Buscar</Label>
          <Input
            id="busq-rev"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Nombre, email o empresa"
          />
          <ul className="max-h-48 space-y-1 overflow-y-auto text-xs">
            {resultados.map((sp) => (
              <li key={sp.id}>
                <button
                  type="button"
                  className="w-full rounded border border-border px-2 py-1.5 text-left hover:bg-muted/50"
                  onClick={() => {
                    setDestinoId(sp.id)
                    setFichas((prev) =>
                      prev.some((p) => p.id === sp.id)
                        ? prev
                        : [
                            ...prev,
                            {
                              id: sp.id,
                              nombre: sp.nombre,
                              email: sp.email,
                              cargo: sp.cargo,
                              empresa: sp.empresa,
                              telefono: sp.telefono,
                              pais: sp.pais,
                              ciudad: sp.ciudad,
                              linkedin_url: sp.linkedin_url,
                              foto_url: sp.foto_url,
                            },
                          ],
                    )
                    setBuscarOpen(false)
                  }}
                >
                  {sp.nombre} · {sp.email || 'sin email'}
                </button>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  )
}
