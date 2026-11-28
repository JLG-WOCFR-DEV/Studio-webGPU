# Rayons de lumière et poussière (Studio)

**Graphismes → Moteur → Rayons de lumière** : faisceaux du soleil dans l'air, poussière en suspension et cache
découpant la lumière. Scène d'essai : décor **Atelier, rayons de soleil** (`dist/studio.html?decor=atelier`), où tout
est actif à l'ouverture. Sur les autres décors : `?rayons=1` (et `?cache=fenetre|store|feuillage|aucun`).

## Ce qui est calculé

- **Rayons** (`src/render/lightShafts.ts`, étage `godrays` du pipeline d'image) : diffusion simple en volume, sur la
  carte d'ombre du soleil. Le rayon caméra → surface est découpé par la boîte de la caméra d'ombre (orthographique :
  intersection par dalles), échantillonné en 16 / 28 / 48 points décalés d'un bruit qui change à chaque frame, avant
  la TRAA qui lisse ce grain. Phase de Henyey-Greenstein : rayons plus vifs en contre-jour. Les rayons passent
  derrière les objets et s'interrompent dans leurs ombres ; ils s'estompent aux bords de la boîte d'ombre.
- **Cache** (`src/studio/shafts.ts`) : plaque percée (fenêtre, store, feuillage) tenue à 3 unités de l'objet vers le
  soleil, qui suit sa direction. Rendue dans la carte d'ombre seulement (couche 29) : invisible à la caméra, mais
  elle dessine les faisceaux et leur motif sur le décor. L'air situé côté soleil du cache ne diffuse pas.
- **Poussière** : jusqu'à 4000 grains (sprites instanciés, mouvement calculé dans le shader), allumés seulement dans
  la lumière du soleil (même carte d'ombre), scintillants face à lui. Additifs, sans profondeur, sur la couche 28.

Réglages : densité de l'air (σs), intensité, diffusion vers l'avant (g), échantillons, cache, quantité, taille,
éclat et dérive des grains.

## Coût mesuré

Atelier, 1024 × 768, pipeline complet : 7,5 ms par image sans les rayons, 8,5 ms avec (28 échantillons, 2000 grains).

## Limites

- Lumière directionnelle du soleil seulement ; les RectAreaLight et le rétroéclairage ne font pas de rayons.
- Les faisceaux n'existent que dans la boîte d'ombre du soleil (6,4 unités autour de l'objet).
- Le verre écrit sa profondeur : les rayons situés derrière lui ne sont pas vus à travers (la capture de réfraction
  ne les contient pas). La poussière, elle, est réfractée.
- Les caustiques ont leurs propres cartes et ignorent le cache.
- Mutracer et le mode Lightmap ne reproduisent pas cet effet.
