export const primitiveVertex = `#version 300 es
precision highp float;
layout(location=0) in vec4 aBasis;
layout(location=1) in vec4 aSide;
layout(location=2) in vec4 aShape;
layout(location=3) in vec4 aColor;
layout(location=4) in vec4 aClip;
layout(location=5) in vec4 aCircle;
layout(location=6) in vec4 aMaterial;
uniform vec2 uView;
out vec2 vLocal;
out vec2 vPixel;
flat out vec4 vShape;
flat out vec4 vColor;
flat out vec4 vClip;
flat out vec4 vCircle;
flat out int vGradient;
const vec2 corners[6] = vec2[6](vec2(-1,-1),vec2(1,-1),vec2(-1,1),vec2(-1,1),vec2(1,-1),vec2(1,1));
void main() {
  vec2 corner=corners[gl_VertexID];
  vLocal=corner*aSide.zw;
  vPixel=aBasis.xy+aBasis.zw*vLocal.x+aSide.xy*vLocal.y;
  gl_Position=vec4(vPixel/uView*vec2(2,-2)+vec2(-1,1),0,1);
  vShape=aShape; vColor=aColor;vClip=aClip;vCircle=aCircle;vGradient=int(aMaterial.x);
}`;

export const primitiveFragment = `#version 300 es
precision highp float;
precision highp int;
in vec2 vLocal;
in vec2 vPixel;
flat in vec4 vShape;
flat in vec4 vColor;
flat in vec4 vClip;
flat in vec4 vCircle;
flat in int vGradient;
uniform vec4 uGrad[288];
out vec4 pixel;

float cover(float inside) { return clamp(inside+0.5,0.0,1.0); }
float intervalCoverage(float center,float halfExtent,float pixelWidth) {
  float halfPixel=pixelWidth*0.5;
  return clamp((min(center+halfPixel,halfExtent)-max(center-halfPixel,-halfExtent))/pixelWidth,0.0,1.0);
}
float clipCoverage() {
  float border=min(min(vPixel.x-vClip.x,vClip.z-vPixel.x),min(vPixel.y-vClip.y,vClip.w-vPixel.y));
  float mask=cover(border);
  if(vCircle.z>0.0) mask*=cover((1.0-length((vPixel-vCircle.xy)/vCircle.zw))*min(vCircle.z,vCircle.w));
  return mask;
}
vec4 colorAt() {
  if(vGradient<0) return vColor;
  int i=vGradient*9;
  vec4 a=uGrad[i],b=uGrad[i+1],c=uGrad[i+2],p=uGrad[i+3];
  vec2 local=vec2(dot(vec3(vPixel,1),a.xyz),dot(vec3(vPixel,1),b.xyz));
  float t=clamp((length(local-c.xy)-a.w)*b.w,0.0,1.0);
  vec4 col=uGrad[i+4];
  if(t>=p.y) col=mix(uGrad[i+5],uGrad[i+6],clamp((t-p.y)/max(0.00001,p.z-p.y),0.0,1.0));
  else col=mix(col,uGrad[i+5],clamp((t-p.x)/max(0.00001,p.y-p.x),0.0,1.0));
  if(t>=p.z) col=mix(uGrad[i+6],uGrad[i+7],clamp((t-p.z)/max(0.00001,p.w-p.z),0.0,1.0));
  if(t>p.w) col=mix(uGrad[i+7],uGrad[i+8],clamp((t-p.w)/max(0.00001,c.z-p.w),0.0,1.0));
  return vec4(col.rgb*col.a,col.a)*vColor.a;
}
void main(){
  float edge;
  vec2 pixelWidth=max(fwidth(vLocal),vec2(0.00001));
  if(vShape.x<0.5){
    edge=intervalCoverage(vLocal.x,vShape.y,pixelWidth.x)*intervalCoverage(vLocal.y,vShape.z,pixelWidth.y);
  }else if(vShape.x<1.5){
    edge=cover(vShape.z-length(vec2(max(0.0,abs(vLocal.x)-vShape.y),vLocal.y)));
    if(abs(vLocal.x)<vShape.y) edge=intervalCoverage(vLocal.y,vShape.z,pixelWidth.y);
  }else if(vShape.x<2.5){
    float r=length(vLocal/vShape.yz);
    float unit=min(vShape.y,vShape.z);
    edge=cover((1.0-r)*unit);
    if(vShape.w>0.0) edge=max(0.0,edge-cover((vShape.w-r)*unit));
  }else{
    vec2 p=vLocal/2.0+0.5;
    float d=min(min(p.x,p.y),1.0-p.x-p.y);
    edge=clamp(d/max(fwidth(d),0.000001)+0.5,0.0,1.0);
  }
  pixel=colorAt()*(edge*clipCoverage());
}`;

export const textureVertex = `#version 300 es
precision highp float;
uniform vec2 uView,uOrigin,uX,uY;
uniform vec4 uUv;
out vec2 uv;
out vec2 vPixel;
const vec2 corners[6]=vec2[6](vec2(0,0),vec2(1,0),vec2(0,1),vec2(0,1),vec2(1,0),vec2(1,1));
void main(){vec2 p=corners[gl_VertexID];vPixel=uOrigin+p.x*uX+p.y*uY;
gl_Position=vec4(vPixel/uView*vec2(2,-2)+vec2(-1,1),0,1);uv=mix(uUv.xy,uUv.zw,p);}`;

export const textureFragment = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSampler;
uniform vec2 uBlurStep;
uniform vec4 uTint;
uniform vec4 uClip,uClipCircle;
uniform int uTapCount,uTextureMode;
uniform float uBlurWeight[17],uBlurOffset[17];
in vec2 uv;
in vec2 vPixel;
out vec4 pixel;
void main(){
  vec4 c=texture(uSampler,uv);
  if(uTapCount>0){
    c*=uBlurWeight[0];
    for(int i=1;i<=16;i++){
      if(i>uTapCount)break;
      vec2 d=uBlurStep*uBlurOffset[i];
      c+=(texture(uSampler,uv+d)+texture(uSampler,uv-d))*uBlurWeight[i];
    }
  }
  if(uTextureMode==1) c=vec4(c.a);
  c*=uTint;
  if(uTextureMode==2){
    uvec2 xy=uvec2(gl_FragCoord.xy);
    uint n=(xy.x*1973u+xy.y*9277u)*1103515245u;
    n^=n>>16u;
    c.rgb=clamp(c.rgb+vec3((float(n&255u)/255.0-0.5)*1.25/255.0),0.0,1.0);
  }
  float border=min(min(vPixel.x-uClip.x,uClip.z-vPixel.x),min(vPixel.y-uClip.y,uClip.w-vPixel.y));
  float mask=clamp(border+0.5,0.0,1.0);
  if(uClipCircle.z>0.0) mask*=clamp((1.0-length((vPixel-uClipCircle.xy)/uClipCircle.zw))*min(uClipCircle.z,uClipCircle.w)+0.5,0.0,1.0);
  pixel=c*mask;
}`;
