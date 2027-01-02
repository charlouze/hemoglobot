# Moteur

## Boundary

Le Moteur couvre ce que tous les jeux partagent : la création d'un jeu, la partie, les réglages, la boucle « montrer, dire, choisir », l'exécution sans écran et la construction du jeu publié. Il laisse à chaque jeu ses règles, ses objets et la liste de ses réglages. Il parle à deux systèmes externes : un navigateur et un agent qui lance des commandes.

## Commandes

Toute commande `hglob` donne avec `--json` une sortie qu'un programme peut lire, erreurs comprises.

`hglob new` crée un jeu jouable dans un paquet séparé du Moteur. Il refuse un nom déjà pris, sans rien modifier.

`hglob run` joue une partie sans écran, à partir d'une graine, d'un nombre de ticks et d'actions, et donne l'état final et son hash.

`hglob dev` ouvre un jeu dans le navigateur pour le créer. Par défaut, seule la machine qui le lance y accède ; une option de cette machine, choisie une fois pour tous les jeux, l'ouvre à tous ses réseaux, VPN compris. La commande donne un lien par réseau, qui reste le même d'un lancement à l'autre, et le jeu refuse tout accès sans un de ces liens.

Quand `hglob dev` est relancé, une page déjà ouverte se recharge d'elle-même avec le nouveau code et commence une nouvelle partie.

`hglob build` construit le jeu publié : un site statique où les réglages sont intégrés et où la boucle « montrer, dire, choisir » est absente.

## Partie

Une partie avance par ticks de durée fixe. Chaque jeu choisit leur fréquence, 60 par seconde par défaut, et elle ne change pas pendant la partie.

Seul l'affichage s'adapte à la machine. Une machine trop lente ralentit la partie et ne saute aucun tick.

Une partie se met en pause quand sa page quitte l'écran, et attend que le joueur la reprenne.

Un même replay donne à chaque tick le même état et le même hash, en natif et en WebAssembly.

Chaque objet donne son nom, les réglages qui le gouvernent et l'événement qui l'a créé. Chaque événement donne sa cause : un autre événement, une action ou le début de la partie.

## Réglages

Les réglages d'un jeu s'écrivent en TOML, et le jeu les valide. Une valeur refusée, un réglage inconnu ou un réglage manquant donne une erreur qui nomme le réglage et ce qui est attendu.

Sous `hglob dev`, un changement valide des réglages s'applique à la partie en cours dès le tick suivant, y compris aux objets déjà présents. Pendant une demande, il attend la reprise de la partie.

Sous `hglob dev`, un changement invalide laisse à la partie ses derniers réglages valides, et la page montre l'erreur.

## Montrer et dire

Dans une partie en pause, l'humain désigne un objet, puis écrit dans la page ce qui ne va pas. La demande réunit sa phrase, l'objet, ses réglages, son histoire et le replay de la partie jusqu'à la pause.

Une partie a une seule demande à la fois et reste en pause jusqu'au choix. L'humain peut abandonner la demande à tout instant : la partie reprend là où elle s'était arrêtée, avec les mêmes réglages.

`hglob wait` attend une demande et la remet à l'agent. Une demande n'est remise qu'à un seul agent ; celle qui n'a pas trouvé d'agent à l'écoute est gardée pour le premier qui écoute, tant que `hglob dev` tourne.

Toute la boucle « montrer, dire, choisir » se fait au doigt sur un téléphone, sans souris ni clavier physique.

La page dit si aucun agent n'est à l'écoute, ou si un agent a reçu la demande.

## Choisir

`hglob send` répond à une demande par deux ou trois versions, chacune avec un nom et les réglages qu'elle change. Si l'une d'elles est invalide, aucune n'arrive à l'humain et l'agent reçoit les erreurs.

Toutes les versions d'une demande partent du même moment : l'état de la partie 2,5 secondes avant la pause, ou son début si elle est plus courte.

L'humain joue les versions toutes à la fois, avec les mêmes actions, ou une par une en grand, et passe d'une façon à l'autre quand il veut. Il commence par toutes à la fois, sauf sur téléphone, où il commence par une seule.

Une version repart du moment quand l'humain le demande, quand il passe à une autre façon de jouer et quand sa partie se termine.

Quand l'humain garde une version, la partie continue depuis le point où il l'a jouée, et les réglages de cette version sont écrits dans ceux du jeu, dont les commentaires restent.
