# Building Configurator — working notes

3D parametric designer with instant quoting for **tube-steel buildings** (carports, garages,
free-standing units). Customer-facing configurator + internal quoting tool from one bundle.

This is a **standalone product for a side company** — no connection to Solutionz, no shared code
or branding. It only lives under `05. Code` because that is the local code root; the repo is
self-contained and can move anywhere.

`README.md` has the full architecture. This file is the short version plus current state.

---

## Run and verify

```bash
npm run dev        # http://localhost:5180  <- the dev server; nothing else serves the app
npm run typecheck
npm run build
npm run decode -- "<share link>"   # turn a #d= link back into a readable config
```

| URL | What |
|---|---|
| `/` | Customer configurator |
| `/?mode=internal` | Adds supplier cost, margin, discount |
| `/?mode=internal&view=admin` | Catalog, markup and lead admin |
| `/demo.html` | The embeddable widget on a mock dealer page |

To check 3D changes, drive a browser rather than trusting the code: `npm install --no-save
playwright && npx playwright install chromium`, then screenshot with
`--use-angle=swiftshader`. **Front / Side / Top and the "Frame only" toggle expose geometry bugs
that the 3D view hides** — several real bugs were only visible in those.

---

## Conventions that matter

- **Feet everywhere**, including three.js world units.
- `+X` = width (gable-end span), `+Z` = length (ridge direction), `+Y` = up, centered on origin.
- In wall-local space **`+Z` always points out of the building**, on all four walls. This is what
  lets one set of door/window maths serve every side.
- `roofProfile()` returns the roof cross-section left eave → right eave. Walls, roof planes,
  frame bows and headroom checks all derive from it.
- A regular roof runs that profile through `roundProfile()`. **Two rounded forms exist**: the roof
  gets eaves *and* ridge rounded; the walls get only the ridge, because the panel curves down
  over the *outside* of the wall. Getting this wrong notches the endwall corners open.
- The eave curl lives **outside** the footprint. Curling it inward drops the roof below the legs
  standing under it and they punch through.
- The frame is inset one panel thickness on all sides, **including the end bents**.

## Pricing model — read this before touching pricing

These buildings are priced from **printed matrices, not formulas**. `src/data/pricebooks/` holds
four transcribed books; `src/core/pricebook.ts` reads them; `src/core/suppliers.ts` wraps each as
a supplier.

- **Base price is roof only.** Sides are priced as a *pair*, each gable end *individually*.
- **The 4' and 5' OC books are one table indexed by bow count** (`bows = length / onCenter + 1`).
  All 80 overlapping cells agree exactly. 4' OC is not a multiplier — it buys more bows per foot.
- **Books are COST.** Markup per line category (`rules.markup`) produces the sell price.
- **Sizes are restricted to what each book prints.** Width/length/leg height are dropdowns.
  Anything the book cannot price is surfaced as "Not in the price book: …", never estimated.
- SBSI's frame is **1 ft shorter than the stated roof length** — its base table is keyed by roof
  length, its wall tables by frame length.

---

## Current state

Working and verified against the PDFs by hand: structure, walls and upgrades for all three
suppliers; geometry for all three roof builds; frame; openings with frame-outs; embed; quote doc.
Doors and windows quote from the supplier component table (nearest stocked roll-up by area).

**Still on placeholder prices** (my invented numbers, not from any book): foundation (incl. the
new asphalt pad), anchors, add-ons (incl. J-trim, turbo vent), and the catalog fallback prices
for doors/windows. Premium wood/stone finishes are reported as unpriced, never estimated.

### Merged from the Walker Buildings configurator (partner's build)

The partner's single-file prototype is kept at `reference/walker-configurator-v4.html`. What was
taken from it, and where it lives now:

