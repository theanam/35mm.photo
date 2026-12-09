/**
 * The mask block: uniforms describing every mask, and the one function that
 * turns a pixel into a 0..1 weight for each of them. Concatenated into the
 * local pass (which acts on the weight), the detail pass (which does too) and
 * the finish pass (which paints the overlay), so all three agree exactly on
 * where a mask falls — an overlay that disagreed with the render by even a
 * feather's width would be worse than no overlay at all.
 *
 * Masks are evaluated in *upright image* uv, which is why `uMaskTransform` is
 * here rather than a varying: the intermediate passes draw a plain quad and
 * have no geometry of their own, so each one maps its output position back to
 * the picture itself.
 *
 * A shape drawn on the picture — a radial, a gradient — lives in that space
 * and needs nothing more. A *map* does not: the subject's coverage, and the
 * blur brush's, were made from the pixels as the camera wrote them, and the
 * lens correction moves those pixels before they are drawn. With a profile on
 * a wide lens that is tens of pixels away from the centre, enough to leave a
 * subject's mask standing beside the subject. So a map is read through
 * `maskContentUv`, which is the colour pass's own lens model.
 */
export const GLSL_MASK = /* glsl */ `
const int MAX_MASKS = 8;

uniform int   uMaskCount;
uniform mat3  uMaskTransform;  // output uv (y-down) → upright image uv
uniform float uMaskAspect;     // upright width ÷ height
// The lens correction the colour pass drew the picture with (see
// lens/uniforms.ts): Rd/Ru = 1 + k.x r + k.y r² + k.z r³ + k.w r⁴, on radii
// divided by the zoom first.
uniform vec4  uMaskLensK;
uniform float uMaskLensZoom;

// 0 radial, 1 linear, 2 luminance, 3 colour, 4 subject, 5 brush.
uniform int  uMaskKind[MAX_MASKS];
// radial: centre.xy, radii.zw | linear: from.xy, to.zw
// luminance: lo, hi | colour: hue (turns), half-width (turns)
// subject: channel of uSubject (0..3), then the two ends of the alpha remap
// brush: channel of uBrush (0..3)
uniform vec4 uMaskGeom[MAX_MASKS];

// angle (radians), feather 0..1, invert 0/1, amount 0..1
uniform vec4 uMaskShape[MAX_MASKS];
// Index of the mask this one is limited to, or -1.
uniform int  uMaskWithin[MAX_MASKS];
/**
 * Coverage maps for subject masks, four to a texture — one per channel, which
 * is as many as anyone has reason to put on one photograph.
 *
 * Stored in upright uv of the picture's content, so the map stays on the thing
 * it was found on when the crop or the straighten moves underneath it; read
 * through maskContentUv, which is where the lens correction took that content
 * from. Sampled with LINEAR: the map is smaller than the frame, and the detail in
 * its edges came from the refinement that produced it, not from its resolution.
 */
uniform sampler2D uSubject;
/**
 * Coverage of the painted masks, four to a texture likewise, and likewise in
 * upright uv of the picture's content. Drawn from the strokes, which are what
 * the edit stores; the softness of an edge is the brush's, painted in.
 */
uniform sampler2D uBrush;

/**
 * Where this fragment sits on the picture. The intermediate passes interpolate
 * a y-up uv over the drawing buffer; the transform expects the y-down output uv
 * that the crop rectangle and every matrix in transform.ts are written in.
 */
vec2 maskUv(vec2 uv) {
  vec3 h = uMaskTransform * vec3(uv.x, 1.0 - uv.y, 1.0);
  return h.xy / h.z;
}

/**
 * The content the picture shows at upright uv \`p\`: \`lensSource\` from the
 * colour pass, written for the upright frame. The model is radial about the
 * centre and its unit is half the shorter side, so a quarter turn or a flip
 * changes nothing but which axis is the long one — which the aspect says.
 */
vec2 maskContentUv(vec2 p) {
  if (uMaskLensZoom == 1.0 && uMaskLensK == vec4(0.0)) return p;
  vec2 norm = (uMaskAspect >= 1.0 ? vec2(uMaskAspect, 1.0) : vec2(1.0, 1.0 / uMaskAspect)) * 2.0;
  vec2 h = (p - 0.5) * norm / uMaskLensZoom;
  float r = length(h);
  float k = 1.0 + r * (uMaskLensK.x + r * (uMaskLensK.y + r * (uMaskLensK.z + r * uMaskLensK.w)));
  return 0.5 + h * k / norm;
}

float maskOwnWeight(int index, vec2 p, vec3 c) {
  int kind = uMaskKind[index];
  vec4 g = uMaskGeom[index];
  vec4 s = uMaskShape[index];
  float feather = s.y;
  float w = 0.0;

  if (kind == 0) {
    // Aspect-corrected, so the ellipse turns about its own axes rather than
    // shearing — a circle stays a circle at every angle.
    vec2 d = (p - g.xy) * vec2(uMaskAspect, 1.0);
    float ca = cos(s.x);
    float sa = sin(s.x);
    d = vec2(d.x * ca + d.y * sa, -d.x * sa + d.y * ca);

    vec2 r = max(g.zw, vec2(1.0e-4)) * vec2(uMaskAspect, 1.0);
    float dist = length(d / r);
    // Feather eats inward from the boundary, so the edge the handles draw is
    // always where the mask ends, whatever the feather is set to.
    float inner = min(1.0 - feather, 0.999);
    w = 1.0 - smoothstep(inner, 1.0, dist);
  } else if (kind == 1) {
    // Full effect at the first point, none at the second. The run between them
    // *is* the feather, which is why a linear mask has no feather control.
    vec2 a = g.xy * vec2(uMaskAspect, 1.0);
    vec2 b = g.zw * vec2(uMaskAspect, 1.0);
    vec2 ab = b - a;
    float t = clamp(dot(p * vec2(uMaskAspect, 1.0) - a, ab) / max(dot(ab, ab), 1.0e-6), 0.0, 1.0);
    w = 1.0 - smoothstep(0.0, 1.0, t);
  } else if (kind == 2) {
    float y = luma(clamp(c, 0.0, 1.0));
    float f = max(feather * 0.25, 0.002);
    w = smoothstep(g.x - f, g.x + f, y) * (1.0 - smoothstep(g.y - f, g.y + f, y));
  } else if (kind == 4) {
    // The detector's own output is soft — a guided filter recovers the edges
    // but leaves the whole map low in contrast, so the sky sits at 0.7 rather
    // than 1.0 and the adjustment leaks onto everything. These two ends drive
    // it back to the full range, and feather is what sets how far apart they
    // are: wide is a gentle hand-off, narrow is nearly a cutout.
    float a = texture(uSubject, clamp(maskContentUv(p), 0.0, 1.0))[int(g.x)];
    w = smoothstep(g.y, g.z, a);
  } else if (kind == 5) {
    w = texture(uBrush, clamp(maskContentUv(p), 0.0, 1.0))[int(g.x)];
  } else {
    vec3 hsv = rgb2hsv(clamp(c, 0.0, 1.0));
    float d = abs(hsv.x - g.x);
    d = min(d, 1.0 - d); // hue wraps
    float halfWidth = max(g.y, 0.002);
    float f = max(feather * 0.25, 0.002);
    w = 1.0 - smoothstep(halfWidth, halfWidth + f, d);
    // A near-grey pixel has no hue worth matching, so it is not "blue".
    w *= smoothstep(0.03, 0.16, hsv.y);
  }

  if (s.z > 0.5) w = 1.0 - w;
  return clamp(w, 0.0, 1.0) * s.w;
}

/**
 * Where a mask acts. One that is limited to another acts only where both do, so
 * the weights multiply — and the parent's own amount, invert and on/off count,
 * which is what makes a switched-off parent switch its children off too. The
 * parent is never itself limited (the editor allows one level), so this is a
 * single extra lookup, and only for masks that have one.
 */
float maskWeight(int index, vec2 p, vec3 c) {
  float w = maskOwnWeight(index, p, c);
  int parent = uMaskWithin[index];
  if (w > 0.0 && parent >= 0) w *= maskOwnWeight(parent, p, c);
  return w;
}
`