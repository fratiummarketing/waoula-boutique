-- Suspendre les appels à la fonction avant le retour arrière.
-- Garder la trace des tentatives afin d’éviter un double envoi.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '20s';

do $rollback$
begin
  if to_regclass('public.waoula_shipping_email_dispatches') is null then
    return;
  end if;

  lock table public.waoula_shipping_email_dispatches in access exclusive mode;
  if exists (
    select 1
    from public.waoula_shipping_email_dispatches
    where state in ('sending', 'sent', 'uncertain')
  ) then
    raise notice 'Registre conservé : il contient des tentatives d’envoi.';
  else
    drop table public.waoula_shipping_email_dispatches;
  end if;
end
$rollback$;

notify pgrst, 'reload schema';
commit;
