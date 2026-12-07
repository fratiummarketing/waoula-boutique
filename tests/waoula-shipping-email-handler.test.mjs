import assert from 'node:assert/strict';
import test from 'node:test';
import { createShippingEmailHandler } from '../supabase/functions/send-shipping-email/handler.ts';

const adminId = '994d29a0-8948-48f6-b685-d6fe0fc3e58e';
const orderId = 'ed3db020-f785-49ce-9a60-dc217402c7fd';
const origin = 'https://sandbox.waoula.example';
const paths = {
  identity: '/auth/v1/user',
  orders: '/rest/v1/orders',
  dispatches: '/rest/v1/waoula_shipping_email_dispatches',
  brevo: '/v3/smtp/email',
};
const config = {
  supabaseUrl: 'https://test-db.example',
  anonKey: 'fixture-public-key',
  serviceKey: 'fixture-service-key',
  brevoKey: 'fixture-brevo-key',
  templateId: 7,
  fields: {
    order_number: 'REFERENCE',
    tracking_number: 'TRACKING',
    tracking_url: 'COLISSIMO',
    customer_name: 'NOM',
  },
  allowedOrigins: new Set([origin]),
};
const shippedOrder = {
  id: orderId,
  order_number: 'WAOULA-TEST-1',
  shipping_status: 'expediee',
  tracking_number: '6A12345678901',
  customer_email: 'commande@example.test',
  customer_name: 'Camille Test',
};

function setup({
  order = shippedOrder,
  identity = { id: adminId },
  authStatus = 200,
  initialDispatch,
  provider = () => Response.json({ messageId: 'fixture-message' }, { status: 201 }),
  rejectDispatchUpdate = false,
  paused = false,
} = {}) {
  const calls = [];
  let dispatch = initialDispatch;

  async function fetchMock(input, options) {
    const url = new URL(input);
    const headers = new Headers(options.headers);
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ path: url.pathname, method, headers, body });
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);

    if (url.pathname === paths.identity) {
      assert.equal(url.origin, config.supabaseUrl);
      assert.equal(headers.get('apikey'), config.anonKey);
      return Response.json(identity, { status: authStatus });
    }
    if (url.pathname === paths.brevo) {
      assert.equal(url.origin, 'https://api.brevo.com');
      assert.equal(method, 'POST');
      assert.equal(headers.get('api-key'), config.brevoKey);
      assert.equal(headers.has('Authorization'), false);
      assert.equal(dispatch.state, 'sending');
      return provider();
    }

    assert.equal(url.origin, config.supabaseUrl);
    assert.equal(headers.get('apikey'), config.serviceKey);
    assert.equal(headers.get('Authorization'), `Bearer ${config.serviceKey}`);
    if (url.pathname === paths.orders) {
      assert.equal(method, 'GET');
      assert.equal(url.searchParams.get('id'), `eq.${orderId}`);
      assert.equal(url.searchParams.get('limit'), '1');
      return Response.json(order ? [order] : []);
    }
    assert.equal(url.pathname, paths.dispatches);
    if (method === 'POST') {
      assert.deepEqual(body, { order_id: orderId, state: 'sending' });
      if (dispatch) return Response.json({ code: '23505' }, { status: 409 });

      dispatch = body;
      return new Response(null, { status: 201 });
    }
    assert.equal(url.searchParams.get('order_id'), `eq.${orderId}`);
    if (method === 'GET') {
      assert.equal(url.searchParams.get('select'), 'state');
      return Response.json([{ state: dispatch.state }]);
    }
    assert.equal(method, 'PATCH');
    assert.equal(url.searchParams.get('state'), 'eq.sending');
    assert.equal(dispatch.state, 'sending');
    if (rejectDispatchUpdate) return new Response(null, { status: 503 });

    dispatch = { ...dispatch, ...body };
    return new Response(null, { status: 204 });
  }

  return {
    handle: createShippingEmailHandler({ ...config, paused }, fetchMock),
    calls,
    dispatch: () => dispatch,
  };
}

