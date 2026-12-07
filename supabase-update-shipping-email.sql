-- Suspendre les envois et rapprocher l’historique Brevo avant la bascule.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '20s';

create table if not exists public.waoula_shipping_email_dispatches (
  order_id text primary key check (length(btrim(order_id)) > 0),
  state text not null check (state in ('sending', 'sent', 'uncertain', 'legacy')),
  provider_message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.waoula_shipping_email_dispatches enable row level security;

revoke all privileges on public.waoula_shipping_email_dispatches
  from public, anon, authenticated, service_role;
grant select, insert, update on public.waoula_shipping_email_dispatches to service_role;

-- Les commandes déjà expédiées ou livrées sont exclues des nouveaux envois.
-- Le registre conserve une tentative déjà enregistrée lors d’une relance.
insert into public.waoula_shipping_email_dispatches (order_id, state)
select id::text, 'legacy'
from public.orders
where lower(btrim(shipping_status::text)) in ('expediee', 'expedie', 'shipped', 'livree', 'delivered')
on conflict (order_id) do nothing;

notify pgrst, 'reload schema';
commit;
