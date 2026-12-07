# Sécurité Supabase — PR nº 1

La migration de sécurité est indépendante de la migration des variantes. Elle utilise l’UUID Supabase Auth `994d29a0-8948-48f6-b685-d6fe0fc3e58e` pour identifier l’unique administrateur client. Elle vérifie que cet UUID correspond à `waoula.boutique@gmail.com` avant tout changement. Les décisions RLS dépendent de l’UUID de la session, y compris si un autre compte présente la même adresse dans ses métadonnées.

## Périmètre des politiques

| Ressource | Visiteur et utilisateur ordinaire | Administrateur |
| --- | --- | --- |
| `products` | Lecture des produits actifs | Lecture et gestion |
| `product_variants` | Lecture des variantes actives de produits actifs | Lecture et gestion |
| `site_settings` | Lecture de la ligne publique `id = 1` | Lecture, ajout et modification |
| `orders` | Aucun accès direct | Lecture et modification, dont le suivi depuis l’administration |
| `order_items` | Aucun accès direct | Lecture |
| `storage.objects` dans `site-assets` | Lectures existantes et téléchargement via le bucket public | Liste, lecture, import, modification et suppression selon les privilèges SQL existants |

Les anciennes règles restent en place. Les nouvelles règles restrictives s’ajoutent aux règles permissives, y compris si une ancienne règle autorise largement les écritures. Pour Storage, les gardes d’écriture couvrent à la fois le bucket d’origine et celui de destination. Les politiques des autres buckets, les privilèges SQL, les fonctions et la configuration du bucket restent inchangés. Les rôles serveur dotés de `BYPASSRLS` gardent leur fonctionnement. Vérifier sur la copie que chaque fonction utilise bien le rôle prévu.

## Audit des RPC, vues et Edge Functions

Le dépôt ne présente pas d’appel client `.rpc()`, ni de code source des Edge Functions déployées. Les appels navigateur existants sont `create-checkout-session`, `create-paypal-order`, `capture-paypal-order` et `send-shipping-email`. La boutique transmet les identifiants et quantités au serveur. L’administration enregistre d’abord le statut et le numéro Colissimo, puis demande l’envoi Brevo en transmettant l’identifiant de commande lorsqu’elle passe à `expediee`. La migration ne change ni ces appels ni leurs données.

Dans le projet source, un propriétaire doit relever les schémas exposés par la Data API dans le tableau de bord. Dans le bloc suivant, ajouter les éventuels autres schémas exposés aux deux filtres. Exécuter dans l’éditeur SQL. La requête affiche des métadonnées et les permissions effectives, sans corps de fonction, secret ni donnée client.

```sql
begin transaction read only;
set local statement_timeout = '10s';

select n.nspname as schema_name, p.proname as function_name,
       pg_get_function_identity_arguments(p.oid) as arguments,
       p.prosecdef as security_definer, pg_get_userbyid(p.proowner) as role_owner,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_can_call,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can_call
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public') and p.prokind = 'f'
order by schema_name, function_name, arguments;

select n.nspname as schema_name, c.relname as view_name, c.reloptions,
       has_table_privilege('anon', c.oid, 'SELECT') as anon_can_read,
       has_table_privilege('authenticated', c.oid, 'SELECT') as authenticated_can_read
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('public') and c.relkind in ('v', 'm')
order by schema_name, view_name;

select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where (schemaname = 'public' and tablename in
  ('products', 'product_variants', 'site_settings', 'orders', 'order_items'))
  or (schemaname = 'storage' and tablename = 'objects')
order by schemaname, tablename, policyname;

commit;
```

- **RPC et vues.** Examiner les objets qui lisent ou écrivent les ressources protégées. Pour chaque RPC exposée et pour les fonctions internes qu’elle appelle, vérifier l’autorisation réelle, les privilèges du propriétaire, le `search_path` et les droits des rôles appelants. Une fonction `SECURITY DEFINER` ou une vue exécutée avec les droits de son propriétaire peut contourner les gardes RLS. Vérifier l’inventaire et le code avant d’envisager une modification de privilège.
- **Edge Functions.** Récupérer auprès du propriétaire les sources et la configuration effectivement déployées, y compris les webhooks. Vérifier que `send-shipping-email` valide côté serveur le JWT signé et l’UUID administrateur avant tout accès privilégié ou envoi. Vérifier les signatures de webhook, les montants calculés côté serveur, l’association de la capture PayPal à la bonne commande, la gestion du stock et l’idempotence des opérations et notifications. Vérifier que les fonctions de paiement continuent à accéder aux commandes via leur rôle serveur autorisé.
- **Copie isolée.** Tester les trois profils avec de vrais JWT de test et l’API Storage. Les comptes clients ordinaires ne doivent pas pouvoir lire ou modifier les commandes, modifier le catalogue ou envoyer une notification. Utiliser uniquement des doublures ou des bacs à sable pour Stripe, PayPal et Brevo, et des numéros Colissimo fictifs. L’absence de sources déployées empêche de conclure à l’isolation serveur sur la seule base des tests SQL.

## Rejouer les tests locaux

Depuis la racine du dépôt, avec Node.js et npm disponibles :

```sh
waoula_test_dir=$(mktemp -d)
npm install --prefix "$waoula_test_dir" --cache "$waoula_test_dir/cache" --no-audit --no-fund @electric-sql/pglite@0.6.2
PGLITE_MODULE="$waoula_test_dir/node_modules/@electric-sql/pglite/dist/index.js" \
  node --test tests/waoula-security.test.mjs
```

Le test crée une base PostgreSQL isolée avec des droits historiques volontairement larges. Il couvre les trois profils, le rôle serveur, les déplacements entre buckets, les prérequis, l’absence d’application partielle et la restauration des politiques d’origine.

## Application et retour arrière

1. Obtenir l’autorisation du propriétaire. Conserver un export privé des politiques et relever le SHA à déployer. Confirmer le compte administrateur, la configuration du bucket public et l’activation de RLS sur les six tables visées. La migration abandonne si un de ces prérequis échoue.
2. Sur une copie isolée, exécuter [supabase-update-admin-security.sql](../supabase-update-admin-security.sql) en une fois. Vérifier les profils, les parcours métier et la liste des politiques générées avant de reproduire la procédure en production. Ce script est prévu pour une application unique. Une seconde tentative avec les mêmes politiques présentes est refusée.
3. En production, après validation explicite, exécuter le SQL approuvé en une transaction. Vérifier en lecture seule la disponibilité du catalogue et des médias publics, l’accès à l’administration et l’affichage des commandes avec le compte autorisé. Suivre la [procédure générale](mise-en-production-waoula.md) pour le schéma des variantes et GitHub Pages.
4. Si un retour est nécessaire, utiliser [supabase-rollback-admin-security.sql](../supabase-rollback-admin-security.sql) après accord explicite. Il enlève seulement les politiques introduites par la migration. Les anciennes règles larges redeviennent alors effectives. Restreindre l’accès administratif selon le plan d’incident avant d’ouvrir à nouveau le service, puis revalider la correction. Les commandes et les objets média restent en place. Le retour de la migration des variantes est une action séparée.
