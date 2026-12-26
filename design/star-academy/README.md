# Star Academy logos

Four logo designs for Star Academy, Captain Mohammed Abdelsalam's football club. Not part of KojyAI.

## Chosen logo

`final/` holds the approved crest, with the captain's name in Arabic (Cairo Black, with one joint redrawn). Each file is SVG, vector PDF and 5000 px transparent PNG.

- `star-academy-crest-detailed`: the main crest, with faceted star, shaded lettering and armband (6000 px PNG)
- `star-academy-crest-detailed-on-dark`: the same with a light outline for dark backgrounds
- `star-academy-crest`: flat three-colour version, for embroidery, small prints and simple uses
- `-on-dark`: adds a light outline for dark backgrounds
- `-black`: one ink
- `-small`: no lettering, for about 50 px and under
- `-on-shirt`: 3D render of the crest embroidered on a sky shirt (3200 px JPG)

Colours: claret #5E1224, sky #9CCBE8, milk #FBF7EE.

## First round

- `svg/`: master files, all lettering converted to outlines. `-small` is for about 50 px and under, `-mono` is one ink, `pennant-on-dark` has a yellow holding line for dark backgrounds.
- `png/`: the same files, 2400 px wide, transparent background.
- `mockups/`: 3D renders (embroidery, enamel pin, wall sign, match pennant).
- `source/`: Python that draws the logos and renders the mockups. Font paths expect the Fontsource packages in `f/node_modules`.

Lettering is based on Bevan, Sofia Sans Extra Condensed, League Spartan, Archivo, Cairo and Big Shoulders Display, all from Google Fonts under the SIL Open Font License.

## Poster

`poster/` holds the "wait for us" teaser at A3, as PDF (vector lettering) and 300 dpi JPG. `star-academy-poster` uses the wording as briefed (إنتظرونا); `-standard-spelling` uses انتظرونا. No bleed is included.

The version with the player's photo is built by `source/cutout.py`, `player.py` and `poster2.py`. The photo and the finished poster are deliberately not stored here, because this repository is public.
