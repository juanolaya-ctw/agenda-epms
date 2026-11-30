/**
 * Fase 7 — Procedencia (offline, sin BD ni red).
 * npm run test:fase7
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  diffSnapshotEvento,
  equivalentes,
  origenFicha,
  resolverOrigenCampo,
  type CambioProcedencia,
  type EnvioAceptadoProcedencia,
} from '../src/lib/procedencia'

const NOMBRES = new Map([['ev-a', 'GovTech Summit 2026'], ['ev-b', 'Evento B']])

function cambio(
  partial: Partial<CambioProcedencia> & Pick<CambioProcedencia, 'campo' | 'origen'>,
): CambioProcedencia {
  return {
    speaker_id: 'sp-1',
    evento_id: null,
    created_at: '2026-11-30T12:00:00.000Z',
    valor_anterior: null,
    valor_nuevo: null,
    actor_id: 'u-1',
    tally_envio_id: null,
    ...partial,
  }
}

describe('resolverOrigenCampo — evidencia estricta', () => {
  it('prospecto solo-equipo sin fila por campo → null (Sin historial)', () => {
    const r = resolverOrigenCampo({
      campo: 'cargo',
      valorActual: 'VP',
      cambios: [cambio({ campo: 'alta', origen: 'edicion_equipo' })],
      enviosAceptados: [],
      modo: 'evento',
      nombresEvento: NOMBRES,
    })
    assert.equal(r, null)
  })

  it('tras speaker_cambios cargo edicion_equipo → Equipo', () => {
    const r = resolverOrigenCampo({
      campo: 'cargo',
      valorActual: 'VP',
      cambios: [
        cambio({
          campo: 'cargo',
          origen: 'edicion_equipo',
          valor_anterior: 'Dir',
        }),
      ],
      enviosAceptados: [],
      modo: 'crm',
      nombresActor: { 'u-1': 'Alex' },
    })
    assert.ok(r)
    assert.equal(r!.etiqueta, 'Equipo')
    assert.equal(r!.valorAnterior, 'Dir')
  })

  it('import Excel coincidente sin fila ni envío → Sin historial', () => {
    const r = resolverOrigenCampo({
      campo: 'cargo',
      valorActual: 'CEO',
      cambios: [],
      enviosAceptados: [],
      modo: 'evento',
    })
    assert.equal(r, null)
  })

  it('fuente tally sin evidencia → no badge Tally', () => {
    const r = resolverOrigenCampo({
      campo: 'cargo',
      valorActual: 'X',
      cambios: [],
      enviosAceptados: [],
      modo: 'crm',
    })
    assert.equal(r, null)
  })

  it('tras aceptar Tally (fila origen=tally) → Tally (evento)', () => {
    const r = resolverOrigenCampo({
      campo: 'cargo',
      valorActual: 'CTO',
      cambios: [
        cambio({
          campo: 'cargo',
          origen: 'tally',
          evento_id: 'ev-a',
          valor_anterior: 'VP',
        }),
      ],
      enviosAceptados: [],
      modo: 'evento',
      nombresEvento: NOMBRES,
    })
    assert.ok(r)
    assert.equal(r!.etiqueta, 'Tally (GovTech Summit 2026)')
    assert.equal(r!.valorAnterior, 'VP')
  })

  it('campo no traído por Tally no muestra origen Tally', () => {
    const envio: EnvioAceptadoProcedencia = {
      id: 'en-1',
      speaker_id: 'sp-1',
      evento_id: 'ev-a',
      estado: 'aceptado',
      campos: { cargo: 'CTO' },
      created_at: '2026-11-30T10:00:00.000Z',
    }
    const r = resolverOrigenCampo({
      campo: 'bio',
      valorActual: 'Hola',
      cambios: [],
      enviosAceptados: [envio],
      modo: 'evento',
      tallyEnvioAceptadoId: 'en-1',
      nombresEvento: NOMBRES,
    })
    assert.equal(r, null)
  })

  it('CRM: badge Tally del último envío que coincide (B), no A', () => {
    const envios: EnvioAceptadoProcedencia[] = [
      {
        id: 'en-a',
        speaker_id: 'sp-1',
        evento_id: 'ev-a',
        estado: 'aceptado',
        campos: { cargo: 'Old' },
        created_at: '2026-11-01T10:00:00.000Z',
        submitted_at: '2026-11-01T10:00:00.000Z',
      },
      {
        id: 'en-b',
        speaker_id: 'sp-1',
        evento_id: 'ev-b',
        estado: 'aceptado',
        campos: { cargo: 'New' },
        created_at: '2026-11-20T10:00:00.000Z',
        submitted_at: '2026-11-20T10:00:00.000Z',
      },
    ]
    const r = resolverOrigenCampo({
      campo: 'cargo',
      valorActual: 'New',
      cambios: [],
      enviosAceptados: envios,
      modo: 'crm',
      nombresEvento: NOMBRES,
    })
    assert.ok(r)
    assert.equal(r!.eventoId, 'ev-b')
    assert.match(r!.etiqueta, /Evento B/)
  })

  it('workspace A usa solo tally_envio_aceptado_id de A', () => {
    const envios: EnvioAceptadoProcedencia[] = [
      {
        id: 'en-a',
        speaker_id: 'sp-1',
        evento_id: 'ev-a',
        estado: 'aceptado',
        campos: { cargo: 'Old' },
        created_at: '2026-11-01T10:00:00.000Z',
      },
      {
        id: 'en-b',
        speaker_id: 'sp-1',
        evento_id: 'ev-b',
        estado: 'aceptado',
        campos: { cargo: 'New' },
        created_at: '2026-11-20T10:00:00.000Z',
      },
    ]
    const r = resolverOrigenCampo({
      campo: 'cargo',
      valorActual: 'New',
      cambios: [],
      enviosAceptados: envios,
      modo: 'evento',
      tallyEnvioAceptadoId: 'en-a',
      nombresEvento: NOMBRES,
    })
    // Valor actual New no equivale al snapshot A (Old) → sin badge por envío
    assert.equal(r, null)
  })

  it('merge → Merge', () => {
    const r = resolverOrigenCampo({
      campo: 'empresa',
      valorActual: 'Acme',
      cambios: [cambio({ campo: 'empresa', origen: 'merge' })],
      enviosAceptados: [],
      modo: 'crm',
    })
    assert.equal(r?.etiqueta, 'Merge')
  })

  it('foto vacía sin marca; con valor sin evidencia → null', () => {
    assert.equal(
      resolverOrigenCampo({
        campo: 'foto_url',
        valorActual: null,
        cambios: [],
        enviosAceptados: [],
        modo: 'crm',
      }),
      null,
    )
    assert.equal(
      resolverOrigenCampo({
        campo: 'foto_url',
        valorActual: 'https://x.test/a.jpg',
        cambios: [],
        enviosAceptados: [],
        modo: 'crm',
      }),
      null,
    )
  })
})

describe('origenFicha', () => {
  it('todos Tally → Tally; mixto; todos sin historial → null', () => {
    const t = {
      etiqueta: 'Tally',
      origen: 'tally' as const,
      eventoId: null,
      eventoNombre: null,
      createdAt: '',
      valorAnterior: null,
      actor: null,
      fuenteEvidencia: 'speaker_cambios' as const,
    }
    const e = { ...t, origen: 'edicion_equipo' as const, etiqueta: 'Equipo' }
    assert.equal(origenFicha([t, t]), 'Tally')
    assert.equal(origenFicha([t, e]), 'Mixto')
    assert.equal(origenFicha([null, null]), null)
  })
})

describe('diffSnapshotEvento / equivalentes', () => {
  it('teléfono y URL equivalentes no disparan aviso', () => {
    assert.equal(equivalentes('telefono', '+57 300 111 2233', '573001112233'), true)
    assert.equal(
      equivalentes('linkedin_url', 'https://x.com/a/', 'https://x.com/a'),
      true,
    )
    const diffs = diffSnapshotEvento(
      { telefono: '+57 300 111 2233', cargo: 'VP' },
      { telefono: '573001112233', cargo: 'VP' },
    )
    assert.equal(diffs.length, 0)
  })

  it('cargo distinto sí avisa', () => {
    const diffs = diffSnapshotEvento(
      { cargo: 'VP' },
      { cargo: 'CTO' },
    )
    assert.equal(diffs.length, 1)
    assert.equal(diffs[0]?.campo, 'cargo')
  })
})
