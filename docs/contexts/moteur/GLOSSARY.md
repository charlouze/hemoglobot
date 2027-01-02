# Moteur

Ce que tous les jeux partagent, et la boucle où l'humain règle un jeu en jouant des versions que l'agent propose.

## Language

**Moteur** :
Ce que tous les jeux partagent, sans aucune règle propre à l'un d'eux.
_Avoid_: framework, plateforme
_Code_: `engine`

**Jeu** :
Ce qui apporte au Moteur des règles, des objets et des réglages pour former un tout jouable.
_Avoid_: application, projet
_Code_: `Game`

**Partie** :
Un déroulement d'un jeu, d'une graine à sa fin.
_Avoid_: session, game
_Code_: `Playthrough`

**Tick** :
Un pas de la partie, de durée fixe.
_Avoid_: frame, image
_Code_: `Tick`

**Action** :
Ce que le joueur commande pendant un tick.
_Avoid_: entrée, contrôle, commande
_Code_: `Action`

**Objet** :
Une chose présente dans la partie, que l'humain peut désigner.
_Avoid_: entité, élément
_Code_: `GameObject`

**Événement** :
Un fait survenu à un tick, avec sa cause.
_Avoid_: message, signal
_Code_: `Event`

**Histoire** :
Les événements qui concernent un objet, depuis celui qui l'a créé.
_Avoid_: historique, journal
_Code_: `History`

**Réglage** :
Une valeur nommée qu'un jeu laisse changer sans toucher à son code.
_Avoid_: paramètre, donnée, configuration
_Code_: `Setting`

**Replay** :
Ce qui suffit à rejouer une partie à l'identique avec le même code : la graine, la fréquence des ticks, les réglages, leurs changements et les actions.
_Avoid_: enregistrement, sauvegarde
_Code_: `Replay`

**Moment** :
L'état de la partie d'où partent toutes les versions d'une demande.
_Avoid_: point de reprise, instantané
_Code_: `Moment`

**Demande** :
Ce que l'humain dit d'un objet qu'il désigne dans la partie, avec l'objet, ses réglages, son histoire et le replay jusqu'à la pause.
_Avoid_: retour, ticket, commentaire
_Code_: `Request`

**Version** :
Une réponse jouable de l'agent à une demande : le même moment, avec d'autres réglages.
_Avoid_: variante, proposition
_Code_: `Version`
