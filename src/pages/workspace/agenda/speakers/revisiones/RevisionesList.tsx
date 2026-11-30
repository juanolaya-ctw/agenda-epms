import { useEffect, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/contexts/AuthContext'
import {
  listarPendientesEvento,
  type TallyEnvioRevision,
} from '@/hooks/useRevisionesData'
import { timestampAFechaHoraBogota } from '@/lib/bogotaDate'
import { labelConfianzaTally, puedeResolverRevision } from '@/lib/tallyRevision'
import {
  labelEstadoTallyEnvio,
  labelRazonTallyEnvio,
} from '@/lib/tallyEnvioLabels'
import { isUuid } from '@/lib/isUuid'

export function RevisionesList() {
  const { id: eventoId } = useParams<{ id: string }>()
  const { usuario } = useAuth()
  const navigate = useNavigate()
  const [rows, setRows] = useState<TallyEnvioRevision[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const okAgenda = puedeResolverRevision(usuario)
  const validId = eventoId && isUuid(eventoId)

  useEffect(() => {
    if (!validId || !okAgenda) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void listarPendientesEvento(eventoId!)
      .then((data) => {
        if (!cancelled) setRows(data)
      })
      .catch(() => {
        if (!cancelled) {
          setError('No se pudieron cargar las revisiones.')
          toast.error('No se pudieron cargar las revisiones.')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [eventoId, validId, okAgenda])

  if (!validId) {
    return <p className="p-4 text-sm text-muted-foreground">Workspace inválido.</p>
  }
  if (!okAgenda) {
    return <Navigate to={`/workspace/${eventoId}/agenda/speakers`} replace />
  }

  return (
    <div className="flex flex-col gap-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => navigate(`/workspace/${eventoId}/agenda/speakers`)}
        >
          <ArrowLeft className="size-4" /> Speakers
        </Button>
        <h1 className="text-lg font-semibold">Revisiones Tally</h1>
      </div>

      {loading ? (
        <p className="text-sm text-muted-foreground">Cargando…</p>
      ) : error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No hay envíos pendientes de revisión.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Fecha</th>
                <th className="px-3 py-2 font-medium">Nombre</th>
                <th className="px-3 py-2 font-medium">Razón</th>
                <th className="px-3 py-2 font-medium">Confianza</th>
                <th className="px-3 py-2 font-medium">Candidatos</th>
                <th className="px-3 py-2 font-medium" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                    {timestampAFechaHoraBogota(r.created_at)}
                  </td>
                  <td className="px-3 py-2 min-w-0 max-w-[12rem] truncate">
                    {r.nombre?.trim() || '—'}
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {labelRazonTallyEnvio(r.razon)}
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant="outline" className="font-normal">
                      {labelConfianzaTally(r.confianza)}
                    </Badge>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">
                    {r.candidatos?.length ?? 0}
                    <span className="sr-only">
                      {' '}
                      · {labelEstadoTallyEnvio(r.estado)}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Button type="button" variant="outline" size="sm" asChild>
                      <Link
                        to={`/workspace/${eventoId}/agenda/speakers/revisiones/${r.id}`}
                      >
                        Abrir
                      </Link>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
