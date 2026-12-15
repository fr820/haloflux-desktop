import { primitiveVertex, primitiveFragment, textureVertex, textureFragment } from './shaders.mjs';
import { radarTextureFragment, gradientTextureFragment } from './radar-shader.mjs';

const floatsPerShape = 28;
const batchLimit = 32768;
const gradientLimit = 32;
const gradientStride = 36;
const unboundedClip = [-1e6, -1e6, 1e6, 1e6];
const noClipCircle = [0, 0, 0, 0];
const noStateWeights = new Float32Array(4);

function gpuCompile(gl, kind, source) {
  const shader = gl.createShader(kind);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const error = Error(gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    throw error;
  }
  return shader;
}

function gpuProgram(gl, vertex, fragment, names) {
  const vs = gpuCompile(gl, gl.VERTEX_SHADER, vertex);
  const fs = gpuCompile(gl, gl.FRAGMENT_SHADER, fragment);
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const error = Error(gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    throw error;
  }
  return { program, u: Object.fromEntries(names.map(name => [name, gl.getUniformLocation(program, name)])) };
}

export function makeGpuGaussian(sigma) {
  const radius = Math.min(16, Math.max(1, Math.ceil(3 * sigma)));
  const w = new Float32Array(17), o = new Float32Array(17);
  let total = 1;
  w[0] = 1;
  for (let i = 1; i <= radius; i++) {
    o[i] = i;
    w[i] = Math.exp(-i * i / (2 * sigma * sigma));
    total += 2 * w[i];
  }
  for (let i = 0; i <= radius; i++) w[i] /= total;
  return { radius, w, o };
}

export class HaloGpuDevice {
  constructor(gl) {
    this.gl = gl;
    this.shapes = new Float32Array(floatsPerShape * batchLimit);
    this.shapeCount = 0;
    this.gradients = new Float32Array(gradientStride * gradientLimit);
    this.gradientCount = 0;
    this.gradientMap = new Map();
    this.resources = new Map();
    this.kernels = new Map();
    this.stats = { allocations: 0, frameAllocations: 0, initialTextureUploads: 0, frameTextureUploads: 0,
      submittedFrames: 0, lastDrawCalls: 0, lastTargetBinds: 0, lastPrimitives: 0, lastBufferBytes: 0 };
    this.setup();
  }

