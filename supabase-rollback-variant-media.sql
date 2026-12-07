-- Restaurer d'abord la version précédente du site. S'il existe des galeries
-- ou des tarifs saisis, laisser les colonnes en place pour conserver les données.
begin;

set local lock_timeout = '2s';
set local statement_timeout = '20s';

-- Empêche une écriture entre le contrôle et le retrait des colonnes.
lock table public.products, public.product_variants in access exclusive mode;

do $$
begin
  if exists (select 1 from public.products where size_image_galleries <> '{}'::jsonb)
     or exists (
       select 1 from public.product_variants
       where image_gallery <> '[]'::jsonb or price_override is not null
     ) then
    raise exception 'Retour SQL interrompu : des galeries ou tarifs de variante sont enregistrés.'
      using hint = 'Restaurer le code précédent en gardant les colonnes et les données.';
  end if;
end
$$;

drop index if exists public.waoula_variant_normalized_identity;

alter table public.product_variants
  drop column image_gallery,
  drop column price_override;

alter table public.products drop column size_image_galleries;

notify pgrst, 'reload schema';
commit;
