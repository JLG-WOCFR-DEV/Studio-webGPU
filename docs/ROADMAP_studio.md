# ROADMAP « Studio » — bouteille givrée temps réel

Objectif : atteindre le rendu de la vidéo de référence (`docs/ref/planche-reference.jpg`) en temps réel
dans le navigateur. On y voit une bouteille de soda givrée sur un socle sombre et brillant, fond rose
chaud, avec trois réglages en direct (givre, CO₂, rétroéclairage).

**Le rendu, pas la marque.** La silhouette de la bouteille de référence et son logo sont des marques
protégées. Notre bouteille aura une silhouette originale et une étiquette inventée (marque fictive).

Exécution : **Codex**, ticket par ticket (`docs/codex/C8…C18`). Orchestration, revue, tests et mesures :
**Claude**. Base : `glass-lab` v2.6.

## 1. Écart entre la référence et le moteur actuel

| Ce qu'on voit dans la référence | Ce qu'on a | Ce qui manque | Ticket |
|---|---|---|---|
| Liquide rouge-brun, sombre au centre et clair aux bords | Beer-Lambert + épaisseur mesurée par pixel | rien d'essentiel | — |
| Liquide en bas, air dans le goulot, bande de mousse dorée à la ligne de remplissage | un seul milieu homogène | **milieu composite** par hauteur : liquide, mousse, air | C10 |
| Givre mat, microgouttes en relief, coulures qui laissent des traînées claires | buée, microgouttes, gouttes qui coulent (plan seulement) | **surface courbe** : gravité par texel, UV périodiques (couture), coulures qui s'arrêtent sur l'épaule | C12 |
| Étiquette blanche imprimée sur le verre, sous la condensation | rien | **décalque** en espace UV (masque, encre opaque, léger relief) | C13 |
| Bulles de CO₂ qui montent ; bulles collées à la paroi dans le goulot | rien | **bulles** dans le volume (couche visible seulement à travers le verre) | C14 |
| Capsule rouge métallisée, crantée, vernie | rien | **capsule** procédurale + matériau peinture métallisée | C9 |
| Base qui s'illumine (rétroéclairage), liquide qui rougeoie | transmission du fond seulement | **rétroéclairage** (disque émissif + lumière), diffusion dans le liquide, bloom | C11, C17, C16 |
| Flaque à la base, socle noir brillant qui reflète la bouteille | sol diffus | **socle mouillé** (masque radial, rugosité faible) + reflets SSR | C15, C16 |
| Fond rose avec vignettage, longs reflets francs sur le verre | `RoomEnvironment` gris | **studio** : cyclorama, boîtes à lumière rectangulaires, HDRI optionnel | C11 |
| Image filmique : flou de profondeur en gros plan, halo des reflets, image stable | rendu direct, ACES | **pipeline** : TRAA, bloom, profondeur de champ, AgX | C16 |
| Panneau « LIVE STUDIO » minimal, plans de caméra enchaînés | panneau de lab complet | **page démo** : 3 curseurs, trajectoire de caméra | C18 |

## 2. Jalons

| Jalon | Tickets | Résultat visible | Dépend de |
|---|---|---|---|
| **M0 Fondations** | C0, C1, **C8** | tests sur ta machine, r186, détecteur du piège TSL | — |
| **M1 Bouteille nue** | C9, C10, C11 | bouteille + capsule, liquide/air/mousse, studio rose, rétroéclairage | M0 |
| **M2 Givre** | C12, C13 | givre, coulures sur la bouteille, étiquette sous la condensation | M1 |
| **M3 Vie** | C14, C15 | bulles, flaque et socle mouillé | M1 (C15 : C12) |
| **M4 Image** | C16, C17 | TRAA, bloom, profondeur de champ, SSR ; liquide qui rougeoie | M1 |
| **M5 Démo** | C18 | page « Studio » publiée, mesurée | M2, M3, M4 |

Chemin critique : C0 → C1 → C9 → C10 → C12 → C13 → C18. M3 et M4 se font en parallèle de M2 (branches
séparées), sauf C17 qui attend C10 et ne doit pas tourner en même temps qu'un autre ticket sur `transmissionNodes.ts`.

