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
