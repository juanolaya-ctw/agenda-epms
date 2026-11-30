/**
 * UI perfil historial + cover update helper (offline, sin BD ni red).
 * npm run test:perfil-historial
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { coverUpdateAfectoFilas } from '../src/lib/coverUpload'

const badgeSrc = readFileSync(
  'src/pages/workspace/agenda/speakers/CampoOrigenBadge.tsx',
  'utf8',
)
const dialogSrc = readFileSync(
  'src/pages/workspace/agenda/speakers/SpeakerPerfilDialog.tsx',
  'utf8',
)

describe('perfil — Sin historial eliminado', () => {
  it('CampoOrigenBadge no contiene «Sin historial» ni prop sinHistorial', () => {
    assert.equal(badgeSrc.includes('Sin historial'), false)
    assert.equal(badgeSrc.includes('sinHistorial'), false)
  })

  it('SpeakerPerfilDialog no contiene «Sin historial» ni prop sinHistorial', () => {
    assert.equal(dialogSrc.includes('Sin historial'), false)
    assert.equal(dialogSrc.includes('sinHistorial'), false)
  })
})

describe('perfil — Ver historial bajo el avatar', () => {
  it('dialog tiene Ver historial y Ocultar historial', () => {
    assert.ok(dialogSrc.includes('Ver historial'))
    assert.ok(dialogSrc.includes('Ocultar historial'))
  })

  it('ActividadSection solo dentro del toggle (una aparición de JSX)', () => {
    const matches = dialogSrc.match(/<ActividadSection[\s>]/g) ?? []
    assert.equal(
      matches.length,
      1,
      `esperaba 1 <ActividadSection>, vi ${matches.length}`,
    )
    // No debe quedar después de GestionesSection en la columna derecha:
    // el bloque de historial usa mostrarHistorial.
    assert.ok(dialogSrc.includes('mostrarHistorial &&'))
    const gestionesIdx = dialogSrc.indexOf('<GestionesSection')
    const actividadIdx = dialogSrc.indexOf('<ActividadSection')
    assert.ok(gestionesIdx > 0 && actividadIdx > 0)
    assert.ok(
      actividadIdx < gestionesIdx,
      'ActividadSection debe estar en la columna izquierda (antes de Gestiones)',
    )
  })
})

describe('coverUpdateAfectoFilas', () => {
  it('éxito con filas → ok', () => {
    const r = coverUpdateAfectoFilas({
      data: [{ id: 'ev-1' }],
      error: null,
    })
    assert.deepEqual(r, { ok: true })
  })

  it('0 filas → error (no toast de éxito)', () => {
    const r = coverUpdateAfectoFilas({ data: [], error: null })
    assert.equal(r.ok, false)
    if (!r.ok) {
      assert.match(r.message, /sin permiso|inexistente/i)
    }
  })

  it('error de PostgREST → error', () => {
    const r = coverUpdateAfectoFilas({
      data: null,
      error: { message: 'permission denied' },
    })
    assert.equal(r.ok, false)
    if (!r.ok) assert.equal(r.message, 'permission denied')
  })
})