function request({
  authorization = 'Bearer fixture-admin-token',
  requestOrigin = origin,
  body = JSON.stringify({ order_id: orderId }),
  method = 'POST',
} = {}) {
  const headers = new Headers({
    Origin: requestOrigin,
    'Content-Type': 'application/json',
  });
  if (authorization) headers.set('Authorization', authorization);
  return new Request(`${config.supabaseUrl}/functions/v1/send-shipping-email`, {
    method,
    headers,
    body: method === 'POST' ? body : undefined,
  });
}

function steps(calls) {
  return calls.map(({ method, path }) => `${method} ${path}`);
}

async function expectResponse(response, status, body) {
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), body);
}

test('rejects missing and malformed authorization before any upstream call', async () => {
  const { handle, calls } = setup();
  for (const authorization of [null, 'Basic fixture', 'Bearer two tokens']) {
    await expectResponse(
      await handle(request({ authorization })),
      401,
      { error: 'authentication_required' },
    );
  }
  assert.deepEqual(calls, []);
});

test('rejects expired and invalid sessions using the Supabase Auth result', async () => {
  for (const [token, authStatus] of [['expired-token', 401], ['invalid-token', 403], ['bad-token', 400]]) {
    const { handle, calls } = setup({ authStatus });
    await expectResponse(
      await handle(request({ authorization: `Bearer ${token}` })),
      401,
      { error: 'invalid_session' },
    );
    assert.deepEqual(steps(calls), [`GET ${paths.identity}`]);
    assert.equal(calls[0].headers.get('Authorization'), `Bearer ${token}`);
  }
});

test('rejects a confirmed non-admin even when other identity claims resemble the admin', async () => {
  const { handle, calls } = setup({
    identity: {
      id: '5378d64f-b32d-4c28-a17b-ff0b2f6d94de',
      user_metadata: { id: adminId, role: 'administrator' },
      app_metadata: { role: 'service_role', admin: true },
    },
  });
  await expectResponse(
    await handle(request({ body: JSON.stringify({ order_id: orderId, user_id: adminId }) })),
    403,
    { error: 'administrator_required' },
  );
  assert.deepEqual(steps(calls), [`GET ${paths.identity}`]);
});