Vagues de lancement (tickets d'une même vague en parallèle ; une seule branche à la fois sur
`src/glass/transmissionNodes.ts` : C10, C16, C17) :
1. C0, puis C1 + C8
2. C9 + C11
3. C10
4. C12 + C14 + C16
5. C13 + C15 + C17
6. C18

## 3. Budget de performance (à tenir à chaque jalon)

Cible : 60 i/s en 1440p sur la RTX 40 de référence, bouteille ≈ 40 % de l'écran, scène animée (bulles,
coulures), givre convergé. Répartition indicative (ms/frame) :

| Poste | Budget |
|---|---|
| Rendu + captures du verre | 1,2 |
| Surface mouillée (2 passes 1024²) | 0,4 |
| Bulles (≤ 400 instances) | 0,2 |
| Pipeline : TRAA + bloom + DoF + SSR | 2,5 |
| Diffusion dans le liquide | 0,8 |
| Marge | 11 |

Chaque ticket ajoute ses configurations au banc ; Claude les mesure dans ton Chrome à la fin de chaque jalon.

## 4. Protocole d'orchestration

1. Tu lances un ticket dans Codex sur ton clone : `_COMMUN.md` + le fichier du ticket, une branche par ticket.
2. Codex termine par `npm test` (+ `npm run test:gi` si le ticket touche la GI) et son rapport.
3. Tu m'envoies la branche : `git bundle create cN.bundle master..codex/CN-...` (avec le rapport de Codex).
4. Je relis le diff (correction, pièges connus, performances), je relance la suite ici, je compare aux
   critères visuels du ticket (captures `shots/` contre la planche de référence) et je mesure au banc si le
   ticket l'exige.
5. Verdict : **fusion** (j'intègre et je renvoie le zip), **retouches** (je rédige un ticket de correction
   court pour Codex), ou **reprise** (je corrige moi-même si le défaut est dans le graphe du verre).
6. Je tiens ce fichier à jour (colonne État ci-dessous) et je republie le lab à chaque jalon.

Parallélisme sûr : tickets dont les périmètres de fichiers ne se recouvrent pas (indiqués dans chaque ticket).
Ne jamais lancer en parallèle deux tickets qui touchent `src/glass/transmissionNodes.ts`.

## 5. Suivi

| Ticket | Titre | Jalon | Effort Codex | État |
|---|---|---|---|---|
| C0 | Harnais portable | M0 | S | fait par Claude (branche `codex/C0-harnais`, avec la correction du splat des caustiques) ; 26/26 GPU et SwiftShader |
| C1 | Montée r186 | M0 | S | fusionné (Codex gpt-5.6-sol) ; 26/26, `test:gi:19` 1/1 ; audit r186 à faire (ci-dessous) |
| C8 | Détecteur du piège TSL (WGSL) | M0 | S | fusionné (Codex gpt-5.6-sol) ; T42, 27/27 sous r186 ; détecte le bug réintroduit de `WetGlass` |
| C9 | Bouteille et capsule procédurales | M1 | M | fusionné (Codex gpt-5.6-sol) ; T43, `shots/bouteille-nue.png` |
| C10 | Milieu composite liquide/mousse/air | M1 | L | fusionné (Codex gpt-5.6-sol ; T44 rendu portable par Claude) ; T44–T47, 33/33 |
| C11 | Studio : cyclorama, boîtes à lumière, rétroéclairage | M1 | M | fusionné après une retouche (cyclorama, teintes, socle, GI coupée, T48 à travers le verre) ; 29/29 |
| C12 | Surface mouillée sur forme courbe | M2 | L | fusionné après une retouche (voile laiteux, billes, coulures ; T49 révisé) ; 0,26–0,30 ms |
| C13 | Étiquette imprimée (décalque) | M2 | M | fusionné (marque inventée « MORVELA ») ; T52–T54 |
| C14 | Bulles de CO₂ | M3 | M | fusionné après une retouche (matériau transparent ; T55 révisé) |
| C15 | Flaque et socle mouillé | M3 | S | fusionné après une retouche (lueur du rétroéclairage, vraies coulures jusqu'au socle) ; T56, T56b |
| C16 | Pipeline : TRAA, bloom, DoF, SSR, AgX | M4 | L | fusionné après une retouche (mise au point auto, préchauffage) ; T58 repris par Claude (formule) ; frame complète < 0,9 ms en 1440p (Chrome 155) |
| C17 | Diffusion dans le liquide (rétroéclairage) | M4 | L | fusionné ; T61 repris par Claude (lueur ajoutée) ; coût ≈ +0,06 ms en 1440p (Chrome 155) |
| C18 | Page démo « Studio » | M5 | M | fusionné après une retouche ; reprise par Claude (cyclorama élargi, S5 réel) ; 52/52 ; page 0,9–1,5 ms en 1440p, 1,5–2,1 ms en 4K (Chrome 155) |
| C19 | Typographie en cartes volantes (`src/type/`, hors Studio) | après M5 | L | fusionné ; reprise par Claude (aberration écrasée par le bloom, liseré du fond, grands morceaux) ; 59/59 ; chaîne complète 0,36 ms en 1440p, 0,40 ms en 4K à 500 cartes |
| C20 | Rendu Studio : gouttes et coulures, mousse vue de dessus, flaque en film d'eau | après M5 | M | fusionné en partie après deux retouches et une reprise par Claude : gouttes (T76) et mousse (T77 recalé) ; flaque reprise ensuite par Claude (vernis qui suit l'eau, ménisque) ; +0,4 ms |

