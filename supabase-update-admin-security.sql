-- À appliquer après validation sur une copie de Supabase.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '20s';

do $migration$
declare
  admin_only constant text :=
    '((select auth.uid()) = ''994d29a0-8948-48f6-b685-d6fe0fc3e58e''::uuid)';
  target record;
  read_rule text;
  insert_rule text;
  update_rule text;
  delete_rule text;
  policy_kind text;
  target_table regclass;
begin
  if not exists (
    select 1 from auth.users
    where id = '994d29a0-8948-48f6-b685-d6fe0fc3e58e'::uuid
      and lower(email) = 'waoula.boutique@gmail.com'
  ) then
    raise exception 'Le compte administrateur attendu est absent ou son adresse ne correspond pas.';
  end if;

  if not exists (select 1 from storage.buckets where id = 'site-assets' and public) then
    raise exception 'Le bucket public site-assets est requis pour les médias existants de la boutique.';
  end if;

  for target in select * from (values
    ('public.products', 'active is true', true, true, true),
    ('public.product_variants',
      'active is true and exists (
        select 1 from public.products as product
        where product.id = product_variants.product_id and product.active is true
      )', true, true, true),
    ('public.site_settings', 'id = 1', true, true, false),
    ('public.orders', 'false', false, true, false),
    ('public.order_items', 'false', false, false, false),
    ('storage.objects', 'bucket_id = ''site-assets''', true, true, true)
  ) as scope(relation, public_read, client_insert, client_update, client_delete)
  loop
    target_table := to_regclass(target.relation);
    if not exists (select 1 from pg_class where oid = target_table and relrowsecurity) then
      raise exception 'Table manquante ou RLS inactive pour %.', target.relation;
    end if;

    read_rule := format('(%s or (%s))', admin_only, target.public_read);
    insert_rule := case when target.client_insert then admin_only else 'false' end;
    update_rule := case when target.client_update then admin_only else 'false' end;
    delete_rule := case when target.client_delete then admin_only else 'false' end;

    -- Les politiques permissives historiques restent en place. Les gardes
    -- restrictives s’appliquent en plus, même si une ancienne règle autorise le rôle.
    -- Pour les autres buckets, seul le régime historique continue de s’appliquer.
    foreach policy_kind in array array['restrictive', 'permissive'] loop
      if target.relation <> 'storage.objects' then
        execute format('create policy waoula_admin_v1_%s_select on %s as %s for select to public using (%s)',
          policy_kind, target_table, policy_kind, read_rule);
        execute format('create policy waoula_admin_v1_%s_insert on %s as %s for insert to public with check (%s)',
          policy_kind, target_table, policy_kind, insert_rule);
        execute format('create policy waoula_admin_v1_%s_update on %s as %s for update to public using (%s) with check (%s)',
          policy_kind, target_table, policy_kind, update_rule, update_rule);
        execute format('create policy waoula_admin_v1_%s_delete on %s as %s for delete to public using (%s)',
          policy_kind, target_table, policy_kind, delete_rule);
      elsif policy_kind = 'restrictive' then
        -- Les lectures Storage existantes restent en place. Les deux tests
        -- UPDATE couvrent le bucket d’origine et celui de destination.
        execute format('create policy waoula_admin_v1_restrictive_insert on storage.objects
          as restrictive for insert to public with check (bucket_id is distinct from ''site-assets'' or %s)', admin_only);
        execute format('create policy waoula_admin_v1_restrictive_update on storage.objects
          as restrictive for update to public using (bucket_id is distinct from ''site-assets'' or %1$s)
          with check (bucket_id is distinct from ''site-assets'' or %1$s)', admin_only);
        execute format('create policy waoula_admin_v1_restrictive_delete on storage.objects
          as restrictive for delete to public using (bucket_id is distinct from ''site-assets'' or %s)', admin_only);
      else
        execute format('create policy waoula_admin_v1_permissive_insert on storage.objects
          for insert to authenticated with check (bucket_id = ''site-assets'' and %s)', admin_only);
        execute format('create policy waoula_admin_v1_permissive_update on storage.objects
          for update to authenticated using (bucket_id = ''site-assets'' and %1$s)
          with check (bucket_id = ''site-assets'' and %1$s)', admin_only);
        execute format('create policy waoula_admin_v1_permissive_delete on storage.objects
          for delete to authenticated using (bucket_id = ''site-assets'' and %s)', admin_only);
      end if;
    end loop;
  end loop;

  -- Liste des médias pour l’administrateur. La lecture anonyme d’un objet via
  -- l’URL publique du bucket continue de dépendre de la configuration Storage.
  execute format('create policy waoula_admin_v1_permissive_select on storage.objects
    for select to authenticated using (bucket_id = ''site-assets'' and %s)', admin_only);
end
$migration$;

notify pgrst, 'reload schema';
commit;
