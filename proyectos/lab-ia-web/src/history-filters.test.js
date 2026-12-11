import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { DEFAULT_HISTORY_FILTERS, filterConversationHistory, getHistoryAgentIds,
  parseHistoryTimestamp } from './history-filters.js';

const now = new Date(2026, 10, 9, 12).getTime();
const local = (day, hour = 12) => new Date(2026, 10, day, hour).toISOString();
const conversation = (id, fields = {}) => ({ id, titulo: 'Proyecto de ejemplo',
  agente_id: 'reviewer', actualizada_en: local(9), ...fields });
const ids = (rows) => rows.map((row) => row.id);
const filter = (rows, values = {}, time = now) =>
  filterConversationHistory(rows, { ...DEFAULT_HISTORY_FILTERS, ...values }, time);

test('lista vacía y opciones vacías', () => {
  assert.deepEqual(filter([]), []);
  assert.deepEqual(getHistoryAgentIds([]), []);
});

test('búsqueda exacta y parcial por título', () => {
  const rows = [conversation(1), conversation(2, { titulo: 'Otro tema' })];
  assert.deepEqual(ids(filter(rows, { search: 'Proyecto de ejemplo' })), [1]);
  assert.deepEqual(ids(filter(rows, { search: 'de ejemplo' })), [1]);
});

test('búsqueda ignora mayúsculas y espacios extremos; espacios solos no filtran', () => {
  const rows = [conversation(1, { titulo: 'REVISIÓN del Proyecto' }), conversation(2)];
  assert.deepEqual(ids(filter(rows, { search: '  revisión DEL  ' })), [1]);
  assert.deepEqual(ids(filter(rows, { search: ' \t ' })), [1, 2]);
});

test('título ausente no inventa coincidencias ni provoca errores', () => {
  const rows = [conversation(1, { titulo: undefined }), conversation(2, { titulo: null })];
  assert.deepEqual(ids(filter(rows)), [1, 2]);
  assert.deepEqual(filter(rows, { search: 'sin título' }), []);
});

test('solo consulta metadatos: nunca lee contenido de mensajes', () => {
  const row = conversation(1);
  Object.defineProperty(row, 'messages', { get() { throw Error('Private message access'); } });
  assert.deepEqual(ids(filter([row], { search: 'ejemplo', agentId: 'reviewer', dateRange: 'today' })), [1]);
  assert.deepEqual(getHistoryAgentIds([row]), ['reviewer']);
});

test('agente específico, todos y agente desconocido', () => {
  const rows = [conversation(1), conversation(2, { agente_id: 'profesor' })];
  assert.deepEqual(ids(filter(rows, { agentId: 'profesor' })), [2]);
  assert.deepEqual(ids(filter(rows, { agentId: '' })), [1, 2]);
  assert.deepEqual(filter(rows, { agentId: 'missing-agent' }), []);
});

test('opciones proceden solo del historial, únicas y sin inventar agentes instalados', () => {
  const rows = [conversation(1), conversation(2, { agente_id: 'historical-agent' }),
    conversation(3), conversation(4, { agente_id: '' }), conversation(5, { agente_id: null })];
  assert.deepEqual(getHistoryAgentIds(rows), ['reviewer', 'historical-agent']);
});

test('timestamps ISO válidos con Z y offset representan el mismo instante', () => {
  const utc = '2026-11-09T06:00:00.000Z';
  assert.equal(parseHistoryTimestamp(utc), parseHistoryTimestamp('2026-11-09T00:00:00-06:00'));
  assert.equal(parseHistoryTimestamp('2024-02-29T12:00:00Z'), Date.parse('2024-02-29T12:00:00Z'));
});

test('fechas inválidas, ambiguas y días inexistentes no se asignan a ningún periodo', () => {
  const invalid = [undefined, null, '', 'sin fecha', '2026-11-09', '2026-11-09T12:00:00',
    '2026-02-30T12:00:00Z', '2025-02-29T12:00:00Z', '2026-13-01T12:00:00Z',
    '2026-11-09T24:00:00Z', '2026-11-09T12:00:00+25:00'];
  for (const value of invalid) {
    assert.equal(parseHistoryTimestamp(value), null, String(value));
    const rows = [conversation(1, { actualizada_en: value })];
    assert.deepEqual(filter(rows, { dateRange: 'today' }), [], String(value));
    assert.deepEqual(filter(rows), rows, 'Todas las fechas conserva el registro');
  }
});

test('Hoy usa actualización y límites locales: medianoche incluida, día siguiente excluido', () => {
  const rows = [conversation(1, { actualizada_en: local(9, 0), creada_en: local(1) }),
    conversation(2, { actualizada_en: new Date(new Date(2026, 10, 9).getTime() - 1).toISOString() }),
    conversation(3, { actualizada_en: local(10, 0) }), conversation(4, { actualizada_en: local(9, 23) })];
  assert.deepEqual(ids(filter(rows, { dateRange: 'today' })), [1, 4]);
});

