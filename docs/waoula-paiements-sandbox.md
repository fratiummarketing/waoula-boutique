# Recette Stripe et PayPal en sandbox

Cette procédure valide les parcours de paiement de WAOULA sur un environnement isolé. Elle s’appuie sur les contrats visibles dans la boutique et l’administration. Les fonctions Edge, les webhooks et leurs réglages sont hébergés dans Supabase. Leur code et leur configuration de déploiement doivent être fournis par le propriétaire pour compléter la recette.

## Préparer l’environnement de test

1. Relever le SHA de la PR à tester et servir ce code sur une origine de test distincte de `https://waoula.com`. Utiliser un projet Supabase de recette avec les schémas, politiques RLS et fonctions déployées à valider. Créer uniquement des produits, comptes et commandes fictifs. Appliquer les migrations candidates sur ce projet avant de commencer, selon la [procédure de mise en production](mise-en-production-waoula.md) et la [procédure de sécurité Supabase](securite-supabase-waoula.md).
2. Faire déployer les versions approuvées de `create-checkout-session`, `create-paypal-order`, `capture-paypal-order` et du gestionnaire de webhook Stripe sur le projet de recette. Vérifier leurs URL de retour, leurs règles d’origine et la destination des webhooks. Contrôler que le traitement des événements est associé à ce projet.
3. Configurer Stripe en mode test. Le compte ou la sandbox, les identifiants côté serveur et le secret de signature du webhook de recette doivent correspondre. Configurer le webhook de test avec les événements nécessaires d’après le code du gestionnaire. Choisir les moyens de paiement de succès et de refus de la [documentation Stripe sur les tests](https://docs.stripe.com/testing).
4. Créer une application et des comptes marchand et acheteur dans la sandbox PayPal. Vérifier que les fonctions de recette communiquent avec les API de la sandbox. Le client de test utilise le Client ID public de cette application. Le SDK du navigateur est servi par PayPal et utilise ce Client ID. Voir la [documentation PayPal Sandbox](https://developer.paypal.com/tools/sandbox/).
5. Confirmer que la [configuration client](../config.js) utilisée sur l’origine de test pointe vers le projet Supabase de recette et contient uniquement sa clé publique et le Client ID public PayPal de test. Utiliser une copie de travail de cette configuration pour la recette. Saisir les secrets serveur dans les réglages sécurisés du projet de test et conserver le fichier versionné sans identifiants de recette.
6. Préparer un compte administrateur de test et un utilisateur authentifié ordinaire. Le premier doit pouvoir consulter ses commandes fictives. L’utilisateur ordinaire et le visiteur anonyme doivent être refusés à la lecture des commandes et à l’écriture du suivi. Contrôler les droits de la base et des fonctions indépendamment de la visibilité de l’interface.

Pour tester séparément la notification d’expédition, configurer uniquement des destinataires fictifs et une boîte de collecte prévue pour le test. Isoler les intégrations e-mail pendant les scénarios de paiement si leur configuration de test reste à établir.

## Contrats visibles dans le client

| Action | Données transmises par la boutique | Résultat consommé |
| --- | --- | --- |
| Stripe, bouton **Payer par carte** | `create-checkout-session` reçoit `items` et `site_url` | Redirection vers `data.url` |
| PayPal, création depuis le bouton SDK | `create-paypal-order` reçoit `items` et `site_url` | Identifiant `paypal_order_id` ou `id` |
| PayPal, approbation par l’acheteur | `capture-paypal-order` reçoit `paypal_order_id` | `success: true` vide le panier et affiche une confirmation. Le numéro s’affiche si le serveur le renvoie. |

Chaque élément de `items` contient `product_id`, `variant_id`, `quantity`, `size` et `color`. Le serveur détermine le prix facturé à partir du catalogue et valide la variante, sa disponibilité et la quantité. La PR conserve le prix de variante comme référence de gestion. En recette, vérifier que les deux prestataires facturent le prix produit applicable, y compris le prix promo. Examiner les [appels client de paiement](../index.html).

## Préparer les données et le relevé

- Créer un produit actif à **49 €**, avec un prix promo à **39 €**. Ajouter une variante active **M / Noir**, stock **3**, prix de gestion **99 €**, et une variante active **L / Noir**, stock **0**. Préparer une variante inactive et un second produit fictif pour les contrôles de cohérence. Relever les identifiants des produits et variantes de test dans Supabase.
- Pour chaque scénario de succès, acheter **2** unités de M / Noir. Attendre **78 €** de sous-total produit avant livraison et taxes applicables. Relever le total attendu à partir des règles serveur de recette, puis comparer le montant et la devise EUR chez le prestataire, dans `orders` et dans les lignes correspondantes de `order_items`. Confirmer la taille et la couleur, le stock final **1** et le stock inchangé des autres variantes.
- Utiliser des produits de test indépendants par scénario de stock concurrent et rétablir les stocks fictifs entre les autres scénarios. Consigner le SHA, le scénario, la date, le résultat, les références de commande et d’événement sandbox, les montants et le stock avant/après. Masquer les identifiants d’accès, en-têtes d’autorisation, URL de session et données personnelles des captures et relevés.

## Scénarios Stripe

| Scénario | Actions en recette | Résultat à vérifier |
| --- | --- | --- |
| Paiement réussi | Sur la boutique de test, ajouter les 2 unités et choisir **Payer par carte**. Vérifier la redirection vers Stripe Checkout en mode test, utiliser le moyen de paiement de réussite documenté par Stripe et attendre le traitement du webhook. | Session et paiement visibles en mode test. Une commande payée avec les bonnes lignes, le bon montant et la devise EUR. Décrément unique des 2 unités. Le statut provient du traitement serveur. |
| Annulation et refus | Annuler une session depuis Stripe Checkout. Recommencer avec le moyen de paiement de refus documenté par Stripe, dans une nouvelle session. | Aucune commande marquée payée, aucun décrément définitif et aucune notification de paiement réussie. Le retour ou l’échec est visible et la boutique permet une nouvelle tentative. |
| Webhook répété | Redélivrer depuis Stripe le même événement de succès sur le webhook de recette. Comparer les lignes de commande et stocks avant et après. | Aucun doublon de commande, de ligne, de mouvement de stock ou de notification. Vérifier le traitement côté serveur. |
| Erreur de session | Simuler en recette une réponse d’erreur de la fonction de création, via la suite de test ou une interception locale. | La boutique affiche **Paiement indisponible** et réactive le bouton. Le scénario simulé ne crée aucune session chez Stripe. |

La vérification du webhook doit inclure, dans les tests automatisés du gestionnaire ou sur l’environnement isolé, le refus d’un événement dont la signature est invalide et l’absence de toute conséquence sur la commande ou le stock.

## Scénarios PayPal

| Scénario | Actions en recette | Résultat à vérifier |
| --- | --- | --- |
| Paiement réussi | Ajouter les 2 unités, ouvrir PayPal et approuver avec le compte acheteur sandbox. Vérifier le compte marchand et le montant dans la sandbox. | Approbation puis capture réussie. Une seule commande payée, les bonnes lignes, EUR, et un décrément unique des 2 unités. Le panier est vidé après confirmation de la capture. |
| Annulation acheteur | Ouvrir PayPal puis annuler avant l’approbation. | La boutique signale l’annulation et conserve le panier. Aucune capture, aucune commande payée, aucun décrément définitif. |
| Échec de capture | Tester un échec du prestataire pris en charge par la sandbox, la suite de test ou une interception locale du retour. | Aucun succès affiché, panier conservé et aucune commande marquée payée si la capture a échoué. En cas de réponse interrompue, rapprocher l’état PayPal et celui de Supabase avant de conclure. |
| Capture répétée | Vérifier dans la suite de tests de la fonction de recette qu’un même identifiant de commande PayPal ne produit pas une deuxième capture ou écriture métier. | Une seule capture, un seul ensemble de lignes, un seul décrément de stock. Une réponse de rejeu sûre rapporte l’état existant ou refuse l’opération sans nouvelle écriture. |

Vérifier également dans la suite serveur que la capture correspond au paiement attendu par le bon marchand, au montant, à la devise et à la commande de recette associée. Un succès du SDK sans capture confirmée est insuffisant pour valider la commande.

## Contrôles communs

- **Stock et catalogue.** La variante épuisée ne doit pas être ajoutable depuis la fiche. Dans l’environnement isolé, modifier le stock après la mise au panier, puis vérifier que le serveur ne confirme pas une quantité supérieure au stock disponible. Tester aussi le dernier exemplaire avec deux paniers et vérifier qu’une seule vente consomme ce stock, sans stock négatif ni paiement non rapproché.
- **Validation serveur.** Dans les tests unitaires ou d’intégration de recette, vérifier le refus d’une quantité non valide, d’une variante inactive, d’une variante associée à un autre produit ou d’un retour vers une origine non autorisée. Ces contrôles s’effectuent indépendamment de la validation de la boutique.
- **Commandes et suivi.** Après un paiement de test, ouvrir la commande dans [l’administration](../admin-waoula-stock-variantes.html). Vérifier que la commande, ses montants, ses variantes et le statut sont lisibles par le compte autorisé. Si la recette d’expédition est incluse, saisir un numéro fictif, passer la commande à **Expédiée**, puis vérifier la persistance du suivi et au maximum un envoi vers la boîte de collecte. La fonction de test `send-shipping-email` reçoit l’identifiant de la commande après l’enregistrement du suivi. Vérifier la déduplication sur un deuxième enregistrement du même statut.
- **Parcours du navigateur.** Refaire au moins un succès et une annulation par prestataire sur ordinateur et smartphone. Vérifier le retour vers l’origine de test, la disponibilité des boutons sur mobile et la cohérence du panier avec l’état du paiement.

## Vérifications encore en attente

Les tests navigateur à réponses simulées couvrent le panier, les variantes, leur stock affiché et la lecture de l’administration. Ils ne valident pas le calcul du prix côté serveur, la signature Stripe, les vérifications de capture PayPal, les politiques effectives de Supabase ni la livraison Brevo.

La recette complète exige un projet Supabase de test avec les fonctions hébergées, l’accès aux espaces sandbox des prestataires et des webhooks de test configurés. La notification d’expédition exige également une destination de courrier de test. Si l’un des prérequis manque, relever les scénarios correspondants comme **non exécutés** et demander au propriétaire la configuration sécurisée nécessaire. Valider les résultats dans la sandbox avant toute décision de déploiement. Aucun paiement, webhook ou e-mail réel ne fait partie de cette recette.
