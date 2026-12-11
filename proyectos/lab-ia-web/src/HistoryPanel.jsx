import { useEffect, useState } from 'react';
import { projectContextLabel } from './project-context.js';
import { DEFAULT_HISTORY_FILTERS, filterConversationHistory, getHistoryAgentIds,
  parseHistoryTimestamp, sortConversationHistory } from './history-filters.js';

export default function HistoryPanel({ history, loading, error, openError, openingId,
  busy, onOpen, formatAgent }) {
  const [filters, setFilters] = useState(DEFAULT_HISTORY_FILTERS);
  const [order, setOrder] = useState('newest');
  const [referenceTime, setReferenceTime] = useState(() => Date.now());

  // Keep calendar filters correct across midnight and after a suspended tab.
  // This updates local state only; it never reloads history or calls services.
  useEffect(() => {
    let timer;
    function scheduleMidnight() {
      const now = new Date();
      const next = new Date(now);
      next.setHours(24, 0, 0, 0);
      timer = window.setTimeout(() => {
        setReferenceTime(Date.now());
        scheduleMidnight();
      }, Math.max(1, next.getTime() - now.getTime()));
    }
    function refreshOnFocus() {
      window.clearTimeout(timer);
      setReferenceTime(Date.now());
      scheduleMidnight();
    }
    scheduleMidnight();
    window.addEventListener('focus', refreshOnFocus);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', refreshOnFocus);
    };
  }, []);

  const visibleHistory = sortConversationHistory(filterConversationHistory(history, filters, referenceTime), order);
  const agentIds = getHistoryAgentIds(history);
  const filtered = Boolean(filters.search || filters.agentId || filters.dateRange !== 'all' || order !== 'newest');
  const ready = !loading && !error;

  return (
    <>
      <fieldset className="history-filters" disabled={loading || Boolean(error)}>
        <legend>Buscar y filtrar conversaciones</legend>
        <div className="history-filter-controls">
          <label className="history-filter-search" htmlFor="history-search">
            Título
            <input id="history-search" type="search" placeholder="Buscar por título"
              value={filters.search} onChange={(event) => setFilters({ ...filters, search: event.target.value })} />
          </label>
          <label htmlFor="history-agent">
            Agente
            <select id="history-agent" value={filters.agentId}
              onChange={(event) => setFilters({ ...filters, agentId: event.target.value })}>
              <option value="">Todos los agentes</option>
              {agentIds.map((id) => <option key={id} value={id}>{formatAgent(id)}</option>)}
            </select>
          </label>
          <label htmlFor="history-date">
            Última actualización
            <select id="history-date" value={filters.dateRange} aria-describedby="history-date-help"
              onChange={(event) => setFilters({ ...filters, dateRange: event.target.value })}>
              <option value="all">Todas las fechas</option>
              <option value="today">Hoy</option>
              <option value="7days">Últimos 7 días</option>
              <option value="30days">Últimos 30 días</option>
            </select>
          </label>
          <label htmlFor="history-order">
            Ordenar por
            <select id="history-order" value={order} onChange={event => setOrder(event.target.value)}>
              <option value="newest">Más recientes primero</option>
              <option value="oldest">Más antiguas primero</option>
              <option value="title-asc">Título A–Z</option>
              <option value="title-desc">Título Z–A</option>
            </select>
          </label>
          <button className="agent-select history-clear" type="button" disabled={!filtered}
            onClick={() => { setFilters(DEFAULT_HISTORY_FILTERS); setOrder('newest'); }}>Limpiar filtros</button>
        </div>
        <p className="history-filter-help" id="history-date-help">
          Días naturales, incluido hoy, según la hora local de tu navegador.
        </p>
      </fieldset>

      {loading && <p role="status">Cargando historial...</p>}
      {error && <p className="chat-error" role="alert">{error}</p>}
      {openError && <p className="chat-error" role="alert">{openError}</p>}
      {openingId !== null && <p role="status">Abriendo conversación y cargando su agente...</p>}
      {ready && history.length === 0 && <p>No hay conversaciones guardadas.</p>}
      {ready && history.length > 0 && (
        <>
          <p className="history-result-count" role="status" aria-live="polite" aria-atomic="true">
            {visibleHistory.length} de {history.length} conversaciones
          </p>
          {visibleHistory.length === 0 && <p>No hay conversaciones que coincidan con los filtros.</p>}
          <ul className="history-list">
            {visibleHistory.map((conversation) => {
              const updated = parseHistoryTimestamp(conversation.actualizada_en);
              return (
                <li className="section-card" key={conversation.id}>
                  <h2>{conversation.titulo || 'Sin título'}</h2>
                  <p className="conversation-project">{projectContextLabel(conversation.projectContext)}</p>
                  <p>{conversation.agente_id ? formatAgent(conversation.agente_id) : 'Agente no disponible'} · {' '}
                    {updated === null ? 'Fecha no disponible' : (
                      <time dateTime={conversation.actualizada_en}>{new Date(updated).toLocaleString()}</time>
                    )}
                  </p>
                  <button className="agent-select" type="button"
                    disabled={busy || openingId !== null}
                    aria-label={`Abrir ${conversation.titulo || 'conversación sin título'}`}
                    onClick={() => void onOpen(conversation.id)}>Abrir conversación</button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}
