import { memo, type RefObject } from 'react'
import {
  Eye,
  Flag,
  Link,
  NotebookPen,
  Pencil,
  Trash2,
  UserMinus,
} from 'lucide-react'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { TableCell, TableRow } from '@/components/ui/table'
import { InlineText } from '@/components/InlineText'
import {
  DeferredSelect,
  type DeferredSelectOption,
} from '@/components/DeferredSelect'
import { DeferredDateInput } from '@/components/DeferredDateInput'
import type {
  MembresiaProspeccionPatch,
  PropiedadCustom,
  Speaker,
  SpeakerEditable,
} from '@/hooks/useSpeakersData'
import {
  ESTADO_LABELS,
  EVENTO_SPEAKER_ESTADOS,
  isEventoSpeakerEstado,
  type EventoSpeakerEstado,
} from '@/lib/eventoSpeakerEstado'
import { timestampAYmdBogota } from '@/lib/bogotaDate'
import { EMAIL_RE } from '@/lib/speakerEmail'
import { cn } from '@/lib/utils'
import { FuenteBadge, iniciales, resumenValor, toolkitUrl } from './speakerUtils'
import { SPEAKERS_ACCIONES_ID, propiedadIdFromColumn } from './speakersColumnOrder'

export const RESPONSABLE_NONE = '__none__'
export const RESPONSABLE_OTRO = '__otro__'

export type CampoTexto = Extract<
  keyof SpeakerEditable,
  | 'nombre'
  | 'cargo'
  | 'empresa'
  | 'pais'
  | 'email'
  | 'telefono'
  | 'linkedin_url'
  | 'ciudad'
  | 'tipo_documento'
  | 'numero_documento'
  | 'email_secundario'
>

/** Ancho fijo + overflow: max-w solo no basta en tablas con whitespace-nowrap. */
export const CELL_URL = 'w-[160px] max-w-[160px] overflow-hidden'
export const CELL_EMAIL = 'w-[180px] max-w-[180px] overflow-hidden'

const emailOpcional = (v: string) => v === '' || EMAIL_RE.test(v)

export function toStr(v: unknown): string {
  return v == null ? '' : String(v)
}

const ESTADO_OPCIONES: DeferredSelectOption[] = EVENTO_SPEAKER_ESTADOS.map(
  (e) => ({ value: e, label: ESTADO_LABELS[e] }),
)

function Truncated({
  value,
  className,
}: {
  value: string
  className?: string
}) {
  const text = value || '—'
  return (
    <span
      className={cn('block min-w-0 truncate', className)}
      title={value || undefined}
    >
      {text}
    </span>
  )
}

/** Acciones de fila; viven en un ref estable para no romper el memo. */
export type SpeakerRowActions = {
  abrirPerfil: (sp: Speaker) => void
  guardarCampo: (sp: Speaker, campo: CampoTexto, valor: string) => Promise<void>
  guardarValor: (speakerId: string, propId: string, valor: unknown) => Promise<void>
  guardarMembresia: (
    sp: Speaker,
    patch: MembresiaProspeccionPatch,
  ) => Promise<void>
  cambiarEstado: (sp: Speaker, estado: EventoSpeakerEstado) => void
  cambiarResponsable: (sp: Speaker, value: string) => void
  guardarResponsableOtro: (sp: Speaker, texto: string) => Promise<void>
  commitSeguimiento: (sp: Speaker, committed: string, next: string) => void
  copiarToolkit: (url: string) => void
  registrarGestion: (sp: Speaker) => void
  desasociar: (sp: Speaker) => void
  eliminar: (sp: Speaker) => void
  reportar: (sp: Speaker) => void
}

export type SpeakerTableRowProps = {
  sp: Speaker
  index: number
  measureRef: (el: HTMLTableRowElement | null) => void
  columnIds: string[]
  propiedadesPorId: Map<string, PropiedadCustom>
  membresiaOv: MembresiaProspeccionPatch | undefined
  fieldOv: Partial<Record<CampoTexto, string>> | undefined
  valores: Record<string, unknown> | undefined
  valorOv: Record<string, unknown> | undefined
  /** Label ya resuelto; «…» mientras carga. */
  origen: string
  /** Label ya resuelto; «…» mientras carga. */
  ultimaGestion: string
  responsableOtroLocal: boolean
  responsableOtroDraft: string | undefined
  responsableOpciones: DeferredSelectOption[]
  nombreUsuarioPorId: Map<string, string>
  toolkitBaseUrl: string | null
  readOnly: boolean
  esAgenda: boolean
  puedeGestiones: boolean
  actionsRef: RefObject<SpeakerRowActions>
}

