import { GLSL_COMMON } from './common.glsl'
import { GLSL_MASK } from './mask.glsl'

/**
 * Glow, halation, grain then vignette, the last stages of spec §6. Grain is generated
 * rather than sampled from a texture so its size tracks the look and the export
 * resolution without a second asset to ship.
 *
 * The clipping warning and the mask overlay are painted here, after everything else, because it is not
 * part of the picture: it is an answer to "where is this mask?", and it should
 * show exactly the weight the render used — not that weight sharpened, grained
 * and vignetted on its way to the screen.
 */
export const FINISH_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uImage;
uniform sampler2D uHaloBlur;
uniform sampler2D uGlowBlur;
uniform vec2  uResolution;
uniform float uHalation;     // 0..1
uniform float uGlow;         // 0..1
uniform float uGrain;        // 0..1
uniform float uGrainSize;    // pixels per grain cell
uniform float uGrainShadowBias; // 0..1
uniform float uVignette;     // -1..1
uniform float uSeed;
/** Index of the mask to paint over the picture, or −1 for none. */
uniform int   uMaskOverlay;
/** The clipping warning: paint blocked shadows blue, blown highlights red. */
uniform int   uClipShadows;
uniform int   uClipHighlights;

${GLSL_COMMON}
${GLSL_MASK}

float hash(vec2 p) {
  p = fract(p * vec2(443.8975, 397.2973));
  p += dot(p, p.yx + 19.19);
  return fract((p.x + p.y) * p.x);
}

/** Value noise, so grain clumps at a controllable size instead of being per-pixel. */
float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

void main() {
  vec4 src = texture(uImage, vUv);
  vec3 c = src.rgb;

  /*
   * Glow. What a mist or diffusion filter does on the lens: light from the
   * bright areas spills softly over everything near it, lifting the picture
   * and taking the edge off contrast without blurring the detail away.
   *
   * A blurred copy screen-blended back in, weighted towards the brighter parts
   * so the shadows keep their depth, plus a little of the blur itself for the
   * dreamy softness.
   */
  if (uGlow > 0.0) {
    vec3 soft = texture(uGlowBlur, vUv).rgb;
    vec3 screened = 1.0 - (1.0 - c) * (1.0 - soft);
    float weight = 0.35 + 0.65 * smoothstep(0.15, 0.9, luma(soft));
    c = mix(c, screened, uGlow * weight * 0.75);
    c = mix(c, soft, uGlow * 0.18);
  }

  /*
   * Halation. On film the bright parts of an image scatter through the emulsion
   * and reflect off the base, and because the red layer sits deepest that glow
   * comes back warm — the red fringe around a light source in a night frame.
   *
   * Screen-blended rather than added, so a highlight that is already near white
   * glows outward instead of clipping harder.
   */
  if (uHalation > 0.0) {
    vec3 bloom = texture(uHaloBlur, vUv).rgb;
    // Starts well down the highlight range: the glow comes from everything
    // bright, not only from what is already clipping.
    float bright = smoothstep(0.42, 1.0, luma(bloom));
    const vec3 TINT = vec3(1.0, 0.34, 0.16);
    vec3 halo = TINT * bloom * bright * uHalation * 1.6;
    c = 1.0 - (1.0 - c) * (1.0 - clamp(halo, 0.0, 1.0));
  }

  if (uGrain > 0.0) {
    vec2 gp = vUv * uResolution / max(uGrainSize, 0.5) + uSeed;
    // Two octaves: the fine one reads as film, the coarse one as clumping.
    float n = valueNoise(gp) * 0.65 + valueNoise(gp * 2.3 + 11.3) * 0.35;
    n = (n - 0.5) * 2.0;

    float y = luma(c);
    // Grain is most visible in the midtones and, per look, the shadows.
    float shape = mix(1.0, 1.0 - smoothstep(0.0, 0.75, y), uGrainShadowBias);
    shape *= 1.0 - smoothstep(0.85, 1.0, y);

    c += n * uGrain * 0.14 * shape;
  }

  if (uVignette != 0.0) {
    // Measure distance in a square aspect so the falloff stays circular.
    vec2 d = (vUv - 0.5) * vec2(max(uResolution.x / uResolution.y, 1.0),
                                max(uResolution.y / uResolution.x, 1.0));
    float r = length(d) * 1.4142;
    float falloff = smoothstep(0.35, 1.05, r);
    c *= 1.0 - uVignette * falloff * 0.85;
  }

  c = clamp(c, 0.0, 1.0);

  // The clipping warning, on the finished picture: what is painted is what
  // would be written, grain and vignette included. Decided on the value before
  // it becomes a byte, so the thresholds are the half-steps beside 0 and 255,
  // and on the terms the histogram counts by — a shadow when every channel is
  // gone, a highlight when any one is. Not where the render has no picture.
  if (src.a > 0.0) {
    if (uClipHighlights == 1 && max(c.r, max(c.g, c.b)) >= 254.5 / 255.0) c = vec3(1.0, 0.08, 0.06);
    else if (uClipShadows == 1 && max(c.r, max(c.g, c.b)) < 0.5 / 255.0) c = vec3(0.1, 0.32, 1.0);
  }

  if (uMaskOverlay >= 0) {
    // Safelight red, the one hue the interface never uses for anything else.
    const vec3 OVERLAY = vec3(0.85, 0.20, 0.14);
    float w = maskWeight(uMaskOverlay, maskUv(vUv), c);
    c = mix(c, OVERLAY, w * 0.45);
  }

  fragColor = vec4(c, src.a);
}
`
