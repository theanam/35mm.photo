<p align="center">
  <img src="docs/logo.png" alt="35mm.photo" width="380">
</p>

<p align="center">
  <strong>A real photo editor that runs entirely in your browser.</strong><br>
  Camera raw, film looks, AI masks and a healing brush — no upload, no account, no install.
</p>

<p align="center">
  <a href="https://35mm.photo"><strong>Open 35mm.photo →</strong></a>
  &nbsp;·&nbsp;
  <a href="#run-it-yourself">Run it yourself</a>
  &nbsp;·&nbsp;
  <a href="LICENSE">MIT licensed</a>
</p>

<p align="center">
  <img src="docs/screenshot.png" alt="A photograph of the Grand Canyon open in 35mm, with the Vivid look applied, the looks grid previewing on it and a live histogram" width="900">
</p>

---

Drop a photo on the page and start editing. 35mm develops camera raw files,
grades colour on your GPU, finds the subject of the picture with an AI model,
heals away spots and distractions, and exports a finished file — and every bit
of that happens inside the browser tab.

- **Your photos never leave your machine.** There is no server to send them to.
  Decoding, rendering, the AI models and the export all run locally.
- **Nothing to sign up for.** Open the page and it works. Install it as an app
  and it works offline too — raw files and HEIC included.
- **Non-destructive, end to end.** Every edit is a setting, not a baked pixel,
  so everything stays adjustable, undo goes all the way back, and your original
  file is never touched.
- **Free and open source.** MIT licensed, top to bottom.

If that is the editor you have been wishing existed, a ⭐ helps other people
find it.

## Highlights

### Thirty-two looks, previewed on *your* photo

Not a strip of somebody else's sample image. Every look in the grid is rendered
from the photo you have open, through the same pipeline that will export it,
so what you pick is what you get. Slide film, reportage, colour negative, cine,
monochrome — and an exotic shelf of infrared, cross-processing and solarisation,
each built from what the process physically did. Bring your own `.cube` LUTs
and Lightroom presets too.

<p align="center">
  <img src="docs/feature-looks.png" alt="The looks grid, each swatch rendered from the open photograph" width="420">
</p>

### Heal it away — with a brush that knows when to ask the AI

Brush over a spot, a speck of sensor dust, a stray hair — or a canoe you did not
want in your lake. 35mm finds a nearby patch that matches, copies its texture
and takes the tone from around the spot, so nothing shows a seam.

<p align="center">
  <img src="docs/retouch-canoe.jpg" alt="Before and after: a red canoe on Lake Louise, healed away so only water remains" width="900">
</p>