- **Frame engineering** (`FRAME_SPEC`, `buildFrame` in `core/geometry.ts`): 14 ga = 2½" tube,
  12 ga = 2¼" (`gauges[].tubeSize`); bent apex on squared bows; peak brace 2/4/6' under 25'
  wide, bottom chord + two struts from 25' (16/18/20' at 25–30', same rule extrapolated wider);
  45° knee braces 3'/4'; hat channel 1' from ridge then every 4'; eave rails on squared eaves;
  endwall studs ≤5' apart; frame-outs (full-height jambs, header, sill) at every opening; ladder legs = 7" gap + rungs 20" OC. **Which** leg style is the
  book's call (`Supplier.legStyleFor`), not the partner's height rule — his was 15'/16'.
  Improvements over his: legs, studs and base rails are cut around openings; the chord is set
  so its ends land on the bow (his poked through the roof at low pitch); knee braces stay on an
  end bent when that end is open.
- **AG panel profile** as a normal map (`walkProfile`/`ribNormalMap` in `viewer/materials.ts`),
  galvalume undersides, ridge cap bent to pitch, base trim, wood/stone prints, slab textures.
- **Inside (walk-in) view, orientation labels, architectural dimension lines, studio backdrop,
  head tracking** (`viewer/Scene.tsx`, `viewer/headTracking.ts` — MediaPipe loads from jsdelivr
  only when switched on).
- **2D floor plan** (`ui/FloorPlan.tsx`, `core/floorPlan.ts`): vehicles/equipment, fit judged
  against clear inside dims and the clearance under the truss, saved in the share link as
  `planItems`. The same items stand in 3D as generic low-poly shapes (`viewer/Equipment.tsx`),
  red when they do not fit; the walk-in camera stands at the first spot not occupied by one.
- **Leg upgrade is shaded darker** (`TubeMember.upgrade`, per-instance colour) and a double
  leg is drawn with a ½" reveal — touching tubes merged into one and the upgrade was invisible.
- **Clearances** in `Metrics`: `clearWidth/Length/Height`, `sideClearHeight`.
- **Colors** (premium wood/stone), roll-up 10×8 and 14×14, 30×36 window, tax by delivery state,
  single slope capped at 30' wide, and an **Add a part** form in admin (his "Dev Dashboard").

Not taken: his pricing (a `sqft × 9.5` placeholder), "Seneca style", the 12" boxed-eave and
professional-install toggles (no book prices them), and his lean-to/wing tabs (UI stubs only —
see lean-tos below).

Fixed along the way: `wallsPresent()` read the legacy `enclosure` field, so walls drawn and
walls charged could disagree (e.g. sides open + one end closed drew both sides). It now reads
`sidesClosed`/`endsClosed`, same as the book.

### Panel layout (partner's "3d builder layout punch v1", 2026-11-08)

The left panel is yellow accordion sections in the partner's order (Building Frame, Roof, Sides &
Ends, Lean-Tos, Colors, Interior with grey sub-sections, Doors & Windows, Wings, Foundation,
Permitting, Tax/Delivery/Install). Wings, Divider Walls, Wheel Stops and Wall Panels are "coming
soon" placeholders. Choices the book doesn't print are shown disabled, not hidden.

- **Walls are chosen wall by wall** (`cfg.walls`: open / closed / half / gable / columns, and
  `cfg.exteriorWalls`: none / enclosed / custom). `normalizeConfig` derives the book's
  `sidesClosed`/`endsClosed` from them; anything the book can't price (one side, half walls,
  gable-only, columns) is listed as unpriced. Doors/windows are only built into **closed** walls
  (`wallsTakeOpenings`); on any other wall they are kept but not built.
- **Support Leg Depth** (`cfg.legChoice`) can go stronger than the book's minimum, never weaker;
  an upgrade over the book is unpriced.
- **Roof Overhang** 6" / 1' / 2' drives both the priced `overhang` and the drawn overhangs.
- **Gutters** 4"/6" map to the `gutters` / `gutters-6` add-ons (placeholder prices) and are
  drawn with downspouts.