test('rejects requests from a disallowed origin and answers accepted preflight locally', async () => {
  const { handle, calls } = setup();
  const rejected = await handle(request({ requestOrigin: 'https://other.example' }));
  assert.equal(rejected.headers.has('Access-Control-Allow-Origin'), false);
  await expectResponse(rejected, 403, { error: 'origin_forbidden' });

  const preflight = await handle(request({ method: 'OPTIONS', authorization: null }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
  assert.deepEqual(calls, []);
});

test('authenticates the admin but skips order access and sending when paused', async () => {
  const { handle, calls } = setup({ paused: true });
  await expectResponse(await handle(request()), 503, { error: 'shipping_email_paused' });
  assert.deepEqual(steps(calls), [`GET ${paths.identity}`]);
});

test('authenticates before parsing the order and rejects invalid bodies without a database read', async () => {
  const { handle, calls } = setup();
  const invalidBodies = [
    '{',
    'null',
    '[]',
    JSON.stringify({}),
    JSON.stringify({ order_id: 'test-order' }),
    JSON.stringify({ order_id: -1 }),
  ];
  for (const body of invalidBodies) {
    await expectResponse(await handle(request({ body })), 400, { error: 'invalid_order_id' });
  }
  assert.deepEqual(steps(calls), Array(invalidBodies.length).fill(`GET ${paths.identity}`));
});

test('rejects a missing order, an unshipped order, and malformed recipient or tracking', async () => {
  const cases = [
    [null, 404, 'order_not_found'],
    [{ ...shippedOrder, shipping_status: 'a_preparer' }, 409, 'order_not_shipped'],
    [{ ...shippedOrder, customer_email: 'incorrect' }, 422, 'missing_recipient_or_tracking'],
    [{ ...shippedOrder, tracking_number: 'not a tracking number' }, 422, 'missing_recipient_or_tracking'],
  ];
  for (const [order, status, error] of cases) {
    const { handle, calls } = setup({ order });
    await expectResponse(await handle(request()), status, { error });
    assert.deepEqual(steps(calls), [`GET ${paths.identity}`, `GET ${paths.orders}`]);
  }
});

test('claims the shipment after auth and uses database-sourced Brevo and Colissimo fields', async () => {
  const { handle, calls, dispatch } = setup();
  const response = await handle(request({
    body: JSON.stringify({
      order_id: orderId,
      customer_email: 'wrong@example.test',
      tracking_number: 'ZZ99999999999',
    }),
  }));
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  await expectResponse(response, 200, { ok: true, already_sent: false });
  assert.deepEqual(steps(calls), [
    `GET ${paths.identity}`,
    `GET ${paths.orders}`,
    `POST ${paths.dispatches}`,
    `POST ${paths.brevo}`,
    `PATCH ${paths.dispatches}`,
  ]);

  const payload = calls[3].body;
  assert.deepEqual(payload, {
    templateId: 7,
    to: [{ email: shippedOrder.customer_email, name: shippedOrder.customer_name }],
    params: {
      REFERENCE: shippedOrder.order_number,
      TRACKING: shippedOrder.tracking_number,
      COLISSIMO: `https://www.laposte.fr/outils/suivre-vos-envois?code=${shippedOrder.tracking_number}`,
      NOM: shippedOrder.customer_name,
    },
  });
  assert.equal(dispatch().state, 'sent');
  assert.equal(dispatch().provider_message_id, 'fixture-message');
});

test('concurrent requests reserve one dispatch and a later call reports already sent', async () => {
  const providerEntered = Promise.withResolvers();
  const providerReply = Promise.withResolvers();
  const { handle, calls } = setup({
    provider() {
      providerEntered.resolve();
      return providerReply.promise;
    },
  });

  const first = handle(request());
  await providerEntered.promise;
  try {
    await expectResponse(
      await handle(request()),
      409,
      { error: 'dispatch_in_progress_or_requires_review' },
    );
  } finally {
    providerReply.resolve(Response.json({ messageId: 'fixture-message' }, { status: 201 }));
  }
  await expectResponse(await first, 200, { ok: true, already_sent: false });
  await expectResponse(await handle(request()), 200, { ok: true, already_sent: true });
  assert.equal(calls.filter(({ path }) => path === paths.brevo).length, 1);
});

test('requires review of a legacy dispatch without calling Brevo', async () => {
  const { handle, calls, dispatch } = setup({ initialDispatch: { order_id: orderId, state: 'legacy' } });
  await expectResponse(await handle(request()), 409, { error: 'historical_dispatch_requires_review' });
  assert.equal(dispatch().state, 'legacy');
  assert.deepEqual(steps(calls), [
    `GET ${paths.identity}`, `GET ${paths.orders}`, `POST ${paths.dispatches}`, `GET ${paths.dispatches}`,
  ]);
});

test('holds uncertain Brevo outcomes and blocks another send', async () => {
  const scenarios = [
    { providerError: new DOMException('Simulated timeout', 'TimeoutError'), rejectDispatchUpdate: false },
    { providerError: new TypeError('Simulated network failure'), rejectDispatchUpdate: true },
  ];
  for (const { providerError, rejectDispatchUpdate } of scenarios) {
    const { handle, calls, dispatch } = setup({
      provider() { throw providerError; },
      rejectDispatchUpdate,
    });
    await expectResponse(await handle(request()), 502, { error: 'provider_outcome_requires_review' });
    assert.equal(dispatch().state, rejectDispatchUpdate ? 'sending' : 'uncertain');
    await expectResponse(
      await handle(request()),
      409,
      { error: 'dispatch_in_progress_or_requires_review' },
    );
    assert.equal(calls.filter(({ path }) => path === paths.brevo).length, 1);
  }
});

test('keeps the original claim if Brevo accepts the message but the final write fails', async () => {
  const { handle, calls, dispatch } = setup({ rejectDispatchUpdate: true });
  await expectResponse(await handle(request()), 503, { error: 'shipping_email_unavailable' });
  assert.equal(dispatch().state, 'sending');
  await expectResponse(
    await handle(request()),
    409,
    { error: 'dispatch_in_progress_or_requires_review' },
  );
  assert.equal(calls.filter(({ path }) => path === paths.brevo).length, 1);
});
