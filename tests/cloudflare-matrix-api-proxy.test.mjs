import assert from 'node:assert/strict';
import proxy from '../infra/cloudflare/matrix-api-proxy/worker.mjs';

const originalFetch = globalThis.fetch;
let forwarded;
try {
  globalThis.fetch = async (request, options) => {
    forwarded = { request, options };
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const response = await proxy.fetch(new Request('https://matrix.radarcharts.net/api/agents?active=true', {
    headers: {
      'cf-access-jwt-assertion': 'signed-access-jwt',
      cookie: 'radarmatrix_admin_session=signed-session-cookie; preference=dark',
      authorization: 'Bearer remRADARbyREMsince2019_test-secret',
      origin: 'https://matrix.radarcharts.net',
    },
  }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(forwarded.request.url, 'https://radarmatrix-api.onrender.com/api/agents?active=true');
  assert.equal(forwarded.request.headers.get('cf-access-jwt-assertion'), 'signed-access-jwt');
  assert.equal(forwarded.request.headers.get('cookie'), 'radarmatrix_admin_session=signed-session-cookie; preference=dark');
  assert.equal(forwarded.request.headers.get('authorization'), 'Bearer remRADARbyREMsince2019_test-secret');
  assert.equal(forwarded.request.headers.get('x-forwarded-host'), 'matrix.radarcharts.net');

  const notApi = await proxy.fetch(new Request('https://matrix.radarcharts.net/private'));
  assert.equal(notApi.status, 404);
} finally {
  globalThis.fetch = originalFetch;
}
console.log('Cloudflare Matrix API proxy tests passed.');
