import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  cargarMembresiasSpeakers,
  cargarNombresEventos,
  listarColaGlobal,
  resolverTallyEnvio,
  type TallyEnvioRevision,
} from '@/hooks/useRevisionesData'
import { timestampAFechaHoraBogota } from '@/lib/bogotaDate'
import {
  labelConfianzaTally,
  mensajeErrorRevision,
} from '@/lib/tallyRevision'
import { labelRazonTallyEnvio } from '@/lib/tallyEnvioLabels'
import type { Workspace } from '@/contexts/WorkspaceContext'

type Props = {
  workspaces: Workspace[]
}

export function CrmRevisionesTally({ workspaces }: Props) {
  const [rows, setRows] = useState<TallyEnvioRevision[]>([])
  const [nombresEvento, setNombresEvento] = useState<Record<string, string>>(
    {},
  )
  const [cruceIds, setCruceIds] = useState<Set<string>>(() => new Set())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [asignarDe, setAsignarDe] = useState<string | null>(null)
  const [eventoAsignar, setEventoAsignar] = useState<string>('')
  const [busy, setBusy] = useState(false)

  async function reload() {
    setLoading(true)
    setError(null)
    try {
      const data = await listarColaGlobal()
      setRows(data)
      const evIds = [
        ...new Set(
          data.map((r) => r.evento_id).filter((x): x is string => !!x),
        ),
      ]
      const nombres = await cargarNombresEventos(evIds)
      setNombresEvento(nombres)
      const candIds = [
        ...new Set(
          data.flatMap((r) => [
            ...(r.speaker_id ? [r.speaker_id] : []),
            ...(r.candidatos ?? []).map((c) => c.speaker_id),
          ]),
        ),
      ]
      const mems = await cargarMembresiasSpeakers(candIds)
      const cruz = new Set<string>()
      for (const r of data) {
        if (!r.evento_id) continue
        const ids = [
          ...(r.speaker_id ? [r.speaker_id] : []),
          ...(r.candidatos ?? []).map((c) => c.speaker_id),
        ]
        const otros = mems.some(
          (m) => ids.includes(m.speaker_id) && m.evento_id !== r.evento_id,
        )
        if (otros) cruz.add(r.id)
      }
      setCruceIds(cruz)
    } catch {
      setError('No se pudieron cargar las revisiones Tally.')
      toast.error('No se pudieron cargar las revisiones Tally.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void reload()
  }, [])

  const eventosOpts = useMemo(
    () => workspaces.map((w) => ({ id: w.id, nombre: w.nombre })),
    [workspaces],
  )

  async function asignar(envioId: string) {
    if (!eventoAsignar) {
      toast.error('Elige un evento.')
      return
    }
    setBusy(true)
    try {
      await resolverTallyEnvio({
        envioId,
        accion: 'asignar_evento',
        eventoId: eventoAsignar,
        nombreParaSlug: 'speaker',
      })
      toast.success('Envío asignado al evento')
      setAsignarDe(null)
      await reload()
    } catch (err) {
      toast.error(mensajeErrorRevision(err))
    } finally {
      setBusy(false)
    }
  }

  async function rechazar(envioId: string) {
    setBusy(true)
    try {
      await resolverTallyEnvio({ envioId, accion: 'rechazar' })
      toast.success('Envío rechazado')
      await reload()
    } catch (err) {
      toast.error(mensajeErrorRevision(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      id="revisiones-tally"
      className="mt-8 space-y-3 scroll-mt-20"
    >
      <h2 className="text-base font-semibold">Revisiones Tally</h2>
      {loading ? (
        <p className="text-sm text-muted-foreground">Cargando…</p>
      ) : error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No hay envíos pendientes ni formularios desconocidos.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-left text-xs">
            <thead className="bg-muted/50 text-muted-foreground">
              <tr>
                <th className="px-2 py-1.5 font-medium">Fecha</th>
                <th className="px-2 py-1.5 font-medium">Nombre</th>
                <th className="px-2 py-1.5 font-medium">Evento</th>
                <th className="px-2 py-1.5 font-medium">Razón</th>
                <th className="px-2 py-1.5 font-medium">Confianza</th>
                <th className="px-2 py-1.5 font-medium" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const desconocido = r.estado === 'formulario_desconocido'
                const evNombre = r.evento_id
                  ? nombresEvento[r.evento_id] ?? r.evento_id
                  : '—'
                return (
                  <tr key={r.id} className="border-t border-border">
                    <td className="px-2 py-1.5 whitespace-nowrap text-muted-foreground">
                      {timestampAFechaHoraBogota(r.created_at)}
                    </td>
                    <td className="px-2 py-1.5 min-w-0 max-w-[10rem] truncate">
                      {r.nombre?.trim() || '—'}
                      {cruceIds.has(r.id) && (
                        <Badge
                          variant="outline"
                          className="ml-1 font-normal"
                        >
                          Cruza eventos
                        </Badge>
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-muted-foreground">
                      {evNombre}
                    </td>
                    <td className="px-2 py-1.5 text-muted-foreground">
                      {labelRazonTallyEnvio(r.razon)}
                    </td>
                    <td className="px-2 py-1.5">
                      <Badge variant="outline" className="font-normal">
                        {labelConfianzaTally(r.confianza)}
                      </Badge>
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      {desconocido ? (
                        <div className="flex flex-wrap justify-end gap-1">
                          {asignarDe === r.id ? (
                            <>
                              <Select
                                value={eventoAsignar}
                                onValueChange={setEventoAsignar}
                              >
                                <SelectTrigger className="h-8 w-40">
                                  <SelectValue placeholder="Evento" />
                                </SelectTrigger>
                                <SelectContent>
                                  {eventosOpts.map((e) => (
                                    <SelectItem key={e.id} value={e.id}>
                                      {e.nombre}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <Button
                                type="button"
                                size="sm"
                                disabled={busy}
                                onClick={() => void asignar(r.id)}
                              >
                                Confirmar
                              </Button>
                            </>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setAsignarDe(r.id)
                                setEventoAsignar('')
                              }}
                            >
                              Asignar a evento
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={busy}
                            onClick={() => void rechazar(r.id)}
                          >
                            Rechazar
                          </Button>
                        </div>
                      ) : r.evento_id ? (
                        <Button type="button" size="sm" variant="outline" asChild>
                          <Link
                            to={`/workspace/${r.evento_id}/agenda/speakers/revisiones/${r.id}`}
                          >
                            Abrir
                          </Link>
                        </Button>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