Every heal is scored for whether it will hold. When a stroke crosses an edge or
covers something a copy would smear, **smart fill** hands it to
[MI-GAN](#on-device-ai), a small inpainting model that paints the area in —
running on your own machine, like everything else. Each spot is listed, can be
switched off or deleted, and flipped between heal and fill by hand.

<p align="center">
  <img src="docs/retouch-flag.jpg" alt="Before and after: a flag and its pole removed from a hazy beach town" width="900">
</p>

<p align="center">
  <img src="docs/feature-retouch.png" alt="The Retouch panel beside the edited photo, listing two healed spots" width="900">
</p>

### Mask the subject in one click

An AI model finds what the photograph is of, and a guided filter re-cuts its
answer along the edges the picture already has — hair and all. Brighten the
person, cool the background, blur what is behind them. Radial, linear,
luminance and colour-range masks are there too, each with its own light, colour
and detail controls.

<p align="center">
  <img src="docs/feature-subject.png" alt="A subject mask on a woman sitting in the desert, with exposure raised only on her" width="900">
</p>

### Crop and straighten that stay anchored

The crop works the way Lightroom's does: drag inside the frame to move the
photo under it, the handles to reshape it, outside the frame to turn it — with
a fine grid up while it turns — or draw the horizon to level it. Lock an aspect,
turn the box on its side, pick a guide from thirds to the golden spiral, nudge
by a pixel with the arrows, and zoom in while you do it. Fix converging
verticals in Optics. Masks and retouch spots are pinned to the picture itself,
not the frame, so re-cropping afterwards never knocks them off what they were
placed on.

<p align="center">
  <img src="docs/feature-crop.png" alt="The crop overlay with handles and thirds, mid-straighten" width="900">
</p>

### Camera raw, developed in the browser

[LibRaw](https://www.libraw.org/), compiled to WebAssembly, develops RAF, CR3,
NEF, ARW, DNG and dozens more with a 16-bit pipeline — with the develop
settings a photographer should have a say in: white balance basis, demosaic
quality, highlight reconstruction and pre-demosaic noise reduction. Lenses are
corrected from the [Lensfun](https://lensfun.github.io/) database, matched to
the camera and lens in the file.

<a id="on-device-ai"></a>

## On-device AI

Five models ship with 35mm. All run in a Web Worker on
[ONNX Runtime Web](https://onnxruntime.ai/), with nothing uploaded anywhere:
the subject detector, smart fill and the scene classifier on your CPU, the
upscaler and the denoiser on your GPU through WebGPU — the upscaler falling
back to the CPU for a small picture, the denoiser offered only where there is
a GPU to run it. In a browser tab none is downloaded until the feature that uses it
asks — the classifier the first time a photo opens with the auto look on; an
installed app fetches smart fill on its own. Once fetched, each is kept, so
they work offline.

| | Subject masks | Smart fill | Upscaling | Auto look | AI denoise |
| --- | --- | --- | --- | --- | --- |
| **Model** | [U²-Netp](https://github.com/xuebinqin/U-2-Net) — salient object detection | [MI-GAN](https://github.com/Picsart-AI-Research/MI-GAN) — image inpainting (ICCV 2023) | [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) general x4 v3 — super-resolution (ICCVW 2021) | [MobileNetV2](https://github.com/onnx/models) — ImageNet classifier (CVPR 2018) | [NAFNet](https://github.com/megvii-research/NAFNet) width 32 — image restoration (ECCV 2022), fine-tuned for high-ISO camera noise by [AVGVSTVS96/denoise](https://github.com/AVGVSTVS96/denoise) |
| **What it does** | Finds the subject of the photo; a guided filter then refines the edge against the full-resolution picture. Also tells the auto look where the subject is, so skin *on the subject* can call a portrait — a person small in the frame, or wrapped in a towel | Paints in what a heal cannot, on a 512×512 window around the stroke | Enlarges the picture ×4 (×2 is the same pass halved on the way out), in 256 px tiles with 16 px of overlap so the seams never show | Tells the auto look what the photo is of — food, street, interior, landscape, snow or beach, the things a person wears or is wrapped in — so it knows what to leave alone; sunsets and night are read from the picture's own statistics | Takes the noise out of a high-ISO photo and leaves the detail, in 512 px tiles with 64 px of feathered overlap. Run once per photo, first in the stack; the strength slider then only mixes its picture with the original |
| **Architecture** | U²-Net "portable" | MI-GAN, Places2 512 | SRVGGNetCompact — 32 3×3 convolutions at 64 channels, 1.2 M parameters | MobileNetV2, 3.5 M parameters | NAFNet — a U-shaped stack of convolutions with no activation functions, 29 M parameters |
| **Size** | 2.3 MB | 14.2 MB | 4.9 MB, plus the 27 MB WebGPU runtime the first time | 3.7 MB | 59 MB, plus the same 27 MB WebGPU runtime if the upscaler has not already fetched it |
| **Precision** | float16, converted from the float32 release | float16 weights, float32 arithmetic — within one level of the original | float32, the upstream release unaltered | int8, as the Model Zoo publishes it | float16 weights, with normalisation and pooling kept in float32 |
| **Runs on** | CPU | CPU | GPU (WebGPU); CPU for pictures under 1.2 MP | CPU | GPU (WebGPU with half-float shaders) only |
| **Licence** | Apache-2.0 | MIT | BSD-3-Clause | Apache-2.0 | MIT |

The first four were picked for being small enough to ship to a browser, and
all five for being licensed openly enough to ship at all. The denoiser is the
exception on size, and is why it is the one model that says what it will
download before it is asked for. Details, conversions and the reasons behind them
are in [public/models/README.md](public/models/README.md).

## Everything else it does

- **Light and colour** — exposure, contrast, highlights, shadows, whites,
  blacks, white balance, vibrance, saturation, and a **dynamic range** control
  that reads the area around each pixel, so a face in shadow can open without
  the sky behind it opening too
- **Tone curves**, RGB and per channel
- **Colour mixer** — hue, saturation and luminance across eight bands
- **Colour grading** — shadows, midtones, highlights and a global wheel
- **Detail** — texture, clarity, dehaze, sharpening, luminance and chroma noise
  reduction
- **Optics** — Lensfun profiles for distortion, fringing and vignetting, plus
  keystone correction and manual distortion and chromatic aberration
- **Halation, grain and vignette**, tuned to feel like film
- **Frames** — a mat around the picture, in percent or exact pixels
- **Live histogram and RGB parade**, with clipping readouts
- **Before/after split**, and an eye on every applied edit to switch it off
  without losing it
- **Batch editing** — open a folder, sync settings by group across a selection,
  export the lot into one folder
- **Stacking** — select the frames of a bracket and merge them into one new
  photo: exposure, focus, average, median or lighten — see
  [Stacking a bracket](#stacking-a-bracket)
- **Auto look** — every photo is looked at as it opens, on this device: its
  statistics, the subject detector and a small scene classifier shape a look
  built for it, named and offered at the top of the Looks panel, with what it
  took the photo to be shown in the bottom bar. An offer, not an edit, until
  you click it; every value it sets stays editable, and it can be kept as a
  preset. `scripts/auto-look-harness.py` runs the whole thing over a folder of
  your own photos and prints what it would decide
- **Project files** — a `.35mm` holds the photo and its edits together, to
  reopen later anywhere; edits alone save as `.35mm.json`, a preset for any photo
- **Installs as an app** and works offline, including raw development, HEIC
  and — once loaded — all four AI models

## Formats

| | |
| --- | --- |
| **Photos** | JPEG, PNG, HEIC/HEIF, WEBP, AVIF, GIF, BMP |
| **Camera raw** | RAF, RW2, CR2, CR3, CRW, NEF, ARW, SR2, DNG, ORF, PEF, SRW, MRW, ERF, DCR, 3FR, MOS and the rest of what LibRaw supports |
| **Looks** | `.cube`, HALD and tiled LUT images |
| **Presets** | `.xmp` and `.lrtemplate` from Lightroom Classic / Camera Raw |
| **Camera profiles** | `.dcp` — hue/saturation warps and tone curve, baked into a look |
| **Export** | JPEG, PNG and WebP, at full size or any long edge, with the camera's EXIF carried across |

### Upscaling, for the small ones

Open a photo under 2000 px on its long edge and 35mm offers to upscale it —
×2 or ×4, with Real-ESRGAN's compact *general x4 v3* model (4.9 MB, see
[On-device AI](#on-device-ai)), on your own GPU through WebGPU, and shows you
the result. On a laptop GPU it is about a quarter of a second per 512² of
input; without WebGPU it runs on the CPU, which is slow enough that only a
small picture is offered. It is the last stage of the stack, run on the cropped picture, so a
small crop of a large photo can be upscaled too; the Upscale panel sets it,
the stack shows it, ⌘Z undoes it. The model is fetched the first time, like
the subject detector.

<a id="stacking-a-bracket"></a>

### AI denoise, for the high-ISO ones

Detail & noise has two filters and one model. The filters — Luma NR and
Chroma NR — are instant and trade noise for detail. **AI denoise** is NAFNet
(see [On-device AI](#on-device-ai)), which takes the grain out and leaves the
detail, at the price of a wait: a little under a second per megapixel on a
laptop GPU, and 59 MB to fetch the first time. So it is switched on with a
button that says what it will cost for this photo, not with a slider.

It runs once per photo, first in the stack, at full strength, and the result
is kept beside the original. The Strength slider only mixes the two, so it is
instant; retouching, the grade, the upscale and the export all work on the
cleaned picture; Split view (`\`) shows the photo as shot on its before side;
⌘Z undoes it. It needs WebGPU with half-float shaders, and says so where it
cannot run.

### Stacking a bracket

Select two or more photos in the filmstrip (`⌘`/`ctrl`-click, or `⇧`-click for
a run), open the selection's `⋯` menu and choose **Stack photos…**. The result
is a new photo beside the originals — a lossless PNG carrying the first
frame's camera and lens — which is then graded, cropped and exported like any
other. Export it or save a project to keep it.

| | Shot as | What it does |
| --- | --- | --- |
| **Exposure** | an exposure bracket | Exposure fusion (Mertens et al.): each part of the scene comes from the frame that exposed it best, blended through a Laplacian pyramid so no seam shows. No tone mapping step, so no halos to tune away |
| **Focus** | a focus bracket | Each part comes from the frame where it is sharpest — the sum-modified Laplacian picks, the same pyramid blends |
| **Average** | a burst | The mean: noise falls by the square root of the frame count, and water or cloud smooths as a long exposure would |
| **Median** | a burst with things passing through | What most frames agree on, so passers-by and cars are gone |
| **Lighten** | a sequence from a tripod | The brightest each pixel ever was: star trails, light trails, fireworks |

Frames are **aligned first** unless told otherwise — shift, rotation and scale,
which covers a bracket shot from the hand and the change of framing as a lens
refocuses — and the result is trimmed to what every frame covers. Exposure
brackets are registered on rank rather than brightness, so two frames four
stops apart still line up; a focus bracket is registered frame to frame. Raw
files are developed with the settings they open with. It all runs in a worker
that reads the frames a strip at a time: five 24 MP frames fuse in about seven
seconds on a laptop, and a stack can hold about 320 MP in all — thirteen 24 MP
frames.

HEIC is the iPhone's default and the one format most browsers cannot open, so
35mm carries its own decoder — [libheif](https://github.com/strukturag/libheif)
in WebAssembly — fetched only on a browser that needs it.

## Keyboard

| | |
|---|---|
| `⌘Z` / `⌘⇧Z` | undo / redo |
| `⌘O` | open photos |
| `⌘E` | export |
| `⌘C` / `⌘V` | copy / paste settings |
| `\` | before/after split |
| `C` | crop |
| `M` | masks |
| `Q` | retouch |
| `[` `]` | cycle looks — or brush size, in retouch |
| `Delete` | remove the selected spot, in retouch |
| `F` / `1` | fit / 100% |
| `←` `→` | previous / next photo |
| `O` / `⇧O` | next guide / turn it, in crop |
| `X` / `A` | turn the box on its side / lock its shape, in crop |
| `← → ↑ ↓` | nudge the box a pixel (`⇧` ten), in crop |
| `space` | hold to pan a zoomed view, in crop |

Sliders reset on double-click or alt-click, and their numbers can be typed.
Zoom with `ctrl`/`cmd` + scroll or a pinch; drag to pan.

<a id="run-it-yourself"></a>

## Run it yourself

```sh
npm install
npm run dev        # http://localhost:5173
npm run build      # static bundle in dist/
npm run preview    # serve the built bundle
npm test           # unit tests
```

It is a static site — `dist/` can be served from anywhere. The build
type-checks first, and refuses to finish if a model or decoder would end up
precached for every visitor. Tests cover the CPU side of the pipeline — the
geometry, the heal, the parsers and the LUT synthesis; the GPU passes are
checked by driving the real app in a browser.

`.github/workflows/deploy.yml` publishes to GitHub Pages on every push to
`main`. Build with `BASE_PATH=/35mm/ npm run build` to serve from a subpath.

## How it is put together

```
src/
  app/          shell, layout, viewport, overlays, dialogs
  editor/
    gpu/        WebGL2 context, render graph, transforms
    shaders/    GLSL ES 3.00 passes, one file per stage
    tools/      the adjustment panels
    presets/    look catalogue, 3D LUT synthesis, curves, preset import
    edit-stack/ edit state, history, sync, the applied-edits summary
  retouch/      the heal, the fill worker, and the geometry that pins strokes
  subject/      the subject detector and its edge refinement
  stack/        bracket alignment, exposure and focus fusion, and the worker that runs them
  lens/         Lensfun matching and correction
  raw/          LibRaw development
  io/           file pickers, decoding, export, sidecars, EXIF
  pwa/          service worker registration and prefetch
public/
  models/       the four ONNX models, and how they were converted
  lensdb/       the Lensfun database, as JSON
```

The whole edit is one plain-JSON object, and nothing is baked into pixels until
export. That one decision is why undo, the before/after split, sidecars and
batch sync all fall out of the same state — and why even the AI features store
an *intent* ("find the subject", "heal this stroke") and derive the pixels,
rather than stuffing bitmaps into your edits. Rendering is a single WebGL2
graph: retouch, lens and geometry, colour, local adjustments, detail and
finishing, with looks applied as a 3D LUT.

Offline works in layers. The app shell is precached on the first visit. The raw
and HEIC decoders are warmed in the background once the app settles. The AI
models are fetched only when you ask for them — or, in an installed app,
shortly after it first starts — and kept across releases.

## Licence and credits

35mm is [MIT licensed](LICENSE).

It stands on a lot of generous work: [LibRaw](https://www.libraw.org/) and
[libheif](https://github.com/strukturag/libheif) (both LGPL, compiled to
WebAssembly), [ONNX Runtime Web](https://onnxruntime.ai/),
[U²-Net](https://github.com/xuebinqin/U-2-Net),
[MI-GAN](https://github.com/Picsart-AI-Research/MI-GAN) and the
[Lensfun](https://lensfun.github.io/) database. The conditions that come with
each are set out in full in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

The photographs in the screenshots are CC0, from Unsplash via Wikimedia
Commons, and credited in [docs/CREDITS.md](docs/CREDITS.md).

<p align="center">
  <a href="https://35mm.photo"><strong>Try it now at 35mm.photo</strong></a> — and if you like it, ⭐ the repo.
</p>
