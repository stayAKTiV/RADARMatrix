const API_ORIGIN = 'https://radarmatrix-api.onrender.com';

export default {
  async fetch(request) {
    const incoming = new URL(request.url);
    if (!incoming.pathname.startsWith('/api/')) {
      return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
    }

    const upstream = new URL(incoming.pathname + incoming.search, API_ORIGIN);
    const headers = new Headers(request.headers);
    headers.delete('host');
    // The origin verifies this short-lived assertion. Never forward the
    // reusable browser Access cookie to a separate origin.
    headers.delete('cookie');
    headers.set('x-forwarded-host', incoming.host);
    headers.set('x-forwarded-proto', 'https');

    const forwarded = new Request(upstream, {
      method: request.method,
      headers,
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
      redirect: 'manual',
    });

    try {
      const response = await fetch(forwarded, { cf: { cacheTtl: 0, cacheEverything: false } });
      const outputHeaders = new Headers(response.headers);
      outputHeaders.set('cache-control', 'no-store');
      outputHeaders.set('x-content-type-options', 'nosniff');
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: outputHeaders,
      });
    } catch {
      return Response.json(
        { success: false, error: { code: 'API_UPSTREAM_UNAVAILABLE', message: 'RADARMatrix API is temporarily unavailable.' } },
        { status: 502, headers: { 'cache-control': 'no-store' } },
      );
    }
  },
};