S ≈ ½ journée Codex, M ≈ 1 journée, L ≈ 2 journées.
Les tickets C2–C7 du plan v2.5 restent valables mais ne sont pas sur le chemin de ce rendu : à lancer si
du temps Codex est libre (C4 tone mapping est absorbé par C16).

### Audit r186 : fait (README, « Montée three r186 : audit »)
- IBL du sol −10 % : nouveau flou du PMREM r186 (irradiance zénithale 0,964 → 0,881 de la vérité), pas le modèle
  d'éclairage. À prendre en compte dans C11 (irradiance diffuse par LightProbe SH recommandée).
- T20 instable (un échec sur quatre en r186, mesure à queue lourde) : ticket court de fiabilisation à prévoir.
- Commentaires r185 mis à jour ; GlassLightingModel vérifié contre r186.
- C8 : T42 lit le WGSL de calcul par une API interne (`renderer._nodes.getForCompute`) ; GI et captures du
  BackdropManager non couvertes. `getShaderAsync` du verre natif plante sur la page de la suite (T42 ouvre sa
  propre page) ; cause non diagnostiquée.

### Revue M1 (C9 + C11), écarts restants à la référence (image 1)
- Bouteille claire et vide : liquide, mousse et air (C10), givre (C12).
- Reflet de la boîte gauche sur le socle saturé et plus large que dans la référence : à revoir avec le tone mapping et le bloom (C16).
- Lueur de base beige et discrète (référence : orange vif, diffusée dans le liquide) : C17.
- Réglages à l'œil de C11 (spot 0,05, soleil de remplacement 1,0, gain 0,5 du cyclorama dans le PMREM) : à revoir en C18.
- T20 (GI) toujours instable sous r186 (1,4–3 %) ; la GI est coupée dans la scène `bouteille`.

### Revue C10 (M1 atteint)
- Liquide rouge-brun, mousse dorée à la ligne de remplissage, goulot quasi transparent (`shots/bouteille-liquide*.png`).
- Écarts au ticket acceptés : distance d'absorption du liquide 0,45 m (0,06 m donne un corps noir : couleur convertie
  en linéaire ; T46 centre/bord 0,43, marge faible), mousse #ffa124, densité 12 /m, épaisseur 2,5 cm.
- La mousse ne réagit pas au rétroéclairage (le disque est sous le verre, la mousse lit le fond derrière) : chemin
  base → liquide → mousse à faire dans C17.
- Liquide plus sombre et moins ambré que la référence, bords peu éclaircis ; caustiques sans milieu (ior et teinte du verre).
- T44 compare désormais le milieu coupé à la variante sans milieu (`GlassMaterial.mediumGraph = false`), et non plus une empreinte figée.

