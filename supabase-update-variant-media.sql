-- À tester sur une copie de la base avant toute application en production.
begin;

-- Abandonner si une transaction en cours empêche de prendre les verrous.
set local lock_timeout = '2s';
set local statement_timeout = '20s';

alter table public.products
  add column if not exists size_image_galleries jsonb not null default '{}'::jsonb
    constraint waoula_size_image_galleries_object
    check (jsonb_typeof(size_image_galleries) = 'object');

alter table public.product_variants
  add column if not exists image_gallery jsonb not null default '[]'::jsonb
    constraint waoula_variant_image_gallery_array
    check (jsonb_typeof(image_gallery) = 'array'),
  add column if not exists price_override numeric(12,2)
    constraint waoula_variant_price_range
    check (price_override between 0 and 9999999999.99);

-- Ne jamais fusionner, renommer ou supprimer automatiquement une variante.
do $$
begin
  if exists (
    select 1
    from public.product_variants
    group by product_id, lower(btrim(coalesce(size, ''))), lower(btrim(coalesce(color, '')))
    having count(*) > 1
  ) then
    raise exception 'Des tailles et couleurs en doublon existent dans product_variants.'
      using hint = 'Identifier les doublons par produit et vérifier leurs références et stocks avant de relancer. Aucune ligne n’a été modifiée.';
  end if;
end
$$;

create unique index if not exists waoula_variant_normalized_identity
  on public.product_variants (
    product_id,
    lower(btrim(coalesce(size, ''))),
    lower(btrim(coalesce(color, '')))
  );

notify pgrst, 'reload schema';
commit;
