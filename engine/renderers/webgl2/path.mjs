const GPU_PATH_TAU = Math.PI * 2;
const GPU_PATH_EPSILON = 1e-9;

// Canvas affine order [a, b, c, d, e, f], with m applied after n.
export function multiplyAffine(m, n) {
  const [a, b, c, d, e, f] = m, [p, q, r, s, t, u] = n;
  return [a * p + c * q, b * p + d * q, a * r + c * s, b * r + d * s,
    a * t + c * u + e, b * t + d * u + f];
}

export function transformPoint(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export function invertAffine(m) {
  const [a, b, c, d, e, f] = m;
  const determinant = a * d - b * c;
  if (!Number.isFinite(determinant) || determinant === 0) return null;
  const inverse = [d / determinant, -b / determinant, -c / determinant, a / determinant,
    (c * f - d * e) / determinant, (b * e - a * f) / determinant];
  return inverse.every(Number.isFinite) ? inverse : null;
}

function samePathPoint(ax, ay, bx, by) {
  return Math.abs(ax - bx) <= GPU_PATH_EPSILON && Math.abs(ay - by) <= GPU_PATH_EPSILON;
}

function appendPathPoint(points, x, y) {
  const n = points.length;
  if (!n || !samePathPoint(points[n - 2], points[n - 1], x, y)) points.push(x, y);
}

function distanceToChordSquared(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const denom = dx * dx + dy * dy;
  const offsetX = px - ax, offsetY = py - ay;
  const t = denom ? Math.max(0, Math.min(1, (offsetX * dx + offsetY * dy) / denom)) : 0;
  return (offsetX - t * dx) ** 2 + (offsetY - t * dy) ** 2;
}

function subdivideQuadratic(out, x0, y0, x1, y1, x2, y2, toleranceSquared, depth) {
  if (depth === 0 || distanceToChordSquared(x1, y1, x0, y0, x2, y2) <= toleranceSquared) {
    appendPathPoint(out, x2, y2);
    return;
  }
  const ax = (x0 + x1) / 2, ay = (y0 + y1) / 2;
  const bx = (x1 + x2) / 2, by = (y1 + y2) / 2;
  const mx = (ax + bx) / 2, my = (ay + by) / 2;
  subdivideQuadratic(out, x0, y0, ax, ay, mx, my, toleranceSquared, depth - 1);
  subdivideQuadratic(out, mx, my, bx, by, x2, y2, toleranceSquared, depth - 1);
}

function subdivideCubic(out, x0, y0, x1, y1, x2, y2, x3, y3, toleranceSquared, depth) {
  if (depth === 0 || Math.max(distanceToChordSquared(x1, y1, x0, y0, x3, y3),
    distanceToChordSquared(x2, y2, x0, y0, x3, y3)) <= toleranceSquared) {
    appendPathPoint(out, x3, y3);
    return;
  }
  const ax = (x0 + x1) / 2, ay = (y0 + y1) / 2;
  const bx = (x1 + x2) / 2, by = (y1 + y2) / 2;
  const cx = (x2 + x3) / 2, cy = (y2 + y3) / 2;
  const dx = (ax + bx) / 2, dy = (ay + by) / 2;
  const ex = (bx + cx) / 2, ey = (by + cy) / 2;
  const mx = (dx + ex) / 2, my = (dy + ey) / 2;
  subdivideCubic(out, x0, y0, ax, ay, dx, dy, mx, my, toleranceSquared, depth - 1);
  subdivideCubic(out, mx, my, ex, ey, cx, cy, x3, y3, toleranceSquared, depth - 1);
}

function canvasSweep(start, end, ccw) {
  const span = end - start;
  if (span === 0) return 0;
  if (!ccw && span >= GPU_PATH_TAU) return GPU_PATH_TAU;
  if (ccw && span <= -GPU_PATH_TAU) return -GPU_PATH_TAU;
  // Chromium also preserves a full circumference when the requested direction
  // is opposite a nonzero whole turn. HALOFLUX uses this for its inner rims.
  if (!ccw && span < 0) return GPU_PATH_TAU - (-span % GPU_PATH_TAU);
  if (ccw && span > 0) return -(GPU_PATH_TAU - (span % GPU_PATH_TAU));
  return span;
}

function fullPathArc(arc) {
  return Math.abs(Math.abs(arc.end - arc.start) - GPU_PATH_TAU) <= GPU_PATH_EPSILON;
}

// Path coordinates stay in caller space. The painter supplies the current
// affine transform and can consume pure arc metadata without flattening.
export class GpuPath {
  #subpaths = [];
  #arcs = [];
  #queuedArcs = [];
  #mixed = false;
  #lastArc = null;

  constructor(flatness = 0.18) {
    this.flatness = Number.isFinite(flatness) && flatness > 0 ? flatness : 0.18;
  }

  get subpaths() {
    this.#flattenArcs();
    return this.#subpaths;
  }

  get pureArcs() { return this.#arcs.length > 0 && !this.#mixed; }
  get arcs() { return this.pureArcs ? this.#arcs : []; }

  #newSubpath(x, y) {
    const points = [x, y];
    this.#subpaths.push({ points, closed: false });
    return points;
  }

  #currentPoints() { return this.#subpaths.at(-1)?.points; }

  #flattenArcs() {
    if (!this.#queuedArcs.length) return;
    for (const arc of this.#queuedArcs) {
      const { x, y, r, start, end } = arc;
      const sx = x + r * Math.cos(start), sy = y + r * Math.sin(start);
      const points = this.#currentPoints() ?? this.#newSubpath(sx, sy);
      appendPathPoint(points, sx, sy);
      const span = end - start;
      const step = Math.min(Math.PI / 2, 4 * Math.asin(Math.sqrt(Math.min(1, this.flatness / (2 * r)))));
      const count = Math.min(4096, Math.max(1, Math.ceil(Math.abs(span) / step)));
      for (let i = 1; i <= count; i++) {
        const a = start + span * i / count;
        if (i === count && fullPathArc(arc)) appendPathPoint(points, sx, sy);
        else appendPathPoint(points, x + r * Math.cos(a), y + r * Math.sin(a));
      }
    }
    this.#queuedArcs.length = 0;
  }

  moveTo(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this.#flattenArcs();
    this.#newSubpath(x, y);
    this.#lastArc = null;
  }

  lineTo(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this.#flattenArcs();
    const points = this.#currentPoints();
    if (!points) { this.#newSubpath(x, y); return; }
    const count = points.length;
    appendPathPoint(points, x, y);
    if (points.length !== count) this.#mixed = true;
    this.#lastArc = null;
  }

  quad(cpx, cpy, x, y) {
    if (![cpx, cpy, x, y].every(Number.isFinite)) return;
    this.#flattenArcs();
    const points = this.#currentPoints() ?? this.#newSubpath(cpx, cpy);
    this.#mixed = true;
    this.#lastArc = null;
    subdivideQuadratic(points, points.at(-2), points.at(-1), cpx, cpy, x, y, this.flatness ** 2, 12);
  }

  bezier(cp1x, cp1y, cp2x, cp2y, x, y) {
    if (![cp1x, cp1y, cp2x, cp2y, x, y].every(Number.isFinite)) return;
    this.#flattenArcs();
    const points = this.#currentPoints() ?? this.#newSubpath(cp1x, cp1y);
    this.#mixed = true;
    this.#lastArc = null;
    subdivideCubic(points, points.at(-2), points.at(-1), cp1x, cp1y, cp2x, cp2y, x, y, this.flatness ** 2, 12);
  }

  quadraticCurveTo(cpx, cpy, x, y) { this.quad(cpx, cpy, x, y); }
  bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x, y) { this.bezier(cp1x, cp1y, cp2x, cp2y, x, y); }

  arc(x, y, r, start, end, ccw = false) {
    if (![x, y, r, start, end].every(Number.isFinite)) return;
    if (r < 0) throw new DOMException('The arc radius must be non-negative', 'IndexSizeError');
    const sweep = canvasSweep(start, end, ccw);
    const canonicalStart = start % GPU_PATH_TAU;
    const sx = x + r * Math.cos(canonicalStart), sy = y + r * Math.sin(canonicalStart);
    if (!r || sweep === 0) { this.lineTo(sx, sy); return; }
    const arc = { x, y, r, start: canonicalStart, end: canonicalStart + sweep, ccw: Boolean(ccw) };
    const previous = this.#lastArc;
    if (previous) {
      const prevX = previous.x + previous.r * Math.cos(previous.end), prevY = previous.y + previous.r * Math.sin(previous.end);
      const concentric = fullPathArc(previous) && fullPathArc(arc) && samePathPoint(previous.x, previous.y, x, y) &&
        samePathPoint(Math.cos(previous.start), Math.sin(previous.start), Math.cos(arc.start), Math.sin(arc.start));
      if (!concentric && (!fullPathArc(previous) || !fullPathArc(arc) || !samePathPoint(prevX, prevY, sx, sy))) this.#mixed = true;
    } else {
      const points = this.#currentPoints();
      if (points && !samePathPoint(points.at(-2), points.at(-1), sx, sy)) this.#mixed = true;
    }
    this.#lastArc = arc;
    this.#arcs.push(arc);
    this.#queuedArcs.push(arc);
  }

  rect(x, y, width, height) {
    if (![x, y, width, height].every(Number.isFinite)) return;
    this.#flattenArcs();
    this.#mixed = true;
    this.#lastArc = null;
    this.#subpaths.push({ points: [x, y, x + width, y, x + width, y + height, x, y + height], closed: true });
    this.#newSubpath(x, y);
  }

  closePath() {
    this.#flattenArcs();
    const path = this.#subpaths.at(-1);
    if (!path) return;
    path.closed = true;
    this.#newSubpath(path.points[0], path.points[1]);
    this.#lastArc = null;
  }
}

function pathCross(ax, ay, bx, by, cx, cy) { return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); }

function pathPolygon(input) {
  const points = [];
  for (let i = 0; i + 1 < input.length; i += 2) appendPathPoint(points, input[i], input[i + 1]);
  if (samePathPoint(points[0], points[1], points.at(-2), points.at(-1))) points.length -= 2;
  return points;
}

function pathTriangle(out, ax, ay, bx, by, cx, cy) {
  if (Math.abs(pathCross(ax, ay, bx, by, cx, cy)) > GPU_PATH_EPSILON) out.push(ax, ay, bx, by, cx, cy);
}

function vertexCross(p, a, b, c) { return pathCross(p[a], p[a + 1], p[b], p[b + 1], p[c], p[c + 1]); }

function emitPathTriangle(out, p, a, b, c) {
  pathTriangle(out, p[a], p[a + 1], p[b], p[b + 1], p[c], p[c + 1]);
}

function triangleContains(p, a, b, c, vertex, winding) {
  return winding * vertexCross(p, a, b, vertex) >= -GPU_PATH_EPSILON &&
    winding * vertexCross(p, b, c, vertex) >= -GPU_PATH_EPSILON &&
    winding * vertexCross(p, c, a, vertex) >= -GPU_PATH_EPSILON;
}

function triangulateGpuPolygon(p) {
  if (p.length < 6) return [];
  let area2 = 0;
  for (let i = 2; i + 3 < p.length; i += 2) area2 += vertexCross(p, 0, i, i + 2);
  if (Math.abs(area2) <= GPU_PATH_EPSILON) return [];
  const winding = Math.sign(area2);
  let convex = true;
  for (let i = 0; i < p.length; i += 2) {
    if (winding * vertexCross(p, i, (i + 2) % p.length, (i + 4) % p.length) < -GPU_PATH_EPSILON) {
      convex = false;
      break;
    }
  }
  const result = [];
  if (convex) {
    for (let i = 2; i + 3 < p.length; i += 2) emitPathTriangle(result, p, 0, i, i + 2);
    return result;
  }
  const contour = Array.from({ length: p.length / 2 }, (_, i) => i * 2);
  while (contour.length > 3) {
    let ear = -1;
    for (let i = 0; i < contour.length; i++) {
      const a = contour[(i - 1 + contour.length) % contour.length], b = contour[i], c = contour[(i + 1) % contour.length];
      const cross = winding * vertexCross(p, a, b, c);
      if (Math.abs(cross) <= GPU_PATH_EPSILON) { ear = i; break; }
      if (cross < 0 || contour.some(vertex => vertex !== a && vertex !== b && vertex !== c &&
        triangleContains(p, a, b, c, vertex, winding))) continue;
      emitPathTriangle(result, p, a, b, c);
      ear = i;
      break;
    }
    if (ear < 0) return [];
    contour.splice(ear, 1);
  }
  emitPathTriangle(result, p, ...contour);
  return result;
}

// The fast path is for one simple closed polygon. Each six elements constitute
// one triangle; the last edge from the end back to the beginning is implicit.
export function triangulatePolygon(points) { return triangulateGpuPolygon(pathPolygon(points)); }

function fillEdges(contours) {
  const edges = [], events = [];
  for (const points of contours) {
    for (let i = 0; i < points.length; i += 2) {
      const next = (i + 2) % points.length;
      const x0 = points[i], y0 = points[i + 1], x1 = points[next], y1 = points[next + 1];
      events.push(y0);
      if (Math.abs(y0 - y1) <= GPU_PATH_EPSILON) continue;
      const forward = y0 < y1;
      edges.push({ top: Math.min(y0, y1), bottom: Math.max(y0, y1), x: forward ? x0 : x1,
        slope: (x1 - x0) / (y1 - y0), winding: forward ? 1 : -1 });
    }
  }
  return { edges, events };
}

function edgeX(edge, y) { return edge.x + (y - edge.top) * edge.slope; }

function addEdgeCrossings(edges, events) {
  // At a crossing an edge may switch from opening to closing a fill. The
  // extra y boundary keeps edge order fixed within each emitted trapezoid.
  edges.sort((a, b) => a.top - b.top);
  for (let i = 0; i < edges.length; i++) {
    const a = edges[i];
    for (let j = i + 1; j < edges.length && edges[j].top < a.bottom - GPU_PATH_EPSILON; j++) {
      const b = edges[j], bottom = Math.min(a.bottom, b.bottom), slope = a.slope - b.slope;
      if (Math.abs(slope) <= GPU_PATH_EPSILON) continue;
      const y = b.top + (b.x - edgeX(a, b.top)) / slope;
      if (y > b.top + GPU_PATH_EPSILON && y < bottom - GPU_PATH_EPSILON) events.push(y);
    }
  }
}

function sweepGpuFill(contours, evenOdd) {
  const { edges, events } = fillEdges(contours);
  addEdgeCrossings(edges, events);
  events.sort((a, b) => a - b);
  let active = [], next = 0;
  const vertices = [];
  for (let i = 1; i < events.length; i++) {
    const top = events[i - 1], bottom = events[i];
    if (bottom - top <= GPU_PATH_EPSILON) continue;
    const mid = (top + bottom) / 2;
    while (next < edges.length && edges[next].top < mid) active.push(edges[next++]);
    active = active.filter(edge => mid < edge.bottom);
    active.sort((a, b) => edgeX(a, mid) - edgeX(b, mid));
    let winding = 0, left;
    for (let j = 0; j < active.length;) {
      const edge = active[j++];
      const x = edgeX(edge, mid);
      let total = evenOdd ? 1 : edge.winding;
      while (j < active.length && Math.abs(edgeX(active[j], mid) - x) <= GPU_PATH_EPSILON) {
        total += evenOdd ? 1 : active[j].winding;
        j++;
      }
      const wasInside = evenOdd ? winding % 2 !== 0 : winding !== 0;
      winding += total;
      const isInside = evenOdd ? winding % 2 !== 0 : winding !== 0;
      if (!wasInside && isInside) left = edge;
      else if (wasInside && !isInside) {
        const lx0 = edgeX(left, top), lx1 = edgeX(left, bottom), rx0 = edgeX(edge, top), rx1 = edgeX(edge, bottom);
        pathTriangle(vertices, lx0, top, rx0, top, rx1, bottom);
        pathTriangle(vertices, lx0, top, rx1, bottom, lx1, bottom);
      }
    }
  }
  return vertices;
}

// Multiple contours use winding-aware trapezoids, including holes and
// coincident connectors between concentric Canvas arcs.
export function triangulateFill(subpaths, rule = 'nonzero') {
  const contours = subpaths.filter(path => path.points.length >= 6).map(path => pathPolygon(path.points));
  if (contours.length === 1 && rule !== 'evenodd') {
    const simple = triangulateGpuPolygon(contours[0]);
    if (simple.length) return simple;
  }
  return sweepGpuFill(contours, rule === 'evenodd');
}