test('Últimos 7 días incluye hoy y seis fechas anteriores, sin futuros días', () => {
  const rows = [conversation(1, { actualizada_en: local(3, 0) }),
    conversation(2, { actualizada_en: new Date(new Date(2026, 10, 3).getTime() - 1).toISOString() }),
    conversation(3), conversation(4, { actualizada_en: local(10, 0) })];
  assert.deepEqual(ids(filter(rows, { dateRange: '7days' })), [1, 3]);
});

test('Últimos 30 días atraviesa el mes y excluye el instante anterior al límite', () => {
  const start = new Date(2026, 9, 11).getTime();
  const rows = [conversation(1, { actualizada_en: new Date(start).toISOString() }),
    conversation(2, { actualizada_en: new Date(start - 1).toISOString() }), conversation(3)];
  assert.deepEqual(ids(filter(rows, { dateRange: '30days' })), [1, 3]);
});

test('búsqueda, agente y fecha se combinan con AND', () => {
  const rows = [conversation(1), conversation(2, { agente_id: 'profesor' }),
    conversation(3, { titulo: 'Otro tema' }), conversation(4, { actualizada_en: local(1) })];
  assert.deepEqual(ids(filter(rows, { search: 'ejemplo', agentId: 'reviewer', dateRange: 'today' })), [1]);
});

test('limpiar con los valores iniciales restaura todos los resultados', () => {
  const rows = [conversation(1), conversation(2, { titulo: 'Otra conversación' })];
  assert.equal(filter(rows, { search: 'ninguna', agentId: 'profesor', dateRange: 'today' }).length, 0);
  assert.deepEqual(filterConversationHistory(rows, DEFAULT_HISTORY_FILTERS, now), rows);
});

test('preserva orden e identidad de objetos sin mutar lista ni filtros', () => {
  const rows = Object.freeze([Object.freeze(conversation(9)), Object.freeze(conversation(2)),
    Object.freeze(conversation(5, { titulo: 'Otro' }))]);
  const filters = Object.freeze({ search: 'ejemplo', agentId: '', dateRange: 'all' });
  const snapshot = JSON.stringify(rows);
  const result = filterConversationHistory(rows, filters, now);
  assert.deepEqual(ids(result), [9, 2]);
  assert.notEqual(result, rows);
  assert.equal(result[0], rows[0]);
  assert.equal(JSON.stringify(rows), snapshot);
  assert.equal(filters.search, 'ejemplo');
});

test('periodos o relojes desconocidos no producen asociaciones falsas', () => {
  for (const dateRange of ['invalid', 'toString', '__proto__']) {
    assert.deepEqual(filter([conversation(1)], { dateRange }), []);
  }
  for (const time of [undefined, NaN, Infinity, Number.MAX_VALUE]) {
    assert.deepEqual(filterConversationHistory([conversation(1)], { dateRange: 'today' }, time), []);
  }
});

test('zona Guatemala: un timestamp UTC del día siguiente todavía puede ser hoy local', () => {
  const script = `
    import assert from 'node:assert/strict';
    import { filterConversationHistory } from ${JSON.stringify(new URL('./history-filters.js', import.meta.url).href)};
    const now = Date.parse('2026-11-09T23:30:00-06:00');
    const rows = [{ id: 1, actualizada_en: '2026-11-10T05:00:00Z' },
      { id: 2, actualizada_en: '2026-11-10T06:00:00Z' }];
    assert.deepEqual(filterConversationHistory(rows, { dateRange: 'today' }, now).map(x => x.id), [1]);
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TZ: 'America/Guatemala' }, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
});

test('días naturales conservan límites durante cambios DST de 23 y 25 horas', () => {
  const script = `
    import assert from 'node:assert/strict';
    import { filterConversationHistory } from ${JSON.stringify(new URL('./history-filters.js', import.meta.url).href)};
    for (const [now, start] of [
      ['2026-03-08T12:00:00-04:00', '2026-03-02T00:00:00-05:00'],
      ['2026-11-01T12:00:00-05:00', '2026-10-26T00:00:00-04:00'],
    ]) {
      const instant = Date.parse(start);
      const rows = [{ id: 1, actualizada_en: new Date(instant).toISOString() },
        { id: 2, actualizada_en: new Date(instant - 1).toISOString() }];
      assert.deepEqual(filterConversationHistory(rows, { dateRange: '7days' }, Date.parse(now)).map(x => x.id), [1]);
    }
    for (const [now, start, end] of [
      ['2026-03-08T12:00:00-04:00', '2026-03-08T00:00:00-05:00', '2026-03-09T00:00:00-04:00'],
      ['2026-11-01T12:00:00-05:00', '2026-11-01T00:00:00-04:00', '2026-11-02T00:00:00-05:00'],
    ]) {
      const rows = [{ id: 1, actualizada_en: start }, { id: 2, actualizada_en: end },
        { id: 3, actualizada_en: new Date(Date.parse(end) - 1).toISOString() }];
      assert.deepEqual(filterConversationHistory(rows, { dateRange: 'today' }, Date.parse(now)).map(x => x.id), [1, 3]);
    }
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TZ: 'America/New_York' }, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
});
