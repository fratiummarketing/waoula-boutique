# Notification d’expédition — déploiement et retour arrière

La fonction `send-shipping-email` conserve le contrat client `POST { order_id }`. Elle valide le jeton auprès de Supabase Auth et exige l’UUID administrateur WAOULA avant toute lecture de commande ou utilisation de la clé serveur. Elle vérifie que la commande est expédiée, récupère le destinataire et le suivi depuis la base et envoie le modèle transactionnel Brevo configuré. Le lien officiel Colissimo utilise `https://www.laposte.fr/outils/suivre-vos-envois?code=…`.

Les cinq RPC de stock ont été inventoriées par le propriétaire. Les rôles `anon` et `authenticated` n’ont pas le droit de les exécuter directement. Cette procédure ne change ni leurs droits ni leur code.

## Configuration et limites

| Variable de la fonction | Valeur à confirmer dans le projet de test |
| --- | --- |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Variables fournies par Supabase Edge. La clé serveur reste dans le runtime. |
| `BREVO_API_KEY` | Secret Brevo du projet isolé. Pour la recette fonctionnelle, utiliser un serveur factice ou un destinataire exclusivement contrôlé. |
| `BREVO_SHIPPING_TEMPLATE_ID` | ID du véritable modèle transactionnel d’expédition ou de son clone isolé. Vérifier l’expéditeur configuré dans le modèle. |
| `BREVO_SHIPPING_TEMPLATE_FIELDS` | Objet JSON qui associe `order_number`, `tracking_number`, `tracking_url` et `customer_name` aux quatre noms attendus par le modèle. Les noms doivent être distincts et correspondre à la casse exacte. |
| `SHIPPING_EMAIL_ALLOWED_ORIGINS` | Origine du site de test. Énumérer les origines autorisées séparées par une virgule. En production, utiliser les origines réellement utilisées par l’administration, par exemple `https://waoula.com`. |
| `SHIPPING_EMAIL_PAUSED` | La fonction est en pause tant que la valeur n’est pas exactement `false`. En pause, un administrateur authentifié reçoit 503 et aucun accès commande ni envoi n’est effectué. |

Exemple de valeur de mappage à adapter au modèle réel : `{"order_number":"ORDER_NUMBER","tracking_number":"TRACKING_NUMBER","tracking_url":"TRACKING_URL","customer_name":"CUSTOMER_NAME"}`. Vérifier le sujet, l’expéditeur, le rendu des noms comportant des caractères spéciaux, le bouton de suivi et l’adresse du destinataire sur un message isolé. L’ancien modèle, les paramètres, les statuts historiques et ses journaux Brevo n’étaient pas accessibles depuis le dépôt.

## Vérifications locales reproductibles

Depuis la racine du dépôt, exécuter `deno check supabase/functions/send-shipping-email/index.ts` puis `node --test tests/waoula-shipping-email-handler.test.mjs` avec Node.js 24 ou ultérieur. Les appels Supabase et Brevo y sont simulés. Pour le registre PostgreSQL, suivre l’installation PGlite isolée de la [procédure de sécurité](securite-supabase-waoula.md) et utiliser `node --test tests/waoula-shipping-email.test.mjs` avec la même valeur de `PGLITE_MODULE`.

## Recette isolée avant déploiement

