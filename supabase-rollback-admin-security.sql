-- Exécuter uniquement après application réussie de la migration de sécurité.
-- Ce retour réactive les autorisations historiques, y compris les règles larges.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '20s';

do $rollback$
declare
  relation text;
  policy_kind text;
  action text;
begin
  foreach relation in array array[
    'public.products', 'public.product_variants', 'public.site_settings',
    'public.orders', 'public.order_items', 'storage.objects'
  ] loop
    foreach policy_kind in array array['restrictive', 'permissive'] loop
      foreach action in array array['select', 'insert', 'update', 'delete'] loop
        if not (relation = 'storage.objects' and policy_kind = 'restrictive' and action = 'select') then
          execute format('drop policy if exists %I on %s',
            'waoula_admin_v1_' || policy_kind || '_' || action, relation::regclass);
        end if;
      end loop;
    end loop;
  end loop;
end
$rollback$;

notify pgrst, 'reload schema';
commit;
