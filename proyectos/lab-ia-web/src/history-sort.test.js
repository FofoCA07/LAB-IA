import test from 'node:test';
import assert from 'node:assert/strict';
import { sortConversationHistory, filterConversationHistory, DEFAULT_HISTORY_FILTERS } from './history-filters.js';
const rows = Object.freeze([
  Object.freeze({ id: 4, titulo: 'beta', agente_id: 'reviewer', actualizada_en: '2026-12-10T12:00:00Z' }),
  Object.freeze({ id: 2, titulo: 'Álgebra', agente_id: 'profesor', actualizada_en: '2026-12-09T12:00:00Z' }),
  Object.freeze({ id: 7, titulo: '  Beta ', agente_id: 'reviewer', actualizada_en: '2026-12-10T12:00:00Z' }),
  Object.freeze({ id: 3, titulo: 'Zeta', agente_id: 'reviewer', actualizada_en: 'no es fecha' }),
  Object.freeze({ id: 1, titulo: null, agente_id: 'profesor', actualizada_en: null }),
]);
const ids = result => result.map(row => row.id);
for (const [mode, expected] of [
  ['newest', [4, 7, 2, 3, 1]], ['oldest', [2, 4, 7, 3, 1]],
  ['title-asc', [2, 4, 7, 3, 1]], ['title-desc', [3, 4, 7, 2, 1]],
]) test(`orden ${mode} con desempate estable`, () => assert.deepEqual(ids(sortConversationHistory(rows, mode)), expected));

test('orden por defecto y valores desconocidos usan recientes primero', () => {
  for (const mode of [undefined, null, 'unknown', '__proto__']) assert.deepEqual(ids(sortConversationHistory(rows, mode)), [4, 7, 2, 3, 1]);
});
test('fechas inválidas siempre al final en ambos sentidos', () => {
  const invalid = [{ id: 9, actualizada_en: '2026-02-30T00:00:00Z' }, { id: 8 }];
  for (const mode of ['newest', 'oldest']) assert.deepEqual(ids(sortConversationHistory([...invalid, rows[0]], mode)), [4, 9, 8]);
});
test('títulos vacíos y ausentes siempre al final, con orden relativo estable', () => {
  const missing = [{ id: 9 }, { id: 8, titulo: '  ' }, { id: 6, titulo: 12 }];
  for (const mode of ['title-asc', 'title-desc']) assert.deepEqual(ids(sortConversationHistory([...missing, rows[0]], mode)), [4, 9, 8, 6]);
});
test('lista vacía y claves iguales', () => {
  assert.deepEqual(sortConversationHistory([]), []);
  assert.deepEqual(ids(sortConversationHistory([{ id: 9 }, { id: 2 }])), [9, 2]);
});
test('filtros combinados primero, orden después', () => {
  const filtered = filterConversationHistory(rows, { search: 'bETA', agentId: 'reviewer', dateRange: 'today' }, Date.parse('2026-12-10T12:00:00Z'));
  assert.deepEqual(ids(sortConversationHistory(filtered, 'title-desc')), [4, 7]);
});
test('limpiar filtros restaura todos los datos antes de ordenar', () => {
  assert.deepEqual(ids(sortConversationHistory(filterConversationHistory(rows, DEFAULT_HISTORY_FILTERS), 'newest')), [4, 7, 2, 3, 1]);
});
test('ningún orden muta array, objetos o metadatos', () => {
  const before = JSON.stringify(rows);
  for (const mode of ['newest', 'oldest', 'title-asc', 'title-desc']) {
    const result = sortConversationHistory(rows, mode);
    assert.notEqual(result, rows);
    for (const row of result) assert.equal(row, rows.find(original => original.id === row.id));
  }
  assert.equal(JSON.stringify(rows), before);
});
