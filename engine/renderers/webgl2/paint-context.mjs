import { GpuPath, multiplyAffine, transformPoint, invertAffine, triangulateFill } from './path.mjs';

const haloWhite = [1, 1, 1, 1];
const haloIdentity = [1, 0, 0, 1, 0, 0];
const inverse255 = 1 / 255;
const haloColorMemo = new Map();
const rgbaCss = /^rgba?\(([\s,0-9.+eE-]+)\)$/;

function parseHaloColor(css) {
  if (css === 'transparent') return [0, 0, 0, 0];
  if (css[0] === '#') {
    if (haloColorMemo.has(css)) return haloColorMemo.get(css);
    const raw = css.slice(1);
    const rgb = parseInt(raw.length === 3 ? [...raw].map(c => c + c).join('') : raw, 16);
    const color = [(rgb >> 16 & 255) * inverse255, (rgb >> 8 & 255) * inverse255, (rgb & 255) * inverse255, 1];
    haloColorMemo.set(css, color);
    return color;
  }
  const match = rgbaCss.exec(css);
  if (!match) throw Error('Unsupported HALOFLUX paint color: ' + css);
  const [r, g, b, a = 1] = match[1].split(',').map(Number);
  return [r * inverse255, g * inverse255, b * inverse255, Math.min(1, Math.max(0, a))];
}

class HaloRadialGradient {
  constructor(x0, y0, r0, x1, y1, r1) {
    if (x0 !== x1 || y0 !== y1) throw Error('Expected a concentric HALOFLUX gradient');
    this.geometry = [x0, y0, r0, r1];
    this.stops = [];
    this.materials = new WeakMap();
  }

  addColorStop(position, color) {
    this.stops.push([position, parseHaloColor(color)]);
    this.stops.sort((left, right) => left[0] - right[0]);
    this.materials = new WeakMap();
  }

  material(matrix) {
    const cached = this.materials.get(matrix);
    if (cached) return cached;
    const inverse = invertAffine(matrix);
    if (!inverse || !this.stops.length || this.stops.length > 5) throw Error('Invalid HALOFLUX radial gradient');
    const [a, b, c, d, e, f] = inverse;
    const [x, y, inner, outer] = this.geometry;
    const uniform = new Float32Array(36);
    uniform.set([a, c, e, inner, b, d, f, 1 / (outer - inner), x, y, 1, 0]);
    const last = this.stops.at(-1);
    for (let i = 0; i < 5; i++) {
      const [position, rgba] = this.stops[i] ?? [1, last[1]];
      uniform[i < 4 ? 12 + i : 10] = position;
      uniform.set(rgba, 16 + i * 4);
    }
    const descriptor = { values: uniform };
    this.materials.set(matrix, descriptor);
    return descriptor;
  }
}

export class HaloPaintContext {
  constructor(device, target, backend) {
    this.device = device;
    this.canvas = target;
    this.backend = backend;
    this.reset();
  }

  reset() {
    this.matrix = haloIdentity;
    this.globalAlpha = 1;
    this.globalCompositeOperation = 'source-over';
    this.lineWidth = 1;
    this.lineCap = 'butt';
    this.fillStyle = '#000';
    this.strokeStyle = '#000';
    this.filter = 'none';
    this.font = '10px monospace';
    this.textAlign = 'start';
    this.textBaseline = 'alphabetic';
    this.bounds = this.circle = null;
    this.stack = [];
    this.beginPath();
  }

  save() {
    this.stack.push({ matrix: this.matrix, globalAlpha: this.globalAlpha, globalCompositeOperation: this.globalCompositeOperation,
      lineWidth: this.lineWidth, lineCap: this.lineCap, fillStyle: this.fillStyle, strokeStyle: this.strokeStyle,
      filter: this.filter, font: this.font, textAlign: this.textAlign, textBaseline: this.textBaseline,
      bounds: this.bounds, circle: this.circle });
  }

  restore() { if (this.stack.length) Object.assign(this, this.stack.pop()); }
  setTransform(...matrix) { this.matrix = matrix; }
  translate(x, y) { this.matrix = multiplyAffine(this.matrix, [1, 0, 0, 1, x, y]); }
  scale(x, y) { this.matrix = multiplyAffine(this.matrix, [x, 0, 0, y, 0, 0]); }
  rotate(angle) {
    const cos = Math.cos(angle), sin = Math.sin(angle);
    this.matrix = multiplyAffine(this.matrix, [cos, sin, -sin, cos, 0, 0]);
  }