### Revue vague 4 (C12, C14, C16)
- Trois critères de ticket étaient faux (rédigés par Claude) et ont été révisés sans toucher aux mesures : T49 (l'épaule de
  C9 ne descend pas sous ~61°), T55 (bulles collées du goulot au-dessus du liquide), T58 (la stabilité temporelle ne
  peut pas révéler la compensation du jitter ; T58 vérifie la formule contre `setViewOffset`).
- Givre : plus blanc et opaque que la référence (plus rosée) ; un peu moins de billes ; coulures plus larges. Réglages pour C18.
- Bulles : densité et éclat sous la référence (panneau 4) ; en plan large, fondu sous 1,5 px (anti-scintillement).
- Pipeline : exige `?aa=off` (MSAA coupé) ; SSR compilé par DXC seulement (Chrome), pas par le FXC du Chromium de
  Playwright ; AgX pâlit le liquide par rapport à ACES ; netteté du corps de la bouteille légèrement réduite par la DoF.
- Processus : un serveur de test de C16 (port 5176) est resté actif ; l'agent n'a pas eu la permission de l'arrêter.

### Revue vague 5 (C13, C15, C17) : M2, M3 et M4 atteints
- Étiquette « MORVELA » (inventée ; recherche d'antériorité à faire avant tout usage réel) : mise en page proche de la
  référence, sous le givre et les coulures ; encre plus grise que le blanc franc de la référence ; nom en cursive fine.
- Diffusion : base qui rougeoie et mousse allumée par le rétroéclairage ; liquide encore plus sombre et moins ambré que la
  référence (images 3 et 6) ; σs de la mousse 2000 /m (réglage) ; caustiques sans diffusion.
- Flaque : bord doré éclairé par le rétroéclairage, coulures réelles (T56b) ; plus mince et plus discrète que le film d'eau
  de la référence ; elle sature vite (beaucoup de coulures sous givre 0,6).
- Un quatrième critère de ticket corrigé (T61) : l'ordre bas > milieu > haut porte sur la lueur ajoutée.
- Reste : C18 (page démo, réglages d'ensemble : teinte du liquide, givre plus rosé, densité des bulles, flaque, tone mapping).

### Revue C18 : M5 atteint
- Page `dist/studio.html` : panneau « LIVE STUDIO » (givre, CO₂, rétroéclairage), boucle de 8 plans en 30 s, démarrage
  « sortie du frigo », ombre du soleil réactivée (l'avertissement venait d'un redimensionnement pendant la compilation).
- Retouche demandée : givre trop laiteux et rose, liquide trop clair, lueur de la mousse, cadrages hors décor, flaque, S1
  sous FXC. Reprise par Claude : le S5 de la retouche cherchait la couleur exacte du fond, qui n'apparaît jamais après
  tone mapping (test vide) ; avec un fond vert, le fond était visible sur 17 échantillons de la boucle. Cyclorama élargi à
  60 m pour la page (option `cycloramaWidth`, 16 m par défaut) : 0 pixel en 640×360, 1280×560 et 390×844.
- Perf (Chrome 155, lots en temps simulé) : 0,9 à 1,5 ms par image en 1440p, 1,5 à 2,1 ms en 4K : 60 i/s tenus largement.
- Écarts restants à la référence : gouttes et coulures moins présentes, verre plus mat ; surface du liquide encore orange
  vue de dessus (plan 5) ; flaque en anneau mince ; encre un peu grise.
- Environnement de test (préexistant, hors C18) : T52 échoue avec Chrome 155 (DXC et SwiftShader), passe avec le Chromium
  de Playwright (empreinte « décalque posé désactivé » ≠ « absent » après une première pose : état qui fuit d'un rendu à
  l'autre) ; le Chromium de Playwright ne trouve plus d'adaptateur SwiftShader (« No available adapters ») : la suite
  SwiftShader se lance avec `PW_CHROMIUM` (Chrome 155). Suites : FXC 52/52, Chrome 155 GPU 51/52, Chrome 155
  SwiftShader 51/52 (T52 seul). Les deux points sont corrigés depuis (voir « Correctifs transverses »).
- Suite : C19 (typographie en cartes) peut partir.

### Revue C19 (typographie en cartes volantes)
- Livré par Codex : module `src/type/` (texte en texture, découpage, cartes instanciées, trajectoire de Bézier avec
  flexion et roulis, vitesse corrigée par `positionPrevious`), page `dist/type.html`, étages `motionBlur` et `chroma` du
  pipeline (faux par défaut), T70–T75. Polices OFL chargées depuis Google Fonts à l'exécution (aucun fichier ajouté).
- Reprise par Claude : (1) avec l'aberration et le bloom actifs, le bloom partait de l'image non aberrée et l'écrasait
  (aberration sans effet sur la page) ; (2) une fois corrigé, le fond sans géométrie (CoC maximal) bordait de jaune et
  de cyan le texte posé : il compte désormais comme net ; T74 mesure tous les pixels du texte posé (0 LSB) et les cartes
  proches avec et sans bloom ; (3) 70, 28 et 48 cartes au lieu de 220 à 420 (le texte paraissait déchiqueté).
- three r186 : `tsl/display/MotionBlur.js` échantillonne n + 1 fois et divise par n (+6 % de luminance à 16 échantillons,
  même sans mouvement). Le pipeline utilise son propre flou de mouvement. Signalement amont à faire (à décider).

### Revue C20 (rendu Studio)
- Gouttes et coulures : 60 gouttes ≥ 1 mm au lieu de 25, 11 coulures au pied au lieu de 2 (T76) ; encore moins nettes que
  la référence.
- Mousse vue de dessus : couche opaque sans lueur propre (variante de compilation `foamTop`, neutre par défaut, T79). Le
  disque orange du plan 5 devient mat : Y −1 %, S −48 %. Deux critères de Claude étaient contradictoires (« beige clair »
  et « luminance −30 % ») : T77 recalé sur le disque lumineux (Y entre 50 et 100 % d'avant, S ≤ 55 % d'avant).
- Flaque : l'essai « film d'eau » élargissait le bord (7 → 34 mm en vue de dessus) mais donnait un disque rose mat sans
  reflet ; non retenu. Reprise par Claude ensuite : le vernis du socle (source de son reflet net) ignorait la pente de
  l'eau (`coatNormal` ajouté) ; mare compacte au ménisque bombé qui accroche les boîtes, comme la référence ; nouveau T78.
- Coût mesuré dans la page (Chrome 155, mesures alternées, GPU au repos) : +0,4 ms en 1440p et en 4K. Les mesures 4K
  varient de 2 à 20 ms quand un autre programme charge le GPU : mesurer GPU au repos, en alternant les versions.

### Correctifs transverses
- T52 sous DXC (Chrome 155) : la normale de repli des couches était normalisée deux fois (3 texels à 3e-5) ; elle est
  maintenant exactement celle de three. Les trois suites sont vertes avec Chrome 155.
- Harnais : SwiftShader sous Windows prend le Chrome installé (le Chromium de Playwright n'a pas d'adaptateur) ; une page
  sans WebGPU fait échouer `open()` tout de suite au lieu d'attendre 300 s.
- ImagePipeline : une frame par rendu. PassNode ne refait la passe de scène qu'une fois par frameId (qui n'avance qu'avec
  requestAnimationFrame) : deux rendus dans le même tick relisaient l'image précédente (T72 instable, première image lue
  « plate » ou « sombre » des pages Studio et typo). T72b le vérifie de façon déterministe.
- Pipeline : étage `coatSSR` (faux par défaut) ; le socle verni de la page Studio reflète la bouteille (réflexions d'écran
  en demi-résolution, coût non mesurable), T80. Mesures 4K ce jour faussées par un GPU chargé (555 MHz, 44 % pris par un
  autre programme) : comparaisons faites dans la même page, en alternance.
- Page Studio : le verre gardait la rugosité par défaut de three (1), d'où l'aspect dépoli et laiteux de toutes les revues
  depuis C18 (le voile de la buée n'y était pour rien). Rugosité 0,04, second environnement pour le verre avec une boîte
  frontale et le socle noir (`envBoxes`), liquide plus rouge et moins diffusant ; T81. Les gouttes scintillent maintenant
  comme sur la référence. Écarts restants : le reflet de la boîte frontale est une bande étroite et nette (la référence a
  des taches larges et douces, sur une bouteille galbée) ; le disque vu de dessus reste rose plutôt que beige.
- Page Studio, reflets larges et doux (T82) : boîtes à diffuseur dans l'environnement du verre (gauche et face),
  rugosité des reflets de la buée distincte de celle de la transmission (`fogSheen`), voile de la buée teinté par le
  liquide (`setVeilTint`). Le corps grisait sous un voile blanc éclairé par les boîtes : saturation 0,35 → 0,44
  (référence 0,37). Vue de dessus, l'épaule reflète la boîte de face : le disque devient beige (T77 mesure la mousse en
  `?nette`). Écarts restants : les taches de la référence suivent le galbe de la bouteille (la nôtre est cylindrique) ;
  gouttes un peu moins nettes.
- Page Studio, givre fin (T83) : semis procédural de microgouttelettes au fragment, sous la résolution de la carte de
  hauteur (cellules de 4 mm en unités de la scène, bouteille d'environ 1 m) : bord sombre, voile aminci, reflet de la
  lumière principale ; éteint sous ~2 px par cellule (gros plans seulement). Détail du gros plan × 2,7, luminance + 2 %,
  plan 3 inchangé, coût dans le bruit. Écarts restants : le galbe de la bouteille ; coulures verticales (rigoles claires)
  moins nombreuses et plus courtes que sur la référence.
- Page Studio, modèles et options (T84, T85) : modèle `studio` par défaut (goulot à bague, capsule couronne à 21 plis
  évasés, anneau imprimé), bouteille d'origine `c9` et quatre silhouettes de bouteilles de vin (Poly Haven, CC0) ; tiroir
  « Réglages » : modèle, plaque (six matières, dont marbre, bois et béton texturés), lumière (intensité, direction,
  teinte, ambiance), buée et gouttes masquables ; état dans l'adresse. Écarts restants : les bouteilles de vin gardent
  le verre clair et le liquide rouge du soda ; un modèle importé ne garde que sa silhouette (pas de détails non
  axisymétriques) ; capsule sans relief imprimé (anneau en couleur seulement). T77 et T82 mesurent la mousse et les
  reflets sur la géométrie de C9 (`&modele=c9` des deux côtés) : leurs cadrages touchent le goulot ou l'épaule, que le
  modèle studio dessine autrement.
- Panneau Moteur (T86) : volet « Moteur » de la page Studio, réglages du rendu en direct (verre, liquide, diffusion,
  buée, lumière et caustiques, décor, image). Écarts restants : réglages non gardés dans l'adresse ; pas d'export ni de
  préréglages ; l'intensité absolue des boîtes à lumière et la GI (coupée au studio) n'y sont pas.
- Givre progressif (retouche « le givre monte trop brusquement avec les gouttes ») : (1) cellule des microgouttes fixe
  (2,7 mm × échelle) — elle dépendait du givre et chaque variation redessinait tout le semis ; (2) microgouttes et givre
  fin qui naissent petits et grossissent avec la couverture (seuil par cellule, rayon 40 → 100 %, hauteur 0 → plein)
  au lieu d'apparaître d'un bloc ; le givre fin suit la buée du texel ; (3) gouttes de condensation nées sous le
  décrochage (0,55–0,75 rc), qui gonflent de rien en 0,6 s, grossissent puis coulent — elles surgissaient à la taille de
  décrochage et filaient aussitôt ; (4) givre apparent (`frostLevel`) : voile, givre fin, reflet, nucléation et relief
  rejoignent le curseur avec l'inertie de la buée au lieu de le suivre instantanément (`frostU` reste le paramètre) ;
  (5) buée qui prend par îlots (rythme local × 0,35–1,65, bruit à deux octaves raccordé à la couture) ; (6) sortie du
  frigo en 7 s au lieu de 3 (S2 attend 9 s). Planche avant / après : `tools/givre-progression-shot.mjs`.
