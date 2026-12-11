import { createSessionGuard, readBoundedJson, AuthRequestError } from './security-http.js';
export function createTaskRoutes({ store, securityStore, json }) {
  const guard = createSessionGuard(securityStore);
  return async (request, response) => {
    const path = (request.url ?? '').split('?')[0];
    if (path !== '/api/tasks' && !path.startsWith('/api/tasks/')) return false;
    response.setHeader('Cache-Control', 'no-store'); response.setHeader('X-Content-Type-Options', 'nosniff');response.setHeader('Referrer-Policy', 'no-referrer');
    try {
      guard(request);
      if (request.url.includes('?')) throw new AuthRequestError(400);
      const match = /^\/api\/tasks\/([a-f0-9-]{36})(\/control)?$/.exec(path);
      if (path !== '/api/tasks' && !match) throw new AuthRequestError(404);
      if (request.method === 'GET' && !match?.[2]) {
        json(response, 200, match ? store.get(match[1]) : { tasks: store.list(), volatile: true });
      } else if (request.method === 'POST' && (path === '/api/tasks' || match?.[2])) {
        const body = await readBoundedJson(request, { maxBytes: 24 * 1024 }); guard(request);
        const authorize = () => guard(request);
        const result = match ? await store.control(match[1], body, authorize) : await store.create(body, authorize);
        guard(request); json(response, match ? 200 : 201, result);
      } else throw new AuthRequestError(405);
    } catch (error) {
      if (!response.headersSent && !response.destroyed) json(response, error instanceof AuthRequestError ? error.status : [400,404,409,422,503].includes(error.status) ? error.status : 500,
        { error: 'No se pudo autorizar o completar la operación. Revisa el estado y el proyecto.' });
    }
    return true;
  };
}