- Viewport: undo/redo (refs, not state updaters — StrictMode is on), dimensions, frame only and
  clear in the top-left toolbar; head tracking, layers and Inside/3D/2D bottom-left. Camera
  presets are internal-only. Model cards, Save & share, Feedback, the monthly payment and the
  freight-miles note were removed from the customer view per the mockup.

### Lean-tos and takeoff pricing (2026-11-08)

The owner's direction: **no "building types"**. Any building, carport to commercial, is built
from options; anything the books don't print is priced from the material it takes.

- **Lean-tos** (`core/leanTo.ts`, `ui/LeanToEditor.tsx`): one per side, width 4–20', length
  4' to the host wall in 1' steps with an offset, single slope 1–4:12, vertical panels. The high
  edge tucks 0.5' under the main eave (`leanToMaxHigh`); eave choices and too-steep pitches are
  limited to fit. Walls none / enclosed / custom (outer, left end, right end: open / closed /
  half / columns). **Connected corners** (`cfg.leanToCorners`) wrap two lean-tos into one roof
  line with a hip; they share width/pitch/eave, led by the front/back one (`normalizeLeanTos`).
- Lean-to walls are `WallRef`s `lt:<id>:<outer|left|right>`; openings work on them like any wall
  (`wallInfo`, `allWallRefs`), only on closed walls and only for opening types allowed on 'any'.
- **Takeoff** (`core/takeoff.ts`): counts the feet of tube, hat channel, panel, trim, anchors and
  screws the lean-to geometry actually draws, priced from `catalog.materials` (Central Steel
  contractor sheet, Admin → Materials). Markup category `Lean-tos`. **Install labor is not set**
  (`laborPerSqFt: null`) and is reported as unpriced until the owner enters a rate. Screws at
  1/sq ft is an allowance, not a book figure. Lean-to frame uses the main building's gauge.
- Not yet: foundation/floor under lean-tos, partition walls (same takeoff, next).

### From the Sensei3D review (2026-12-16)

Compared against Sensei's live builder (buildingdesigner.sensei3d.com, three.js r186). The owner
and partner picked three items; they are built:

- **Ground realism** (`viewer/Scene.tsx`, `viewer/materials.ts`): stroke-drawn grass tile with a
  world-space field-scale variation map (`withFieldVariation`, so the 6' tile never repeats
  visibly), a worn-earth **apron** with an irregular feathered edge around the site
  (`Apron`, scenery only, not a priced pad; it must sit *below* the pad top, no polygon offset)
  and ~6,000 instanced **grass tufts** (2,000 on touch devices) thinning with distance. Tuft
  cards are four single-sided planes with up-facing normals: a double-sided material flips the
  normal on back faces and draws half the clumps black.
- **Siding styles**: Siding Style now offers Horizontal / Vertical AG Panel, Board & Batten and
  Lap (`sidingId`; B&B forces vertical, lap horizontal). Both profiles have real relief
  (`profileNormal`). New printed finishes **brick** (classic, antique) and **camo** (woodland,
  timber — generic, not a branded pattern) beside wood and stone; `isPrinted()` in `types.ts` is
  the one check for "premium print". All are unpriced: a non-AG siding is quoted at the AG panel
  price, listed as "Not in the price book", and the book's vertical-AG upgrade is not charged.
- **Photo capture**: the camera button in the viewport toolbar saves the current view (dimension
  lines and orientation labels hidden — their text is DOM and would not appear), up to 6. They
  show in a tray, in the quote dialog, as the "Your design" section of the quote document, and
  as ~320px thumbnails on the stored lead (Admin → Leads). Session only; not in the share link.

**Photo scenery** (2026-12-16, same day). The default setting is a real panorama. Layers →
Setting offers four sites: *Mountain valley* (`alps_field`), *Lakeside* (`resting_place`),
*City edge* (`green_point_park`) and *Woodland* (`lilienstein`). A fifth choice, *Drawn landscape*,
is the procedural scenery described below. The choice is kept per viewer in `localStorage`
(`bc.scenery.v2`).

