/** Slug de toolkit (paridad con supabase/functions/_shared/tallyIntake.ts). */
export function generarToolkitSlug(nombre: string, shortId: string): string {
  const slugBase = nombre
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
  const id = shortId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6)
  return `${slugBase || 'speaker'}-${id || 'xxxxxx'}`
}
