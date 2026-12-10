# SuperThread app icon

The approved 02B **Mist Blue** icon shows three parallel work lanes and a continuous arrow switching from the top lane to the middle lane. The lanes represent preserved work contexts; the arrow represents quickly changing focus and continuing work. The palette combines an ice-blue tile, muted periwinkle lanes, and a cornflower-to-azure active path.

## Assets and integration

- `build/icon-app.png`: 1024 × 1024 sRGB RGBA master, used by the runtime Dock icon and copied into development and packaged apps.
- `build/icon.icns`: macOS icon family with 11 standard/Retina PNG representations from 16 to 1024 px.
- `src/renderer/src/assets/icon.png`: identical master used by the renderer favicon.

The selected concept was generated with the built-in imagegen tool. Production export preserves the selected image's colors and geometry, clips the exterior studio backdrop to a clean rounded-square alpha boundary, and resamples the master into macOS icon sizes using Core Graphics. The 1024 px export uses an 882 px tile inset by 71 px, with 225 px corner radii. No generated-image path is required at runtime.

## Validation

- Inspected the transparent 1024 px master and 64 px preview; the switching path and three lanes remain distinct.
- Confirmed PNG dimensions and alpha, identical master/favicon bytes, and successful native ICNS decoding.
- `CSC_IDENTITY_AUTO_DISCOVERY=false npm run pack` passed, including TypeScript checking and all Electron bundles.
- Packaged `icon.png` and `icon.icns` match the source assets byte for byte; `CFBundleIconFile` points to `icon.icns`.
- Packaging was intentionally unsigned for local verification. No application interaction checks were performed for this asset-only change.

## Selected imagegen prompt

Use case: precise-object-edit. Recolor the attached Super Thread 'switching lanes' macOS app icon into a LIGHT color scheme. Preserve EXACTLY the reference's emblem geometry, proportions, position, three horizontal rounded parallel lanes, the single continuous curved path switching from the upper lane into the middle lane, and its right-pointing arrowhead. Preserve same rounded-square app tile dimensions, straight-on framing, restrained satin material and soft depth. Change COLORS ONLY, not shape, scale, layout or number of elements. The background tile must now be light instead of dark. Maintain sufficient tonal separation: active curved arrow is clearly strongest; inactive lanes are quieter but remain legible against light tile. Avoid faded white-on-white, black or navy areas, harsh glow, busy patterns, letters or extra symbols. Single icon, square, neutral light gray outside tile, no text or watermark. Palette: pale ice-blue porcelain tile (#F0F5FC), inactive rails soft dusty periwinkle (#BBCBE4), active switching arrow clear cornflower-to-azure blue gradient (#85B8FF highlights to #477BDA shadows). Airy cool light blue impression, refined and calm. No purple, green or navy. Soft clean highlights and extremely subtle contact shadows. Strong light-background legibility.
