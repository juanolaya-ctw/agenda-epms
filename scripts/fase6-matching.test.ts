/**
 * Fase 6 — Matching / cola de revisión (offline, sin BD ni red).
 * npm run test:fase6
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  labelOrigenActividad,
  labelCampoActividad,
} from '../src/lib/actividadLabels'
import {
  TALLY_ENVIO_ESTADO_LABELS,
  labelRazonTallyEnvio,
  bucketEstadoTallyEnvio,
} from '../src/lib/tallyEnvioLabels'
import {
  construirDecisiones,
  construirDiff,
  labelConfianzaTally,
  mensajeErrorRevision,
  puedeFusionar,
  puedeResolverRevision,
  textoActividadMerge,
  textoActividadTallyAceptado,
} from '../src/lib/tallyRevision'
import {
  colapsarCambiosMerge,
  mergeActividadTimeline,
} from '../src/lib/actividadTimeline'
import { generarToolkitSlug } from '../src/lib/toolkitSlug'

describe('construirDiff', () => {
  it('cargo vacío + Tally → rellenar', () => {
    const d = construirDiff(
      { nombre: 'TEST QA Tally Diff', cargo: null },
      { nombre: 'TEST QA Tally Diff', cargo: 'CTO' },
    )
    const cargo = d.find((x) => x.campo === 'cargo')
    assert.equal(cargo?.tipo, 'rellenar')
    assert.equal(cargo?.ambito, 'global')
  })

  it('cargo distinto → conflicto', () => {
    const d = construirDiff(
      { cargo: 'CTO' },
      { cargo: 'VP' },
    )
    assert.equal(d.find((x) => x.campo === 'cargo')?.tipo, 'conflicto')
  })

  it('teléfono mismos dígitos → no conflicto', () => {
    const d = construirDiff(
      { telefono: '+57 300 111 2233' },
      { telefono: '573001112233' },
    )
    assert.equal(d.find((x) => x.campo === 'telefono')?.tipo, 'igual')
  })

  it('foto_url nunca es conflicto', () => {
    const d = construirDiff(
      { foto_url: 'https://a.example/x.jpg' },
      { foto_url: 'https://b.example/y.jpg' },
    )
    assert.equal(d.find((x) => x.campo === 'foto_url')?.tipo, 'igual')
  })

  it('URL con / final → igual', () => {
    const d = construirDiff(
      { linkedin_url: 'https://linkedin.com/in/test/' },
      { linkedin_url: 'https://linkedin.com/in/test' },
    )
    assert.equal(d.find((x) => x.campo === 'linkedin_url')?.tipo, 'igual')
  })

  it('respuestas del evento con ámbito evento', () => {
    const d = construirDiff(
      {},
      { nombre: 'X' },
      [{ label: 'Tema', valor: 'GovTech' }],
    )
    const r = d.find((x) => x.ambito === 'evento')
    assert.ok(r)
    assert.equal(r?.tipo, 'solo_evento')
    assert.equal(r?.valorTally, 'GovTech')
  })
})

describe('construirDecisiones', () => {
  it('solo campos permitidos; manual exige valor', () => {
    const d = construirDecisiones([
      { campo: 'cargo', decision: 'tally' },
      { campo: 'bio', decision: 'tally' },
      { campo: 'empresa', decision: 'manual', valor: '' },
      { campo: 'pais', decision: 'manual', valor: 'Colombia' },
    ])
    assert.deepEqual(d, [
      { campo: 'cargo', decision: 'tally' },
      { campo: 'pais', decision: 'manual', valor: 'Colombia' },
    ])
  })
})

describe('mensajeErrorRevision', () => {
  it('mapea códigos y error desconocido sin filtrar mensaje original', () => {
    assert.match(mensajeErrorRevision({ message: 'no_autorizado' }), /permiso/i)
    assert.match(mensajeErrorRevision('envio_ya_resuelto'), /ya fue resuelto/i)
    assert.match(mensajeErrorRevision('requiere_fusion'), /fusionar/i)
    assert.match(mensajeErrorRevision('fusion_bloqueada'), /No se puede fusionar/i)
    assert.match(mensajeErrorRevision('campo_no_permitido'), /campos/i)
    assert.match(mensajeErrorRevision('email_ya_existe'), /email/i)
    assert.match(mensajeErrorRevision('speaker_requerido'), /speaker/i)
    assert.match(mensajeErrorRevision('evento_requerido'), /evento/i)
    assert.match(mensajeErrorRevision('accion_invalida'), /Acción/i)
    assert.match(mensajeErrorRevision('envio_no_encontrado'), /encontró/i)
    const gen = mensajeErrorRevision({
      message: 'duplicate key value violates unique constraint "speakers_email"',
    })
    assert.match(gen, /No se pudo completar/i)
    assert.equal(gen.includes('speakers_email'), false)
  })
})

describe('permisos Agenda', () => {
  it('Agenda admin y colaborador resuelven y fusionan; Sales/CS no', () => {
    assert.equal(puedeResolverRevision({ area: 'Agenda', rol: 'admin' }), true)
    assert.equal(
      puedeResolverRevision({ area: 'Agenda', rol: 'colaborador' }),
      true,
    )
    assert.equal(puedeFusionar({ area: 'Agenda', rol: 'colaborador' }), true)
    assert.equal(puedeResolverRevision({ area: 'Sales', rol: 'admin' }), false)
    assert.equal(puedeFusionar({ area: 'CS', rol: 'colaborador' }), false)
  })
})

describe('labels confianza / razones / estados', () => {
  it('incluye duplicado_legado, aceptado, rechazado', () => {
    assert.equal(labelConfianzaTally('media'), 'Media')
    assert.equal(
      labelRazonTallyEnvio('duplicado_legado'),
      'Duplicado legado (pre-Fase 5)',
    )
    assert.equal(TALLY_ENVIO_ESTADO_LABELS.aceptado, 'Aceptado')
    assert.equal(TALLY_ENVIO_ESTADO_LABELS.rechazado, 'Rechazado')
    assert.equal(bucketEstadoTallyEnvio('aceptado'), 'aceptados')
    assert.equal(bucketEstadoTallyEnvio('rechazado'), 'rechazados')
  })
})

describe('Actividad merge y tally aceptado', () => {
  it('textos de fusión y cambio Tally', () => {
    assert.match(textoActividadMerge(), /Fusión/)
    const t = textoActividadTallyAceptado({
      eventoNombre: 'GovTech',
      campo: 'Cargo',
      valorAnterior: 'A',
      valorNuevo: 'B',
      actorNombre: 'Alex',
    })
    assert.match(t, /Tally \(GovTech\) actualizó Cargo: A → B/)
    assert.match(t, /aceptado por Alex/)
    assert.equal(labelOrigenActividad('merge'), 'Fusión')
    assert.equal(labelCampoActividad('fusion'), 'Fusión')
  })

  it('colapsa filas merge del mismo instante en un ítem', () => {
    const ts = '2026-11-30T12:00:00.000Z'
    const base = {
      speaker_id: 'sp-1',
      evento_id: null as string | null,
      valor_anterior: null,
      valor_nuevo: null,
      actor_id: 'u-1',
      tally_envio_id: null as string | null,
      created_at: ts,
    }
    const cambios = [
      {
        ...base,
        id: 'c1',
        ambito: 'speaker' as const,
        campo: 'cargo',
        origen: 'merge' as const,
      },
      {
        ...base,
        id: 'c2',
        ambito: 'merge' as const,
        campo: 'fusion',
        origen: 'merge' as const,
        valor_anterior: { id: 'lose' },
        valor_nuevo: { ganador_id: 'sp-1' },
      },
      {
        ...base,
        id: 'c3',
        ambito: 'speaker' as const,
        campo: 'empresa',
        origen: 'merge' as const,
      },
      {
        ...base,
        id: 'c4',
        speaker_id: 'sp-1',
        ambito: 'speaker' as const,
        campo: 'cargo',
        origen: 'edicion_equipo' as const,
        created_at: '2026-11-30T11:00:00.000Z',
      },
    ]
    const colapsados = colapsarCambiosMerge(cambios)
    assert.equal(colapsados.length, 2)
    assert.equal(colapsados.find((c) => c.origen === 'merge')?.campo, 'fusion')
    const items = mergeActividadTimeline(cambios, [])
    const merges = items.filter(
      (i) => i.kind === 'cambio' && i.cambio.origen === 'merge',
    )
    assert.equal(merges.length, 1)
    assert.equal(merges[0]?.cambio.campo, 'fusion')
  })
})

describe('generarToolkitSlug', () => {
  it('slug estable para crear_nuevo', () => {
    const s = generarToolkitSlug('TEST QA Tally Nueva', 'abcdef')
    assert.equal(s, 'test-qa-tally-nueva-abcdef')
  })
})