  // Delay allocation of GpuPath until a non-linear operation actually needs it.
  // A command is [move/line, x, y]. Coordinates stay in binary64.
  beginPath() {
    this.nativePath = null;
    this.used = 0;
    this.segmentMatrix = null;
    this.points ??= new Float64Array(48);
    this.segments ??= new Float64Array(40);
  }

  get path() {
    if (!this.nativePath) {
      const path = new GpuPath();
      for (let i = 0; i < this.used; i += 3) {
        if (this.points[i]) path.lineTo(this.points[i + 1], this.points[i + 2]);
        else path.moveTo(this.points[i + 1], this.points[i + 2]);
      }
      this.nativePath = path;
    }
    return this.nativePath;
  }

  addPoint(line, x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (this.nativePath || this.used >= 3 * 32768) {
      if (line) this.path.lineTo(x, y);
      else this.path.moveTo(x, y);
      return;
    }
    const i = this.used;
    if (line && i && Math.abs(this.points[i - 2] - x) <= 1e-9 && Math.abs(this.points[i - 1] - y) <= 1e-9) return;
    if (i === this.points.length) {
      const next = new Float64Array(i * 2);
      next.set(this.points);
      this.points = next;
    }
    this.points[i] = i && line ? 1 : 0;
    this.points[i + 1] = x;
    this.points[i + 2] = y;
    this.used += 3;
    this.segmentMatrix = null;
  }

  moveTo(x, y) { this.addPoint(false, x, y); }
  lineTo(x, y) { this.addPoint(true, x, y); }

  prepareSegments() {
    // All transforms assign a new matrix; save/restore retain immutable values.
    if (this.segmentMatrix === this.matrix) return;
    const [a,b,c,d,e,f] = this.matrix;
    const p = this.points;
    let px = 0, py = 0, count = 0;
    if (this.segments.length < (this.used / 3 - 1) * 5)
      this.segments = new Float64Array(this.points.length / 3 * 5);
    const dst = this.segments;
    for (let i = 0; i < this.used; i += 3) {
      const nx = p[i+1] * a + p[i+2] * c + e, ny = p[i+1] * b + p[i+2] * d + f;
      if (p[i]) {
        const dx = nx - px, dy = ny - py, len = Math.hypot(dx, dy);
        if (len > 1e-8) {
          dst[count++] = (px + nx) / 2;
          dst[count++] = (py + ny) / 2;
          dst[count++] = dx / len;
          dst[count++] = dy / len;
          dst[count++] = len / 2;
        }
      }
      px = nx; py = ny;
    }
    this.segmentMatrix = this.matrix;
    this.segmentLength = count;
  }
  rect(x, y, w, h) { this.path.rect(x, y, w, h); }
  arc(x, y, r, begin, end, backwards) { this.path.arc(x, y, r, begin, end, backwards); }
  quadraticCurveTo(cpx, cpy, x, y) { this.path.quadraticCurveTo(cpx, cpy, x, y); }
  bezierCurveTo(...values) { this.path.bezierCurveTo(...values); }
  closePath() { this.path.closePath(); }

  createRadialGradient(...geometry) { return new HaloRadialGradient(...geometry); }

  paint(style = this.fillStyle) {
    if (style instanceof HaloRadialGradient) return [[0, 0, 0, this.globalAlpha], style.material(this.matrix)];
    const [r, g, b, a] = parseHaloColor(style);
    const alpha = a * this.globalAlpha;
    return [[r * alpha, g * alpha, b * alpha, alpha], null];
  }

  quad(x, y, w, h) {
    const m = this.matrix;
    const [px, py] = transformPoint(m, x, y);
    return [px, py, m[0] * w, m[1] * w, m[2] * h, m[3] * h];
  }

  emit(method, args) {
    if (this.backend.replayable?.(this.canvas)) this.backend.record(this.canvas, [method, args]);
    this.device[method](...args);
  }

  startShapes() {
    const target = this.canvas, blend = this.globalCompositeOperation;
    if (target.name === 'trail' && this.backend.trail?.()?.start(target, blend)) {
      this.device.startBatch(target, blend);
    } else this.emit('startBatch', [target, blend]);
  }