All assets are Poly Haven, CC0. They are prepared by `scripts/scenery/` and committed in
`public/scenery/`; nothing is fetched from Poly Haven at runtime. Per site the app loads:

- a 1k `.hdr` for lighting and reflections, at about 1.6 MB;
- the whole panorama as a JPEG: 4096 px on desktop, 2048 px on phones (it supplies the sky);
- the **horizon band** at the source's full 8192 px width, 8° below to 30° above the horizon
  (`<id>_band.jpg`, 0.6–1.4 MB). Every device gets it, because that band is where the
  detail is;
- the scanned ground surfaces and the tree impostors.

A visitor downloads about 6–7 MB on desktop and about 5 MB on a phone, after the first frame.
Loading is in two stages (`loadQuick` / `loadFull` in `photoScenery.ts`):

- The **quick** stage is the HDR plus the 2048 panorama, about 2 MB. It puts the real photo up.
- The **full** stage then swaps in the band, the 4096 panorama and the trees.

Until the first photo arrives, only the drawn **sky** shows (`Backdrop skyOnly`). A whole drawn
landscape swapping for the photo read as a glitch. When you switch sites, the photo already on
screen stays until the new one's quick stage arrives. The site's `fallback` drawn scenery shows
only if the photo fails to load.

How the photo scenery works:

- **Backdrop** (`PhotoSky` in `PhotoBackdrop.tsx`): an infinitely distant sphere that follows the
  camera and shows the photo by direction. `photoColor()` (`PHOTO_GLSL` in `photoScenery.ts`)
  samples the equirect by hand, with the band laid over the full panorama.
  - It uses `textureGrad` with seam-safe gradients, so there is no line at u = 0/1.
  - Do not go back to `GroundedSkybox` (projecting the photo onto a ground disc). Anything just
    below the photo's horizon (bases of buildings, fences, hedges) was stretched across
    hundreds of feet of the disc, and showed as a smeared band between the 3D lawn and the
    photo.
  - The panorama is already a display image. Its shader applies the exact inverse of three's
    ACES curve (`INVERSE_ACES_GLSL` in `photoScenery.ts`), so tone mapping returns it unchanged,
    with or without the effects pass. The drawn sky uses the same inverse.
  - The fog colour is inverted on the CPU (`inverseAces`) when the effects pass is on. That
    pass tone-maps after the fog is applied; the plain renderer applies fog after tone
    mapping.
- **Orientation**: `orient()` turns each panorama so its sun (found by `fetch.mjs`) sits
  `SUN_OFFSET` round from the opening camera, on the `sunSide` that puts the photo's best view
  behind the building.
  - The directional light comes from that same direction.
  - To check a new site, add `?debugSun`: it draws a red ball where the light comes from, and
    the ball should sit on the photo's sun. Look up from the inside view with Frame only on.
- **Lawn**: scanned `leafy_grass` on a plane out past the far plane. Toward the horizon it turns
  into the photo itself (`withFieldVariation` with `photo` uniforms).
  - Its colour is blended, by how far below the horizon the view direction points
    (`LAWN_TO_PHOTO`: all lawn steeper than 4.5°, all photo flatter than 1.2°), with
    `photoColor()` for that same direction.
  - The far lawn is therefore exactly the backdrop's pixels, so there is no seam and nothing
    is projected. The handover is by angle, not distance, so it holds at any camera height.
  - The drive is cut short (`radius * 3.2`) to stay out of the handover zone.
  - Its colour is tinted to the photo's field just below the horizon (`ground` in the
    manifest). `green_point_park` pins it by eye because its near field is in shade.
  - The tinted colour is scaled by `lawnAlbedo(clarity)`, because the lit lawn should match the
    photo's colour, not its unlit albedo.
  - The lawn, apron and tufts use `MeshPhysicalMaterial` with `specularIntensity: 0`. A
    specular lawn mirrored the sky at grazing angles and washed out toward the sun.
