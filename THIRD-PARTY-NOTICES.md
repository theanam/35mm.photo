# Third-party notices

35mm itself is MIT licensed — see [LICENSE](LICENSE). This file covers the
third-party code that is **distributed as part of the built application**, and
the obligations that come with it.

Two of the decoders are copyleft (LGPL). That is compatible with an MIT
application and does not make 35mm itself LGPL, but it does carry conditions,
which the [Copyleft obligations](#copyleft-obligations) section sets out.

Build-time tooling — Vite, TypeScript, Vitest, esbuild, Rollup and their
dependencies — is not covered here. None of it is shipped to the browser.

---

## Shipped at runtime

| Component | Version | Licence | Upstream |
| --- | --- | --- | --- |
| [libheif](https://github.com/strukturag/libheif) (via [libheif-js](https://github.com/catdad-experiments/libheif-js)) | 1.23.2 | **LGPL-3.0-or-later** | strukturag/libheif |
| [libde265](https://github.com/strukturag/libde265) (inside the libheif build) | bundled | **LGPL-3.0-or-later** | strukturag/libde265 |
| [LibRaw](https://www.libraw.org/) (via [libraw-wasm](https://github.com/ybouane/LibRaw-Wasm)) | 1.6.0 wrapper | **LGPL-2.1-or-later or CDDL-1.0** | LibRaw/LibRaw |
| [React](https://react.dev/) and React DOM | 18.3.1 | MIT | facebook/react |
| [zustand](https://github.com/pmndrs/zustand) | 4.5.7 | MIT | pmndrs/zustand |
| [ONNX Runtime Web](https://onnxruntime.ai/) | 1.30.0 | MIT | microsoft/onnxruntime |
| [U²-Netp](https://github.com/xuebinqin/U-2-Net) weights (`public/models/u2netp.onnx`) | — | **Apache-2.0** | xuebinqin/U-2-Net |
| [MI-GAN](https://github.com/Picsart-AI-Research/MI-GAN) weights (`public/models/migan.onnx`) | Places2 512 | MIT | Picsart-AI-Research/MI-GAN |
| [Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN) general x4 v3 weights (`public/models/realesr-general-x4v3.onnx`) | v0.2.5.0 | BSD-3-Clause | xinntao/Real-ESRGAN |
| [NAFNet](https://github.com/megvii-research/NAFNet) width 32 weights, fine-tuned (`public/models/nafnet-w32-hiso-fp16.onnx`) | AVGVSTVS96/denoise `20bcbdcb` | MIT | megvii-research/NAFNet, AVGVSTVS96/denoise |
| [MobileNetV2](https://github.com/onnx/models) ImageNet weights, int8 (`public/models/mobilenetv2-12-int8.onnx`) | Model Zoo `mobilenetv2-12-int8` | Apache-2.0 | onnx/models |
| [Lensfun](https://lensfun.github.io/) lens database, as JSON (`public/lensdb/`) | see `public/lensdb/ATTRIBUTION.md` | **CC BY-SA 3.0** (data, not code) | lensfun/lensfun |

### A note on the LibRaw wrapper

The npm package `libraw-wasm` declares `"license": "ISC"` in its
`package.json`, and its GitHub repository carries no licence file at all.
That declaration covers the author's own wrapper code; it cannot and does not
relicense LibRaw, which is compiled into the `libraw.wasm` the package ships.

LibRaw is distributed by its authors under a choice of **LGPL-2.1-or-later** or
**CDDL-1.0**. 35mm treats the shipped `libraw.wasm` as LGPL-2.1, which is the
more demanding of the two, and meets the conditions below on that basis.

### The subject-detection model

`public/models/u2netp.onnx` is U²-Net "portable", from Qin et al., *U²-Net:
Going Deeper with Nested U-Structure for Salient Object Detection* (Pattern
Recognition 106, 2020), released by its authors under **Apache-2.0**. The ONNX
conversion used here comes from
[BritishWerewolf/U-2-Netp](https://huggingface.co/BritishWerewolf/U-2-Netp),
also Apache-2.0. It was trained on DUTS-TR.

Apache-2.0 asks that the licence travel with the work, that changes be stated,
and that any NOTICE file be preserved. The change here, stated: the weights are
converted from the published float32 export to float16, which halves the file
and leaves the output all but identical. Nothing else is altered.

This model was chosen partly *because* of its licence. The obvious alternatives
for this kind of task — NVIDIA's SegFormer checkpoints in particular — are
released for non-commercial research use, and could not be distributed from
this repository at all: MIT grants downstream users commercial rights that
35mm would not itself hold, and a project cannot pass on what it was never
given. No amount of the project being unpaid changes that.

### The inpainting model

`public/models/migan.onnx` is MI-GAN, from Sargsyan et al., *MI-GAN: A Simple
Baseline for Image Inpainting on Mobile Devices* (ICCV 2023), © 2024 Picsart AI
Research. The code and the weights are both released under **MIT** — the
weights under their own `LICENSE-WEIGHTS`, which is the MIT text. The ONNX file
is the authors' own pipeline export, as published at
[andraniksargsyan/migan](https://huggingface.co/andraniksargsyan/migan).

The change, stated: its large weights are stored as float16 and cast back to
float32 on load (`scripts/migan-fp16.py`). The graph and its arithmetic are
otherwise untouched.

The ONNX Runtime WebAssembly is **not** committed. The build emits it from
`node_modules` as an ordinary hashed asset, so it is reproducible from the
version pinned in `package-lock.json` and 13.6 MB never enters the history.

35mm imports the `onnxruntime-web/wasm` entry point rather than the default
one. The default carries the WebGPU build as well, at 28 MB against this one's
13.6 MB, for a backend nothing here asks for.

### The upscaling model

`public/models/realesr-general-x4v3.onnx` is the compact "general" model
from Wang et al., *Real-ESRGAN: Training Real-World Blind Super-Resolution
with Pure Synthetic Data* (ICCVW 2021), released under **BSD-3-Clause**. It
is the SRVGGNetCompact architecture — a plain stack of 3×3 convolutions, 1.2 M
parameters — which is what makes it small enough to ship and fast enough to
run in a browser. The ONNX conversion is
[skillsafe-ai/realesr-general-x4v3](https://huggingface.co/skillsafe-ai/realesr-general-x4v3)
(`model.onnx`, float32, SHA-256
`a946f7a9397021b9b6b7e71df3d2821b04cc09ff244423b7ca79cb191ce4a00e`), a
reproducible export of the upstream `realesr-general-x4v3.pth`, used
unaltered.

BSD-3-Clause asks that the copyright notice and the licence travel with the
work, and that the authors' names not be used to endorse it. The notice is
reproduced below; nothing here is endorsed by anyone.

> Copyright (c) 2021, Xintao Wang. All rights reserved.
>
> Redistribution and use in source and binary forms, with or without
> modification, are permitted provided that the following conditions are met:
> 1. Redistributions of source code must retain the above copyright notice,
> this list of conditions and the following disclaimer. 2. Redistributions in
> binary form must reproduce the above copyright notice, this list of
> conditions and the following disclaimer in the documentation and/or other
> materials provided with the distribution. 3. Neither the name of the
> copyright holder nor the names of its contributors may be used to endorse or
> promote products derived from this software without specific prior written
> permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
> AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
> IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
> ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
> LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
> CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
> SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
> INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
> CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
> ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
> POSSIBILITY OF SUCH DAMAGE.

### The denoising model

`public/models/nafnet-w32-hiso-fp16.onnx` is NAFNet at width 32, from Chen et
al., *Simple Baselines for Image Restoration* (ECCV 2022), released by its
authors with its SIDD-trained weights under the **MIT** licence. The weights
used here are a fine-tune of those, for high-ISO camera noise, published as
fp16 ONNX in [AVGVSTVS96/denoise](https://github.com/AVGVSTVS96/denoise),
a repository that is itself **MIT** (Copyright (c) 2026 Bassim Shahidy) and
carries the weights in it (SHA-256
`20bcbdcbbd70cc8ca754f58861dfadc0eb8d32cfd7b45db1ecb2a6578401e720`). Its
author reports fine-tuning on NIND (Brummer & De Vleeschouwer) and SIDD, and
exporting with the model tools of [Hush](https://github.com/ms0242808/Hush)
(Apache-2.0). The file is used unaltered.

MIT asks that the copyright notice and the permission notice travel with the
work:

> Copyright (c) 2022 megvii-model
>
> Copyright (c) 2026 Bassim Shahidy
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions: The above copyright
> notice and this permission notice shall be included in all copies or
> substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

### The scene classifier

`public/models/mobilenetv2-12-int8.onnx` is MobileNetV2 trained on ImageNet-1k,
from Sandler et al., *MobileNetV2: Inverted Residuals and Linear Bottlenecks*
(CVPR 2018), as published in the ONNX Model Zoo under **Apache-2.0** and used
unaltered (SHA-256
`cc028fe6cae7bc11a4ff53cfc9b79c920e8be65ce33a904ec3e2a8f66d77f95f`). It gives
the auto look its scene tag. ImageNet-1k's class list is the Model Zoo's
`synset.txt`; the table that maps those classes to a handful of scenes is this
project's own, in `src/editor/auto-look/scene-classes.ts`.

Apache-2.0 asks that the licence and any notices travel with the work, which
this file is for; the model carries no NOTICE file of its own.

### What is *not* shipped

The libheif build used here is **decode-only**. It contains libde265 (an
LGPL-3.0 HEVC *decoder*) and does not contain x265, aom, dav1d, kvazaar, SVT or
any other encoder. This matters: x265 is GPL-2.0, and linking it would impose
GPL terms on the whole application. It is absent, and the HEIC path must stay
decode-only for that reason. Verified against the shipped `libheif.wasm`.

---

## Copyleft obligations

Both LGPL licences permit use by an application under any licence, including
MIT, provided the following hold. They do, and here is how.

**1 — Notice.** Users must be told the libraries are used and are LGPL. 35mm
says so in the About dialog, in the README, and in this file.

**2 — Licence text.** The full licence texts travel with the packages, in
`node_modules/libheif-js/LICENSE` and the libheif source tree. They are
reproduced upstream at
[LGPL-3.0](https://www.gnu.org/licenses/lgpl-3.0.html) and
[LGPL-2.1](https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html).

**3 — Relinking.** LGPL-3.0 §4(d) and LGPL-2.1 §6 require that a user be able
to replace the library with their own modified build and still run the
application.

35mm satisfies this by being wholly open: every line of the application is MIT
at [35mm.photo's repository](https://github.com/theanam/35mm.photo), the
dependency versions are pinned in `package-lock.json`, and anyone may swap
either decoder for a build of their own and run `npm run build`. Neither
library is modified — both are consumed as published npm artefacts.

> **If 35mm ever ships without its source**, this arrangement stops being
> sufficient. The HEIC decoder in particular is imported as
> `libheif-js/wasm-bundle`, which inlines the WebAssembly into the JavaScript
> as base64 rather than leaving it a separate, swappable file. That was a build
> decision (see the note in `src/io/heic-worker.ts`), not a licensing one. A
> closed-source distribution would need to switch to the `libheif-js/wasm`
> entry point, which keeps `libheif.wasm` a separate artefact a user can
> replace, and to ship LibRaw's `libraw.wasm` the same way.

**4 — No further restriction.** 35mm adds no terms to either library and does
not attempt to sublicense them.

---

## Formats and patents

HEIC images are HEVC-coded, and HEVC is patent-encumbered. 35mm decodes HEIC
in software on the user's own machine and never encodes it. This is the same
reason Chrome, Edge and Firefox decline to ship an HEIC decoder at all, and
anyone redistributing 35mm — or shipping it as a packaged application in a
jurisdiction where those patents are enforced — should reach their own view
rather than relying on this note.

---

## Adding a dependency

Anything that reaches the browser belongs in the table above, with its licence
checked against the package's own metadata **and** against what the artefact
actually contains. The LibRaw entry above is the reason for that second check:
a wrapper's declared licence can understate what it bundles.

Machine-learning model weights count as shipped components and are held to the
same standard. A weight file's licence is the one its publisher states, which
is frequently *not* the licence of the code that trained it — several widely
used segmentation models are released for non-commercial research use only,
and those cannot be distributed from an MIT repository, because MIT grants
downstream users commercial rights this project would not hold.