  shape(cx, cy, ux, uy, vx, vy, hx, hy, kind, x, y, inner, color, gradient) {
    const target = this.canvas;
    const dx = Math.abs(ux * hx) + Math.abs(vx * hy), dy = Math.abs(uy * hx) + Math.abs(vy * hy);
    if (cx + dx <= 0 || cy + dy <= 0 || cx - dx >= target.width || cy - dy >= target.height) return;
    if (!color[3]) return;
    const packed = target.name === 'trail' && !this.bounds && !this.circle && !gradient &&
      this.backend.trail?.()?.add(cx,cy,ux,uy,vx,vy,hx,hy,kind,x,y,inner,color);
    if (!packed && this.backend.replayable?.(target)) {
      this.backend.record(target, ['shape', [cx, cy, ux, uy, vx, vy, hx, hy, kind, x, y, inner, color, this.bounds, this.circle, gradient]]);
    }
    this.device.shape(cx, cy, ux, uy, vx, vy, hx, hy, kind, x, y, inner, color, this.bounds, this.circle, gradient);
  }

  fillRect(x, y, w, h) {
    if (!w || !h) return;
    const [color, gradient] = this.paint();
    const [a, b, c, d] = this.matrix;
    const [cx, cy] = transformPoint(this.matrix, x + w / 2, y + h / 2);
    const sx = Math.hypot(a, b), sy = Math.hypot(c, d);
    if (!sx || !sy) return;
    const hx = Math.abs(w * sx) / 2, hy = Math.abs(h * sy) / 2;
    this.startShapes();
    this.shape(cx, cy, a / sx, b / sx, c / sy, d / sy, hx + 0.72, hy + 0.72, 0, hx, hy, 0, color, gradient);
  }

  clearRect(x, y, w, h) {
    const [px, py, ax, ay, bx, by] = this.quad(x, y, w, h);
    if (Math.abs(ay) > 1e-8 || Math.abs(bx) > 1e-8) throw Error('Rotated HALOFLUX clearRect');
    const x0 = Math.max(0, Math.floor(Math.min(px, px + ax))), y0 = Math.max(0, Math.floor(Math.min(py, py + by)));
    const x1 = Math.min(this.canvas.width, Math.ceil(Math.max(px, px + ax)));
    const y1 = Math.min(this.canvas.height, Math.ceil(Math.max(py, py + by)));
    if (x1 <= x0 || y1 <= y0) return;
    const full = x0 === 0 && y0 === 0 && x1 === this.canvas.width && y1 === this.canvas.height;
    this.emit('clear', [this.canvas, full ? null : [x0, y0, x1 - x0, y1 - y0]]);
  }

  clip() {
    const arcs = this.path.arcs;
    const [a, b, c, d] = this.matrix;
    if (arcs.length === 1 && Math.abs(arcs[0].end - arcs[0].start) >= 2 * Math.PI - 1e-7) {
      const { x, y, r } = arcs[0];
      const [cx, cy] = transformPoint(this.matrix, x, y);
      this.circle = [cx, cy, r * Math.hypot(a, c), r * Math.hypot(b, d)];
      return;
    }
    const points = this.path.subpaths.find(path => path.closed)?.points;
    if (points?.length !== 8 || Math.abs(b) > 1e-8 || Math.abs(c) > 1e-8) throw Error('Unsupported HALOFLUX clip');
    const [x0, y0] = transformPoint(this.matrix, points[0], points[1]);
    const [x1, y1] = transformPoint(this.matrix, points[4], points[5]);
    const bounds = this.bounds ?? [0, 0, this.canvas.width, this.canvas.height];
    this.bounds = [Math.max(bounds[0], Math.min(x0, x1)), Math.max(bounds[1], Math.min(y0, y1)),
      Math.min(bounds[2], Math.max(x0, x1)), Math.min(bounds[3], Math.max(y0, y1))];
  }

  ring(arc, outer, inner, color, gradient) {
    if (outer <= 0) return;
    const [a, b, c, d] = this.matrix;
    const [cx, cy] = transformPoint(this.matrix, arc.x, arc.y);
    const sx = Math.hypot(a, b), sy = Math.hypot(c, d);
    const rx = outer * sx, ry = outer * sy;
    this.shape(cx, cy, a / sx, b / sx, c / sy, d / sy, rx + 0.65, ry + 0.65, 2, rx, ry, inner / outer, color, gradient);
  }

