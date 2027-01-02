# Leuko

Le jeu d'essai du Moteur : un globule blanc remonte une artère et affronte des microbes.

## Language

**Leuko** :
Le globule blanc que dirige le joueur.
_Avoid_: vaisseau, héros
_Code_: `Leuko`

**Microbe** :
L'adversaire de Leuko.
_Avoid_: ennemi, virus
_Code_: `Microbe`

**Tir** :
Un projectile lancé par Leuko ou par un microbe.
_Avoid_: balle, missile
_Code_: `Shot`

## Borrowed

**Jeu** (owned by [Moteur](../moteur/GLOSSARY.md)) :
Le jeu d'essai, qui porte le nom de son héros.
_Code_: `Game`

**Partie** (owned by [Moteur](../moteur/GLOSSARY.md)) :
Un déroulement du jeu, jusqu'à ce que Leuko n'ait plus de point de vie.
_Code_: `Playthrough`

**Action** (owned by [Moteur](../moteur/GLOSSARY.md)) :
La direction que le joueur donne à Leuko pendant un tick.
_Code_: `Action`

**Objet** (owned by [Moteur](../moteur/GLOSSARY.md)) :
Leuko, un microbe ou un tir.
_Code_: `GameObject`

**Événement** (owned by [Moteur](../moteur/GLOSSARY.md)) :
L'arrivée d'un microbe, un tir, un coup reçu ou une destruction.
_Code_: `Event`

**Réglage** (owned by [Moteur](../moteur/GLOSSARY.md)) :
Une valeur de Leuko, des microbes ou des tirs que l'on change sans toucher au code.
_Code_: `Setting`
