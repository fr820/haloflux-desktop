// Generate separate programs at startup. A uniform branch at zero can alter
// floating-point rounding, even when its contribution is visually neutral.
// Geometry, sampling, luminance masks, alpha and white cores stay shared.
function composeFragment(gradient) {
  return `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSampler;
uniform vec2 uView;
uniform vec4 uRadarMotion; // signed palette, luma lift, radial tension, phase
uniform vec4 uRadarRing;   // center xy and outer radii xy, in backing pixels
uniform vec4 uRadarEnergy; // approval scan, tool burst, tool warn, turn done
uniform vec4 uStateWeights; // violet, green, blue, local coral
${gradient ? `uniform float uGradientStrength;
` : ``}in vec2 uv;
in vec2 vPixel;
out vec4 pixel;
const vec3 luminanceWeights=vec3(0.2126,0.7152,0.0722);

float radialBand(float radius, float center, float width) {
  return 1.0 - smoothstep(0.0, width, abs(radius-center));
}

float sector(vec2 direction, float angle, float spread) {
  return smoothstep(1.0-spread, 1.0, dot(direction, vec2(cos(angle),sin(angle))));
}

float stageDither() {
  uvec2 xy=uvec2(gl_FragCoord.xy);
  uint n=(xy.x*1973u+xy.y*9277u)*1103515245u;
  n^=n>>16u;
  return (float(n&255u)/255.0-0.5)*1.25/255.0;
}

vec4 neutralPixel(vec4 color) {
  // Keep the same dither and numerical output as the R21 final stage copy.
  return vec4(clamp(color.rgb+vec3(stageDither()),0.0,1.0),color.a);
}

vec4 radarPixel(vec4 premultiplied) {
  // In the active path account for dither without creating RGB above alpha.
  return vec4(clamp(premultiplied.rgb+vec3(stageDither()),0.0,premultiplied.a),premultiplied.a);
}

${gradient ? `// All endpoints are literals. Normalize before spatial interpolation so
// the compiler can fold each endpoint's dot product and reciprocal.
vec3 chromaRay(vec3 hue) {
  return hue/dot(hue,luminanceWeights)-1.0;
}

vec3 gamutFit(vec3 direction, float luminance) {
` : `vec3 hueAtLuminance(vec3 hue, float luminance) {
  // Fit the chroma ray into gamut as a vector, preserving hue and luminance.
  float hueLuminance=dot(hue,luminanceWeights);
  vec3 direction=hue/hueLuminance-1.0;
`}  float peak=max(max(direction.r,direction.g),direction.b);
  float scale=0.94*min(luminance,(1.0-luminance)/max(peak,0.001));
  return vec3(luminance)+direction*scale;
}

${gradient ? `vec3 hueAtLuminance(vec3 hue, float luminance) {
  return gamutFit(chromaRay(hue),luminance);
}

vec3 ramp(vec3 original, vec3 inner, vec3 outer, float t) {
  vec3 spatial=mix(chromaRay(inner),chromaRay(outer),t);
  if (uGradientStrength==1.0) return spatial;
  return mix(chromaRay(original),spatial,uGradientStrength);
}

vec3 workingHalo(float tool, float target, float luminance, float t) {
` : `vec3 workingHalo(float tool, float target, float luminance) {
`}  vec3 hue=mix(vec3(0.025,0.21,1.0),vec3(0.025,1.0,0.08),tool);
  // Lift dim, colored material with a bounded shoulder. Bright material retains
  // its own luminance, so the compensation cannot blow out the line cores.
  float peak=0.58*target/(0.025+target);
  peak*=1.0-0.055*tool*smoothstep(0.15,0.28,target);
  float haloLuma=max(target,peak*dot(hue,luminanceWeights));
${gradient ? `  // Keep the original green/blue shoulder independent of the local hue.
  hue=tool>0.5 ? ramp(hue,vec3(0.085,1.0,0.13),vec3(0.008,0.96,0.78),t)
               : ramp(hue,vec3(0.085,0.115,1.0),vec3(0.018,0.49,1.0),t);
  vec3 tinted=gamutFit(hue,haloLuma);
` : `  vec3 tinted=hueAtLuminance(hue,haloLuma);
`}  float core=smoothstep(0.42,0.68,luminance);
  return mix(tinted,vec3(target),core);
}

void main() {
  if (all(equal(uRadarMotion.xyz,vec3(0.0))) && all(equal(uRadarEnergy,vec4(0.0))) &&
      all(equal(uStateWeights,vec4(0.0)))) {
    pixel=neutralPixel(texture(uSampler,uv));
    return;
  }
  vec2 local=(vPixel-uRadarRing.xy)/uRadarRing.zw;
  float radiusSquared=dot(local,local);
  // All effect masks vanish outside this annulus.
  if (radiusSquared<0.42 || radiusSquared>3.1) {
    pixel=radarPixel(texture(uSampler,uv));
    return;
  }
  float radius=sqrt(radiusSquared);
  float ring=smoothstep(0.65,0.78,radius)*(1.0-smoothstep(1.17,1.62,radius));
  float phase=uRadarMotion.w;
  float swing=sin(phase);
  vec2 direction=local/max(radius,0.001);
  vec2 tangent=vec2(-direction.y,direction.x);
  vec2 shift=ring*uRadarMotion.z*(direction+0.55*swing*tangent);
  vec2 sampleUV=uv+shift*uRadarRing.zw/uView*vec2(1.0,-1.0);
  vec4 c=texture(uSampler,sampleUV);
  if (c.a==0.0) {
    pixel=vec4(0.0);
    return;
  }
  vec3 straight=clamp(c.rgb/c.a,0.0,1.0);
  float luminance=dot(straight,luminanceWeights);
  float halo=1.0-smoothstep(0.72,0.94,luminance);
  float midtones=smoothstep(0.025,0.16,luminance);

  vec3 weights=uStateWeights.xyz;
  float coral=0.80*uStateWeights.w;
  // Legacy packets use the original signed encoding. Desktop uses one
  // preallocated vector of independently eased contributions instead.
  float palette=uRadarMotion.x;
  if (palette!=0.0) {
    coral=clamp((-palette-0.30)*0.8,0.0,1.0);
    float strength=smoothstep(0.0,0.18,abs(palette));
    float tool=smoothstep(0.30,0.34,palette);
    weights=palette>0.0 ? vec3(0.0,tool,1.0-tool)*strength : vec3(strength*(1.0-coral),0.0,0.0);
  }
  float paletteStrength=min(1.0,weights.x+weights.y+weights.z);

  float sweep=0.54*swing;
  float scan=sector(direction,sweep,0.092)*radialBand(radius,1.02,0.20)*uRadarEnergy.x;
  float burst=sector(direction,-0.28+0.14*swing,0.034)
    *radialBand(radius,1.26-0.16*uRadarEnergy.y,0.34)*uRadarEnergy.y;
  float warn=sector(direction,0.34,0.047)*radialBand(radius,1.02,0.17)
    *(0.68+0.32*sin(17.0*phase))*uRadarEnergy.z;
  float done=radialBand(radius,1.57-0.62*uRadarEnergy.w,0.17)*uRadarEnergy.w;
  float tremor=sector(direction,-0.22,0.078)*coral
    *radialBand(radius,1.05+0.055*sin(9.0*phase),0.23)*(0.68+0.32*sin(21.0*phase));

  // Keep the sharp original silver core while lifting the surrounding halo.
  float lift=halo*(luminance*uRadarMotion.y*ring
    +0.050*scan+0.025*warn+0.095*burst+0.045*done+0.034*tremor);
  vec3 color=clamp(straight*(1.0+halo*uRadarMotion.y*ring),0.0,1.0);
  float target=clamp(luminance+lift,0.0,1.0);
  // Suppress the inherited amber accent only while a Radar colour is active.
  // The legacy hue returns as the palette and pulses fade to neutral.
  float energy=max(max(uRadarEnergy.x,uRadarEnergy.y),max(uRadarEnergy.z,uRadarEnergy.w));
  float activeColor=max(paletteStrength,smoothstep(0.0,0.18,energy));
  float legacyWarm=smoothstep(0.025,0.16,straight.r-straight.b)*ring*halo*activeColor;
  if (legacyWarm>0.0) {
    color=mix(color,hueAtLuminance(vec3(0.80,0.91,1.0),dot(color,luminanceWeights)),0.87*legacyWarm);
  }
  vec3 base=color;
  float weight=0.90*ring*halo*smoothstep(0.012,0.075,luminance);
${gradient ? `  // Components of the unit direction are periodic, with no atan wrap seam.
  // Ease across the ring thickness as well as along its circumference.
  float arc=dot(direction,vec2(0.80,-0.60));
  float edge=smoothstep(0.86,1.17,radius);
  float t=smoothstep(0.0,1.0,0.27+0.28*arc+0.46*edge+0.036*swing);
  if (weights.x>0.0) {
    vec3 violet=ramp(vec3(0.88,0.10,1.0),vec3(0.93,0.15,1.0),vec3(0.385,0.075,1.0),t);
    color+=(gamutFit(violet,target)-base)*(0.82*weights.x*ring*midtones*halo);
  }
  if (weights.y>0.0) color+=(workingHalo(1.0,target,luminance,t)-base)*(weight*weights.y);
  if (weights.z>0.0) color+=(workingHalo(0.0,target,luminance,t)-base)*(weight*weights.z);
` : `  if (weights.x>0.0) color+=(hueAtLuminance(vec3(0.88,0.10,1.0),target)-base)*(0.82*weights.x*ring*midtones*halo);
  if (weights.y>0.0) color+=(workingHalo(1.0,target,luminance)-base)*(weight*weights.y);
  if (weights.z>0.0) color+=(workingHalo(0.0,target,luminance)-base)*(weight*weights.z);
`}  if (tremor>0.0) {
${gradient ? `    float localT=smoothstep(-0.19,0.19,radius-1.05+0.32*(direction.y+0.22));
    vec3 red=ramp(vec3(1.0,0.24,0.20),vec3(1.0,0.28,0.245),vec3(1.0,0.105,0.047),localT);
    color=mix(color,gamutFit(red,target),0.85*tremor*halo);
` : `    color=mix(color,hueAtLuminance(vec3(1.0,0.24,0.20),target),0.85*tremor*halo);
`}  }
  float amberWeight=clamp(0.92*scan+0.42*warn,0.0,1.0)*halo;
  if (amberWeight>0.0) {
${gradient ? `    float localT=smoothstep(-0.16,0.16,radius-1.02+0.35*(direction.y-sin(sweep)));
    vec3 gold=ramp(vec3(1.0,0.60,0.17),vec3(1.0,0.43,0.045),vec3(1.0,0.82,0.365),localT);
    color=mix(color,gamutFit(gold,target),amberWeight);
` : `    color=mix(color,hueAtLuminance(vec3(1.0,0.60,0.17),target),amberWeight);
`}  }
  float silverWeight=min(1.0,0.72*burst+0.65*done)*halo;
  if (silverWeight>0.0) {
    color=mix(color,hueAtLuminance(vec3(0.63,0.88,1.0),target),silverWeight);
  }
  pixel=radarPixel(vec4(color*c.a,c.a));
}`;
}

export const radarTextureFragment = composeFragment(false);
export const gradientTextureFragment = composeFragment(true);