function SpeakerTableRowImpl({
  sp,
  index,
  measureRef,
  columnIds,
  propiedadesPorId,
  membresiaOv,
  fieldOv,
  valores,
  valorOv,
  origen,
  ultimaGestion,
  responsableOtroLocal,
  responsableOtroDraft,
  responsableOpciones,
  nombreUsuarioPorId,
  toolkitBaseUrl,
  readOnly,
  esAgenda,
  puedeGestiones,
  actionsRef,
}: SpeakerTableRowProps) {
  const a = () => actionsRef.current
  const m: Speaker & MembresiaProspeccionPatch = membresiaOv
    ? { ...sp, ...membresiaOv }
    : sp

  function campoActual(campo: CampoTexto): string {
    const ov = fieldOv?.[campo]
    if (ov !== undefined) return ov
    return toStr(sp[campo])
  }

  function valorActual(propId: string): unknown {
    if (valorOv && propId in valorOv) return valorOv[propId]
    return valores?.[propId]
  }

  function textoCampo(campo: CampoTexto, maxW: string) {
    return readOnly ? (
      <Truncated value={campoActual(campo)} />
    ) : (
      <div className={cn('min-w-0', maxW)}>
        <InlineText
          value={campoActual(campo)}
          validate={
            campo === 'email' || campo === 'email_secundario'
              ? emailOpcional
              : undefined
          }
          onSave={(v) => a().guardarCampo(sp, campo, v)}
        />
      </div>
    )
  }

  function renderCell(columnId: string) {
    const propId = propiedadIdFromColumn(columnId)
    if (propId) {
      const prop = propiedadesPorId.get(propId)
      if (!prop) return <TableCell key={columnId} />
      const v = valorActual(prop.id)
      return (
        <TableCell
          key={columnId}
          className="w-[160px] max-w-[160px] overflow-hidden text-xs text-muted-foreground"
        >
          {prop.tipo === 'checkbox' ? (
            <Checkbox
              aria-label={prop.nombre}
              checked={v === true || v === 'true'}
              disabled={readOnly}
              onCheckedChange={
                readOnly
                  ? undefined
                  : (checked) =>
                      void a().guardarValor(sp.id, prop.id, checked === true)
              }
            />
          ) : prop.tipo === 'texto' ? (
            readOnly ? (
              <Truncated value={toStr(v)} />
            ) : (
              <div className="min-w-0 max-w-[160px]">
                <InlineText
                  value={toStr(v)}
                  onSave={(next) => a().guardarValor(sp.id, prop.id, next)}
                />
              </div>
            )
          ) : prop.tipo === 'fecha' ? (
            readOnly ? (
              <Truncated value={toStr(v)} />
            ) : (
              <DeferredDateInput
                value={toStr(v)}
                ariaLabel={`${prop.nombre} de ${sp.nombre}`}
                className="h-7 text-xs"
                onCommit={(next) => void a().guardarValor(sp.id, prop.id, next)}
              />
            )
          ) : prop.tipo === 'select' ? (
            readOnly ? (
              <Truncated value={toStr(v)} />
            ) : (
              <DeferredSelect
                value={toStr(v) || undefined}
                displayLabel={toStr(v)}
                placeholder="—"
                ariaLabel={`${prop.nombre} de ${sp.nombre}`}
                triggerClassName="h-7 text-xs"
                options={prop.opciones.map((opt) => ({
                  value: opt,
                  label: opt,
                }))}
                onValueChange={(next) =>
                  void a().guardarValor(sp.id, prop.id, next)
                }
              />
            )
          ) : (
            <Truncated value={resumenValor(prop, v)} />
          )}
        </TableCell>
      )
    }

    switch (columnId) {
      case 'foto':
        return (
          <TableCell key={columnId}>
            <button
              type="button"
              className="cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => a().abrirPerfil(sp)}
              aria-label={`Abrir perfil de ${sp.nombre}`}
              title="Abrir perfil"
            >
              <Avatar size="sm">
                {sp.foto_url && (
                  <AvatarImage
                    src={sp.foto_url}
                    alt={sp.nombre}
                    loading="lazy"
                    decoding="async"
                  />
                )}
                <AvatarFallback>{iniciales(sp.nombre)}</AvatarFallback>
              </Avatar>
            </button>
          </TableCell>
        )
      case 'foto_url':
        return (
          <TableCell key={columnId} className={CELL_URL}>
            {sp.foto_url ? (
              <a
                href={sp.foto_url}
                target="_blank"
                rel="noopener noreferrer"
                title={sp.foto_url}
                className="block min-w-0 truncate text-xs text-secondary hover:underline"
              >
                {sp.foto_url}
              </a>
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
          </TableCell>
        )
      case 'nombre':
        return (
          <TableCell key={columnId} className="max-w-[200px]">
            {readOnly ? (
              <button
                type="button"
                onClick={() => a().abrirPerfil(sp)}
                className="block max-w-full truncate text-left font-semibold hover:underline"
                title={campoActual('nombre') || undefined}
              >
                {campoActual('nombre') || 'Sin nombre'}
              </button>
            ) : (
              <div className="min-w-0 max-w-[200px]">
                <InlineText
                  value={campoActual('nombre')}
                  placeholder="Sin nombre"
                  displayClassName="font-semibold"
                  onSave={(v) => a().guardarCampo(sp, 'nombre', v)}
                />
              </div>
            )}
          </TableCell>
        )
      case 'estado_evento':
        return (
          <TableCell key={columnId} className="min-w-[160px]">
            {readOnly ? (
              <span className="text-sm">
                {sp.estadoEnEvento ? ESTADO_LABELS[sp.estadoEnEvento] : '—'}
              </span>
            ) : (
              <DeferredSelect
                value={sp.estadoEnEvento ?? undefined}
                displayLabel={
                  sp.estadoEnEvento ? ESTADO_LABELS[sp.estadoEnEvento] : ''
                }
                placeholder="Estado"
                ariaLabel={`Estado de ${sp.nombre}`}
                triggerClassName="h-8 w-[170px]"
                options={ESTADO_OPCIONES}
                onValueChange={(v) => {
                  if (!isEventoSpeakerEstado(v)) return
                  a().cambiarEstado(sp, v)
                }}
              />
            )}
          </TableCell>
        )
      case 'cargo':
        return (
          <TableCell
            key={columnId}
            className="max-w-[160px] overflow-hidden text-muted-foreground"
          >
            {textoCampo('cargo', 'max-w-[160px]')}
          </TableCell>
        )
      case 'empresa':
        return (
          <TableCell
            key={columnId}
            className="max-w-[160px] overflow-hidden text-muted-foreground"
          >
            {textoCampo('empresa', 'max-w-[160px]')}
          </TableCell>
        )
      case 'pais':
        return (
          <TableCell key={columnId} className="max-w-[120px] overflow-hidden">
            {textoCampo('pais', 'max-w-[120px]')}
          </TableCell>
        )
      case 'email':
        return (
          <TableCell
            key={columnId}
            className={cn(CELL_EMAIL, 'text-muted-foreground')}
          >
            {textoCampo('email', 'max-w-[180px]')}
          </TableCell>
        )
      case 'telefono':
        return (
          <TableCell
            key={columnId}
            className="max-w-[120px] overflow-hidden text-muted-foreground"
          >
            {textoCampo('telefono', 'max-w-[120px]')}
          </TableCell>
        )
      case 'linkedin':
        return (
          <TableCell
            key={columnId}
            className={cn(CELL_URL, 'text-muted-foreground')}
          >
            {readOnly ? (
              <Truncated
                value={campoActual('linkedin_url')}
                className="text-secondary"
              />
            ) : (
              <div className="min-w-0 max-w-[160px]">
                <InlineText
                  value={campoActual('linkedin_url')}
                  displayClassName="truncate text-secondary"
                  onSave={(v) => a().guardarCampo(sp, 'linkedin_url', v)}
                />
              </div>
            )}
          </TableCell>
        )
      case 'ciudad':
        return (
          <TableCell
            key={columnId}
            className="max-w-[120px] overflow-hidden text-muted-foreground"
          >
            {textoCampo('ciudad', 'max-w-[120px]')}
          </TableCell>
        )
      case 'tipo_documento':
        return (
          <TableCell
            key={columnId}
            className="max-w-[100px] overflow-hidden text-muted-foreground"
          >
            {textoCampo('tipo_documento', 'max-w-[100px]')}
          </TableCell>
        )
      case 'numero_documento':
        return (
          <TableCell
            key={columnId}
            className="max-w-[120px] overflow-hidden text-muted-foreground"
          >
            {textoCampo('numero_documento', 'max-w-[120px]')}
          </TableCell>
        )
      case 'email_secundario':
        return (
          <TableCell
            key={columnId}
            className={cn(CELL_EMAIL, 'text-muted-foreground')}
          >
            {textoCampo('email_secundario', 'max-w-[180px]')}
          </TableCell>
        )
      case 'sesiones':
        return (
          <TableCell key={columnId}>
            {sp.sesionesEnEvento > 0 ? (
              <Badge variant="secondary">
                {sp.sesionesEnEvento} sesión
                {sp.sesionesEnEvento === 1 ? '' : 'es'}
              </Badge>
            ) : (
              <span className="text-xs text-muted-foreground">
                Sin sesiones
              </span>
            )}
          </TableCell>
        )
      case 'fuente':
        return (
          <TableCell key={columnId}>
            <FuenteBadge fuente={sp.fuente} />
          </TableCell>
        )
      case 'origen_ficha':
        return (
          <TableCell key={columnId} className="text-xs text-muted-foreground">
            {origen}
          </TableCell>
        )
      case 'toolkit': {
        const urlToolkit = toolkitUrl(toolkitBaseUrl, sp.toolkit_slug)
        return (
          <TableCell key={columnId}>
            {urlToolkit ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Copiar link del toolkit de ${sp.nombre}`}
                title="Copiar link del toolkit"
                onClick={() => a().copiarToolkit(urlToolkit)}
              >
                <Link />
              </Button>
            ) : (
              <span
                className="text-muted-foreground"
                title={
                  sp.toolkit_slug
                    ? 'Este evento no tiene dominio de toolkit configurado'
                    : undefined
                }
              >
                —
              </span>
            )}
          </TableCell>
        )
      }
      case 'responsable': {
        const enModoOtro =
          responsableOtroLocal ||
          (!!m.responsable_texto?.trim() && !m.responsable_id)
        const selectValue = m.responsable_id
          ? m.responsable_id
          : enModoOtro
            ? RESPONSABLE_OTRO
            : RESPONSABLE_NONE
        const displayLabel = m.responsable_id
          ? (nombreUsuarioPorId.get(m.responsable_id) ||
            m.responsable_texto ||
            'Sin nombre')
          : enModoOtro
            ? 'Otro…'
            : 'Sin responsable'
        const textoLibre = responsableOtroDraft ?? m.responsable_texto ?? ''
        return (
          <TableCell key={columnId} className="min-w-[180px]">
            {readOnly ? (
              <Truncated value={m.responsable_texto ?? ''} />
            ) : (
              <div className="flex min-w-0 flex-col gap-1">
                <DeferredSelect
                  value={selectValue}
                  displayLabel={displayLabel}
                  placeholder="Sin responsable"
                  ariaLabel={`Responsable de ${sp.nombre}`}
                  triggerClassName="h-8 w-[170px]"
                  options={responsableOpciones}
                  onValueChange={(v) => a().cambiarResponsable(sp, v)}
                />
                {enModoOtro && (
                  <div className="min-w-0 max-w-[170px]">
                    <InlineText
                      value={textoLibre}
                      placeholder="Nombre libre"
                      onSave={(texto) => a().guardarResponsableOtro(sp, texto)}
                    />
                  </div>
                )}
              </div>
            )}
          </TableCell>
        )
      }
      case 'proximo_seguimiento': {
        const committed = timestampAYmdBogota(m.proximo_seguimiento_at) ?? ''
        const nota = m.proximo_seguimiento_nota?.trim() ?? ''
        return (
          <TableCell key={columnId} className="min-w-[140px]">
            {readOnly ? (
              <span className="text-sm" title={nota || undefined}>
                {committed || '—'}
              </span>
            ) : (
              <div title={nota || 'Próximo seguimiento (Bogotá)'}>
                <DeferredDateInput
                  value={committed}
                  ariaLabel={`Próximo seguimiento de ${sp.nombre}`}
                  className="h-7 w-[140px] min-w-0 text-xs"
                  onCommit={(next) =>
                    a().commitSeguimiento(sp, committed, next)
                  }
                />
              </div>
            )}
          </TableCell>
        )
      }
      case 'viaticos':
        return (
          <TableCell key={columnId} className="min-w-[120px]">
            <div className="flex items-center gap-2">
              <Checkbox
                aria-label={`Requiere viáticos: ${sp.nombre}`}
                checked={m.requiere_viaticos === true}
                disabled={readOnly}
                onCheckedChange={
                  readOnly
                    ? undefined
                    : (checked) =>
                        void a().guardarMembresia(sp, {
                          requiere_viaticos: checked === true,
                        })
                }
              />
              {readOnly ? (
                <Truncated value={m.viaticos_nota ?? ''} className="text-xs" />
              ) : (
                <div className="min-w-0 max-w-[100px]">
                  <InlineText
                    value={m.viaticos_nota ?? ''}
                    placeholder="Nota"
                    onSave={(nota) =>
                      a().guardarMembresia(sp, {
                        viaticos_nota: nota.trim() || null,
                      })
                    }
                  />
                </div>
              )}
            </div>
          </TableCell>
        )
      case 'pista_espacio':
        return (
          <TableCell
            key={columnId}
            className="max-w-[140px] overflow-hidden text-muted-foreground"
          >
            {readOnly ? (
              <Truncated value={m.pista_espacio ?? ''} />
            ) : (
              <div className="min-w-0 max-w-[140px]">
                <InlineText
                  value={m.pista_espacio ?? ''}
                  onSave={(v) =>
                    a().guardarMembresia(sp, {
                      pista_espacio: v.trim() || null,
                    })
                  }
                />
              </div>
            )}
          </TableCell>
        )
      case 'notas_internas': {
        if (!esAgenda) return <TableCell key={columnId} />
        const texto = m.notas_internas ?? ''
        return (
          <TableCell
            key={columnId}
            className="max-w-[180px] overflow-hidden text-muted-foreground"
          >
            <button
              type="button"
              className="block min-w-0 max-w-[180px] truncate text-left text-sm hover:underline"
              title={texto || 'Editar en perfil'}
              onClick={() => a().abrirPerfil(sp)}
            >
              {texto || '—'}
            </button>
          </TableCell>
        )
      }
      case 'ultima_gestion':
        if (!esAgenda) return <TableCell key={columnId} />
        return (
          <TableCell
            key={columnId}
            className="max-w-[160px] overflow-hidden text-muted-foreground"
          >
            <Truncated value={ultimaGestion} />
          </TableCell>
        )
      case SPEAKERS_ACCIONES_ID:
        return (
          <TableCell key={columnId} className="text-right">
            <div className="flex justify-end gap-1">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={
                  readOnly
                    ? `Ver perfil de ${sp.nombre}`
                    : `Editar ${sp.nombre}`
                }
                onClick={() => a().abrirPerfil(sp)}
              >
                {readOnly ? <Eye /> : <Pencil />}
              </Button>
              {readOnly ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Reportar sobre ${sp.nombre}`}
                  title="Reportar al equipo de Agenda"
                  onClick={() => a().reportar(sp)}
                >
                  <Flag />
                </Button>
              ) : (
                <>
                  {puedeGestiones && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Registrar gestión de ${sp.nombre}`}
                      title="Registrar gestión"
                      onClick={() => a().registrarGestion(sp)}
                    >
                      <NotebookPen />
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Quitar ${sp.nombre} del evento`}
                    title="Quitar del evento (conserva seguimiento)"
                    onClick={() => a().desasociar(sp)}
                  >
                    <UserMinus />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Eliminar ${sp.nombre} del CRM global`}
                    title="Eliminar del CRM global"
                    onClick={() => a().eliminar(sp)}
                  >
                    <Trash2 />
                  </Button>
                </>
              )}
            </div>
          </TableCell>
        )
      default:
        return <TableCell key={columnId} />
    }
  }

  return (
    <TableRow ref={measureRef} data-index={index}>
      {columnIds.map((id) => renderCell(id))}
    </TableRow>
  )
}

export const SpeakerTableRow = memo(SpeakerTableRowImpl)
