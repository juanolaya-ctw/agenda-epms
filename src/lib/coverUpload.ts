/** Tipos aceptados por el input de cover de evento. */
export const COVER_ACCEPT = 'image/png,image/jpeg,image/webp'

/** Tamaño máximo del cover (5 MB). */
export const COVER_MAX_BYTES = 5 * 1024 * 1024

const COVER_MIME = new Set(['image/png', 'image/jpeg', 'image/webp'])

/**
 * Valida un archivo de cover antes de subir a Storage.
 * @returns mensaje de error o `null` si es válido.
 */
export function validarCoverFile(file: File): string | null {
  if (!file.type.startsWith('image/') || !COVER_MIME.has(file.type)) {
    return 'El cover debe ser una imagen PNG, JPEG o WebP'
  }
  if (file.size > COVER_MAX_BYTES) {
    return 'El cover no puede superar 5 MB'
  }
  return null
}

/**
 * Interpreta el resultado de un `.update(...).select(...)` de cover.
 * Con RLS, un update bloqueado puede venir sin `error` y con 0 filas.
 */
export function coverUpdateAfectoFilas(result: {
  data: unknown
  error: { message: string } | null
}): { ok: true } | { ok: false; message: string } {
  if (result.error) {
    return { ok: false, message: result.error.message }
  }
  const rows = Array.isArray(result.data)
    ? result.data
    : result.data
      ? [result.data]
      : []
  if (rows.length === 0) {
    return {
      ok: false,
      message:
        'No se pudo actualizar el cover (sin permiso o evento inexistente)',
    }
  }
  return { ok: true }
}
