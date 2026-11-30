import { isUuid } from '@/lib/isUuid'

export type ViewRole = 'agenda' | 'sales' | 'cs'

export type Area = 'Agenda' | 'Sales' | 'CS'

export type UsuarioDestinoWorkspace = {
  area: Area
  rol: string
}

export function areaToRoute(area: Area): ViewRole {
  if (area === 'Sales') return 'sales'
  if (area === 'CS') return 'cs'
  return 'agenda'
}

export function workspaceHomePath(id: string, role: ViewRole): string {
  if (role === 'sales') return `/workspace/${id}/sales`
  if (role === 'cs') return `/workspace/${id}/cs`
  return `/workspace/${id}/agenda`
}

export function eventSettingsPath(id: string): string {
  return `/workspace/${id}/settings`
}

/**
 * Destino al abrir `/workspace/:id` sin pestaña.
 * Misma regla que WorkspaceCard / WorkspaceHome:
 * admin o Agenda → agenda; Sales → sales; CS → cs.
 * Id no UUID → `/home`.
 */
export function destinoWorkspace(
  id: string | undefined | null,
  usuario: UsuarioDestinoWorkspace | null | undefined,
): string {
  if (!id || !isUuid(id)) return '/home'
  const view =
    usuario && usuario.rol !== 'admin'
      ? areaToRoute(usuario.area)
      : 'agenda'
  return workspaceHomePath(id, view)
}

/** Conserva search y hash al redirigir. */
export function withSearchAndHash(
  path: string,
  search: string,
  hash: string,
): string {
  return `${path}${search || ''}${hash || ''}`
}