  setup() {
    const gl = this.gl;
    this.current = undefined;
    this.blendMode = undefined;
    this.currentProgram = undefined;
    // Uniform values survive program switches but not WebGL context restoration.
    this.lastGradientStrength = undefined;
    this.primitive = gpuProgram(gl, primitiveVertex, primitiveFragment, ['uView', 'uGrad[0]']);
    this.blit = gpuProgram(gl, textureVertex, textureFragment, ['uView', 'uOrigin', 'uX', 'uY', 'uUv', 'uSampler', 'uBlurStep',
      'uTint', 'uClip', 'uClipCircle', 'uTapCount', 'uTextureMode', 'uBlurWeight[0]', 'uBlurOffset[0]']);
    // The identical Six program is essential at zero. A uniform branch in
    // the gradient program changed rounding on the measured D3D11 backend.
    this.radarBlit = gpuProgram(gl, textureVertex, radarTextureFragment,
      ['uView', 'uOrigin', 'uX', 'uY', 'uUv', 'uRadarMotion', 'uRadarRing', 'uRadarEnergy', 'uStateWeights']);
    this.gradientBlit = gpuProgram(gl, textureVertex, gradientTextureFragment,
      ['uView', 'uOrigin', 'uX', 'uY', 'uUv', 'uRadarMotion', 'uRadarRing', 'uRadarEnergy', 'uStateWeights', 'uGradientStrength']);
    this.primitiveVao = gl.createVertexArray();
    this.textureVao = gl.createVertexArray();
    this.shapeBuffer = gl.createBuffer();
    gl.bindVertexArray(this.primitiveVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shapeBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.shapes.byteLength, gl.DYNAMIC_DRAW);
    for (let i = 0; i < 7; i++) {
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, floatsPerShape * 4, i * 16);
      gl.enableVertexAttribArray(i);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(null);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.DITHER);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  }

  makeTarget(name, width, height) {
    if (this.inFrame) {
      this.stats.frameAllocations++;
      throw Error('GPU resource allocation during HALOFLUX render: ' + name);
    }
    this.stats.allocations++;
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteTexture(texture);
      gl.deleteFramebuffer(framebuffer);
      throw Error('Incomplete HALOFLUX framebuffer: ' + name);
    }
    this.current = undefined;
    this.resources.set(name, { framebuffer, texture, width, height });
  }

  surface(name, width, height) {
    this.flush();
    const old = this.resources.get(name);
    if (!old || old.width !== width || old.height !== height) {
      if (old) {
        this.gl.deleteTexture(old.texture);
        this.gl.deleteFramebuffer(old.framebuffer);
      }
      this.makeTarget(name, width, height);
    }
    return { name, width, height, left: 0, top: 0 };
  }

  uploadGlyphs(image) {
    if (this.inFrame) {
      this.stats.frameTextureUploads++;
      throw Error('Glyph texture updates are limited to initialization');
    }
    const gl = this.gl;
    const target = this.resources.get('glyphs');
    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    this.stats.initialTextureUploads++;
  }

  bind(target) {
    if (target === this.current) return;
    const gl = this.gl;
    const resource = this.resources.get(target.name);
    const height = resource?.height ?? target.height;
    const x = target.left;
    const y = height - target.top - target.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, resource?.framebuffer ?? null);
    gl.viewport(x, y, target.width, target.height);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x, y, target.width, target.height);
    this.current = target;
    if (this.inFrame) this.stats.lastTargetBinds++;
  }

  blend(operation) {
    if (operation === this.blendMode) return;
    const gl = this.gl;
    if (operation === 'replace') gl.disable(gl.BLEND);
    else {
      gl.enable(gl.BLEND);
      if (operation === 'lighter') gl.blendFunc(gl.ONE, gl.ONE);
      else if (operation === 'destination-out') gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
      else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    this.blendMode = operation;
  }

  clear(target, rect) {
    this.flush();
    this.bind(target);
    const gl = this.gl;
    if (rect) {
      const resource = this.resources.get(target.name);
      const [x, y, w, h] = rect;
      gl.scissor(target.left + x, (resource?.height ?? target.height) - target.top - y - h, w, h);
    }
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (rect) {
      this.current = undefined;
      this.bind(target);
    }
  }

  startBatch(target, operation) {
    if (this.batchTarget !== target || this.batchBlend !== operation) {
      this.flush();
      this.batchTarget = target;
      this.batchBlend = operation;
    }
  }

  gradient(descriptor) {
    if (!descriptor) return -1;
    const known = this.gradientMap.get(descriptor);
    if (known !== undefined) return known;
    if (this.gradientCount === gradientLimit) this.flush();
    const index = this.gradientCount++;
    this.gradientMap.set(descriptor, index);
    this.gradients.set(descriptor.values, index * gradientStride);
    return index;
  }

  shape(cx, cy, ux, uy, vx, vy, extentX, extentY, kind, x, y, inner, color, clip, circle, gradient) {
    if (this.shapeCount >= batchLimit) this.flush();
    const id = this.gradient(gradient);
    const buffer = this.shapes;
    let i = this.shapeCount++ * floatsPerShape;
    buffer[i++] = cx; buffer[i++] = cy; buffer[i++] = ux; buffer[i++] = uy;
    buffer[i++] = vx; buffer[i++] = vy; buffer[i++] = extentX; buffer[i++] = extentY;
    buffer[i++] = kind; buffer[i++] = x; buffer[i++] = y; buffer[i++] = inner;
    buffer.set(color, i); i += 4;
    buffer.set(clip ?? unboundedClip, i); i += 4;
    buffer.set(circle ?? noClipCircle, i); i += 4;
    buffer[i++] = id; buffer[i++] = 0; buffer[i++] = 0; buffer[i++] = 0;
  }

  flush() {
    if (!this.shapeCount) return;
    const gl = this.gl, { program, u } = this.primitive;
    const target = this.batchTarget;
    this.bind(target);
    this.blend(this.batchBlend);
    if (this.currentProgram !== program) {
      gl.useProgram(program);
      this.currentProgram = program;
    }
    gl.bindVertexArray(this.primitiveVao);
    gl.uniform2f(u.uView, target.width, target.height);
    if (this.gradientCount) gl.uniform4fv(u['uGrad[0]'], this.gradients, 0, gradientStride * this.gradientCount);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.shapeBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.shapes, 0, floatsPerShape * this.shapeCount);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.shapeCount);
    if (this.inFrame) {
      this.stats.lastDrawCalls++;
      this.stats.lastPrimitives += this.shapeCount;
      this.stats.lastBufferBytes += floatsPerShape * 4 * this.shapeCount;
    }
    this.shapeCount = 0;
    this.gradientCount = 0;
    this.gradientMap.clear();
  }

  texture(source, target, quad, operation, tint, clip, circle, mode = 0, blur = null) {
    this.flush();
    this.bind(target);
    this.blend(operation);
    const gl = this.gl, { program, u } = this.blit;
    const resource = this.resources.get(source.name);
    if (this.resources.get(target.name) === resource) throw Error('GPU layer texture feedback: ' + source.name);
    if (this.currentProgram !== program) {
      gl.useProgram(program);
      this.currentProgram = program;
    }
    gl.bindVertexArray(this.textureVao);
    gl.bindTexture(gl.TEXTURE_2D, resource.texture);
    gl.uniform2f(u.uView, target.width, target.height);
    gl.uniform2f(u.uOrigin, quad[0], quad[1]);
    gl.uniform2f(u.uX, quad[2], quad[3]);
    gl.uniform2f(u.uY, quad[4], quad[5]);
    gl.uniform4f(u.uUv, source.left / resource.width, 1 - source.top / resource.height,
      (source.left + source.width) / resource.width, 1 - (source.top + source.height) / resource.height);
    gl.uniform4fv(u.uTint, tint);
    gl.uniform4fv(u.uClip, clip ?? unboundedClip);
    gl.uniform4fv(u.uClipCircle, circle ?? noClipCircle);
    gl.uniform1i(u.uTextureMode, mode);
    gl.uniform1i(u.uTapCount, blur ? blur.kernel.radius : 0);
    if (blur) {
      gl.uniform2f(u.uBlurStep, blur.dx, blur.dy);
      gl.uniform1fv(u['uBlurWeight[0]'], blur.kernel.w);
      gl.uniform1fv(u['uBlurOffset[0]'], blur.kernel.o);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    if (this.inFrame) this.stats.lastDrawCalls++;
  }

  radarComposite(source, target, motion, ring, energy, weights, gradientStrength = 0) {
    this.flush();
    this.bind(target);
    this.blend('replace');
    const gl = this.gl, { program, u } = gradientStrength > 0 ? this.gradientBlit : this.radarBlit;
    if (this.currentProgram !== program) {
      gl.useProgram(program);
      this.currentProgram = program;
    }
    gl.bindVertexArray(this.textureVao);
    gl.bindTexture(gl.TEXTURE_2D, this.resources.get(source.name).texture);
    gl.uniform2f(u.uView, target.width, target.height);
    gl.uniform2f(u.uOrigin, 0, 0);
    gl.uniform2f(u.uX, source.width, 0);
    gl.uniform2f(u.uY, 0, source.height);
    gl.uniform4f(u.uUv, 0, 1, 1, 0);
    gl.uniform4fv(u.uRadarMotion, motion);
    gl.uniform4fv(u.uRadarRing, ring);
    gl.uniform4fv(u.uRadarEnergy, energy);
    gl.uniform4fv(u.uStateWeights, weights ?? noStateWeights);
    if (gradientStrength > 0 && this.lastGradientStrength !== gradientStrength) {
      gl.uniform1f(u.uGradientStrength, gradientStrength);
      this.lastGradientStrength = gradientStrength;
    }
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    if (this.inFrame) this.stats.lastDrawCalls++;
  }

  gaussian(sigma) {
    if (!this.kernels.has(sigma)) this.kernels.set(sigma, makeGpuGaussian(sigma));
    return this.kernels.get(sigma);
  }

  startFrame() {
    this.inFrame = true;
    this.stats.lastDrawCalls = this.stats.lastTargetBinds = this.stats.lastPrimitives = this.stats.lastBufferBytes = 0;
  }

  completeFrame() {
    this.flush();
    this.inFrame = false;
    this.stats.submittedFrames++;
  }

  contextLost() {
    this.resources.clear();
    this.shapeCount = this.gradientCount = 0;
    this.gradientMap.clear();
    this.inFrame = false;
    this.current = this.currentProgram = this.blendMode = this.batchTarget = this.batchBlend = undefined;
  }

  dispose() {
    const gl = this.gl;
    for (const resource of this.resources.values()) {
      gl.deleteFramebuffer(resource.framebuffer);
      gl.deleteTexture(resource.texture);
    }
    this.resources.clear();
    gl.deleteVertexArray(this.primitiveVao);
    gl.deleteVertexArray(this.textureVao);
    gl.deleteBuffer(this.shapeBuffer);
    gl.deleteProgram(this.primitive.program);
    gl.deleteProgram(this.blit.program);
    gl.deleteProgram(this.radarBlit.program);
    gl.deleteProgram(this.gradientBlit.program);
  }
}