1. Créer une copie Supabase avec des commandes et des destinataires fictifs. Créer le compte Auth administrateur de test avec l’UUID attendu via une fixture Auth locale ou une importation de données de test approuvée. Créer un deuxième utilisateur ordinaire. Ne copier aucune session, clé ou donnée client de production.
2. Appliquer [supabase-update-shipping-email.sql](../supabase-update-shipping-email.sql) sur la copie. Si la recette inclut la correction RLS, appliquer aussi la [migration RLS](../supabase-update-admin-security.sql) avec le compte attendu et les fixtures nécessaires. Vérifier que le registre est inaccessible aux clients et que le rôle serveur peut réserver un envoi.
3. Depuis la racine du dépôt, saisir les variables de test dans un fichier hors Git à permissions restreintes et créer le secret serveur avec `supabase secrets set --env-file "$WAOULA_EDGE_ENV_FILE" --project-ref "$WAOULA_STAGING_REF"`. Initialiser `SHIPPING_EMAIL_PAUSED=true`. Déployer **uniquement dans la copie** avec `supabase functions deploy send-shipping-email --project-ref "$WAOULA_STAGING_REF"`. Si la vérification à la passerelle rejette les JWT légitimes du projet à cause de leur algorithme, tester explicitement `--no-verify-jwt` pour cette fonction seulement. La validation Auth interne et les réponses 401/403 doivent passer dans les deux configurations retenues.
4. Appeler l’URL `https://$WAOULA_STAGING_REF.supabase.co/functions/v1/send-shipping-email` en POST avec `Content-Type: application/json` et un `order_id` fictif. Sans JWT ou avec un JWT expiré, attendre 401. Avec un JWT utilisateur ordinaire, attendre 403. Avec un JWT administrateur et la pause active, attendre 503. Vérifier aussi le prévol CORS et l’appel depuis le navigateur sur l’origine de test.
5. Avec le serveur de courrier factice ou une adresse de recette contrôlée, autoriser l’envoi dans la copie avec `supabase secrets set SHIPPING_EMAIL_PAUSED=false --project-ref "$WAOULA_STAGING_REF"`. Préparer une commande expédiée fictive non historique, avec tracking et destinataire valides. Depuis l’administration, enregistrer l’expédition. Vérifier une seule réservation, un retour 200, le modèle Brevo et un suivi Colissimo correctement formé. Répéter puis lancer deux appels simultanés sur une nouvelle commande. Vérifier un seul appel au fournisseur et l’absence de renvoi. Simuler une coupure après acceptation fournisseur. Vérifier que le registre bloque la relance et que le statut est contrôlable par un opérateur.
6. Rejouer les scénarios du [protocole Stripe et PayPal](waoula-paiements-sandbox.md), en vérifiant que le suivi et la notification factice utilisent la commande payée réellement créée par chaque sandbox.

## Déploiement après autorisation explicite

1. Exporter le code et la configuration de la fonction précédente dans un emplacement privé. Conserver une référence de sauvegarde du projet. Suspendre les modifications de suivi et les traitements d’envoi. Préparer le mappage Brevo approuvé, la liste des origines et la configuration en pause. Pour la production, utiliser un projet référencé explicitement dans toutes les commandes et vérifier le projet avant exécution.
2. Déployer la version approuvée de la fonction en pause. Laisser se terminer les appels déjà engagés par l’ancienne version. Vérifier depuis l’extérieur que les appels sans JWT et avec le JWT d’un compte ordinaire sont refusés. Un administrateur doit recevoir 503 tant que la pause est active. Ne passer à la suite qu’après ces contrôles.
3. Sans reprendre les changements de statut, rapprocher les expéditions historiques des événements Brevo. Exécuter le contenu complet de [supabase-update-shipping-email.sql](../supabase-update-shipping-email.sql) une seule fois dans le projet approuvé. Le registre réserve les commandes déjà expédiées ou livrées en état `legacy` et ne modifie aucune commande. Le statut d’expédition ne prouve pas qu’un e-mail a été envoyé. Repérer également les commandes déjà notifiées dont le statut a été changé après l’envoi et les inclure dans le registre d’après des preuves vérifiées. Vérifier les commandes historiques non notifiées et décider de leur traitement individuellement pendant la pause.
4. Confirmer l’existence du registre et ses droits, le mappage Brevo, les origines et l’absence de divergence avec la copie de test. Retirer la pause et reprendre les changements de statut uniquement après validation. Contrôler le premier envoi autorisé et le rapprocher de l’identifiant Brevo.
5. Une demande sur une commande `sent` renvoie `already_sent`. Un enregistrement `legacy`, `sending` ou `uncertain` bloque l’envoi automatique. En cas d’incertitude, consulter les événements fournisseur et les journaux privés. Marquer comme envoyé si l’acceptation est prouvée. Une nouvelle tentative exige la preuve que Brevo n’a pas accepté l’envoi et une intervention explicite du propriétaire pendant la pause, après arrêt des appels en vol. L’absence d’un événement dans un tableau de bord ne constitue pas à elle seule une preuve de non-envoi.

## Retour arrière

1. Suspendre les modifications de suivi. Remettre `SHIPPING_EMAIL_PAUSED=true` dans le projet visé et vérifier le 503 administrateur, le 401 sans jeton et le 403 non administrateur. Laisser terminer les requêtes en vol et rapprocher les lignes `sending` et `uncertain` des événements fournisseur.
2. Garder la version sécurisée en pause ou restaurer une version antérieure qui vérifie également le JWT et l’UUID administrateur. La version d’origine sans contrôle de l’appelant est impropre à un retour en service.
3. Seulement si un retrait du schéma est requis et validé, exécuter [supabase-rollback-shipping-email.sql](../supabase-rollback-shipping-email.sql) après la pause. Le SQL conserve le registre dès qu’une tentative `sending`, `uncertain` ou `sent` existe. Le registre évite les doubles envois lors d’une reprise. Aucun retour de commande, paiement ou suivi n’est nécessaire.
