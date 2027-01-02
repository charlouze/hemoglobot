# Un moteur à part plutôt qu'une surcouche de blood-3d

blood-3d, l'autre moteur écrit en Blood, a des positions en flottants, change tous les jours et refuse les contributions externes. Hemoglobot a besoin d'une simulation qui se rejoue à l'identique partout : il garde donc la sienne, en virgule fixe, et son propre affichage 2D. En contrepartie, il n'a pas de 3D ; blood-3d pourra servir d'affichage plus tard.
