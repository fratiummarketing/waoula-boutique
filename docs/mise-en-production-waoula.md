# Mise en production de la PR nº 1

La branche `main` alimente GitHub Pages et le domaine `waoula.com`. Le SQL Supabase est appliqué séparément. La migration ajoute trois colonnes et un index unique. Elle laisse les lignes, les identifiants, les fichiers Storage et les règles d’accès en place. L’autorisation du propriétaire est requise avant la migration ou la fusion.

## 1. Contrôles à effectuer avant autorisation

Depuis l’éditeur SQL du projet Supabase de production, exécuter ce bloc de lecture seule avec le rôle propriétaire. Les résultats se limitent au schéma, aux politiques et à des comptages. Conserver les résultats dans l’espace de travail privé du projet.

```sql
begin transaction read only;
set local statement_timeout = '10s';

select to_regclass('public.products') as products,
       to_regclass('public.product_variants') as product_variants,
       to_regclass('storage.objects') as storage_objects;

select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'public'
  and (
    (table_name = 'products' and column_name in
      ('id', 'stock', 'gallery', 'sizes', 'colors', 'variants', 'updated_at', 'size_image_galleries'))
    or
    (table_name = 'product_variants' and column_name in
      ('id', 'product_id', 'size', 'color', 'stock', 'active', 'created_at',
       'updated_at', 'image_gallery', 'price_override'))
  )
order by table_name, ordinal_position;

select count(*) as variantes,
       count(*) filter (where product_id is null or size is null or color is null) as cle_incomplete,
       count(*) filter (where stock < 0) as stock_negatif
from public.product_variants;

with doublons as (
  select count(*) as lignes
  from public.product_variants
  group by product_id, lower(btrim(coalesce(size, ''))), lower(btrim(coalesce(color, '')))
  having count(*) > 1
)
select count(*) as groupes_en_doublon, coalesce(sum(lignes), 0) as variantes_concernees
from doublons;

select schemaname, tablename, indexname, indexdef
from pg_indexes
where schemaname = 'public' and tablename in ('products', 'product_variants')
order by tablename, indexname;

select c.relname, c.relrowsecurity
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where (n.nspname = 'public' and c.relname in ('products', 'product_variants', 'orders', 'order_items'))
   or (n.nspname = 'storage' and c.relname = 'objects');

select schemaname, tablename, policyname, roles, cmd, qual, with_check
from pg_policies
where (schemaname = 'public' and tablename in ('products', 'product_variants', 'orders', 'order_items', 'site_settings'))
   or (schemaname = 'storage' and tablename = 'objects')
order by schemaname, tablename, policyname;

select id, public, file_size_limit, allowed_mime_types
from storage.buckets where id = 'site-assets';

commit;
```

Attendus avant migration :

- Vérifier l’existence des tables et colonnes historiques, le type UUID des identifiants et le type texte de la taille et de la couleur. Les trois colonnes nouvelles doivent être absentes sur une première migration. Si l’une existe déjà, comparer son type, sa valeur par défaut et ses contraintes au SQL de la PR avant de continuer.
- Exiger zéro groupe en doublon sur **toutes** les variantes. Si des clés sont incomplètes ou si un stock est négatif, examiner les lignes avec le propriétaire avant la mise en production. Conserver les identifiants et les références historiques. Une fusion ou suppression de lignes requiert une décision séparée.
- Vérifier les droits effectifs d’un utilisateur anonyme, d’un compte authentifié ordinaire et d’un administrateur. Les testeurs ordinaires ne doivent pas pouvoir modifier le catalogue, les commandes, les réglages ou les objets de la boutique. La lecture anonyme doit rester limitée aux données publiables. L’inscription publique répond comme activée au moment de l’audit. Les scripts historiques donnent certains droits au rôle générique `authenticated`. Vérifier les politiques effectivement déployées avant de conclure à l’isolation des administrateurs.
- Vérifier que le bucket accepte JPEG, PNG, GIF et WebP ainsi que les écritures de l’administrateur. Une lecture publique d’un objet confirme seulement sa disponibilité.
- Créer une sauvegarde Supabase récupérable et confirmer le point de restauration. Sur une copie isolée sans données clients ou destinations d’expédition réelles, appliquer le SQL et valider les parcours catalogue, Storage et commandes avec un compte administrateur de test. Utiliser uniquement Stripe et PayPal en sandbox, des destinataires Brevo de test et un numéro Colissimo fictif. Vérifier création et confirmation de commande, montants, décrément du stock, affichage du numéro et envoi unique de la notification. Les blocs concernés n’ont pas changé dans la PR, mais les fonctions hébergées doivent être vérifiées sur cette copie pour autoriser le déploiement.