- **Trees**: two Poly Haven models are too heavy to ship (66–97 MB, millions of triangles).
  - `bake-trees.mjs` renders each from 8 bearings into one strip of about 0.3 MB.
  - `ImpostorKind` shows the frame nearest the view, turning about the vertical only.
  - The trees stand just past the camera's reach. In photo mode the orbit limit drops to
    `radius * 3`.
- **Light**: `clarity` (from the sun's peak in the HDR) scales sun strength, shadow darkness and
  environment strength. The HDR already carries the sun in its fill, so both stay modest.
- **Pads and apron** use scanned gravel, concrete, asphalt and dirt (`useSurface`), tinted to
  average to the catalog colour.

The effects pass is pinned at `@react-three/postprocessing` 3.2.2 and `postprocessing` 6.39.6,
taken from `v2`. It renders N8AO ambient occlusion with MSAA, then ACES. It runs on desktop
only (`HIGH_QUALITY`), and is off with `?fx=off` or while head tracking is on.

- `N8AO`'s own gamma step must stay off, or the image washes out.
- Capture renders through the composer (`Capture`'s `composer` ref), so quote photos match the
  screen.

**Drawn scenery** (`viewer/Backdrop.tsx`): the fallback and the *Drawn landscape* choice.
`siteLayout()` places everything (with a photo it is used only for the drive and tuft
avoidance):

- **Trees and lake** start outside the camera's max orbit (`radius * 4.3`), so the camera can
  never pass through them.
- **Far ranges** move out only when they have to. The hills ring the whole site and hide the edge
  of the ground plane.
- The **lake** and **skyline** sit "behind" the default view (`BEHIND`). The trees thin into
  sight lines toward them.

How the pieces are built:

- **Sky**: a shader dome that follows the camera, with fbm clouds and a sun glow. It is worked
  out in display colour, then passed through the inverse ACES curve, so its horizon band shows
  exactly the fog colour `HAZE` on screen.
- **Ranges**: polar heightfields with colour, snow and shading baked per vertex. Shading uses
  `RELIEF`, a low side light rather than the sun, because the sun sits behind the camera and
  would flatten them. Each vertex carries a `haze` attribute that replaces the fog factor
  (`rangeMaterial`).
- **Trees and city** are instanced and use the normal scene fog. Window bands on the towers come
  from world position in the shader.
- **Water** is drei's `MeshReflectorMaterial`, which costs one extra scene render per frame. Touch
  devices get a plain material and fewer trees.
- **The gravel drive** leaves the FRONT (+Z) side through the trees. Grass tufts and trees avoid
  it and the lake (`site.blocked`).

The default `iso` camera was lowered (y 0.62 → 0.34) so the horizon is in the opening view.

**Logged for later, not started** (from the same review):

| Idea | What Sensei does | Notes for us |
|---|---|---|
| Path-traced quote photos | (not Sensei; our idea) | Render captured photos with `three-gpu-pathtracer` for true bounce light: about 10–30 s per photo, with the live view unchanged. Item 6 of the realism plan, not started |
| Eye-level camera | Near eye level | `iso` was lowered to y 0.34. Going further would crop tall buildings |
| Ghosted frame-only | Panels turn translucent, outline kept | Ours hides the skin entirely |
| "Underneath" view | Camera preset looking up at roof underside | Cheap: one more preset, customer-facing |
| AR "View in Your Space" | Places the building via the phone camera | three.js `USDZExporter` (iOS Quick Look) + `GLTFExporter` / `<model-viewer>` (Android) |
| Starting-building cards | Photo cards: Carports / Garages / Commercial / Barns before designing | Owner said no "building types"; cards could still be presets of options |
| Popular sizes chips | One-tap common sizes under the canvas | Book sizes only |
| Location + size pill | State and W×L×H always visible top-centre | We ask state under Tax/Delivery |
| Compare designs | Side by side from the header | Needs saved designs first |
| EN / ES | Language toggle | All strings are inline today |

### Next, roughly in order

1. **Frameout pricing.** Doors/windows are wired; frameouts are not yet charged per opening.
   The books price a frameout *without* a door *higher* than one with ($250 vs $200), and door
   sizes differ between suppliers.
2. **Partition walls** inside the building, priced by the same takeoff.
3. **Storage sections** (end / left / right) — what makes a Utility Carport a distinct product.
4. **Auth + a backend.** `mode=internal` is cosmetic, not a security boundary. Leads and catalog
   edits live in `localStorage`. `core/leads.ts` and `core/catalog.ts` are the only files that
   touch storage.
5. **Tests.** `core/` is pure and is the part worth testing — `roofProfile`, `buildGeometry`
   areas, and the price-book lookups against known cells.

### Open with the vendors

Three SBSI cells look like typos. Most rows are generated by an exact formula (44' steps by
precisely $1,985, 52' by $2,550, 60' by $3,120), which makes these stand out:

| Cell | Printed | Pattern suggests |
|---|---|---|
| 38×51 | $18,500 | ~$19,900 — a +$800 step in a row running +$1,800–2,200 |
| 54×26 | $17,850 | ~$18,840 — makes 54' cheaper than 52', breaks its own +$2,690 row |
| 42' row | irregular | steps 1406/2430/1258/1342/3000/2282 between linear neighbours |

Also: the 4' OC book **reprints the 12–24 leg-height table on its 26–30 page** where the 5' OC
book uses higher figures. Currently using the wide-band (conservative) figures; see
`legHeightNote` in `pricebook.ts`. And SBSI's wall tables stop at 40' frame while its base table
runs to 50' — 45'/50' frames are unpriced and correctly reported as such.

Gaps the owner flagged on the price sheets, recorded as `gaps` in the JSON: 2' overhang, header
seal, roll-up door colors, standalone chain hoist, 1"/2" spray foam, half end / half dutch end,
more side-to-side connection widths.

---

## Branding

Walker Buildings, from walkerbuildings.com: yellow **#FFC301**, black, grey **#575757**, white (site
greys #727272 / #B0B0B0 / #D8D8D8 / #F4F4F4); Questrial body type, Poppins display. Logo files are in
`src/assets/brand/` via `src/ui/brand.ts`; the quote embeds them inline so a saved quote keeps them.
Text on the accent uses `--accent-ink` (black on yellow) and thin marks use `--accent-strong`, both
derived at runtime in `App.tsx` from `catalog.branding.accent` — never put white text on the yellow.

## Gotchas

- **React is pinned to `~19.2`.** `@react-three/fiber@9` declares `peer react ">=19 <19.3"`, so a
  floating `^19` resolves to 19.3+ and `npm install` fails with ERESOLVE.
- **The branch is `master`**, not `main`.
- Panel and print textures are drawn on a canvas at runtime, so any hex colour works. The only
  image assets are the photo scenery in `public/scenery/`; to change it, rerun the scripts in
  `scripts/scenery/`. Use `npm install --no-save playwright sharp` in one command: a separate
  `--no-save` install removes the other.
- The `v2` branch (lighting effects) is superseded: its effects pass, soft shadows and the N8AO
  gamma fix are folded into master. Its studio-softbox reflections and contact shadows were not
  taken, because the photo HDR now does the reflections.
- The canvas uses `preserveDrawingBuffer` so the quote document can embed the actual render.
- Admin catalog edits persist to `localStorage` and silently override the shipped catalog. If
  pricing looks wrong, hit **Reset** in the admin header. Overrides from an older `version` are
  ignored, so bump `catalog.json`'s `version` whenever its shape changes (now 6).
- Canvas-painted textures parse hex by hand — `THREE.Color` converts to linear and paints
  everything too dark.
- Orientation labels draw over everything (`depthTest: false`) and fade by facing; drawn
  normally they hide under the eave from above and under the dimension lines from the front.
