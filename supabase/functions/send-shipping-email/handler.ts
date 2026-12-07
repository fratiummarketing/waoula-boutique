const ADMIN_ID = "994d29a0-8948-48f6-b685-d6fe0fc3e58e";
const DISPATCHES = "/rest/v1/waoula_shipping_email_dispatches";
const BREVO_URL = "https://api.brevo.com/v3/smtp/email";
const ORDER_ID = /^(?:[0-9]{1,20}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;
const SHIPPED = new Set(["expediee", "expedie", "shipped"]);

export const templateFields = ["order_number", "tracking_number", "tracking_url", "customer_name"] as const;
type TemplateField = typeof templateFields[number];

export interface ShippingEmailConfig {
  supabaseUrl: string;
  anonKey: string;
  serviceKey: string;
  brevoKey: string;
  templateId: number;
  fields: Record<TemplateField, string>;
  allowedOrigins: Set<string>;
  paused?: boolean;
}

type RecordData = Record<string, unknown>;

function record(value: unknown): RecordData {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as RecordData : {};
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function orderId(value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  return typeof value === "string" && ORDER_ID.test(value) ? value.toLowerCase() : "";
}

function orderQuery(id: string, primaryKey = "order_id"): string {
  return new URLSearchParams({ [primaryKey]: `eq.${id}` }).toString();
}

function brevoPayload(order: RecordData, id: string, config: ShippingEmailConfig) {
  const metadata = record(order.metadata);
  const shipping = record(order.shipping_address ?? metadata.shipping_address);
  const email = firstText(order.customer_email, order.email, metadata.customer_email, metadata.email);
  const tracking = firstText(order.tracking_number, order.colissimo_tracking, order.tracking_code);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^[a-z0-9]{8,30}$/i.test(tracking)) return null;

  const name = firstText(order.customer_name, order.shipping_name, order.billing_name,
    shipping.name, shipping.full_name, metadata.customer_name, metadata.name);
  const trackingUrl = new URL("https://www.laposte.fr/outils/suivre-vos-envois");
  trackingUrl.searchParams.set("code", tracking);
  const parameters = {
    order_number: firstText(order.order_number) || String(order.order_number ?? id),
    tracking_number: tracking,
    tracking_url: trackingUrl.toString(),
    customer_name: name,
  };
  return {
    templateId: config.templateId,
    to: [name ? { email, name } : { email }],
    params: Object.fromEntries(templateFields.map(field => [config.fields[field], parameters[field]])),
  };
}

export function createShippingEmailHandler(config: ShippingEmailConfig, fetchRequest: typeof fetch = fetch) {
  const serviceHeaders = {
    apikey: config.serviceKey,
    Authorization: `Bearer ${config.serviceKey}`,
    "Content-Type": "application/json",
    Prefer: "return=minimal",
  };

  function upstream(url: string, options: RequestInit) {
    return fetchRequest(url, { ...options, redirect: "error", signal: AbortSignal.timeout(10_000) });
  }

  function database(path: string, options: RequestInit = {}) {
    return upstream(config.supabaseUrl + path, { ...options, headers: serviceHeaders });
  }

  async function markDispatch(id: string, state: "sent" | "uncertain", messageId?: string) {
    const response = await database(`${DISPATCHES}?${orderQuery(id)}&state=eq.sending`, {
      method: "PATCH",
      body: JSON.stringify({ state, provider_message_id: messageId, updated_at: new Date().toISOString() }),
    });
    if (!response.ok) throw Error("dispatch_write_failed");
  }

  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get("Origin");
    const headers = new Headers({ Vary: "Origin", "Cache-Control": "no-store" });
    if (origin && config.allowedOrigins.has(origin)) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
      headers.set("Access-Control-Allow-Headers", "authorization, apikey, content-type, x-client-info");
    }
    function respond(status: number, body: RecordData) {
      return Response.json(body, { status, headers });
    }

    if (origin && !config.allowedOrigins.has(origin)) return respond(403, { error: "origin_forbidden" });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (request.method !== "POST") return respond(405, { error: "method_not_allowed" });

    const token = request.headers.get("Authorization")?.match(/^Bearer ([^\s,]+)$/i)?.[1];
    if (!token) return respond(401, { error: "authentication_required" });

    try {
      // Supabase Auth validates the token. Claims supplied by the request are never trusted.
      const identity = await upstream(config.supabaseUrl + "/auth/v1/user", {
        headers: { apikey: config.anonKey, Authorization: `Bearer ${token}` },
      });
      if ([400, 401, 403].includes(identity.status)) return respond(401, { error: "invalid_session" });
      if (!identity.ok) return respond(503, { error: "authentication_unavailable" });
      const caller = record(await identity.json());
      if (typeof caller.id !== "string") return respond(401, { error: "invalid_session" });
      if (caller.id !== ADMIN_ID) return respond(403, { error: "administrator_required" });
      if (config.paused) return respond(503, { error: "shipping_email_paused" });

      const body = record(await request.json().catch(() => null));
      const requestedId = orderId(body.order_id);
      if (!requestedId) return respond(400, { error: "invalid_order_id" });

      const orderResponse = await database(`/rest/v1/orders?${orderQuery(requestedId, "id")}&select=*&limit=1`);
      if (!orderResponse.ok) return respond(503, { error: "order_unavailable" });
      const rows = await orderResponse.json();
      const order = record(Array.isArray(rows) ? rows[0] : null);
      const id = orderId(order.id);
      if (!id) return respond(404, { error: "order_not_found" });
      if (!SHIPPED.has(firstText(order.shipping_status).toLowerCase())) {
        return respond(409, { error: "order_not_shipped" });
      }
      const payload = brevoPayload(order, id, config);
      if (!payload) return respond(422, { error: "missing_recipient_or_tracking" });

      // The primary key is the claim. It is committed before the provider call.
      const claim = await database(DISPATCHES, {
        method: "POST",
        body: JSON.stringify({ order_id: id, state: "sending" }),
      });
      if (claim.status === 409 && record(await claim.json().catch(() => null)).code === "23505") {
        const previous = await database(`${DISPATCHES}?${orderQuery(id)}&select=state`);
        if (!previous.ok) return respond(503, { error: "dispatch_unavailable" });
        const existing = await previous.json();
        const state = Array.isArray(existing) ? record(existing[0]).state : null;
        if (state === "sent") {
          return respond(200, { ok: true, already_sent: true });
        }
        if (state === "legacy") return respond(409, { error: "historical_dispatch_requires_review" });
        // Never retry automatically after an ambiguous provider outcome.
        return respond(409, { error: "dispatch_in_progress_or_requires_review" });
      }
      if (!claim.ok) return respond(503, { error: "dispatch_unavailable" });

      let messageId: string;
      try {
        const sent = await upstream(BREVO_URL, {
          method: "POST",
          headers: { "api-key": config.brevoKey, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!sent.ok) throw Error("provider_rejected");
        messageId = firstText(record(await sent.json()).messageId);
        if (!messageId) throw Error("missing_provider_message_id");
      } catch {
        // If this write also fails, the durable 'sending' claim still blocks retries.
        await markDispatch(id, "uncertain").catch(() => {});
        return respond(502, { error: "provider_outcome_requires_review" });
      }
      await markDispatch(id, "sent", messageId);
      return respond(200, { ok: true, already_sent: false });
    } catch {
      return respond(503, { error: "shipping_email_unavailable" });
    }
  };
}