La [procédure de sécurité Supabase](securite-supabase-waoula.md) couvre une migration séparée. Valider ses prérequis, les RPC et les Edge Functions avant la fusion de la PR.

La [procédure Edge d’expédition](waoula-expedition-edge.md) couvre le remplacement sécurisé de la fonction et son registre séparé. Le [protocole Stripe et PayPal](waoula-paiements-sandbox.md) décrit les tests à exécuter sur une copie de Supabase.

## 2. Déploiement après autorisation

1. Relever le SHA de `main` avant mise en production avec `git ls-remote origin refs/heads/main`. Relever aussi le SHA de la tête de la PR avec `gh pr view 1 --json headRefOid --jq .headRefOid`. Conserver ces deux SHA avec la référence de sauvegarde.
2. Choisir une fenêtre de faible trafic et suspendre les modifications de catalogue pendant l’intervention. Dans l’éditeur SQL du projet de production, exécuter le contenu complet de [supabase-update-variant-media.sql](../supabase-update-variant-media.sql) depuis le SHA approuvé, en une seule fois. La migration abandonne si elle rencontre des doublons ou ne peut pas obtenir les verrous en 2 secondes. En cas d’erreur, arrêter la procédure et vérifier les colonnes avant une nouvelle tentative.
3. Vérifier en lecture seule que `products.size_image_galleries` est un objet JSONB avec défaut `{}`, que `product_variants.image_gallery` est un tableau JSONB avec défaut `[]`, que `product_variants.price_override` est un `numeric(12,2)` nullable et que l’index `waoula_variant_normalized_identity` est unique et valide. Vérifier que le catalogue de l’API voit les nouvelles colonnes et que le site actuel lit toujours le catalogue.
4. Sortir la PR du brouillon et la fusionner dans GitHub en choisissant **Create a merge commit**. Relever le SHA du commit de fusion. Vérifier dans **Actions → pages-build-deployment** que le déploiement de ce commit a réussi et que le domaine est toujours `waoula.com`.
5. Ouvrir `https://waoula.com/` et `https://waoula.com/admin-waoula-stock-variantes.html`. Sur ordinateur et smartphone, vérifier l’accueil à cache froid, le catalogue, l’ouverture du panier et la connexion de l’administrateur. Contrôler que les vues des commandes et du suivi restent accessibles au compte autorisé. Les tests d’écriture métier et de paiement demeurent sur la copie isolée. Interrompre la mise en service si l’API signale des colonnes absentes, si les médias ne s’affichent plus ou si un parcours protégé est dégradé.

## 3. Retour arrière après autorisation

1. Suspendre les modifications de catalogue. Si le site a été déployé, ouvrir **Revert** depuis la PR fusionnée et fusionner la PR de retour après revue. Équivalent avec le SHA de fusion relevé, depuis une branche créée sur `origin/main` à jour : `git revert -m 1 SHA_DE_FUSION`, puis ouvrir une PR de retour vers `main`. Vérifier le nouveau déploiement Pages et les mêmes contrôles en lecture.
2. Le code antérieur fonctionne avec les colonnes ajoutées. Les conserver si des galeries ou des tarifs ont déjà été saisis. Ne retirer aucun objet Storage.
3. Si un retour complet du schéma est requis et que les champs sont encore vides, exécuter [supabase-rollback-variant-media.sql](../supabase-rollback-variant-media.sql) dans l’éditeur SQL, après retour du site. Le script prend les verrous, vérifie les valeurs et s’arrête si un tarif ou une galerie doit être conservé. S’il s’arrête, laisser les colonnes en place. Si la migration n’a jamais été validée, ce retour SQL est inutile.
4. Vérifier le catalogue et les écrans de commande après retour. Conserver les traces du déploiement et du retour. Une restauration complète de la base pourrait écraser des opérations passées après la sauvegarde. Elle relève d’une décision distincte du propriétaire.
