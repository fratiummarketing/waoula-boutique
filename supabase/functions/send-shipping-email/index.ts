import { createShippingEmailHandler, templateFields } from "./handler.ts";

function required(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw Error(`Missing Edge Function configuration: ${name}`);
  return value;
}

const templateId = Number(required("BREVO_SHIPPING_TEMPLATE_ID"));
if (!Number.isSafeInteger(templateId) || templateId < 1) throw Error("Invalid BREVO_SHIPPING_TEMPLATE_ID");

const fieldMappings = JSON.parse(required("BREVO_SHIPPING_TEMPLATE_FIELDS"));
const fields = Object.fromEntries(templateFields.map(field => {
  const name = fieldMappings?.[field];
  if (typeof name !== "string" || !/^[a-z0-9_]{1,80}$/i.test(name)) {
    throw Error(`Invalid Brevo template mapping: ${field}`);
  }
  return [field, name];
})) as Record<typeof templateFields[number], string>;
if (new Set(Object.values(fields)).size !== templateFields.length) throw Error("Duplicate Brevo template fields");

Deno.serve(createShippingEmailHandler({
  supabaseUrl: required("SUPABASE_URL").replace(/\/+$/, ""),
  anonKey: required("SUPABASE_ANON_KEY"),
  serviceKey: required("SUPABASE_SERVICE_ROLE_KEY"),
  brevoKey: required("BREVO_API_KEY"),
  templateId,
  fields,
  paused: Deno.env.get("SHIPPING_EMAIL_PAUSED") !== "false",
  allowedOrigins: new Set(required("SHIPPING_EMAIL_ALLOWED_ORIGINS").split(",").map(value => new URL(value.trim()).origin)),
}));