  fill(path = this.path, rule = 'nonzero') {
    if (typeof path === 'string') { rule = path; path = this.path; }
    const [color, gradient] = this.paint();
    this.startShapes();
    const arcs = path.arcs;
    if (arcs.length && arcs.length <= 2 && arcs.every(arc => Math.abs(arc.end - arc.start) >= 2 * Math.PI - 1e-7) &&
        arcs.every(arc => arc.x === arcs[0].x && arc.y === arcs[0].y)) {
      const [outer, inner] = [...arcs].sort((a, b) => b.r - a.r);
      this.ring(outer, outer.r, inner && (rule === 'evenodd' || inner.ccw !== outer.ccw) ? inner.r : 0, color, gradient);
      return;
    }
    const tris = triangulateFill(path.subpaths, rule);
    for (let i = 0; i < tris.length; i += 6) {
      const [x0, y0] = transformPoint(this.matrix, tris[i], tris[i + 1]);
      const [x1, y1] = transformPoint(this.matrix, tris[i + 2], tris[i + 3]);
      const [x2, y2] = transformPoint(this.matrix, tris[i + 4], tris[i + 5]);
      const ux = (x1 - x0) / 2, uy = (y1 - y0) / 2, vx = (x2 - x0) / 2, vy = (y2 - y0) / 2;
      this.shape(x0 + ux + vx, y0 + uy + vy, ux, uy, vx, vy, 1.05, 1.05, 3, 0, 0, 0, color, gradient);
    }
  }

  stroke(path = this.nativePath) {
    const [color, gradient] = this.paint(this.strokeStyle);
    if (!color[3]) return;
    const [a, b, c, d, e, f] = this.matrix;
    const width = this.lineWidth * Math.sqrt(Math.abs(a * d - b * c)) / 2;
    if (!width) return;
    const round = this.lineCap === 'round', square = this.lineCap === 'square';
    this.startShapes();
    if (!path) {
      this.prepareSegments();
      const s = this.segments;
      for (let j = 0; j < this.segmentLength; j += 5) {
        const ux = s[j + 2], uy = s[j + 3], half = s[j + 4] + (square ? width : 0);
        this.shape(s[j], s[j + 1], ux, uy, -uy, ux, half + (round ? width : 0) + 0.72,
          width + 0.72, round ? 1 : 0, half, width, 0, color, gradient);
      }
      return;
    }
    const arcs = path.arcs;
    if (arcs.length === 1 && Math.abs(arcs[0].end - arcs[0].start) >= 2 * Math.PI - 1e-7) {
      const arc = arcs[0];
      this.ring(arc, arc.r + this.lineWidth / 2, Math.max(0, arc.r - this.lineWidth / 2), color, gradient);
      return;
    }
    for (const { points, closed } of path.subpaths) {
      let px = points[0] * a + points[1] * c + e, py = points[0] * b + points[1] * d + f;
      for (let i = 2; i < points.length + (closed ? 2 : 0); i += 2) {
        const index = i % points.length;
        const nx = points[index] * a + points[index + 1] * c + e;
        const ny = points[index] * b + points[index + 1] * d + f;
        const dx = nx - px, dy = ny - py, len = Math.hypot(dx, dy);
        if (len > 1e-8) {
          const half = len / 2 + (square ? width : 0), ux = dx / len, uy = dy / len;
          this.shape((px + nx) / 2, (py + ny) / 2, ux, uy, -uy, ux, half + (round ? width : 0) + 0.72,
            width + 0.72, round ? 1 : 0, half, width, 0, color, gradient);
        }
        px = nx; py = ny;
      }
    }
  }

  drawImage(source, x, y, w = source.width, h = source.height) {
    const quad = this.quad(x, y, w, h);
    const opacity = this.globalAlpha;
    const tint = opacity === 1 ? haloWhite : [opacity, opacity, opacity, opacity];
    const blend = this.globalCompositeOperation;
    if (this.filter !== 'none') {
      const sigma = Number(/^blur\(([0-9.]+)px\)$/.exec(this.filter)?.[1]);
      if (sigma > 0) {
        this.backend.blur(source, this.canvas, quad, blend, tint, this.bounds, this.circle, sigma);
        return;
      }
    }
    this.emit('texture', [source, this.canvas, quad, blend, tint, this.bounds, this.circle]);
  }

  fillText(text, x, y) { this.backend.text(this, String(text), x, y); }
}
