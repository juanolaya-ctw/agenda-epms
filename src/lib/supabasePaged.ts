/** Tamaño de página por defecto (PostgREST suele cortar en ~1000). */
export const SUPABASE_PAGE_SIZE = 1000

/** Tamaño de lote para `.in(...)` / RPC con muchos ids. */
export const SUPABASE_ID_BATCH = 200

/**
 * Parte un array en lotes sin duplicados (preserva orden de primera aparición).
 */
export function chunkIds<T>(ids: readonly T[], size = SUPABASE_ID_BATCH): T[][] {
  const seen = new Set<T>()
  const unique: T[] = []
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    unique.push(id)
  }
  if (size <= 0) return unique.length ? [unique] : []
  const out: T[][] = []
  for (let i = 0; i < unique.length; i += size) {
    out.push(unique.slice(i, i + size))
  }
  return out
}

type PageResult<T> = {
  data: T[] | null
  error: { message: string } | null
}

/**
 * Lee todas las filas con `.range()` hasta agotar.
 * `fetchPage(from, to)` debe devolver el bloque inclusivo [from, to].
 */
export async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
  pageSize = SUPABASE_PAGE_SIZE,
): Promise<T[]> {
  if (pageSize <= 0) throw new Error('pageSize debe ser > 0')
  const all: T[] = []
  let from = 0
  for (;;) {
    const to = from + pageSize - 1
    const { data, error } = await fetchPage(from, to)
    if (error) throw new Error(error.message)
    const rows = data ?? []
    all.push(...rows)
    if (rows.length < pageSize) break
    from += pageSize
  }
  return all
}

/**
 * Ejecuta `fn` por cada lote de ids en paralelo y concatena resultados.
 */
export async function mapIdBatches<T, R>(
  ids: readonly T[],
  fn: (batch: T[]) => Promise<R[]>,
  batchSize = SUPABASE_ID_BATCH,
): Promise<R[]> {
  const batches = chunkIds(ids, batchSize)
  if (batches.length === 0) return []
  const parts = await Promise.all(batches.map((b) => fn(b)))
  return parts.flat()
}
