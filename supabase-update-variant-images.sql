-- WAOULA — photos par variante (taille / couleur)
-- Ajout d'une seule colonne. Aucune ligne, aucun identifiant, aucun prix, aucun stock n'est modifié.
-- Peut être exécuté plusieurs fois sans effet supplémentaire.
-- 1) Exécuter d'abord sur WAOULA-TEST, puis sur WAOULA (production) après validation.

alter table public.product_variants
  add column if not exists image_gallery jsonb not null default '[]'::jsonb;

notify pgrst, 'reload schema';

-- Vérification (lecture seule) :
-- select column_name, data_type, column_default from information_schema.columns
--  where table_schema = 'public' and table_name = 'product_variants' and column_name = 'image_gallery';

-- Retour arrière, uniquement si nécessaire (supprime les photos par variante enregistrées) :
-- alter table public.product_variants drop column if exists image_gallery;
