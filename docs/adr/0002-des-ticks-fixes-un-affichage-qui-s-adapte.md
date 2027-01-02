# Des ticks fixes, un affichage qui s'adapte

Sur une machine lente, un moteur peut allonger ses ticks ou afficher moins. Hemoglobot garde des ticks fixes et n'adapte que l'affichage, car un tick variable donnerait une partie différente sur chaque machine : un replay, un hash et une comparaison entre versions n'auraient plus de sens. En contrepartie, une machine vraiment trop lente ralentit la partie.
