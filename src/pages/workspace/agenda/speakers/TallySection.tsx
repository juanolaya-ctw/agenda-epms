import { Link } from 'react-router-dom'
import { Badge } from '@/components/ui/badge'
import { timestampAFechaHoraBogota } from '@/lib/bogotaDate'
import { labelRazonTallyEnvio } from '@/lib/tallyEnvioLabels'
import { TALLY_ENVIO_ESTADO_LABELS } from '@/lib/tallyEnvioLabels'
import type { TallyEnvioPerfil } from '@/hooks/useProcedenciaData'

type Props = {
  envios: TallyEnvioPerfil[]
  /** Workspace evento (null/undefined = CRM global). */
  eventoId: string | null
  tallyEnvioAceptadoId: string | null
  nombresEvento: Map<string, string>
  esAgenda: boolean
  loading?: boolean
  error?: string | null
}

function estadoLabel(estado: string): string {
  return (
    TALLY_ENVIO_ESTADO_LABELS[estado as keyof typeof TALLY_ENVIO_ESTADO_LABELS] ??
    estado
  )
}

function camposResumen(campos: Record<string, unknown> | null): string {
  if (!campos) return '—'
  const keys = Object.keys(campos).filter(
    (k) => campos[k] != null && String(campos[k]).trim() !== '',
  )
  if (keys.length === 0) return '—'
  return keys
    .slice(0, 8)
    .map((k) => `${k}: ${String(campos[k])}`)
    .join(' · ')
}

