/**
 * Rendimiento speakers + redirección /workspace/:id (offline).
 * npm run test:speakers-rendimiento
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import {
  chunkIds,
  fetchAllPages,
  mapIdBatches,
  SUPABASE_ID_BATCH,
} from '../src/lib/supabasePaged'
import { destinoWorkspace } from '../src/lib/workspaceRoutes'
import { filtrarSpeakersTabla } from '../src/pages/workspace/agenda/speakers/filtrarSpeakersTabla'
import type { Speaker } from '../src/hooks/useSpeakersData'
import {
  origenesFichaPorSpeaker,
  type CambioProcedencia,
  type EnvioAceptadoProcedencia,
  type OrigenFichaLabel,
} from '../src/lib/procedencia'

function speakerStub(
  i: number,
  extras: Partial<Speaker> = {},
): Speaker {
  return {
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    foto_url: null,
    nombre: `Speaker ${i}`,
    cargo: i === 480 ? 'CEO único' : `Cargo ${i % 7}`,
    empresa: `Empresa ${i % 11}`,
    pais: 'Colombia',
    email: `s${i}@ex.com`,
    fuente: 'admin_manual',
    telefono: null,
    linkedin_url: null,
    ciudad: null,
    tipo_documento: null,
    numero_documento: null,
    email_secundario: null,
    bio: null,
    toolkit_slug: null,
    sesionesEnEvento: 0,
    eventosParticipados: [],
    eventosAsociados: [],
    estadoEnEvento: 'PENDIENTE_CONTACTAR',
    responsable_id: null,
    responsable_texto: null,
    proximo_seguimiento_at: null,
    proximo_seguimiento_nota: null,
    requiere_viaticos: null,
    viaticos_nota: null,
    pista_espacio: null,
    notas_internas: null,
    datos_prospeccion: null,
    tally_envio_aceptado_id: null,
    ...extras,
  }
}

function cambio(
  partial: Partial<CambioProcedencia> &
    Pick<CambioProcedencia, 'speaker_id' | 'campo' | 'origen'>,
): CambioProcedencia {
  return {
    evento_id: null,
    created_at: '2026-11-30T12:00:00.000Z',
    valor_anterior: null,
    valor_nuevo: 'x',
    actor_id: 'u-1',
    tally_envio_id: null,
    ...partial,
  }
}

describe('chunkIds / mapIdBatches', () => {
  it('parte sin duplicados y en tamaños correctos', () => {
    const ids = ['a', 'b', 'a', 'c', 'd', 'e']
    assert.deepEqual(chunkIds(ids, 2), [
      ['a', 'b'],
      ['c', 'd'],
      ['e'],
    ])
    assert.deepEqual(chunkIds([], 2), [])
    assert.equal(chunkIds(Array.from({ length: 450 }, (_, i) => i)).length, 3)
    assert.equal(
      chunkIds(Array.from({ length: 200 }, (_, i) => i))[0]!.length,
      SUPABASE_ID_BATCH,
    )
  })

  it('mapIdBatches concatena en paralelo', async () => {
    const out = await mapIdBatches(
      [1, 2, 3, 4, 5],
      async (batch) => batch.map((n) => n * 10),
      2,
    )
    assert.deepEqual(out, [10, 20, 30, 40, 50])
  })
})

describe('fetchAllPages', () => {
  it('concatena 1000+1000+37 = 2037', async () => {
    const pages = [
      Array.from({ length: 1000 }, (_, i) => i),
      Array.from({ length: 1000 }, (_, i) => 1000 + i),
      Array.from({ length: 37 }, (_, i) => 2000 + i),
    ]
    let calls = 0
    const all = await fetchAllPages<number>(async () => {
      const data = pages[calls++] ?? []
      return { data, error: null }
    }, 1000)
    assert.equal(all.length, 2037)
    assert.equal(calls, 3)
  })

  it('0 filas → una sola llamada', async () => {
    let calls = 0
    const all = await fetchAllPages(async () => {
      calls += 1
      return { data: [], error: null }
    })
    assert.deepEqual(all, [])
    assert.equal(calls, 1)
  })

  it('propaga error de un bloque', async () => {
    await assert.rejects(
      () =>
        fetchAllPages(async () => ({
          data: null,
          error: { message: 'boom' },
        })),
      /boom/,
    )
  })
})

describe('origenesFichaPorSpeaker (Map)', () => {
  it('mismo resultado con varios speakers / cambios / envíos', () => {
    const speakers = [
      speakerStub(1, { cargo: 'VP', empresa: 'A' }),
      speakerStub(2, { cargo: 'CEO', empresa: 'B' }),
      speakerStub(3, { cargo: 'Dev', empresa: 'C' }),
    ]
    const cambios: CambioProcedencia[] = [
      cambio({
        speaker_id: speakers[0]!.id,
        campo: 'cargo',
        origen: 'edicion_equipo',
        valor_nuevo: 'VP',
      }),
      cambio({
        speaker_id: speakers[1]!.id,
        campo: 'empresa',
        origen: 'tally',
        valor_nuevo: 'B',
      }),
      cambio({
        speaker_id: speakers[0]!.id,
        campo: 'empresa',
        origen: 'import_excel',
        valor_nuevo: 'A',
      }),
    ]
    const envios: EnvioAceptadoProcedencia[] = [
      {
        id: 'env-1',
        speaker_id: speakers[1]!.id,
        evento_id: 'ev-a',
        estado: 'aceptado',
        campos: { cargo: 'CEO', empresa: 'B' },
        submitted_at: null,
        created_at: '2026-11-29T12:00:00.000Z',
        tally_form_id: null,
      },
    ]
    const out = origenesFichaPorSpeaker({
      speakers,
      cambios,
      envios,
      modo: 'crm',
    })
    assert.equal(out[speakers[0]!.id], 'Mixto')
    assert.equal(out[speakers[1]!.id], 'Tally')
    assert.equal(out[speakers[2]!.id], null)
  })
})

describe('filtrarSpeakersTabla', () => {
  const base = Array.from({ length: 500 }, (_, i) => speakerStub(i))

  it('busca en la lista completa (fila 480)', () => {
    const filtrados = filtrarSpeakersTabla({
      speakers: base,
      busqueda: 'CEO único',
      filtros: [],
      valoresPorSpeaker: {},
      estadosFiltro: new Set(),
      chipPendientesHoy: false,
      chipVencidos: false,
      chipSinEmail: false,
      chipSinGestiones: false,
      ultimasGestiones: new Map(),
      ultimasGestionesListas: true,
      origenFichaMap: {},
      origenFichaListo: true,
    })
    assert.equal(filtrados.length, 1)
    assert.equal(filtrados[0]!.cargo, 'CEO único')
  })

  it('filtro Origen de ficha no excluye mientras no cargó', () => {
    const map: Record<string, OrigenFichaLabel | null> = {}
    for (const sp of base) map[sp.id] = 'Equipo'
    map[base[0]!.id] = 'Tally'

    const sinListo = filtrarSpeakersTabla({
      speakers: base.slice(0, 10),
      busqueda: '',
      filtros: [{ campo: '_origen_ficha', operador: 'igual', valor: 'Tally' }],
      valoresPorSpeaker: {},
      estadosFiltro: new Set(),
      chipPendientesHoy: false,
      chipVencidos: false,
      chipSinEmail: false,
      chipSinGestiones: false,
      ultimasGestiones: new Map(),
      ultimasGestionesListas: true,
      origenFichaMap: undefined,
      origenFichaListo: false,
    })
    assert.equal(sinListo.length, 10)

    const conListo = filtrarSpeakersTabla({
      speakers: base.slice(0, 10),
      busqueda: '',
      filtros: [{ campo: '_origen_ficha', operador: 'igual', valor: 'Tally' }],
      valoresPorSpeaker: {},
      estadosFiltro: new Set(),
      chipPendientesHoy: false,
      chipVencidos: false,
      chipSinEmail: false,
      chipSinGestiones: false,
      ultimasGestiones: new Map(),
      ultimasGestionesListas: true,
      origenFichaMap: map,
      origenFichaListo: true,
    })
    assert.equal(conListo.length, 1)
    assert.equal(conListo[0]!.id, base[0]!.id)
  })
})

describe('destinoWorkspace', () => {
  const uuid = '2f042639-cc2d-4c06-bea3-f8316a3419c1'

  it('admin → agenda', () => {
    assert.equal(
      destinoWorkspace(uuid, { area: 'Sales', rol: 'admin' }),
      `/workspace/${uuid}/agenda`,
    )
  })
  it('Agenda → agenda', () => {
    assert.equal(
      destinoWorkspace(uuid, { area: 'Agenda', rol: 'colaborador' }),
      `/workspace/${uuid}/agenda`,
    )
  })
  it('Sales → sales', () => {
    assert.equal(
      destinoWorkspace(uuid, { area: 'Sales', rol: 'colaborador' }),
      `/workspace/${uuid}/sales`,
    )
  })
  it('CS → cs', () => {
    assert.equal(
      destinoWorkspace(uuid, { area: 'CS', rol: 'colaborador' }),
      `/workspace/${uuid}/cs`,
    )
  })
  it('id no UUID → /home', () => {
    assert.equal(
      destinoWorkspace('no-uuid', { area: 'Agenda', rol: 'admin' }),
      '/home',
    )
    assert.equal(destinoWorkspace(null, { area: 'Agenda', rol: 'admin' }), '/home')
  })
})

describe('DeferredSelect / DeferredDateInput — foco', () => {
  it('DeferredSelect no abre con onFocus; sí con clic/teclado; devuelve foco al cerrar', () => {
    const src = readFileSync('src/components/DeferredSelect.tsx', 'utf8')
    assert.equal(/onFocus\s*=\s*\{/.test(src), false)
    assert.ok(src.includes('onClick={() => setEditing(true)}'))
    assert.ok(src.includes('ACTIVATION_KEYS'))
    assert.ok(src.includes('triggerRef'))
    assert.ok(src.includes('pendingFocusRef'))
    assert.ok(src.includes('finishEditing'))
  })

  it('DeferredDateInput no abre con onFocus; Escape devuelve foco al disparador', () => {
    const src = readFileSync('src/components/DeferredDateInput.tsx', 'utf8')
    assert.equal(/onFocus\s*=\s*\{/.test(src), false)
    assert.ok(src.includes('triggerRef'))
    assert.ok(src.includes("e.key === 'Escape'"))
    assert.ok(src.includes('pendingFocusRef.current = true'))
  })
})

describe('orden estable en queries paginadas', () => {
  it('useSpeakersData: valores_propiedades y CRM global con .order(id)', () => {
    const src = readFileSync('src/hooks/useSpeakersData.ts', 'utf8')
    const valoresBlock = src.slice(
      src.indexOf("from('valores_propiedades')"),
      src.indexOf('for (const r of rows)'),
    )
    assert.ok(valoresBlock.includes(".order('id')"))
    const crmBlock = src.slice(
      src.indexOf('async function loadSpeakersGlobal'),
      src.indexOf('async function loadSpeakersGlobal') + 1200,
    )
    assert.ok(crmBlock.includes(".order('nombre')"))
    assert.ok(crmBlock.includes(".order('id')"))
  })

  it('useGestionesData: listarUltimasGestionesEvento con .order(id)', () => {
    const src = readFileSync('src/hooks/useGestionesData.ts', 'utf8')
    const block = src.slice(
      src.indexOf('async function listarUltimasGestionesEvento'),
      src.indexOf('export async function registrarGestion'),
    )
    assert.ok(block.includes(".order('id')"))
    assert.ok(block.includes('fetchAllPages'))
  })
})

describe('forma — main y SpeakersTable', () => {
  it('main.tsx tiene /workspace/:id con redirección', () => {
    const src = readFileSync('src/main.tsx', 'utf8')
    assert.ok(src.includes('path="/workspace/:id"'))
    assert.ok(src.includes('RedirectWorkspaceIndex') || src.includes('destinoWorkspace'))
    assert.ok(src.includes('path="/workspace"'))
  })

  it('SpeakersTable / SpeakerTableRow no montan <Select por fila', () => {
    const table = readFileSync(
      'src/pages/workspace/agenda/speakers/SpeakersTable.tsx',
      'utf8',
    )
    const row = readFileSync(
      'src/pages/workspace/agenda/speakers/SpeakerTableRow.tsx',
      'utf8',
    )
    assert.equal(table.includes('<Select'), false)
    assert.equal(row.includes('<Select'), false)
    assert.ok(row.includes('DeferredSelect'))
    assert.ok(table.includes('useVirtualizer'))
  })
})

describe('bench sintético ~500 (informativo)', () => {
  it('origenesFichaPorSpeaker + filtrarSpeakersTabla en < 200ms', () => {
    const speakers = Array.from({ length: 500 }, (_, i) => speakerStub(i))
    const cambios: CambioProcedencia[] = []
    for (let i = 0; i < 500; i++) {
      cambios.push(
        cambio({
          speaker_id: speakers[i]!.id,
          campo: 'cargo',
          origen: i % 2 === 0 ? 'edicion_equipo' : 'tally',
        }),
      )
    }
    const t0 = performance.now()
    const map = origenesFichaPorSpeaker({
      speakers,
      cambios,
      envios: [],
      modo: 'evento',
    })
    const filtrados = filtrarSpeakersTabla({
      speakers,
      busqueda: 'CEO único',
      filtros: [],
      valoresPorSpeaker: {},
      estadosFiltro: new Set(),
      chipPendientesHoy: false,
      chipVencidos: false,
      chipSinEmail: false,
      chipSinGestiones: false,
      ultimasGestiones: new Map(),
      ultimasGestionesListas: true,
      origenFichaMap: map,
      origenFichaListo: true,
    })
    const ms = performance.now() - t0
    assert.equal(filtrados.length, 1)
    assert.ok(ms < 200, `esperaba <200ms, tomó ${ms.toFixed(1)}ms`)
    // eslint-disable-next-line no-console
    console.info(
      `[bench] 500 speakers origen+filtro: ${ms.toFixed(1)}ms · keys origen=${Object.keys(map).length}`,
    )
  })
})