export function TallySection({
  envios,
  eventoId,
  tallyEnvioAceptadoId,
  nombresEvento,
  esAgenda,
  loading,
  error,
}: Props) {
  if (loading) {
    return (
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">Tally</h3>
        <p className="text-xs text-muted-foreground">Cargando envíos…</p>
      </div>
    )
  }
  if (error) {
    return (
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">Tally</h3>
        <p className="text-xs text-destructive">{error}</p>
      </div>
    )
  }

  const aceptado =
    (tallyEnvioAceptadoId
      ? envios.find((e) => e.id === tallyEnvioAceptadoId)
      : null) ??
    (eventoId
      ? envios.find(
          (e) =>
            e.evento_id === eventoId &&
            ['aceptado', 'auto_vinculado', 'creado'].includes(e.estado),
        )
      : null)

  const delEvento = eventoId
    ? envios.filter((e) => e.evento_id === eventoId)
    : []
  const otros = eventoId
    ? envios.filter((e) => e.evento_id && e.evento_id !== eventoId)
    : []

  // CRM: agrupar por evento
  const porEvento = new Map<string, TallyEnvioPerfil[]>()
  if (!eventoId) {
    for (const e of envios) {
      const key = e.evento_id ?? '_sin_evento'
      const list = porEvento.get(key) ?? []
      list.push(e)
      porEvento.set(key, list)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold">Tally</h3>

      {eventoId && (
        <>
          <div className="rounded-md border border-border px-2.5 py-2 text-xs">
            <p className="font-medium">Envío aceptado de este evento</p>
            {aceptado ? (
              <div className="mt-1.5 flex flex-col gap-1 text-muted-foreground">
                <p>
                  {timestampAFechaHoraBogota(
                    aceptado.submitted_at ?? aceptado.created_at,
                  ) ?? '—'}{' '}
                  · {estadoLabel(aceptado.estado)}
                  {aceptado.tally_form_id
                    ? ` · form ${aceptado.tally_form_id}`
                    : ''}
                </p>
                <p>
                  Evento:{' '}
                  {aceptado.evento_id
                    ? (nombresEvento.get(aceptado.evento_id) ?? aceptado.evento_id)
                    : '—'}
                </p>
                <p className="break-words">
                  Campos: {camposResumen(aceptado.campos)}
                </p>
                {Array.isArray(aceptado.respuestas) &&
                  aceptado.respuestas.length > 0 && (
                    <p className="break-words">
                      Respuestas:{' '}
                      {(aceptado.respuestas as Array<{ label?: string; valor?: unknown }>)
                        .slice(0, 6)
                        .map(
                          (r) =>
                            `${r.label ?? '?'}: ${r.valor != null ? String(r.valor) : '—'}`,
                        )
                        .join(' · ')}
                    </p>
                  )}
                {aceptado.payload_raw != null && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-foreground">
                      Payload
                    </summary>
                    <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/40 p-2 text-[10px]">
                      {JSON.stringify(aceptado.payload_raw, null, 2)}
                    </pre>
                  </details>
                )}
                <p className="text-[10px] opacity-70">
                  Ref. envío aceptado · {aceptado.id.slice(0, 8)}…
                </p>
              </div>
            ) : (
              <p className="mt-1 text-muted-foreground">
                No hay envío aceptado en este evento.
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <p className="text-xs font-medium">Envíos de este evento</p>
            {delEvento.length === 0 ? (
              <p className="text-xs text-muted-foreground">Sin envíos.</p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {delEvento.map((e) => (
                  <li
                    key={e.id}
                    className="flex flex-wrap items-center gap-2 rounded border border-border px-2 py-1.5 text-xs"
                  >
                    <span>
                      {timestampAFechaHoraBogota(
                        e.submitted_at ?? e.created_at,
                      ) ?? '—'}
                    </span>
                    <Badge variant="outline" className="text-[10px]">
                      {estadoLabel(e.estado)}
                    </Badge>
                    {e.razon && (
                      <span className="text-muted-foreground">
                        {labelRazonTallyEnvio(e.razon)}
                      </span>
                    )}
                    {esAgenda && e.estado === 'pendiente_revision' && eventoId && (
                      <Link
                        to={`/workspace/${eventoId}/agenda/speakers/revisiones/${e.id}`}
                        className="text-secondary underline-offset-2 hover:underline"
                      >
                        Revisar
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {otros.length > 0 && (
            <p className="text-xs text-muted-foreground">
              También hay envíos en otros eventos:{' '}
              {[
                ...new Set(
                  otros.map(
                    (e) =>
                      `${nombresEvento.get(e.evento_id!) ?? 'Evento'} (${timestampAFechaHoraBogota(e.created_at) ?? '—'})`,
                  ),
                ),
              ].join('; ')}
              .
            </p>
          )}
        </>
      )}

      {!eventoId && (
        <div className="flex flex-col gap-3">
          {envios.length === 0 ? (
            <p className="text-xs text-muted-foreground">Sin envíos Tally.</p>
          ) : (
            [...porEvento.entries()].map(([evKey, list]) => (
              <div key={evKey} className="flex flex-col gap-1.5">
                <p className="text-xs font-medium">
                  {evKey === '_sin_evento'
                    ? 'Sin evento'
                    : (nombresEvento.get(evKey) ?? evKey)}
                </p>
                <ul className="flex flex-col gap-1.5">
                  {list.map((e) => (
                    <li
                      key={e.id}
                      className="flex flex-wrap items-center gap-2 rounded border border-border px-2 py-1.5 text-xs"
                    >
                      <span>
                        {timestampAFechaHoraBogota(
                          e.submitted_at ?? e.created_at,
                        ) ?? '—'}
                      </span>
                      <Badge variant="outline" className="text-[10px]">
                        {estadoLabel(e.estado)}
                      </Badge>
                      {e.razon && (
                        <span className="text-muted-foreground">
                          {labelRazonTallyEnvio(e.razon)}
                        </span>
                      )}
                      {esAgenda &&
                        e.estado === 'pendiente_revision' &&
                        e.evento_id && (
                          <Link
                            to={`/workspace/${e.evento_id}/agenda/speakers/revisiones/${e.id}`}
                            className="text-secondary underline-offset-2 hover:underline"
                          >
                            Revisar
                          </Link>
                        )}
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}
