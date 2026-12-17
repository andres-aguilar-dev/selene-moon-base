{
const cv = document.getElementById('c');
/* ---------- quality tier for this device (force it with ?q=low|mid|high) ---------- */
const Q = (() => {
  const forced = (location.search.match(/[?&]q=(low|mid|high)\b/) || [])[1];
  const touch = matchMedia('(pointer: coarse)').matches, cores = navigator.hardwareConcurrency || 4, mem = navigator.deviceMemory || 8;
  const tier = forced || (cores <= 2 || mem <= 2 ? 'low' : touch ? (cores <= 4 || mem <= 3 ? 'low' : 'mid') : (cores <= 4 || mem <= 4 ? 'mid' : 'high'));
  const dpr = Math.min(devicePixelRatio || 1, tier === 'high' ? 2 : tier === 'mid' ? 1.5 : 1.25);
  return {tier, dpr, minDpr: tier === 'high' ? 1 : .75, aa: tier !== 'low' && dpr < 1.5,
    shadow: tier === 'high' ? 2048 : tier === 'mid' ? 1024 : 0, stars: tier === 'high' ? 14000 : tier === 'mid' ? 9000 : 5000};
})();
/* at a pixel ratio >= 1.5 MSAA is not needed (and it is the most expensive part of a frame); the sky covers the whole canvas, so no alpha either */
const renderer = new THREE.WebGLRenderer({canvas: cv, antialias: Q.aa, alpha: false, powerPreference: 'high-performance'});
renderer.setPixelRatio(Q.dpr);
renderer.setClearColor(0x0e0830, 1);
{
  const g = renderer.getContext(), e = g.getExtension('WEBGL_debug_renderer_info');
  if (e && /swiftshader|llvmpipe|software/i.test(String(g.getParameter(e.UNMASKED_RENDERER_WEBGL)))) { Q.tier = 'low'; Q.shadow = 0; Q.stars = 5000; Q.minDpr = .75; }
}
renderer.shadowMap.enabled = Q.shadow > 0;
renderer.shadowMap.type = Q.tier === 'high' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;

const scene = new THREE.Scene();
const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 400);
scene.add(cam);
const ctl = new THREE.OrbitControls(cam, cv);
Object.assign(ctl, {enableDamping: true, dampingFactor: .08, enablePan: false, rotateSpeed: .7, zoomSpeed: .8, minPolarAngle: .15, maxPolarAngle: 2.1, autoRotateSpeed: .35});
let idle = 0, firstFit = true, placed = false;
ctl.addEventListener('start', () => { ctl.autoRotate = false; idle = -1; document.getElementById('hint').classList.add('off'); });
ctl.addEventListener('end', () => { idle = 0; });

/* ---------- lights ---------- */
scene.add(new THREE.HemisphereLight(0xb9b0ff, 0x2a1f55, 0.42));
const sun = new THREE.DirectionalLight(0xfff1dc, 0.72);
sun.position.set(7, 14, 9);
sun.castShadow = Q.shadow > 0;
sun.shadow.mapSize.set(Q.shadow || 512, Q.shadow || 512);
Object.assign(sun.shadow.camera, {left: -9, right: 9, top: 9, bottom: -9, near: 1, far: 50});
sun.shadow.bias = -0.0008;
sun.shadow.normalBias = 0.02;
scene.add(sun);
const rim = new THREE.DirectionalLight(0x8f6dff, 0.55);
rim.position.set(-8, 4, -10);
scene.add(rim);

/* ---------- helpers ---------- */
const grad = new THREE.DataTexture(new Uint8Array([85,85,85,255, 175,175,175,255, 255,255,255,255]), 3, 1, THREE.RGBAFormat);
grad.minFilter = grad.magFilter = THREE.NearestFilter;
grad.needsUpdate = true;
const cache = {};
const M = (c, o) => o ? new THREE.MeshToonMaterial(Object.assign({color: c, gradientMap: grad}, o))
  : cache[c] || (cache[c] = new THREE.MeshToonMaterial({color: c, gradientMap: grad}));
const B = (c, o) => new THREE.MeshBasicMaterial(Object.assign({color: c}, o || {}));
const OUT = new THREE.MeshBasicMaterial({color: 0x150e35, side: THREE.BackSide});

function mk(geo, mat, x = 0, y = 0, z = 0, o = {}) {
  const m = new THREE.Mesh(geo, typeof mat === 'number' ? M(mat) : mat);
  m.position.set(x, y, z);
  m.castShadow = o.cast !== false;
  m.receiveShadow = o.recv !== false;
  if (o.line !== false) {
    geo.computeBoundingBox();
    const s = new THREE.Vector3(), c = new THREE.Vector3();
    geo.boundingBox.getSize(s); geo.boundingBox.getCenter(c);
    const w = o.w || 0.035, k = v => 1 + 2 * w / Math.max(v, 0.02);
    const ol = new THREE.Mesh(geo, OUT);
    ol.scale.set(k(s.x), k(s.y), k(s.z));
    ol.position.set(c.x * (1 - ol.scale.x), c.y * (1 - ol.scale.y), c.z * (1 - ol.scale.z));
    m.add(ol);
  }
  return m;
}
const G = (p, x = 0, y = 0, z = 0) => { const g = new THREE.Group(); g.position.set(x, y, z); if (p) p.add(g); return g; };
const rnd = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
const hash = (x, y, z) => { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); };

/* Merges the static meshes under `root` into very few meshes (material color becomes vertex color).
   Anything that moves on its own is tagged with userData.dyn and merged separately, as its own root.
   Outlines (inverted hull) and unlit parts go into the same mesh as the toon parts: the attribute
   fx = (unlit, no shadow) tells the shader which triangles to paint flat and which to leave out of the shadow map. */
const bakeMats = {}, _bv = new THREE.Vector3(), _bn = new THREE.Matrix3();
const hostMat = new THREE.MeshToonMaterial({vertexColors: true, gradientMap: grad});
hostMat.onBeforeCompile = sh => {
  sh.vertexShader = 'attribute vec2 fx;\nvarying float vUnlit;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvUnlit = fx.x;');
  sh.fragmentShader = 'varying float vUnlit;\n' + sh.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\nif (vUnlit > .5) gl_FragColor = vec4(vColor, 1.);');
};
const hostDepth = new THREE.MeshDepthMaterial({depthPacking: THREE.RGBADepthPacking});
hostDepth.onBeforeCompile = sh => {
  sh.vertexShader = 'attribute vec2 fx;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\nif (fx.y > .5) gl_Position = vec4(0., 0., 2., 1.);');
};
function bakeKey(mesh, mat) {
  if (!mat || mat.userData.dyn || mat.map || mat.transparent || mat.blending !== THREE.NormalBlending) return null;
  const sh = (mesh.castShadow ? 1 : 0) + '' + (mesh.receiveShadow ? 1 : 0);
  if (mat.isMeshToonMaterial) { const e = mat.emissive.getHex(); return 't' + mat.side + '|' + e + '|' + (e ? mat.emissiveIntensity : 1) + '|' + sh; }
  if (mat.isMeshBasicMaterial) return 'b' + mat.side + '|' + sh.charAt(0);
  return null;
}
function bake(root) {
  if (root.userData.bakedRoot) return root;
  root.userData.bakedRoot = true;
  const buckets = {};
  const walk = (o, pm) => {
    for (const ch of o.children.slice()) {
      if (ch.userData.dyn) { bake(ch); continue; }
      if (!ch.visible || ch.userData.baked) continue;
      ch.updateMatrix();
      const m = new THREE.Matrix4().multiplyMatrices(pm, ch.matrix);
      walk(ch, m);
      if (!ch.isMesh || ch.children.length) continue;
      const mats = Array.isArray(ch.material) ? ch.material : [ch.material], key = bakeKey(ch, mats[0]);
      if (!key || mats.some(x => bakeKey(ch, x) !== key)) continue;
      (buckets[key] || (buckets[key] = [])).push({mesh: ch, m, unlit: 0, nocast: 0, flip: false});
      o.remove(ch);
    }
  };
  walk(root, new THREE.Matrix4());
  /* host mesh: plain toon that receives shadows + its outlines + unlit parts */
  const hk = buckets['t0|0|1|11'] ? 't0|0|1|11' : buckets['t0|0|1|01'] ? 't0|0|1|01' : null;
  let host = null;
  if (hk) {
    host = [];
    const take = (key, unlit, nocast, flip) => { (buckets[key] || []).forEach(it => { it.unlit = unlit; it.nocast = nocast; it.flip = flip; host.push(it); }); delete buckets[key]; };
    take('t0|0|1|11', 0, 0, false); take('t0|0|1|01', 0, 1, false);
    take('b1|0', 1, 1, true); take('b0|1', 1, 0, false); take('b0|0', 1, 1, false);
    buckets.host = host;
  }
  for (const key in buckets) {
    const list = buckets[key], isHost = list === host;
    let n = 0;
    const src = list.map(it => { const g = it.mesh.geometry.index ? it.mesh.geometry.toNonIndexed() : it.mesh.geometry; n += g.attributes.position.count; return g; });
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3), fx = isHost ? new Float32Array(n * 2) : null;
    let o = 0, cast = false;
    list.forEach((it, i) => {
      const g = src[i], p = g.attributes.position, nm = g.attributes.normal, gc = g.attributes.color, cnt = p.count;
      _bn.getNormalMatrix(it.m);
      if (it.mesh.castShadow && !it.nocast) cast = true;
      for (let v = 0; v < cnt; v++) {
        const d = o + (it.flip ? v + (v % 3 === 1 ? 1 : v % 3 === 2 ? -1 : 0) : v);   // outlines flip the triangle winding
        _bv.fromBufferAttribute(p, v).applyMatrix4(it.m); pos[d * 3] = _bv.x; pos[d * 3 + 1] = _bv.y; pos[d * 3 + 2] = _bv.z;
        if (nm) _bv.fromBufferAttribute(nm, v).applyMatrix3(_bn).normalize(); else _bv.set(0, 1, 0);
        nor[d * 3] = _bv.x; nor[d * 3 + 1] = _bv.y; nor[d * 3 + 2] = _bv.z;
        if (fx) { fx[(o + v) * 2] = it.unlit; fx[(o + v) * 2 + 1] = it.nocast; }
      }
      const paint = (a, b, mat) => {
        const c = mat.color, vc = gc && mat.vertexColors;
        for (let v = a; v < b; v++) { const k = (o + v) * 3; col[k] = c.r * (vc ? gc.getX(v) : 1); col[k + 1] = c.g * (vc ? gc.getY(v) : 1); col[k + 2] = c.b * (vc ? gc.getZ(v) : 1); }
      };
      if (Array.isArray(it.mesh.material)) g.groups.forEach(gr => paint(gr.start, Math.min(cnt, gr.start + gr.count), it.mesh.material[gr.materialIndex]));
      else paint(0, cnt, it.mesh.material);
      o += cnt;
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    if (fx) geo.setAttribute('fx', new THREE.BufferAttribute(fx, 2));
    const f = list[0].mesh, fm = Array.isArray(f.material) ? f.material[0] : f.material;
    const mat = isHost ? hostMat : bakeMats[key] || (bakeMats[key] = fm.isMeshToonMaterial
      ? new THREE.MeshToonMaterial({vertexColors: true, gradientMap: grad, side: fm.side, emissive: fm.emissive.getHex(), emissiveIntensity: fm.emissiveIntensity})
      : new THREE.MeshBasicMaterial({vertexColors: true, side: fm.side}));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = isHost ? cast : f.castShadow; mesh.receiveShadow = isHost ? true : f.receiveShadow; mesh.userData.baked = true;
    if (isHost) mesh.customDepthMaterial = hostDepth;
    root.add(mesh);
  }
  return root;
}
const unbake = o => o.traverse(x => { if (x.userData.baked) x.geometry.dispose(); });
const dyn = o => { o.userData.dyn = true; return o; };

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  return new THREE.CanvasTexture(c);
}
const GT = canvasTex(64, 64, (x) => {
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(.25, 'rgba(255,255,255,.45)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
});
const glow = (color, s, op = .8) => {
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({map: GT, color, transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false}));
  sp.scale.setScalar(s); return sp;
};
function tube(parent, a, b, r, color) {
  const A = new THREE.Vector3(...a), Bv = new THREE.Vector3(...b), d = Bv.clone().sub(A);
  const m = mk(new THREE.CylinderGeometry(r, r, d.length(), 12), color);
  m.position.copy(A).add(Bv).multiplyScalar(.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  parent.add(m); return m;
}

const blinkers = [];
function blinker(parent, x, y, z, color, per, ph, r = .07) {
  const mat = B(color); mat.userData.dyn = true;
  const m = mk(new THREE.SphereGeometry(r, 10, 8), mat, x, y, z, {cast: false});
  const g = glow(color, r * 9, .9); g.position.set(x, y, z);
  parent.add(m, g);
  blinkers.push({mat, g, per, ph, on: new THREE.Color(color), off: new THREE.Color(color).multiplyScalar(.25)});
}

/* ---------- world ---------- */
const world = G(scene);
const T = 0.35;         // surface height
const AZ = 0.55;        // base camera azimuth

/* moon island */
const R = 6;
const rad = a => 1 + .07 * Math.sin(3 * a + .5) + .05 * Math.sin(5 * a + 2) + .03 * Math.sin(9 * a + 1);
function shape(geo, noise, yTop, H) {
  const p = geo.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const a = Math.atan2(v.z, v.x), k = rad(a);
    let x = v.x * k, z = v.z * k, y = v.y;
    if (noise) {
      const t = (yTop - v.y) / H;
      if (t > .02) {
        const rx = +v.x.toFixed(3), ry = +v.y.toFixed(3), rz = +v.z.toFixed(3), f = noise * (1 - t * .45);
        x += (hash(rx, ry, rz) - .5) * f; z += (hash(rz, rx, ry) - .5) * f; y += (hash(ry, rz, rx) - .5) * noise * .7;
      }
    }
    p.setXYZ(i, x, y, z);
  }
  const g = geo.toNonIndexed(); g.computeVertexNormals(); return g;
}
const topGeo = shape(new THREE.CylinderGeometry(R, R * .97, .7, 30, 1), 0);
world.add(mk(topGeo, [M(0x7e7aa3), M(0x9f9cbe), M(0x7e7aa3)], 0, 0, 0, {w: .05}));

const H = 4.9;
const coneGeo = new THREE.ConeGeometry(R * .97, H, 30, 5, true);
coneGeo.rotateX(Math.PI); coneGeo.translate(0, -.35 - H / 2, 0);
const under = shape(coneGeo, .6, -.35, H);
{
  const p = under.attributes.position, cols = new Float32Array(p.count * 3);
  const c1 = new THREE.Color(0x8a82b8), c2 = new THREE.Color(0x352c5e), c = new THREE.Color();
  for (let i = 0; i < p.count; i += 3) {
    const y = (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3;
    const t = THREE.MathUtils.clamp((-.35 - y) / H, 0, 1);
    c.copy(c1).lerp(c2, t).multiplyScalar((Math.floor(t * 6) % 2 ? .9 : 1) * (.93 + hash(i, 1, 2) * .12));
    for (let j = 0; j < 3; j++) cols.set([c.r, c.g, c.b], (i + j) * 3);
  }
  under.setAttribute('color', new THREE.BufferAttribute(cols, 3));
}
world.add(mk(under, new THREE.MeshToonMaterial({vertexColors: true, gradientMap: grad}), 0, 0, 0, {w: .05}));

/* rover track */
const road = mk(new THREE.RingGeometry(4.45, 4.95, 72).rotateX(-Math.PI / 2), 0x807ba2, 0, T + .012, 0, {line: false, cast: false});
world.add(road);
for (let i = 0; i < 30; i++) {
  const a = i / 30 * Math.PI * 2;
  const d = mk(new THREE.BoxGeometry(.06, .01, .26), 0xd6d2ee, Math.cos(a) * 4.7, T + .02, Math.sin(a) * 4.7, {line: false, cast: false});
  d.rotation.y = -a; world.add(d);
}

/* craters, rocks, crystals */
function crater(x, z, r) {
  const g = G(world, x, T, z);
  g.add(mk(new THREE.TorusGeometry(r, r * .22, 6, 18).rotateX(Math.PI / 2).scale(1, .55, 1), 0xa3a1c0, 0, 0, 0, {w: .025}));
  g.add(mk(new THREE.CircleGeometry(r, 18).rotateX(-Math.PI / 2), 0x7f7ca3, 0, .012, 0, {line: false, cast: false}));
}
[[.35, -1.9, .42], [-2.7, 2.7, .34], [2.7, 3.1, .3], [-3.9, -0.6, .28], [3.9, -0.1, .22], [-.4, 4.0, .22]].forEach(c => crater(...c));

function rock(x, z, s, y = T) {
  const m = mk(new THREE.DodecahedronGeometry(s, 0), 0x8b88ad, x, y + s * .35, z, {w: .03});
  m.scale.set(1.2, .75, 1); m.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3); world.add(m); return m;
}
[[-.1, -2.6, .3], [2.1, 2.7, .26], [-3.7, -1.6, .36], [1.6, -3.6, .2], [-2.3, -2.9, .2], [3.7, 2.2, .24]].forEach(r => rock(...r));

const crystals = [];
function crystal(x, z, n) {
  const g = G(world, x, T, z);
  for (let i = 0; i < n; i++) {
    const h = .5 + rnd() * .5;
    const m = mk(new THREE.OctahedronGeometry(.16, 0).scale(1, h * 2.8, 1), M(0x6ff3ff, {emissive: 0x1a9fc4, emissiveIntensity: .7}), (rnd() - .5) * .45, h * .3, (rnd() - .5) * .45, {w: .025});
    m.rotation.set((rnd() - .5) * .7, rnd() * 3, (rnd() - .5) * .7);
    g.add(m);
  }
  const gl = glow(0x6ff3ff, 1.8, .45); gl.position.y = .4; g.add(gl);
  crystals.push(gl);
}
crystal(-3.7, .4, 4); crystal(-2.2, 3.5, 3); crystal(3.7, -1.0, 3); crystal(-1.7, -3.7, 3);

/* observatory */
const obs = G(world, -1.6, T, -.9);
obs.add(mk(new THREE.CylinderGeometry(1.48, 1.55, .18, 24), 0x9ea3bf, 0, .09, 0));
obs.add(mk(new THREE.CylinderGeometry(1.25, 1.32, 1.3, 24), 0xeff0f8, 0, .83, 0));
obs.add(mk(new THREE.CylinderGeometry(1.36, 1.36, .16, 24), 0xb4b9d6, 0, 1.5, 0));
{
  const f = G(obs); f.rotation.y = AZ;
  f.add(mk(new THREE.BoxGeometry(.64, .86, .12), 0x3d6ee0, 0, .62, 1.3));
  f.add(mk(new THREE.BoxGeometry(.48, .7, .05), B(0xffd36b), 0, .6, 1.36, {line: false}));
  f.add(mk(new THREE.BoxGeometry(.03, .7, .02), B(0x3d6ee0), 0, .6, 1.39, {line: false}));
  const gw = glow(0xffc95a, 1.6, .35); gw.position.set(0, .6, 1.5); f.add(gw);
  const w = G(obs); w.rotation.y = AZ - 1.1;
  w.add(mk(new THREE.BoxGeometry(.42, .42, .1), 0x3d6ee0, 0, .95, 1.29));
  w.add(mk(new THREE.BoxGeometry(.3, .3, .05), B(0xffd36b), 0, .95, 1.34, {line: false}));
}
const dome = dyn(G(obs, 0, 1.58, 0));
const SL = .4;
dome.add(mk(new THREE.SphereGeometry(1.3, 30, 14, SL, Math.PI * 2 - 2 * SL, 0, Math.PI / 2), 0xf6f6fc, 0, 0, 0, {w: .04}));
dome.add(new THREE.Mesh(new THREE.SphereGeometry(1.25, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2), B(0x2a2356, {side: THREE.BackSide})));
dome.add(mk(new THREE.TorusGeometry(1.3, .06, 6, 30).rotateX(Math.PI / 2), 0xb4b9d6));
dome.add(mk(new THREE.BoxGeometry(.34, .5, .34), 0x4a5788, 0, .2, 0));
const pivot = dyn(G(dome, 0, .42, 0));
pivot.add(mk(new THREE.CylinderGeometry(.24, .3, 2.0, 16), 0xe2e5f2, 0, .7, 0));
pivot.add(mk(new THREE.CylinderGeometry(.32, .32, .14, 16), 0x4a5788, 0, .1, 0));
pivot.add(mk(new THREE.CylinderGeometry(.36, .34, .34, 16), 0x4a5788, 0, 1.75, 0));
pivot.add(mk(new THREE.CylinderGeometry(.27, .27, .03, 16), B(0xffe07a), 0, 1.93, 0, {line: false}));
{ const g = glow(0xfff0a0, 1.2, .55); g.position.y = 1.98; pivot.add(g); }

/* radar */
const rd = G(world, -3.3, T, 1.4);
rd.add(mk(new THREE.CylinderGeometry(.36, .46, .3, 8), 0x9ea3bf, 0, .15, 0));
rd.add(mk(new THREE.CylinderGeometry(.09, .13, .8, 8), 0xe2e5f2, 0, .7, 0));
const yaw = dyn(G(rd, 0, 1.1, 0));
yaw.add(mk(new THREE.BoxGeometry(.3, .2, .3), 0x4a5788));
const tilt = dyn(G(yaw));
{
  const dg = new THREE.SphereGeometry(.8, 22, 8, 0, Math.PI * 2, 0, .8).rotateX(Math.PI).translate(0, .8, 0);
  tilt.add(mk(dg, M(0xf6f6fc, {side: THREE.DoubleSide}), 0, 0, 0, {line: false}));
  tilt.add(mk(new THREE.TorusGeometry(.8 * Math.sin(.8), .04, 6, 24).rotateX(Math.PI / 2), 0x4a5788, 0, .8 - .8 * Math.cos(.8), 0));
  tilt.add(mk(new THREE.CylinderGeometry(.025, .025, .85, 6), 0x4a5788, 0, .45, 0));
  blinker(tilt, 0, .9, 0, 0xff4d5e, 1.4, 0, .06);
}

/* solar panels */
const solarTex = canvasTex(128, 256, (x, w) => {
  const h = 96;   // top: the cells (128 x 96); below: a strip in the frame color and two flat colors for the other faces
  x.fillStyle = '#dfe3f0'; x.fillRect(0, 0, w, 128); x.fillStyle = '#9ea3bf'; x.fillRect(0, 128, w / 2, 128); x.fillStyle = '#1d2f86'; x.fillRect(w / 2, 128, w / 2, 128);
  x.fillStyle = '#2443c4'; x.fillRect(0, 0, w, h);
  const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, 'rgba(160,200,255,.35)'); g.addColorStop(.5, 'rgba(160,200,255,0)'); g.addColorStop(1, 'rgba(160,200,255,.15)');
  x.fillStyle = g; x.fillRect(0, 0, w, h);
  x.strokeStyle = '#9cbcff'; x.lineWidth = 3;
  for (let i = 1; i < 4; i++) { x.beginPath(); x.moveTo(i * w / 4, 0); x.lineTo(i * w / 4, h); x.stroke(); }
  for (let i = 1; i < 3; i++) { x.beginPath(); x.moveTo(0, i * h / 3); x.lineTo(w, i * h / 3); x.stroke(); }
  x.strokeStyle = '#dfe3f0'; x.lineWidth = 6; x.strokeRect(0, 0, w, h);
});
/* a single material for the panel box: the top face uses the cells and the others point at a flat color in the same atlas */
const panelMats = new THREE.MeshToonMaterial({map: solarTex, gradientMap: grad});
const panelBox = (w, h, d) => {
  const g = new THREE.BoxGeometry(w, h, d), uv = g.attributes.uv;
  for (let i = 0; i < 24; i++) {
    const f = i >> 2;
    if (f === 2) uv.setY(i, .625 + uv.getY(i) * .375); else uv.setXY(i, f === 3 ? .75 : .25, .25);
  }
  g.clearGroups(); return g;
};
const panels = [];
[-1, 0, 1].forEach(i => {
  const g = G(world, .4 + i * 1.02, T, -3.3);
  g.add(mk(new THREE.CylinderGeometry(.05, .07, .55, 6), 0x9ea3bf, 0, .28, 0));
  const p = dyn(G(g, 0, .6, 0));
  p.add(mk(panelBox(.92, .05, .64), panelMats, 0, 0, 0, {w: .025}));
  panels.push(p);
});
{
  const g = G(world, 3.0, T, 1.2);
  [0, 1].forEach(i => {
    const s = G(g, 0, 0, i * .78 - .39);
    s.add(mk(new THREE.CylinderGeometry(.05, .07, .5, 6), 0x9ea3bf, 0, .25, 0));
    const p = dyn(G(s, 0, .55, 0)); p.rotation.y = Math.PI / 2;
    p.add(mk(panelBox(.7, .05, .5), panelMats, 0, 0, 0, {w: .025}));
    panels.push(p);
  });
}

/* habitat + greenhouse */
const hab = G(world, 1.3, T, 1.7);
hab.add(mk(new THREE.CylinderGeometry(.46, .46, 1.6, 18).rotateZ(Math.PI / 2), 0xeff0f8, 0, .62, 0));
[-.8, .8].forEach(x => hab.add(mk(new THREE.SphereGeometry(.46, 18, 12), 0xeff0f8, x, .62, 0)));
[-.42, .42].forEach(x => hab.add(mk(new THREE.CylinderGeometry(.485, .485, .12, 18).rotateZ(Math.PI / 2), 0xff5b4f, x, .62, 0)));
[[-.6, -.25], [-.6, .25], [.6, -.25], [.6, .25]].forEach(([x, z]) => hab.add(mk(new THREE.BoxGeometry(.1, .2, .1), 0x9ea3bf, x, .1, z)));
[-.18, .18].forEach(x => {
  hab.add(mk(new THREE.CircleGeometry(.1, 14), B(0xffd36b), x, .66, .465, {line: false}));
  hab.add(mk(new THREE.TorusGeometry(.11, .025, 6, 14), 0x4a5788, x, .66, .465));
});
{ const g = glow(0xffc95a, 1.4, .3); g.position.set(0, .66, .6); hab.add(g); }
blinker(hab, .8, 1.12, 0, 0x7dff9a, 2.2, .5, .05);
hab.add(mk(new THREE.CylinderGeometry(.02, .02, .3, 6), 0x9ea3bf, .8, .98, 0));

const gh = G(world, -1.0, T, 2.75);
gh.add(mk(new THREE.CylinderGeometry(.88, .92, .18, 16), 0x9ea3bf, 0, .09, 0));
gh.add(mk(new THREE.CylinderGeometry(.8, .8, .04, 16), 0x7a5a48, 0, .2, 0, {line: false}));
{
  const sg = new THREE.SphereGeometry(.82, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2);
  const glass = new THREE.Mesh(sg, M(0x9ff3ff, {transparent: true, opacity: .28, depthWrite: false}));
  glass.position.y = .18; gh.add(glass);
  const e = new THREE.LineSegments(new THREE.EdgesGeometry(sg, 1), new THREE.LineBasicMaterial({color: 0xe8fbff}));
  e.position.y = .18; gh.add(e);
  [[-.3, -.2], [.25, -.25], [0, .25], [-.35, .3], [.35, .2]].forEach(([x, z], i) => {
    gh.add(mk(new THREE.ConeGeometry(.13, .38 + (i % 2) * .12, 7), 0x55c96d, x, .42, z, {w: .02}));
  });
  gh.add(mk(new THREE.SphereGeometry(.14, 8, 6), 0xff8fb1, .05, .35, -.05, {w: .02}));
  const g = glow(0xb8ffcf, 2.2, .25); g.position.y = .5; gh.add(g);
}

tube(world, [-.55, T + .32, -.15], [.45, T + .5, 1.45], .15, 0xcfd2e6);
tube(world, [.05, T + .5, 1.85], [-.3, T + .35, 2.45], .14, 0xcfd2e6);

/* antenna tower */
{
  const g = G(world, 3.6, T, .6);
  g.add(mk(new THREE.CylinderGeometry(.3, .36, .16, 6), 0x9ea3bf, 0, .08, 0));
  g.add(mk(new THREE.CylinderGeometry(.03, .07, 2.4, 6), 0xdfe3f0, 0, 1.3, 0));
  [.7, 1.3, 1.9].forEach(y => g.add(mk(new THREE.BoxGeometry(.5 - y * .12, .04, .04), 0x9ea3bf, 0, y, 0)));
  blinker(g, 0, 2.55, 0, 0xff4d5e, 1.1, .3, .08);
}

/* launch pad and rocket */
const pad = G(world, 2.6, T, -1.6);
pad.add(mk(new THREE.CylinderGeometry(.98, 1.08, .3, 8), 0xb7bad3, 0, .15, 0));
pad.add(mk(new THREE.RingGeometry(.5, .62, 24).rotateX(-Math.PI / 2), B(0xffc94d), 0, .305, 0, {line: false, cast: false}));
for (let i = 0; i < 4; i++) {
  const a = i * Math.PI / 2 + Math.PI / 4;
  pad.add(mk(new THREE.BoxGeometry(.16, .34, .16), 0xdfe3f0, Math.cos(a) * .82, .47, Math.sin(a) * .82));
}
{
  const tw = G(pad, .95, 0, -.55);
  tw.add(mk(new THREE.BoxGeometry(.16, 3.0, .16), 0xc8cbe0, 0, 1.6, 0));
  [.8, 1.5, 2.2].forEach(y => tw.add(mk(new THREE.BoxGeometry(.22, .06, .22), 0x4a5788, 0, y, 0)));
  const arm = mk(new THREE.BoxGeometry(.5, .07, .07), 0x9ea3bf, -.3, 2.3, .22); arm.rotation.y = .6; tw.add(arm);
  blinker(tw, 0, 3.18, 0, 0xff4d5e, 1.3, .7, .07);
}
/* ---------- ships: one model per level. Every builder fills `b` (the body) and `flame`; the model stands on y = 0 with
   its nose up (+y) and its "face" (porthole, canopy) toward +z, which is what the camera sees during the flight ---------- */
const NAVY = 0x2e3f8f, STEEL = 0x4a5788, GLASS = 0x4fe3ff;
const V2 = pts => pts.map(p => new THREE.Vector2(p[0], p[1]));
const poly = (pts, d) => new THREE.ExtrudeGeometry(new THREE.Shape(V2(pts)), {depth: d, bevelEnabled: false}).translate(0, 0, -d / 2);
const pill = (w, h, d) => {
  const s = new THREE.Shape(), r = w / 2;
  s.absarc(0, h / 2 - r, r, 0, Math.PI); s.absarc(0, r - h / 2, r, Math.PI, Math.PI * 2);
  return new THREE.ExtrudeGeometry(s, {depth: d, bevelEnabled: false, curveSegments: 6});
};
const FLAME = {transparent: true, blending: THREE.AdditiveBlending, depthWrite: false};
function jet(flame, fc, x, y, s) {
  flame.add(new THREE.Mesh(new THREE.ConeGeometry(.27 * s, 1.5 * s, 12).rotateX(Math.PI).translate(x, y - .75 * s, 0), B(fc[0], Object.assign({opacity: .9}, FLAME))));
  flame.add(new THREE.Mesh(new THREE.ConeGeometry(.15 * s, .95 * s, 10).rotateX(Math.PI).translate(x, y - .48 * s, 0), B(fc[1], Object.assign({opacity: .95}, FLAME))));
  const g = glow(fc[2], 2.6 * s, .8); g.position.set(x, y - .4 * s, 0); flame.add(g);
}
const porthole = (b, y, z, r) => {
  b.add(mk(new THREE.TorusGeometry(r + .01, r * .28, 8, 16), STEEL, 0, y, z));
  b.add(mk(new THREE.CircleGeometry(r, 16), B(0x8ff0ff), 0, y, z + .015, {line: false}));
};
const SHIPS = {
  /* classic red and white rocket */
  rocket: (b, s, flame, fc) => {
    b.add(mk(new THREE.LatheGeometry(V2([[0, 0], [.3, 0], [.36, .15], [.4, .5], [.4, 1.5], [.37, 1.8], [.32, 2.0]]), 22), s.body));
    b.add(mk(new THREE.ConeGeometry(.32, .72, 22), s.acc, 0, 2.36, 0));
    b.add(mk(new THREE.CylinderGeometry(.41, .41, .13, 22), s.acc, 0, .6, 0));
    b.add(mk(new THREE.CylinderGeometry(.2, .29, .22, 16), STEEL, 0, -.1, 0));
    porthole(b, 1.35, .39, .12);
    const fg = poly([[0, 0], [.38, -.15], [.38, .22], [0, .75]], .06);
    for (let i = 0; i < 3; i++) { const f = G(b); f.rotation.y = i * Math.PI * 2 / 3 + .3; f.add(mk(fg, s.acc, .3, .02, 0)); }
    jet(flame, fc, 0, 0, 1);
  },
  /* flying saucer: glass dome, ring of lights and a beam underneath instead of a flame */
  saucer: (b, s, flame) => {
    b.add(mk(new THREE.LatheGeometry(V2([[0, .12], [.5, .12], [1.02, .42], [1.06, .5], [1.0, .57], [.5, .74], [0, .78]]), 28), s.body));
    b.add(mk(new THREE.CylinderGeometry(.5, .36, .2, 20), 0xdfe3f0, 0, .06, 0));
    b.add(mk(new THREE.CylinderGeometry(.28, .2, .14, 14), STEEL, 0, -.1, 0));
    b.add(mk(new THREE.TorusGeometry(.5, .06, 8, 24).rotateX(Math.PI / 2), NAVY, 0, .74, 0));
    b.add(mk(new THREE.SphereGeometry(.47, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), M(s.acc, {emissive: 0x1466c9, emissiveIntensity: .45}), 0, .74, 0));
    const lg = new THREE.SphereGeometry(.085, 8, 6);
    for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4 + .39; b.add(mk(lg, B(0xffd23f), Math.cos(a) * .78, .655, Math.sin(a) * .78, {line: false, cast: false})); }
    flame.position.y = -.15;
    flame.add(new THREE.Mesh(new THREE.CylinderGeometry(.2, .62, 1.15, 16, 1, true).translate(0, -.575, 0), B(0xffc533, Object.assign({opacity: .5, side: THREE.DoubleSide}, FLAME))));
    flame.add(new THREE.Mesh(new THREE.ConeGeometry(.17, .75, 10).rotateX(Math.PI).translate(0, -.37, 0), B(0xfff2a8, Object.assign({opacity: .9}, FLAME))));
    const g = glow(0xffd23f, 2.4, .7); g.position.y = -.3; flame.add(g);
  },
  /* chunky capsule with a drill nose and two side thruster pods */
  drill: (b, s, flame, fc) => {
    b.add(mk(new THREE.CylinderGeometry(.56, .56, 1.25, 18), s.body, 0, 1.12, 0));
    b.add(mk(new THREE.SphereGeometry(.56, 18, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2).scale(1, .6, 1), s.acc, 0, .5, 0));
    b.add(mk(new THREE.CylinderGeometry(.585, .585, .12, 18), NAVY, 0, .52, 0));
    b.add(mk(new THREE.CylinderGeometry(.24, .32, .26, 14), STEEL, 0, .08, 0));
    b.add(mk(new THREE.CylinderGeometry(.585, .585, .14, 18), NAVY, 0, 1.78, 0));
    b.add(mk(new THREE.ConeGeometry(.5, .95, 14), 0xc9cde3, 0, 2.32, 0));
    [.16, .4, .64].forEach(h => { const t = mk(new THREE.TorusGeometry(.5 * (1 - h / .95) + .01, .045, 6, 16).rotateX(Math.PI / 2), 0x6d7397, 0, 1.85 + h, 0, {line: false}); t.rotation.x = .28; b.add(t); });
    porthole(b, 1.38, .55, .16);
    b.add(mk(new THREE.BoxGeometry(.3, .16, .06), 0xff8a3d, 0, .92, .55, {w: .02}));
    [-1, 1].forEach(k => {
      const x = k * .84;
      b.add(mk(new THREE.BoxGeometry(.22, .4, .26), 0x6d7397, k * .6, 1.05, 0));
      b.add(mk(new THREE.CylinderGeometry(.22, .22, .95, 12), s.acc, x, 1.05, 0));
      b.add(mk(new THREE.SphereGeometry(.22, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), s.acc, x, 1.525, 0));
      [.88, 1.26].forEach(y => b.add(mk(new THREE.CylinderGeometry(.235, .235, .07, 12), 0x6d7397, x, y, 0, {line: false})));
      b.add(mk(new THREE.CylinderGeometry(.12, .17, .14, 10), STEEL, x, .5, 0));
      jet(flame, fc, x, .63, .5);
    });
    jet(flame, fc, 0, .15, 1);
  },
  /* round pod: big porthole, two curved side arcs and an antenna */
  pod: (b, s, flame, fc) => {
    const R = .64, cy = 1.0, dark = 0x5a36b8;
    b.add(mk(new THREE.SphereGeometry(R, 22, 16), s.body, 0, cy, 0));
    b.add(mk(new THREE.SphereGeometry(R + .02, 16, 5, 0, Math.PI * 2, 0, .5).rotateX(Math.PI / 2), B(GLASS), 0, cy, 0, {line: false}));
    b.add(mk(new THREE.TorusGeometry(.33, .07, 8, 20), dark, 0, cy, .58));
    b.add(mk(new THREE.CylinderGeometry(.2, .3, .3, 14), 0xb58cf0, 0, cy + .7, 0));
    b.add(mk(new THREE.CylinderGeometry(.03, .03, .5, 6), 0x9ea3bf, 0, cy + 1.08, 0, {w: .02}));
    b.add(mk(new THREE.SphereGeometry(.1, 10, 8), B(0xffd23f), 0, cy + 1.4, 0, {w: .025}));
    b.add(mk(new THREE.CylinderGeometry(.34, .26, .22, 14), dark, 0, cy - .64, 0));
    b.add(mk(new THREE.CylinderGeometry(.26, .26, .3, 14), s.body, 0, cy - .88, 0));
    b.add(mk(new THREE.CylinderGeometry(.18, .25, .16, 12), STEEL, 0, cy - 1.1, 0));
    [-.85, Math.PI - .85].forEach((a, i) => {
      b.add(mk(new THREE.TorusGeometry(.98, .1, 8, 18, 1.7).rotateZ(a), s.acc, 0, cy, 0));
      b.add(mk(new THREE.BoxGeometry(.36, .18, .18), dark, (i ? -1 : 1) * .76, cy, 0));
    });
    flame.position.y = -.2; jet(flame, fc, 0, 0, 1);
  },
  /* white shuttle: swept wings, tall window and twin engine pods */
  shuttle: (b, s, flame, fc) => {
    b.add(mk(new THREE.LatheGeometry(V2([[0, .3], [.3, .3], [.38, .55], [.4, 1.6], [.36, 1.95], [.3, 2.15]]), 20), s.body));
    b.add(mk(new THREE.ConeGeometry(.3, .6, 20), s.body, 0, 2.45, 0));
    b.add(mk(new THREE.CylinderGeometry(.315, .325, .07, 20), NAVY, 0, 2.13, 0));
    b.add(mk(pill(.36, .66, .05), NAVY, 0, 1.5, .36, {w: .02}));
    b.add(mk(pill(.24, .54, .05), B(0x35b8ff), 0, 1.5, .385, {line: false}));
    [-1, 1].forEach(k => {
      b.add(mk(poly([[.3 * k, 1.75], [1.3 * k, .6], [1.32 * k, .28], [1.0 * k, .42], [.3 * k, .5]], .08), 0xe6e2fa));
      b.add(mk(new THREE.CylinderGeometry(.19, .19, .5, 12), s.acc, k * .24, .28, .04));
      b.add(mk(new THREE.SphereGeometry(.19, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), s.acc, k * .24, .53, .04));
      b.add(mk(new THREE.CylinderGeometry(.12, .16, .12, 10), STEEL, k * .24, -.03, .04));
      jet(flame, fc, k * .24, .1, .62);
    });
  },
  /* fighter: long nose, big swept wings with a cannon on each tip */
  fighter: (b, s, flame, fc) => {
    b.add(mk(new THREE.LatheGeometry(V2([[0, .05], [.2, .05], [.32, .4], [.36, 1.2], [.3, 1.75], [.22, 2.0]]), 18), s.body));
    b.add(mk(new THREE.ConeGeometry(.22, .85, 18), 0x35b8ff, 0, 2.42, 0));
    b.add(mk(pill(.3, .82, .05), NAVY, 0, 1.3, .3, {w: .02}));
    b.add(mk(pill(.18, .68, .05), B(GLASS), 0, 1.3, .325, {line: false}));
    b.add(mk(new THREE.CylinderGeometry(.2, .26, .2, 14), STEEL, 0, -.05, 0));
    [-1, 1].forEach(k => {
      b.add(mk(poly([[.3 * k, 1.6], [1.36 * k, .5], [1.4 * k, .02], [1.18 * k, 0], [.3 * k, .7]], .08), s.acc));
      b.add(mk(poly([[.3 * k, 1.0], [1.02 * k, .4], [1.02 * k, .2], [.3 * k, .5]], .13), 0x5a36b8, 0, 0, 0, {line: false}));
      b.add(mk(new THREE.CylinderGeometry(.075, .075, .62, 8), s.acc, k * 1.4, .32, 0, {w: .025}));
      b.add(mk(new THREE.ConeGeometry(.075, .2, 8), 0xff5b4f, k * 1.4, .73, 0, {w: .025}));
    });
    flame.position.y = -.15; jet(flame, fc, 0, 0, 1.1);
  }
};
function makeRocket(spec, face) {
  spec = spec || {model: 'rocket', body: 0xf8f8fd, acc: 0xff5b4f};
  const rk = new THREE.Group();
  const rkb = G(rk); rkb.rotation.y = face; rkb.scale.setScalar(spec.scale || 1);
  const fc = spec.blue ? [0x4fc8ff, 0xd8f6ff, 0x60c0ff] : [0xff8a3d, 0xfff2a8, 0xffa040];
  const flame = G(rk, 0, -.2, 0);
  SHIPS[spec.model](G(rkb), spec, flame, fc);
  const fl = new THREE.PointLight(fc[0], 0, 8, 2);
  fl.position.y = -.5; rk.add(fl);
  bake(dyn(rk));
  return {rk, flame, fl};
}
let {rk, flame, fl} = makeRocket(null, AZ);
rk.position.y = .5; pad.add(rk);

const smoke = [];
const smokeGeo = new THREE.IcosahedronGeometry(.28, 0);
for (let i = 0; i < 44; i++) {
  const m = new THREE.Mesh(smokeGeo, M(0xece9f7, {transparent: true, opacity: 0, depthWrite: false}));
  m.visible = false; pad.add(m);
  smoke.push({m, life: 1, max: 1, v: new THREE.Vector3()});
}
let smokeAcc = 0;

/* rover */
const rover = dyn(G(world));
const wheels = [];
{
  rover.add(mk(new THREE.BoxGeometry(.8, .22, .5), 0xeff0f8, 0, .26, 0));
  rover.add(mk(new THREE.BoxGeometry(.48, .06, .42), 0x3d6ee0, -.1, .4, 0));
  rover.add(mk(new THREE.BoxGeometry(.26, .2, .38), 0xeff0f8, .22, .46, 0));
  rover.add(mk(new THREE.BoxGeometry(.03, .12, .3), B(0x8ff0ff), .36, .47, 0, {line: false}));
  rover.add(mk(new THREE.CylinderGeometry(.02, .02, .42, 6), 0x9ea3bf, -.28, .58, .12));
  blinker(rover, -.28, .8, .12, 0xffc94d, .8, 0, .045);
  [.29, -.29].forEach(x => {
    const ax = dyn(G(rover, x, .14, 0));   // both wheels on an axle spin together
    [.27, -.27].forEach(z => {
      ax.add(mk(new THREE.CylinderGeometry(.14, .14, .11, 12).rotateX(Math.PI / 2), 0x3a3560, 0, 0, z, {w: .02}));
      ax.add(mk(new THREE.CylinderGeometry(.06, .06, .12, 8).rotateX(Math.PI / 2), 0xb4b9d6, 0, 0, z, {line: false}));
    });
    wheels.push(ax);
  });
  [.14, -.14].forEach(z => { const g = glow(0xfff0b0, .7, .7); g.position.set(.43, .28, z); rover.add(g); });
}

/* astronaut */
const astro = dyn(G(world));
const legs = [], arms = [];
{
  astro.add(mk(new THREE.CylinderGeometry(.13, .15, .3, 10), 0xf8f8fd, 0, .36, 0, {w: .02}));
  astro.add(mk(new THREE.BoxGeometry(.2, .24, .1), 0xc8cbe0, 0, .38, -.15, {w: .02}));
  astro.add(mk(new THREE.SphereGeometry(.15, 14, 10), 0xf8f8fd, 0, .62, 0, {w: .02}));
  const v = mk(new THREE.SphereGeometry(.1, 12, 8), M(0xffc94d, {emissive: 0x6a4a00, emissiveIntensity: .5}), 0, .63, .07, {line: false});
  v.scale.set(1.1, .85, .7); astro.add(v);
  [-.065, .065].forEach(x => {
    const l = dyn(G(astro, x, .22, 0)); l.add(mk(new THREE.BoxGeometry(.08, .2, .09), 0xf8f8fd, 0, -.1, 0, {w: .015})); legs.push(l);
    const a = dyn(G(astro, x * 2.6, .46, 0)); a.add(mk(new THREE.BoxGeometry(.06, .2, .07), 0xf8f8fd, 0, -.09, 0, {w: .015})); arms.push(a);
  });
}

/* satellite */
const satO = dyn(G(world)); satO.rotation.set(.35, 0, -.22);
const sat = dyn(G(satO, 8.2, 1.2, 0));
{
  sat.add(mk(new THREE.BoxGeometry(.4, .4, .5), 0xffc94d, 0, 0, 0, {w: .025}));
  [-1, 1].forEach(s => {
    sat.add(mk(new THREE.BoxGeometry(.04, .04, .3), 0x9ea3bf, 0, 0, s * .4, {line: false}));
    sat.add(mk(panelBox(.5, .03, .8), panelMats, 0, 0, s * .95, {w: .02}));
  });
  sat.add(mk(new THREE.ConeGeometry(.16, .2, 12).rotateX(Math.PI / 2), 0xf6f6fc, .25, 0, 0, {w: .02}));
  blinker(sat, -.22, .22, 0, 0x7dff9a, 1, .2, .04);
}

/* floating rocks */
const bits = [];
const bitGeo = new THREE.DodecahedronGeometry(1, 0);
bitGeo.computeBoundingBox();
const bitW = bitGeo.boundingBox.max.x - bitGeo.boundingBox.min.x;
const bitM = new THREE.InstancedMesh(bitGeo, M(0x6c6596), 8), bitO = new THREE.InstancedMesh(bitGeo, OUT, 8);
bitM.castShadow = bitM.receiveShadow = true; bitM.frustumCulled = bitO.frustumCulled = false; bitM.userData.dyn = bitO.userData.dyn = true;
world.add(bitM, bitO);
for (let i = 0; i < 8; i++) {
  const a = i / 8 * Math.PI * 2 + rnd() * .5, r = 7 + rnd() * 1.4, s = .2 + rnd() * .35, y = -1 - rnd() * 3;
  bits.push({s, so: s + 2 * .03 / bitW, a, r, y, sp: .03 + rnd() * .04, ph: rnd() * 6, rs: (rnd() - .5) * .8});
}
const _bp = new THREE.Vector3(), _bq = new THREE.Quaternion(), _be = new THREE.Euler(), _bs = new THREE.Vector3(), _bm = new THREE.Matrix4();
bake(world);

/* ---------- sky (fixed to the world, centered on the camera like a skybox) ---------- */
const sky = G(scene);
{
  const sk = Q.tier === 'low' ? .5 : 1;
  const tx = canvasTex(2048 * sk, 1024 * sk, (x, w, h) => {
    x.scale(sk, sk); w /= sk; h /= sk;
    const g = x.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#0e0830'); g.addColorStop(.3, '#241466'); g.addColorStop(.5, '#3d2490'); g.addColorStop(.7, '#241466'); g.addColorStop(1, '#0c0728');
    x.fillStyle = g; x.fillRect(0, 0, w, h);
    const blob = (cx, cy, r, col) => {
      for (const ox of [-w, 0, w]) {
        const gr = x.createRadialGradient(cx + ox, cy, 0, cx + ox, cy, r);
        gr.addColorStop(0, col); gr.addColorStop(1, 'rgba(0,0,0,0)');
        x.fillStyle = gr; x.fillRect(cx + ox - r, cy - r, r * 2, r * 2);
      }
    };
    x.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 420; i++) {
      const u = rnd(), cy = h * (.46 + Math.sin(u * Math.PI * 2) * .16) + (rnd() - .5) * 90;
      blob(u * w, cy, 30 + rnd() * 90, `rgba(${150 + rnd() * 60 | 0},${110 + rnd() * 50 | 0},255,${.05 + rnd() * .07})`);
    }
    [[.18, .32, 260, 'rgba(255,110,190,.16)'], [.62, .68, 300, 'rgba(90,200,255,.12)'], [.85, .3, 220, 'rgba(200,120,255,.16)'], [.4, .2, 180, 'rgba(255,150,120,.08)']]
      .forEach(([u, v, r, c]) => blob(u * w, v * h, r, c));
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(170, 48, 24), new THREE.MeshBasicMaterial({map: tx, side: THREE.BackSide, depthWrite: false, fog: false}));
  dome.renderOrder = -10;
  sky.add(dome);
}
const satTex = canvasTex(512, 256, (x, w, h) => {
  const c = ['#f4a64a', '#f8c46a', '#e88a3e', '#fad48a', '#f09a48', '#f7bb5e', '#e27c3a'];
  let y = 0; let i = 0;
  while (y < h) { const b = 16 + (i * 37 % 19) * 2; x.fillStyle = c[i % c.length]; x.fillRect(0, y, w, b); y += b; i++; }
});
function makeSaturn() {
  const g = new THREE.Group(), spin = G(g);
  spin.add(mk(new THREE.SphereGeometry(2.4, 36, 24), M(0xffffff, {map: satTex}), 0, 0, 0, {w: .09}));
  const ring = new THREE.Group(); ring.rotation.set(Math.PI / 2 - .32, 0, 0); g.add(ring);
  ring.add(new THREE.Mesh(new THREE.RingGeometry(3.1, 4.5, 72), M(0xf6c453, {side: THREE.DoubleSide})));
  ring.add(new THREE.Mesh(new THREE.RingGeometry(3.55, 3.7, 72), B(0xc9893a, {side: THREE.DoubleSide})));
  ring.add(new THREE.Mesh(new THREE.RingGeometry(4.1, 4.18, 72), B(0xd99a45, {side: THREE.DoubleSide})));
  g.rotation.z = .35; g.userData.spin = spin;
  return g;
}
const earthTex = canvasTex(512, 256, (x) => {
    const w = 256, h = 128; x.scale(2, 2);
    x.fillStyle = '#3f7ef2'; x.fillRect(0, 0, w, h);
    x.fillStyle = '#5fcf6e';
    [[40, 50, 26, 30], [95, 80, 20, 26], [150, 45, 34, 22], [200, 85, 24, 18], [180, 30, 14, 10], [60, 95, 14, 12]].forEach(([cx, cy, rx, ry]) => { x.beginPath(); x.ellipse(cx, cy, rx, ry, .4, 0, 7); x.fill(); });
    x.fillStyle = 'rgba(255,255,255,.85)';
    [[70, 30, 30, 6], [130, 70, 40, 5], [30, 85, 26, 5], [210, 55, 30, 6], [170, 105, 34, 5]].forEach(([cx, cy, rx, ry]) => { x.beginPath(); x.ellipse(cx, cy, rx, ry, -.2, 0, 7); x.fill(); });
    x.fillRect(0, 0, w, 6); x.fillRect(0, h - 6, w, 6);
});
function makeEarth() {
  const g = new THREE.Group(), spin = G(g);
  spin.add(mk(new THREE.SphereGeometry(1.6, 32, 20), M(0xffffff, {map: earthTex}), 0, 0, 0, {w: .08}));
  g.add(glow(0x7fb6ff, 6, .45));
  g.rotation.z = -.4; g.userData.spin = spin;
  return g;
}
const marsTex = canvasTex(512, 256, (x, w, h) => {
  x.fillStyle = '#d8673e'; x.fillRect(0, 0, w, h);
  x.fillStyle = '#b2482b';
  [[80, 120, 60, 26], [220, 90, 40, 30], [330, 150, 70, 22], [430, 100, 36, 24], [150, 180, 44, 14], [390, 190, 30, 12]].forEach(([cx, cy, rx, ry]) => { x.beginPath(); x.ellipse(cx, cy, rx, ry, .3, 0, 7); x.fill(); });
  x.fillStyle = '#ea9064';
  [[280, 60, 50, 12], [60, 70, 30, 10], [470, 160, 28, 10]].forEach(([cx, cy, rx, ry]) => { x.beginPath(); x.ellipse(cx, cy, rx, ry, 0, 0, 7); x.fill(); });
  x.fillStyle = '#fff4ee'; x.fillRect(0, 0, w, 18); x.fillRect(0, h - 14, w, 14);
});
function makeMars() {
  const g = new THREE.Group(), spin = G(g);
  spin.add(mk(new THREE.SphereGeometry(1.3, 32, 20), M(0xffffff, {map: marsTex}), 0, 0, 0, {w: .06}));
  g.add(glow(0xff9a6a, 4.2, .3));
  g.rotation.z = .3; g.userData.spin = spin;
  return g;
}
const jupTex = canvasTex(512, 256, (x, w, h) => {
  const c = ['#e9d3b0', '#c99a6b', '#f3e4c8', '#b07a52', '#e6c79c', '#d9b48a', '#f6ead6'];
  let y = 0, i = 0;
  while (y < h) { const b = 10 + (i * 29 % 23); x.fillStyle = c[i % c.length]; x.fillRect(0, y, w, b); y += b; i++; }
  x.fillStyle = '#c8553d'; x.beginPath(); x.ellipse(330, 165, 34, 18, 0, 0, 7); x.fill();
  x.fillStyle = '#e07a5f'; x.beginPath(); x.ellipse(330, 165, 21, 10, 0, 0, 7); x.fill();
});
function makeJupiter() {
  const g = new THREE.Group(), spin = G(g);
  spin.add(mk(new THREE.SphereGeometry(2.6, 36, 24), M(0xffffff, {map: jupTex}), 0, 0, 0, {w: .1}));
  g.rotation.z = .08; g.userData.spin = spin;
  return g;
}
/* the far destinations: Uranus rolls on its side with thin rings, Neptune has its dark spot, Pluto its pale heart,
   and Proxima b is a scorched world lit by its red dwarf, which rides along as part of the model */
const uraTex = canvasTex(256, 128, (x, w, h) => {
  const c = ['#a6e8ea', '#93dde2', '#b6eff1', '#9ae2e6', '#c2f3f3'];
  for (let i = 0; i < 9; i++) { x.fillStyle = c[i % c.length]; x.fillRect(0, i * h / 9, w, h / 9 + 1); }
});
function makeUranus() {
  const g = new THREE.Group(), spin = G(g);
  spin.add(mk(new THREE.SphereGeometry(2, 36, 24), M(0xffffff, {map: uraTex}), 0, 0, 0, {w: .09}));
  const ring = new THREE.Group(); ring.rotation.set(Math.PI / 2 - .5, 0, 0); g.add(ring);
  ring.add(new THREE.Mesh(new THREE.RingGeometry(2.85, 2.95, 72), B(0xe4fbfb, {side: THREE.DoubleSide})));
  ring.add(new THREE.Mesh(new THREE.RingGeometry(3.2, 3.38, 72), B(0x86c4d4, {side: THREE.DoubleSide})));
  g.rotation.z = 1.35; g.userData.spin = spin;
  return g;
}
const nepTex = canvasTex(512, 256, (x, w, h) => {
  const c = ['#3457d5', '#2c4bc4', '#3e66e0', '#2a45b8', '#4773ea'];
  let y = 0, i = 0;
  while (y < h) { const b = 18 + (i * 31 % 17) * 2; x.fillStyle = c[i % c.length]; x.fillRect(0, y, w, b); y += b; i++; }
  x.fillStyle = '#1c2f8a'; x.beginPath(); x.ellipse(300, 150, 40, 20, 0, 0, 7); x.fill();
  x.fillStyle = 'rgba(255,255,255,.8)';
  [[330, 122, 30, 4], [120, 80, 44, 4], [440, 190, 30, 3]].forEach(([cx, cy, rx, ry]) => { x.beginPath(); x.ellipse(cx, cy, rx, ry, -.1, 0, 7); x.fill(); });
});
function makeNeptune() {
  const g = new THREE.Group(), spin = G(g);
  spin.add(mk(new THREE.SphereGeometry(1.9, 36, 24), M(0xffffff, {map: nepTex}), 0, 0, 0, {w: .09}));
  g.add(glow(0x5f8bff, 7, .4));
  g.rotation.z = .45; g.userData.spin = spin;
  return g;
}
const pluTex = canvasTex(512, 256, (x, w, h) => {
  x.fillStyle = '#c9a888'; x.fillRect(0, 0, w, h);
  x.fillStyle = '#7d5a48';
  [[70, 150, 70, 30], [200, 190, 50, 22], [430, 160, 60, 26], [150, 60, 40, 14]].forEach(([cx, cy, rx, ry]) => { x.beginPath(); x.ellipse(cx, cy, rx, ry, .2, 0, 7); x.fill(); });
  x.fillStyle = '#f6ecdc';   // the heart
  x.beginPath(); x.arc(286, 112, 26, 0, 7); x.arc(332, 112, 26, 0, 7); x.fill();
  x.beginPath(); x.moveTo(262, 122); x.lineTo(356, 122); x.lineTo(309, 180); x.closePath(); x.fill();
  x.fillStyle = '#e3d2bc'; x.fillRect(0, 0, w, 16);
});
function makePluto() {
  const g = new THREE.Group(), spin = G(g);
  spin.add(mk(new THREE.SphereGeometry(1, 32, 20), M(0xffffff, {map: pluTex}), 0, 0, 0, {w: .05}));
  g.add(glow(0xe8d4c0, 3.4, .25));
  g.rotation.z = -.3; g.userData.spin = spin;
  return g;
}
const proxTex = canvasTex(512, 256, (x, w, h) => {
  x.fillStyle = '#6d2a3c'; x.fillRect(0, 0, w, h);
  x.fillStyle = '#4a1a2c';
  [[90, 90, 60, 34], [250, 170, 80, 30], [410, 80, 56, 30], [470, 200, 40, 18]].forEach(([cx, cy, rx, ry]) => { x.beginPath(); x.ellipse(cx, cy, rx, ry, .3, 0, 7); x.fill(); });
  x.fillStyle = '#ff7a4a';
  [[150, 150, 30, 5], [330, 110, 40, 5], [60, 200, 26, 4], [440, 140, 24, 4], [230, 60, 30, 4]].forEach(([cx, cy, rx, ry]) => { x.beginPath(); x.ellipse(cx, cy, rx, ry, -.3, 0, 7); x.fill(); });
});
function makeProxima() {
  const g = new THREE.Group(), spin = G(g);
  spin.add(mk(new THREE.SphereGeometry(1.7, 32, 20), M(0xffffff, {map: proxTex}), 0, 0, 0, {w: .08}));
  g.add(glow(0xff4a3a, 6.4, .45));
  const sun = G(g, 4.6, 2.7, -9);
  sun.add(new THREE.Mesh(new THREE.SphereGeometry(.8, 20, 14), B(0xffb38a, {fog: false})), glow(0xff3a2a, 8, .85));
  g.rotation.z = .2; g.userData.spin = spin;
  return g;
}
/* every destination hangs in the base sky: [object, spin speed]. The four near ones are in the opening view; the four far ones
   sit around the rest of the sky (see resize), so they turn up one after another as the base is dragged around */
const planet = makeSaturn(), earth = makeEarth(), mars = makeMars(), jupiter = makeJupiter();
const uranus = makeUranus(), neptune = makeNeptune(), pluto = makePluto(), proxima = makeProxima();
const skyPl = [[planet, .08], [earth, .12], [mars, .1], [jupiter, .06], [uranus, .07], [neptune, .09], [pluto, .1], [proxima, .08]];
skyPl.forEach(p => sky.add(p[0]));

const starGeo = new THREE.BufferGeometry();
{
  const N = 14000, p = new Float32Array(N * 3), ph = new Float32Array(N), sz = new Float32Array(N);
  for (let i = 0; i < N; i++) { const v = new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1); if (v.lengthSq() > 1 || v.lengthSq() < .01) { i--; continue; } v.setLength(166); p.set([v.x, v.y, v.z], i * 3); ph[i] = rnd(); sz[i] = 1.6 + rnd() * rnd() * rnd() * 4.8; }
  starGeo.setAttribute('position', new THREE.BufferAttribute(p, 3));
  starGeo.setAttribute('ph', new THREE.BufferAttribute(ph, 1));
  starGeo.setAttribute('sz', new THREE.BufferAttribute(sz, 1));
}
const starMat = new THREE.ShaderMaterial({
  uniforms: {t: {value: 0}, pr: {value: renderer.getPixelRatio()}},
  vertexShader: 'attribute float ph;attribute float sz;uniform float t;uniform float pr;varying float a;void main(){a=.5+.5*sin(t*(.8+ph*2.2)+ph*6.283);gl_PointSize=sz*pr*(.75+.45*a);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader: 'varying float a;void main(){float d=length(gl_PointCoord-.5);if(d>.5)discard;gl_FragColor=vec4(1.,.96,.88,(.5+.5*a)*smoothstep(.5,.05,d));}',
  transparent: true, depthWrite: false
});
starGeo.setDrawRange(0, Q.stars);
const stars = new THREE.Points(starGeo, starMat);
sky.add(stars);

const sparkTex = canvasTex(64, 64, (x) => {
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 20);
  g.addColorStop(0, 'rgba(255,246,216,.7)'); g.addColorStop(1, 'rgba(255,246,216,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  x.translate(32, 32); x.beginPath();
  for (let i = 0; i < 8; i++) { const r = i % 2 ? 5 : 30, a = i * Math.PI / 4 - Math.PI / 2; x.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
  x.closePath(); x.fillStyle = '#fff6d8'; x.fill();
});
/* sparkles: a single instanced draw call, animated in the shader */
{
  const N = 110, off = new Float32Array(N * 3), par = new Float32Array(N * 3), v = new THREE.Vector3();
  for (let i = 0; i < N; i++) {
    const a = rnd() * Math.PI * 2, e = -.35 + rnd() * 1.3;
    v.set(Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)).multiplyScalar(164);
    off[i * 3] = v.x; off[i * 3 + 1] = v.y; off[i * 3 + 2] = v.z;
    par[i * 3] = .9 + rnd() * 1.6; par[i * 3 + 1] = rnd() * 6; par[i * 3 + 2] = .8 + rnd() * 1.6;
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-.5, -.5, 0, .5, -.5, 0, .5, .5, 0, -.5, .5, 0]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute('off', new THREE.InstancedBufferAttribute(off, 3));
  g.setAttribute('par', new THREE.InstancedBufferAttribute(par, 3));
  g.instanceCount = N;
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
    uniforms: {t: starMat.uniforms.t, map: {value: sparkTex}},
    vertexShader: 'attribute vec3 off;attribute vec3 par;uniform float t;varying vec2 vUv;void main(){vUv=position.xy+.5;float s=par.x*(.55+.45*sin(t*par.z+par.y))*2.4;float r=sin(t*.3+par.y)*.2;float c=cos(r),n=sin(r);vec4 mv=modelViewMatrix*vec4(off,1.);mv.xy+=vec2(position.x*c-position.y*n,position.x*n+position.y*c)*s;gl_Position=projectionMatrix*mv;}',
    fragmentShader: 'uniform sampler2D map;varying vec2 vUv;void main(){gl_FragColor=texture2D(map,vUv);}',
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
  }));
  m.frustumCulled = false; sky.add(m);
}
const streakTex = canvasTex(256, 8, (x, w, h) => {
  const g = x.createLinearGradient(0, 0, w, 0); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(255,250,230,1)');
  x.fillStyle = g; x.fillRect(0, 0, w, h);
});
const streak = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), B(0xffffff, {map: streakTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false}));
const snap = G(sky); snap.add(streak);

/* ---------- framing ---------- */
let dist = 30, vh = 1, vw = 1;
const TGT = new THREE.Vector3(0, -2.3, 0);
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  cam.aspect = w / h;
  const ta = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
  const prev = dist;
  dist = Math.max(9.6 / ta, 8.4 / (ta * cam.aspect));
  ctl.target.copy(TGT); ctl.minDistance = dist * .45; ctl.maxDistance = dist * 1.7;
  if (firstFit) { const el = .43; cam.position.set(Math.sin(AZ) * Math.cos(el) * dist, Math.sin(el) * dist + TGT.y, Math.cos(AZ) * Math.cos(el) * dist); firstFit = false; }
  else cam.position.sub(TGT).multiplyScalar(dist / prev).add(TGT);
  ctl.update();
  cam.updateProjectionMatrix();
  vh = ta; vw = ta * cam.aspect;
  if (!placed) {
    cam.updateMatrixWorld();
    const at = (fx, fy) => new THREE.Vector3(fx * vw, fy * vh, -1).applyQuaternion(cam.quaternion).setLength(160);
    /* spread around the edges, clear of the base and the UI; on a tall screen the free sky is above and below the island */
    const tall = cam.aspect < 1, k = 160 / 70;
    planet.position.copy(at(Math.min(.66, .92 - .07 / vw), .58));
    earth.position.copy(at(-Math.min(.72, .92 - .03 / vw), .3));
    mars.position.copy(at(Math.min(.8, .92 - .04 / vw), tall ? -.6 : -.3));
    jupiter.position.copy(at(-Math.min(.74, .92 - .052 / vw), tall ? -.48 : -.56));
    planet.scale.setScalar(k); earth.scale.setScalar(k); mars.scale.setScalar(k * .9); jupiter.scale.setScalar(k * .8);
    /* the far ones take the same kind of spots (upper and lower corners) in the views further round, one every fifth of a turn or so */
    const far = (o, fx, fy, a, s) => { o.position.copy(at(fx, fy)).applyAxisAngle(THREE.Object3D.DefaultUp, a); o.scale.setScalar(k * s); };
    far(uranus, -Math.min(.6, .92 - .07 / vw), tall ? .56 : .34, 1.45, .7); far(neptune, Math.min(.7, .92 - .05 / vw), tall ? -.52 : -.4, 2.6, .8);
    far(pluto, Math.min(.66, .92 - .04 / vw), .5, -2.6, .9); far(proxima, -Math.min(.5, .92 - .1 / vw), tall ? -.5 : -.42, -1.45, .65);
    placed = true;
  }
  starMat.uniforms.pr.value = renderer.getPixelRatio();
  cam2.aspect = cam.aspect;
  cam2.fov = cam.aspect < 1 ? Math.min(95, 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(32)) / cam.aspect))) : 55;
  cam2.updateProjectionMatrix();
  const hh2 = 9 * Math.tan(THREE.MathUtils.degToRad(cam2.fov / 2));
  by = Math.min(3.4, hh2 * .62); bx = Math.max(2, Math.min(7.5, hh2 * cam.aspect * .8));
}
addEventListener('resize', resize);

/* ---------- animation ---------- */
const CY = 18;
function rocketState(t) {
  const c = t % CY; let y = 0, f = 0, sh = 0;
  if (c < 6) { /* countdown */ }
  else if (c < 7.5) { f = (c - 6) / 1.5; sh = f; }                                           // ignition
  else if (c < 11.5) { const u = c - 7.5; y = 1.6 * u * u; f = 1; }                         // liftoff
  else if (c < 13) y = 40;                                                                  // in orbit
  else if (c < 17.3) { const p = (c - 13) / 4.3; y = 26 * Math.pow(1 - p, 2.2); f = .55 + .45 * Math.min(1, p * 1.3); }   // landing
  else f = Math.max(0, 1 - (c - 17.3) / .5);                                                // on the pad
  return {y, f, sh};
}

const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;

let last = 0, shN = 0, benching = false;
function draw(t, dt = 0) {
  /* camera */
  baseTick(t, dt);
  if (mode === 'base') { if (idle >= 0 && tab !== 'hangar') { idle += dt; if (idle > 5 && !RM) ctl.autoRotate = true; } if (!benching) ctl.update(); }

  world.position.y = Math.sin(t * .6) * .18;
  world.rotation.z = Math.sin(t * .4) * .012;
  world.rotation.x = Math.sin(t * .33) * .01;

  /* observatory */
  dome.rotation.y = 2.07 + .9 * Math.sin(t * .15);
  pivot.rotation.z = Math.PI / 2 - (.62 + .12 * Math.sin(t * .23));

  /* radar */
  yaw.rotation.y = t * .55;
  tilt.rotation.z = .75 + .25 * Math.sin(t * .5);

  /* panels */
  panels.forEach((p, i) => { p.rotation.x = .48 + .1 * Math.sin(t * .2 + i * .3); });

  /* rocket */
  const r = mode === 'launch' && lt >= 0 ? rocketState(6 + lt) : {y: 0, f: 0, sh: 0};
  rk.position.set((Math.random() - .5) * .05 * r.sh, .5 + r.y, (Math.random() - .5) * .05 * r.sh);
  rk.visible = r.y < 35;
  flame.visible = r.f > .01;
  flame.scale.set(r.f, r.f * (.85 + Math.random() * .35), r.f);
  fl.intensity = r.f * 2.2;
  if (r.f > .15 && r.y < 3.2 && dt > 0) {
    smokeAcc += dt * 34 * r.f;
    while (smokeAcc > 1) {
      smokeAcc--;
      const s = smoke.find(s => s.life >= s.max);
      if (!s) break;
      const a = Math.random() * Math.PI * 2, sp = 1.1 + Math.random() * 1.4;
      s.m.position.set((Math.random() - .5) * .3, .35, (Math.random() - .5) * .3);
      s.v.set(Math.cos(a) * sp, .2 + Math.random() * .6, Math.sin(a) * sp);
      s.life = 0; s.max = 1.1 + Math.random() * .9; s.m.visible = true;
      s.m.rotation.set(Math.random() * 3, Math.random() * 3, 0);
    }
  }
  smoke.forEach(s => {
    if (s.life >= s.max) { s.m.visible = false; return; }
    s.life += dt; const p = Math.min(1, s.life / s.max);
    s.m.position.addScaledVector(s.v, dt);
    s.v.multiplyScalar(Math.pow(.25, dt));
    s.m.scale.setScalar(.45 + p * 1.7);
    s.m.material.opacity = .9 * (1 - p);
  });
  if (mode === 'launch') {
    rk.getWorldPosition(tmpV);
    look.lerp(tmpV, 1 - Math.exp(-dt * 3));
    camGoal.copy(look).add(launchOff);
    cam.position.lerp(camGoal, 1 - Math.exp(-dt * 1.6));
    cam.lookAt(look);
  }

  /* rover */
  const ra = t * .19 + 1.2, rr = 4.7;
  rover.position.set(Math.cos(ra) * rr, T + .01, Math.sin(ra) * rr);
  rover.rotation.y = Math.atan2(-Math.cos(ra), -Math.sin(ra));
  wheels.forEach(w => { w.rotation.z = -t * .19 * rr / .14; });

  /* astronaut */
  const aa = -t * .55;
  const hop = Math.abs(Math.sin(t * 2.6));
  astro.position.set(.6 + Math.cos(aa) * .42, T + hop * .22, -1.5 + Math.sin(aa) * .42);
  astro.rotation.y = Math.atan2(Math.sin(aa), -Math.cos(aa)) ;
  legs.forEach((l, i) => { l.rotation.x = Math.sin(t * 5.2 + i * Math.PI) * .5; });
  arms.forEach((a, i) => { a.rotation.x = Math.sin(t * 5.2 + i * Math.PI + Math.PI) * .6; a.rotation.z = (i ? -1 : 1) * (.15 + hop * .25); });

  /* satellite and rocks */
  satO.rotation.y = t * .22;
  sat.rotation.x = t * .4;
  for (let i = 0; i < bits.length; i++) {
    const b = bits[i], a = b.a + t * b.sp;
    _bp.set(Math.cos(a) * b.r, b.y + Math.sin(t * .8 + b.ph) * .25, Math.sin(a) * b.r);
    _bq.setFromEuler(_be.set(t * b.rs, t * b.rs * .7, b.ph));
    bitM.setMatrixAt(i, _bm.compose(_bp, _bq, _bs.setScalar(b.s)));
    bitO.setMatrixAt(i, _bm.compose(_bp, _bq, _bs.setScalar(b.so)));
  }
  bitM.instanceMatrix.needsUpdate = bitO.instanceMatrix.needsUpdate = true;

  /* lights */
  blinkers.forEach(b => {
    const on = ((t + b.ph) % b.per) < b.per * .35;
    b.mat.color.copy(on ? b.on : b.off); b.g.visible = on;
  });
  crystals.forEach((g, i) => { g.material.opacity = .3 + .2 * Math.sin(t * 1.5 + i * 1.7); });

  /* sky */
  starMat.uniforms.t.value = t;
  for (let i = 0; i < skyPl.length; i++) skyPl[i][0].userData.spin.rotation.y = t * skyPl[i][1];
  sky.position.copy(cam.position);
  const sc = t % 7, cyc = Math.floor(t / 7);
  if (cyc !== snap.userData.c) { snap.userData.c = cyc; snap.quaternion.copy(cam.quaternion); }
  if (sc < 1) {
    const p = sc, x0 = .9, y0 = .95, dx = -.9, dy = -.5, D = 150;
    streak.visible = true;
    const len = 21 * Math.sin(p * Math.PI);
    streak.position.set((x0 + dx * p) * vw * D, (y0 + dy * p) * vh * D, -D);
    streak.rotation.z = Math.atan2(dy * vh, dx * vw) + Math.PI;
    streak.scale.set(Math.max(len, .01), .33, 1);
    streak.material.opacity = Math.sin(p * Math.PI);
  } else streak.visible = false;

  renderBase();
}
/* the shadow map is refreshed every other frame: things in the base move slowly, so it is not noticeable */
function renderBase() {
  if (Q.shadow && (shN++ & 1) === 0) renderer.shadowMap.needsUpdate = true;
  renderer.render(scene, cam);
}


/* ================= GAME ================= */
/* ---------- language (English / Spanish) ---------- */
const LKEY = 'seleneMoonBase.lang';
const I18N = {
  en: {
    title: 'Selene Moon Base', credits: 'Credits', hint: 'Drag to rotate · scroll or pinch to zoom', close: 'Close',
    collect: 'Collect {n} ◎ from the mine',
    tab_travel: 'Travel', tab_hangar: 'Hangar', tab_shop: 'Shop', tab_build: 'Build', tab_missions: 'Missions',
    t_travel: 'Choose a destination', t_hangar: 'Hangar', t_shop: 'Upgrade shop', t_build: 'Expand the base', t_missions: 'Missions',
    lives: 'Lives', agility: 'Agility', dodged: 'Dodged', headingTo: 'Heading to {name}',
    hintKeys: 'Arrows or WASD: dodge and collect coins · Space: shoot', fire: 'Fire', laser: 'Laser',
    hintCharge: ' · hold and release: charged shot', hintNova: ' · N: Nova', nova: 'Nova', cores: 'Red cores', arsenal: 'Arsenal', arsenalNote: 'Paid with red cores ◆: shoot down the glowing red meteors', noCores: 'Not enough red cores', coreFt: '+1 ◆', full: 'Full', enemyFt: 'Enemies!', bossFt: 'Mothership!', bossN: 'Mothership', boss2Ft: 'Star Devourer!', boss2N: 'Star Devourer', rageFt: 'It is enraged!',
    earned: 'You earned', retry: 'Retry', home: 'Back to base',
    musicOn: 'Music: on', musicOff: 'Music: off', soundOn: 'Sound: on', soundOff: 'Sound: off',
    musicTip: 'Music (M)', soundTip: 'Sound (mutes everything)', langSwitch: 'Cambiar a español',
    max: 'max', fpsTip: 'Real FPS and the maximum possible without the screen limit. Tap to measure again', fpsAria: 'Measure maximum FPS',
    noFunds: 'Not enough credits', notDone: 'Mission not completed yet', cheatOn: 'Infinite credits on', cheatOff: 'Infinite credits off',
    equipped: 'Equipped', equip: 'Equip', maxed: 'Maxed', built: 'Built', claimed: 'Claimed',
    view: 'View {name}', reach: 'Reach {name}', rocketNote: 'Ship: {name} · {n} lives', launchTo: 'Launch to {name}',
    liftoff: 'Liftoff!', shieldBroken: 'Shield broken', streakFt: '+5 streak', pwMagnet: 'Magnet', pwShield: 'Shield',
    outOfLives: 'Out of lives', dragOrbit: 'Drag to orbit around it.',
    lossText: 'You made it {pct}% of the way to {name}. You keep {keep}% of your loot.',
    coins: 'Coins', crystals: 'Crystals', streaks: 'Streaks of 10', multiplier: 'Multiplier', arrivalBonus: 'Arrival bonus', livesLeft: 'Lives left',
    rockets: {
      pioneer: {name: 'Rocket', perk: 'Balanced'}, hummingbird: {name: 'UFO', perk: 'Agile and small'},
      bison: {name: 'Driller', perk: 'Tough'}, magpie: {name: 'Orbital pod', perk: 'Magnet and extra loot'}, comet: {name: 'Shuttle', perk: 'Rechargeable shield'},
      phoenix: {name: 'Fighter', perk: 'Triple laser'}
    },
    upgrades: {magnet: {n: 'Magnet', d: 'Pulls in coins'}, engines: {n: 'Engines', d: 'More speed'}, cargo: {n: 'Cargo hold', d: 'More loot'}},
    arsenalItems: {
      rate: {n: 'Fire rate', d: 'Shoots 15% faster per level'}, power: {n: 'Power', d: '+1 damage per bolt per level'}, pierce: {n: 'Piercing', d: 'Each bolt goes through 1 meteor'},
      charge: {n: 'Charged shot', d: 'Hold fire, then release: one huge bolt'}, nova: {n: 'Nova', d: 'One use: blows up every meteor in sight (N key or button)'}
    },
    buildings: {
      mine: {n: 'Crystal mine', d: 'Earns ◎ on its own'}, tower: {n: 'Control tower', d: '+1 life'}, lab: {n: 'Laboratory', d: 'Power-ups +30%'},
      bank: {n: 'Orbital bank', d: 'Bigger arrival bonus'}, radar: {n: 'Warning radar', d: 'Marks dangerous meteors'}
    },
    pow: {magnet: 'Magnet', shield: 'Shield', x2: 'Coins ×2', life: '+1 life'},
    dest: {
      earth: {n: 'Earth', name: 'Earth', km: '384,400 km', diff: 'Easy', title: 'You reached Earth!', fact: 'Oceans cover 71% of the planet.'},
      mars: {n: 'Mars', name: 'Mars', km: '55 to 400 million km', diff: 'Medium', title: 'You reached Mars!', fact: 'It is home to Olympus Mons, a volcano about two and a half times taller than Everest.'},
      jupiter: {n: 'Jupiter', name: 'Jupiter', km: '590 to 970 million km', diff: 'Hard', title: 'You reached Jupiter!', fact: 'Its Great Red Spot is a storm bigger than Earth.'},
      saturn: {n: 'Saturn', name: 'Saturn', km: '1,200 to 1,660 million km', diff: 'Very hard', title: 'You reached Saturn!', fact: 'It is so light it would float in water, and its rings are made of ice and rock.'},
      uranus: {n: 'Uranus', name: 'Uranus', km: '2,600 to 3,200 million km', diff: 'Extreme', title: 'You reached Uranus!', fact: 'It spins lying on its side, tilted 98 degrees, so it rolls around the Sun like a ball.'},
      neptune: {n: 'Neptune', name: 'Neptune', km: '4,300 to 4,700 million km', diff: 'Brutal', title: 'You reached Neptune!', fact: 'It has the fastest winds in the solar system: more than 2,000 km/h.'},
      pluto: {n: 'Pluto', name: 'Pluto', km: '4,300 to 7,500 million km', diff: 'Nightmare', title: 'You reached Pluto!', fact: 'This dwarf planet wears a giant pale heart; its left half is a plain of nitrogen ice about 1,000 km wide.'},
      proxima: {n: 'Proxima b', name: 'Proxima b', km: '4.2 light-years (40 trillion km)', diff: 'Legendary', title: 'You reached Proxima b!', fact: 'It orbits Proxima Centauri, the closest star to the Sun, and its year lasts only 11 days.'}
    },
    missions: {
      r_earth: 'Reach Earth', r_mars: 'Reach Mars', r_jupiter: 'Reach Jupiter', r_saturn: 'Reach Saturn', r_uranus: 'Reach Uranus', r_neptune: 'Reach Neptune', r_pluto: 'Reach Pluto', r_proxima: 'Reach Proxima b',
      dodge500: 'Dodge 500 meteors', coins300: 'Collect 300 coins', flawless: 'Reach a planet without losing a life',
      streak40: 'Dodge 40 meteors in a row', build3: 'Build 3 buildings', rockets3: 'Own 3 ships', reds10: 'Destroy 10 red meteors', kills25: 'Shoot down 25 enemy ships'
    }
  },
  es: {
    title: 'Base lunar Selene', credits: 'Créditos', hint: 'Arrastra para girar · rueda o pellizco para acercar', close: 'Cerrar',
    collect: 'Recoger {n} ◎ de la mina',
    tab_travel: 'Viajar', tab_hangar: 'Hangar', tab_shop: 'Tienda', tab_build: 'Construir', tab_missions: 'Misiones',
    t_travel: 'Elige un destino', t_hangar: 'Hangar', t_shop: 'Tienda de mejoras', t_build: 'Ampliar la base', t_missions: 'Misiones',
    lives: 'Vidas', agility: 'Agilidad', dodged: 'Esquivados', headingTo: 'Rumbo a {name}',
    hintKeys: 'Flechas o WASD: esquiva y recoge monedas · Espacio: dispara', fire: 'Disparar', laser: 'Láser',
    hintCharge: ' · mantén y suelta: disparo cargado', hintNova: ' · N: Nova', nova: 'Nova', cores: 'Núcleos rojos', arsenal: 'Arsenal', arsenalNote: 'Se paga con núcleos rojos ◆: derriba los meteoritos rojos que brillan', noCores: 'Te faltan núcleos rojos', coreFt: '+1 ◆', full: 'Lleno', enemyFt: '¡Enemigos!', bossFt: '¡Nave nodriza!', bossN: 'Nave nodriza', boss2Ft: '¡Devorador de estrellas!', boss2N: 'Devorador de estrellas', rageFt: '¡Está furioso!',
    earned: 'Ganaste', retry: 'Reintentar', home: 'Volver a la base',
    musicOn: 'Música: activada', musicOff: 'Música: apagada', soundOn: 'Sonido: activado', soundOff: 'Sonido: apagado',
    musicTip: 'Música (M)', soundTip: 'Sonido (silencia todo)', langSwitch: 'Switch to English',
    max: 'máx', fpsTip: 'FPS reales y máximos posibles sin el límite de la pantalla. Toca para volver a medir', fpsAria: 'Medir los FPS máximos',
    noFunds: 'Saldo insuficiente', notDone: 'Misión sin completar', cheatOn: 'Créditos infinitos activados', cheatOff: 'Créditos infinitos desactivados',
    equipped: 'Equipado', equip: 'Equipar', maxed: 'Máximo', built: 'Listo', claimed: 'Cobrado',
    view: 'Ver {name}', reach: 'Llega a {name}', rocketNote: 'Nave: {name} · {n} vidas', launchTo: 'Despegar hacia {name}',
    liftoff: '¡Despegue!', shieldBroken: 'Escudo roto', streakFt: '+5 racha', pwMagnet: 'Imán', pwShield: 'Escudo',
    outOfLives: 'Te quedaste sin vidas', dragOrbit: 'Arrastra para rodearlo.',
    lossText: 'Llegaste al {pct} % del camino a {name}. Conservas el {keep} % del botín.',
    coins: 'Monedas', crystals: 'Cristales', streaks: 'Rachas de 10', multiplier: 'Multiplicador', arrivalBonus: 'Bono de llegada', livesLeft: 'Vidas restantes',
    rockets: {
      pioneer: {name: 'Cohete', perk: 'Equilibrado'}, hummingbird: {name: 'Ovni', perk: 'Ágil y pequeño'},
      bison: {name: 'Perforadora', perk: 'Resistente'}, magpie: {name: 'Cápsula orbital', perk: 'Imán y botín extra'}, comet: {name: 'Transbordador', perk: 'Escudo recargable'},
      phoenix: {name: 'Caza', perk: 'Láser triple'}
    },
    upgrades: {magnet: {n: 'Imán', d: 'Atrae monedas'}, engines: {n: 'Motores', d: 'Más velocidad'}, cargo: {n: 'Bodega', d: 'Más botín'}},
    arsenalItems: {
      rate: {n: 'Cadencia', d: 'Dispara un 15 % más rápido por nivel'}, power: {n: 'Potencia', d: '+1 de daño por disparo por nivel'}, pierce: {n: 'Perforante', d: 'Cada disparo atraviesa 1 meteorito'},
      charge: {n: 'Disparo cargado', d: 'Mantén el disparo y suelta: un rayo enorme'}, nova: {n: 'Nova', d: 'Un uso: revienta todos los meteoritos a la vista (tecla N o botón)'}
    },
    buildings: {
      mine: {n: 'Mina de cristal', d: 'Genera ◎ sola'}, tower: {n: 'Torre de control', d: '+1 vida'}, lab: {n: 'Laboratorio', d: 'Potenciadores +30 %'},
      bank: {n: 'Banco orbital', d: 'Más bono al llegar'}, radar: {n: 'Radar de alerta', d: 'Marca meteoritos peligrosos'}
    },
    pow: {magnet: 'Imán', shield: 'Escudo', x2: 'Monedas ×2', life: '+1 vida'},
    dest: {
      earth: {n: 'Tierra', name: 'la Tierra', km: '384.400 km', diff: 'Fácil', title: '¡Llegaste a la Tierra!', fact: 'Los océanos cubren el 71 % del planeta.'},
      mars: {n: 'Marte', name: 'Marte', km: '55 a 400 millones de km', diff: 'Media', title: '¡Llegaste a Marte!', fact: 'Allí está el Monte Olimpo, un volcán unas dos veces y media más alto que el Everest.'},
      jupiter: {n: 'Júpiter', name: 'Júpiter', km: '590 a 970 millones de km', diff: 'Difícil', title: '¡Llegaste a Júpiter!', fact: 'Su Gran Mancha Roja es una tormenta más grande que la Tierra.'},
      saturn: {n: 'Saturno', name: 'Saturno', km: '1.200 a 1.660 millones de km', diff: 'Muy difícil', title: '¡Llegaste a Saturno!', fact: 'Es tan poco denso que flotaría en el agua, y sus anillos son de hielo y roca.'},
      uranus: {n: 'Urano', name: 'Urano', km: '2.600 a 3.200 millones de km', diff: 'Extrema', title: '¡Llegaste a Urano!', fact: 'Gira acostado, inclinado 98 grados, así que da la vuelta al Sol rodando como una pelota.'},
      neptune: {n: 'Neptuno', name: 'Neptuno', km: '4.300 a 4.700 millones de km', diff: 'Brutal', title: '¡Llegaste a Neptuno!', fact: 'Tiene los vientos más rápidos del sistema solar: más de 2.000 km/h.'},
      pluto: {n: 'Plutón', name: 'Plutón', km: '4.300 a 7.500 millones de km', diff: 'Pesadilla', title: '¡Llegaste a Plutón!', fact: 'Este planeta enano luce un gran corazón claro; su mitad izquierda es una llanura de hielo de nitrógeno de unos 1.000 km de ancho.'},
      proxima: {n: 'Próxima b', name: 'Próxima b', km: '4,2 años luz (40 billones de km)', diff: 'Legendaria', title: '¡Llegaste a Próxima b!', fact: 'Gira alrededor de Próxima Centauri, la estrella más cercana al Sol, y su año dura solo 11 días.'}
    },
    missions: {
      r_earth: 'Llega a la Tierra', r_mars: 'Llega a Marte', r_jupiter: 'Llega a Júpiter', r_saturn: 'Llega a Saturno', r_uranus: 'Llega a Urano', r_neptune: 'Llega a Neptuno', r_pluto: 'Llega a Plutón', r_proxima: 'Llega a Próxima b',
      dodge500: 'Esquiva 500 meteoritos', coins300: 'Recoge 300 monedas', flawless: 'Llega a un planeta sin perder vidas',
      streak40: 'Esquiva 40 meteoritos seguidos', build3: 'Construye 3 edificios', rockets3: 'Consigue 3 naves', reds10: 'Destruye 10 meteoritos rojos', kills25: 'Derriba 25 naves enemigas'
    }
  }
};
let LANG = (() => {
  try { const s = localStorage.getItem(LKEY); if (s === 'en' || s === 'es') return s; } catch (e) {}
  return /^es\b/i.test(navigator.language || '') ? 'es' : 'en';
})();
/* tr('key', {name: 'x'}) fills {name}; item('rockets', 'comet').name reads a translated data entry */
const tr = (k, v) => {
  let s = I18N[LANG][k] ?? I18N.en[k] ?? k;
  if (v) for (const n in v) s = s.split('{' + n + '}').join(v[n]);
  return s;
};
const item = (group, id) => I18N[LANG][group][id];

const $ = id => document.getElementById(id);
const fmt = n => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, LANG === 'es' ? '.' : ',');
const hex = n => '#' + n.toString(16).padStart(6, '0');
const rand = (a, b) => a + Math.random() * (b - a);
const dec = x => { const t = String(+x.toFixed(2)); return LANG === 'es' ? t.replace('.', ',') : t; };

/* ---------- game data (texts live in I18N) ---------- */
/* one ship per level, sorted by price. model = builder in SHIPS; cy/rx = where the model's middle is and how far it leans back
   in flight (the saucer flies flat). fire = its laser: rate (volleys per second), dmg per bolt, x = muzzle offsets (one bolt
   each), fan = how much the side bolts open, sp = bolt speed, w/len = bolt thickness and length */
const ROCKETS = [
  {id: 'pioneer', model: 'rocket', body: 0xf8f8fd, acc: 0xff5b4f, lives: 3, sx: 10, hb: .45, inv: 1.6, price: 0,
    fire: {rate: 2.2, dmg: 1, x: [0], sp: 90, w: .9, len: 2.2}},
  {id: 'hummingbird', model: 'saucer', body: 0x8a5cf0, acc: 0x4fc8ff, scale: .9, cy: .45, rx: 1.12, lives: 3, sx: 13, hb: .42, inv: 1.6, price: 450,
    fire: {rate: 4, dmg: 1, x: [0], sp: 115, w: .9, len: 2.6}},
  {id: 'bison', model: 'drill', body: 0xffb62e, acc: 0x8d93b5, lives: 5, sx: 8.5, hb: .55, inv: 2.2, price: 900, unlock: 'mars',
    fire: {rate: 1.6, dmg: 3, x: [0], sp: 95, w: 2.1, len: 3}},
  {id: 'magpie', model: 'pod', body: 0x9b5de5, acc: 0xf4f2ff, cy: 1.1, lives: 3, sx: 10.5, hb: .45, inv: 1.6, magnet: 1.2, loot: 1.25, price: 1600, unlock: 'jupiter',
    fire: {rate: 2.6, dmg: 1, x: [-.6, .6], sp: 115, w: 1.2, len: 3}},
  {id: 'comet', model: 'shuttle', body: 0xf4f4fc, acc: 0x8a5cf0, blue: true, lives: 4, sx: 12.5, hb: .4, inv: 1.6, shieldRegen: 20, price: 3000, unlock: 'saturn',
    fire: {rate: 3.6, dmg: 1, x: [-.7, .7], sp: 135, w: 1.4, len: 3.8}},
  {id: 'phoenix', model: 'fighter', body: 0x7a4fe0, acc: 0xffc533, scale: .92, lives: 4, sx: 13, hb: .42, inv: 1.6, price: 5000, unlock: 'saturn',
    fire: {rate: 4.4, dmg: 1, x: [-.85, 0, .85], sp: 155, w: 1.6, len: 4.6}}
];
ROCKETS.forEach((r, i) => { r.lvl = i + 1; r.fire.dps = r.fire.rate * r.fire.dmg * r.fire.x.length; });
const DPS_MAX = Math.max(...ROCKETS.map(r => r.fire.dps));
const RK = Object.fromEntries(ROCKETS.map(r => [r.id, r]));
const UPG = [
  {id: 'magnet', v: [0, .3, .6, 1]},
  {id: 'engines', v: [0, .06, .12, .18]},
  {id: 'cargo', v: [0, .1, .2, .3]}
];
const UPG_P = [120, 300, 650];
/* arsenal: laser upgrades for every ship, paid with red cores (◆), which only drop from red meteors shot down.
   v = bonus per level (rate: share of extra fire rate; power: extra damage per bolt), p = price of each level in ◆.
   pierce = each bolt goes through one meteor; charge = hold fire CHG_T seconds and release for one big piercing bolt */
const ARS = [
  {id: 'rate', v: [0, .15, .3, .45], p: [3, 6, 10]},
  {id: 'power', v: [0, 1, 2, 3], p: [3, 6, 10]},
  {id: 'pierce', p: [8]},
  {id: 'charge', p: [12]}
];
const NOVA = {p: 4, max: 3}, CHG_T = .8, CHG_DMG = 8, RED_EVERY = 25;
const BLD = [
  {id: 'mine', x: -1.9, z: 1.3, p: [300, 700, 1400]},
  {id: 'tower', x: 2.0, z: .1, p: [800]},
  {id: 'lab', x: .9, z: -.35, p: [600]},
  {id: 'bank', x: .9, z: 3.3, p: [700]},
  {id: 'radar', x: -2.9, z: -2.5, p: [500]}
];
const MINE = {rate: [0, 4, 8, 12], cap: [0, 100, 200, 300]};
const DORDER = ['earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto', 'proxima'];
/* en = enemies per wave and waves: [drones, gunships, waves, interceptors, heavies]; boss = the last wave is a boss (1 = the mothership, 2 = the Star
   Devourer) with bh hit points of its own, so a boss fight can be tuned apart from the rest; eh/ef/eb = enemy toughness, fire rate and bolt speed;
   rew = reward shown on the card; core = red cores a red meteor drops; hp = how much tougher its meteors are against lasers; dur = seconds of flight; spd/acc = meteor speed; int = spawn interval; mult = loot multiplier;
   px/py/s0/s1 = where the planet sits and grows during the flight; S/R = planet scale and orbit radius on arrival.
   The curve: Earth and Mars stay gentle for a new player. From Jupiter on hp and eh climb steeply (about x1.35 per planet), so on the far
   planets the starter laser (2.2 damage a second) cannot break a big rock or a gunship before it is gone and has to dodge, while a maxed
   fighter (about 75) still clears them. ef and eb climb too: each planet's enemies shoot more often and their bolts fly faster */
const DEST = {
  earth: {id: 'earth', en: [2, 0, 2], eh: 1, ef: 1, eb: 28, core: 1, hp: 1, rew: 150, dur: 40, spd: 36, acc: 18, int: .62, rMin: .55, rMax: 1.45, mult: 1, bonus: 40, unlock: null, px: -10, py: 5, s0: .9, s1: 2.6, S: 5, R: 14},
  mars: {id: 'mars', en: [3, 0, 2], eh: 1.25, ef: 1.05, eb: 30, core: 2, hp: 1.25, rew: 270, dur: 48, spd: 37, acc: 21, int: .56, rMin: .55, rMax: 1.55, mult: 1.5, bonus: 80, unlock: 'earth', px: 10, py: 4, s0: 1.2, s1: 3.4, S: 6, R: 13},
  jupiter: {id: 'jupiter', en: [2, 1, 3], eh: 1.8, ef: 1.15, eb: 33, core: 2, hp: 1.8, rew: 420, dur: 55, spd: 39, acc: 24, int: .5, rMin: .55, rMax: 1.65, mult: 2, bonus: 130, unlock: 'mars', px: -11, py: 5, s0: .45, s1: 1.5, S: 4, R: 19},
  saturn: {id: 'saturn', en: [3, 1, 3], eh: 2.6, ef: 1.3, eb: 36, core: 3, hp: 2.6, rew: 680, dur: 60, spd: 40, acc: 26, int: .46, rMin: .55, rMax: 1.7, mult: 3, bonus: 200, unlock: 'jupiter', px: 11, py: 5, s0: .5, s1: 1.6, S: 4, R: 24},
  uranus: {id: 'uranus', en: [3, 1, 4, 1, 0], boss: 1, bh: 450, eh: 3.8, ef: 1.45, eb: 40, core: 3, hp: 3.6, rew: 950, dur: 64, spd: 41, acc: 27, int: .47, rMin: .6, rMax: 1.9, mult: 3.6, bonus: 280, unlock: 'saturn', px: -11, py: 5, s0: .55, s1: 1.7, S: 4, R: 19},
  neptune: {id: 'neptune', en: [2, 1, 4, 1, 1], boss: 1, bh: 800, eh: 5.2, ef: 1.6, eb: 44, core: 4, hp: 5, rew: 1250, dur: 68, spd: 42, acc: 28, int: .48, rMin: .65, rMax: 2.05, mult: 4.3, bonus: 380, unlock: 'uranus', px: 11, py: 5, s0: .6, s1: 2, S: 4.2, R: 16},
  pluto: {id: 'pluto', en: [2, 1, 4, 2, 1], boss: 1, bh: 1300, eh: 7, ef: 1.75, eb: 48, core: 4, hp: 6.5, rew: 1600, dur: 72, spd: 43, acc: 29, int: .49, rMin: .7, rMax: 2.2, mult: 5.2, bonus: 500, unlock: 'neptune', px: -10, py: 4.5, s0: 1.2, s1: 3.6, S: 6.5, R: 13},
  proxima: {id: 'proxima', en: [3, 1, 4, 2, 1], boss: 2, bh: 2600, eh: 9, ef: 1.9, eb: 52, core: 5, hp: 8.5, rew: 2200, dur: 80, spd: 44, acc: 30, int: .5, rMin: .75, rMax: 2.3, mult: 6.5, bonus: 700, unlock: 'pluto', px: 10, py: 4.5, s0: .8, s1: 2.4, S: 5, R: 15}
};
const MISSIONS = [
  {id: 'r_earth', goal: 1, get: () => SV.reached.earth, rew: 50},
  {id: 'r_mars', goal: 1, get: () => SV.reached.mars, rew: 100},
  {id: 'r_jupiter', goal: 1, get: () => SV.reached.jupiter, rew: 150},
  {id: 'r_saturn', goal: 1, get: () => SV.reached.saturn, rew: 250},
  {id: 'r_uranus', goal: 1, get: () => SV.reached.uranus, rew: 350},
  {id: 'r_neptune', goal: 1, get: () => SV.reached.neptune, rew: 450},
  {id: 'r_pluto', goal: 1, get: () => SV.reached.pluto, rew: 600},
  {id: 'r_proxima', goal: 1, get: () => SV.reached.proxima, rew: 1000},
  {id: 'dodge500', goal: 500, get: () => SV.stats.dodged, rew: 100},
  {id: 'coins300', goal: 300, get: () => SV.stats.coins, rew: 80},
  {id: 'flawless', goal: 1, get: () => SV.stats.flawless, rew: 120},
  {id: 'streak40', goal: 40, get: () => SV.stats.bestStreak, rew: 100},
  {id: 'build3', goal: 3, get: () => BLD.filter(b => SV.buildings[b.id]).length, rew: 150},
  {id: 'rockets3', goal: 3, get: () => SV.rockets.length, rew: 200},
  {id: 'reds10', goal: 10, get: () => SV.stats.reds, rew: 150},
  {id: 'kills25', goal: 25, get: () => SV.stats.kills, rew: 200}
];

/* ---------- save (localStorage) ---------- */
const SKEY = 'seleneMoonBase.v1';
const DEF = () => ({v: 1, credits: 0, cores: 0, novas: 0, arsenal: {rate: 0, power: 0, pierce: 0, charge: 0}, rocket: 'pioneer', rockets: ['pioneer'], upgrades: {magnet: 0, engines: 0, cargo: 0},
  buildings: {mine: 0, tower: 0, lab: 0, bank: 0, radar: 0}, lastCollect: Date.now(), reached: {earth: 0, mars: 0, jupiter: 0, saturn: 0, uranus: 0, neptune: 0, pluto: 0, proxima: 0},
  stats: {runs: 0, dodged: 0, coins: 0, bestStreak: 0, flawless: 0, reds: 0, kills: 0}, claimed: [], lastDest: 'earth', inf: false, infBack: 0, t: 0});
function merge(d, s) {
  if (!s || typeof s !== 'object') return d;
  for (const k in d) {
    if (!(k in s)) continue;
    const a = d[k], b = s[k];
    if (Array.isArray(a)) { if (Array.isArray(b)) d[k] = b.filter(x => typeof x === 'string'); }
    else if (a && typeof a === 'object') d[k] = merge(a, b);
    else if (typeof b === typeof a && (typeof b !== 'number' || isFinite(b))) d[k] = b;
  }
  return d;
}
function sanitize() {
  SV.rockets = SV.rockets.filter((r, i, a) => RK[r] && a.indexOf(r) === i);
  if (!SV.rockets.includes('pioneer')) SV.rockets.unshift('pioneer');
  if (!SV.rockets.includes(SV.rocket)) SV.rocket = 'pioneer';
  UPG.forEach(u => { SV.upgrades[u.id] = Math.max(0, Math.min(3, Math.floor(SV.upgrades[u.id]) || 0)); });
  BLD.forEach(b => { SV.buildings[b.id] = Math.max(0, Math.min(b.p.length, Math.floor(SV.buildings[b.id]) || 0)); });
  SV.claimed = SV.claimed.filter(id => MISSIONS.some(m => m.id === id));
  if (!DEST[SV.lastDest]) SV.lastDest = 'earth';
  SV.credits = Math.max(0, Math.floor(SV.credits) || 0);
  ARS.forEach(a => { SV.arsenal[a.id] = Math.max(0, Math.min(a.p.length, Math.floor(SV.arsenal[a.id]) || 0)); });
  SV.cores = Math.max(0, Math.floor(SV.cores) || 0);
  SV.stats.kills = Math.max(0, Math.floor(SV.stats.kills) || 0);
  SV.novas = Math.max(0, Math.min(NOVA.max, Math.floor(SV.novas) || 0));
}
let SV = (() => { try { const r = localStorage.getItem(SKEY); if (r) return merge(DEF(), JSON.parse(r)); } catch (e) {} return DEF(); })();
sanitize();
function save() {
  SV.t = Date.now();
  try { localStorage.setItem(SKEY, JSON.stringify(SV)); } catch (e) {}
}

/* ---------- state ---------- */
let mode = 'base', lt = 0, cfg = null, rspec = RK[SV.rocket];
let choice = SV.lastDest;
let lives = 3, maxLives = 3, prog = 0, dodged = 0, invul = 0, spawnT = 0, shake = 0, vx = 0, vy = 0, bx = 6, by = 3.4;
let combo = 0, bestRun = 0, coinsRun = 0, crystRun = 0, streakRun = 0, hitRun = false;
let coinT = 0, crystT = 0, powT = 0, shieldOn = false, shieldSrc = '', shieldT = 0, regenT = 0, lastPw = '';
const pw = {magnet: 0, x2: 0};
let fireKey = false, firePtr = null, fireT = 0, muzT = 0, chg = 0, chgOn = false;
let coresRun = 0, redsRun = 0, redN = 0, redAt = 0, killsRun = 0, waveI = 0, enBusy = false, bossE = null;
const tmpV = new THREE.Vector3(), look = new THREE.Vector3(), camGoal = new THREE.Vector3(), launchOff = new THREE.Vector3(), savedPos = new THREE.Vector3();
const UPGV = Object.fromEntries(UPG.map(u => [u.id, u.v]));
const upv = id => UPGV[id][SV.upgrades[id]];
const ARSV = Object.fromEntries(ARS.map(a => [a.id, a.v]));
const arsv = id => ARSV[id][SV.arsenal[id]];
const unlocked = id => !DEST[id].unlock || SV.reached[DEST[id].unlock] > 0;
const maxL = () => Math.min(6, rspec.lives + (SV.buildings.tower ? 1 : 0));
const pwMul = () => SV.buildings.lab ? 1.3 : 1;
const powInt = () => SV.buildings.lab ? 11 : 14;

/* ---------- flight scene ---------- */
const S2 = new THREE.Scene();
const cam2 = new THREE.PerspectiveCamera(55, 1, .1, 1000);
S2.add(cam2);
S2.add(new THREE.HemisphereLight(0xc9c0ff, 0x2a1f55, .45));
{
  const l = new THREE.DirectionalLight(0xfff1dc, .85); l.position.set(5, 8, 6); S2.add(l);
  const l2 = new THREE.DirectionalLight(0x8f6dff, .5); l2.position.set(-6, 3, -8); S2.add(l2);
}
const sky2 = G(S2);
sky2.add(sky.children[0].clone());
sky2.add(new THREE.Points(starGeo, starMat));
const ctl2 = new THREE.OrbitControls(cam2, cv);
Object.assign(ctl2, {enabled: false, enableDamping: true, dampingFactor: .08, enablePan: false, rotateSpeed: .6, autoRotateSpeed: .5});
ctl2.addEventListener('start', () => { ctl2.autoRotate = false; });

const ship = G(S2);
const shipHold = G(ship); shipHold.rotation.x = -Math.PI / 2;
let R2 = null;
/* puts the equipped model in the flight scene, centered on the ship and leaning as its spec says */
function setShip(spec) {
  if (R2 && R2.id === spec.id) return;
  if (R2) { shipHold.remove(R2.rk); unbake(R2.rk); }
  R2 = makeRocket(spec, 0); R2.id = spec.id;
  const cy = (spec.cy || 1.3) * (spec.scale || 1), rx = spec.rx || 0;
  R2.rk.rotation.x = rx; R2.rk.position.set(0, -cy * Math.cos(rx), -cy * Math.sin(rx));
  shipHold.add(R2.rk);
}
setShip(rspec);
const muzzle = glow(0xff2030, 2, .9); muzzle.material.blending = THREE.NormalBlending; muzzle.position.z = -1.7; muzzle.visible = false; ship.add(muzzle);
const bubble = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), B(0x6fd8ff, {transparent: true, opacity: .2, blending: THREE.AdditiveBlending, depthWrite: false}));
bubble.scale.set(1.2, 1.2, 2.1); bubble.visible = false; ship.add(bubble);
/* aim marks: one small ring per laser lane, far ahead at AIM_Z, right where the bolts will pass (muzzle offset plus fan
   drift), so a meteor inside a ring is one the shot will hit. With one muzzle it is also the ship's own collision lane. */
const AIM_Z = -26, aimMat = B(0xffffff, {transparent: true, opacity: .45, blending: THREE.AdditiveBlending, depthWrite: false});
const aimRing = G(S2), aimGeo = new THREE.RingGeometry(.36, .46, 32);
for (let i = 0; i < 3; i++) aimRing.add(new THREE.Mesh(aimGeo, aimMat));
aimRing.visible = false;
const orb = G(S2);

const PL = {earth: makeEarth(), mars: makeMars(), jupiter: makeJupiter(), saturn: makeSaturn(), uranus: makeUranus(), neptune: makeNeptune(), pluto: makePluto(), proxima: makeProxima()};
for (const k in PL) { S2.add(PL[k]); DEST[k].obj = PL[k]; }

/* speed streaks */
const NS = 240, sPos = new Float32Array(NS * 6), sDat = [];
for (let i = 0; i < NS; i++) { const a = Math.random() * 6.283, r = 6 + Math.random() * 40; sDat.push({x: Math.cos(a) * r, y: Math.sin(a) * r * .7, z: -160 + Math.random() * 175, l: 2 + Math.random() * 6}); }
const sGeo = new THREE.BufferGeometry(); sGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
const streaks = new THREE.LineSegments(sGeo, new THREE.LineBasicMaterial({color: 0xd9d2ff, transparent: true, opacity: .32}));
streaks.frustumCulled = false; S2.add(streaks);
function stepStreaks(dt, v) {
  for (let i = 0, k = 0; i < NS; i++, k += 6) {
    const q = sDat[i]; q.z += v * dt * 1.6; if (q.z > 15) q.z -= 175;
    sPos[k] = sPos[k + 3] = q.x; sPos[k + 1] = sPos[k + 4] = q.y; sPos[k + 2] = q.z; sPos[k + 5] = q.z - q.l * v / 40;
  }
  sGeo.attributes.position.needsUpdate = true;
}

/* meteors */
const metGeos = [0, 1, 2].map(k => {
  const g = k === 1 ? new THREE.IcosahedronGeometry(1, 0) : new THREE.DodecahedronGeometry(1, k === 2 ? 1 : 0);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), f = .78 + hash(+x.toFixed(3) + k, +y.toFixed(3), +z.toFixed(3)) * .44;
    p.setXYZ(i, x * f, y * f * .9, z * f);
  }
  g.computeVertexNormals(); return g;
});
const metCols = [0x8b7f9f, 0x9a7d6a, 0x76708f];
const mets = [];
const redRingGeo = new THREE.RingGeometry(1.55, 1.75, 4), redRingMat = B(0xff5060, {transparent: true, opacity: .9, depthWrite: false, side: THREE.DoubleSide});
for (let i = 0; i < 50; i++) {
  const h = G(S2); h.visible = false;
  const mat = M(metCols[i % 3], {emissive: 0x000000, emissiveIntensity: .75});
  const m = mk(metGeos[i % 3], mat, 0, 0, 0, {w: .05, cast: false, recv: false});
  h.add(m);
  const tail = i % 3 === 0 ? glow(0xff8a3d, 3.4, .5) : null;
  if (tail) { tail.position.z = -.5; h.add(tail); }
  /* red meteor dress: a red halo and, with the radar built, a target ring. Hidden on normal rocks */
  const halo = glow(0xff1830, 5, .85); halo.visible = false; h.add(halo);
  const ring = new THREE.Mesh(redRingGeo, redRingMat); ring.visible = false; h.add(ring);
  mets.push({h, m, mat, col: metCols[i % 3], tail, halo, ring, red: false, on: false, seen: false, r: 1, hp: 1, fl: 0, vz: 0, vx: 0, vy: 0, sx: 0, sy: 0});
}
function spawn() {
  const m = mets.find(m => !m.on); if (!m) return;
  /* about one in RED_EVERY is a red meteor: it glows, takes twice the hits and drops red cores when shot down. It is
     always small or medium and comes down the ship's lane, so even the first ship can break it before it arrives */
  const red = ++redN >= redAt;
  if (red) { redN = 0; redAt = Math.round(rand(.6, 1.4) * RED_EVERY); }
  const aim = red || Math.random() < .45;
  m.on = true; m.seen = false; m.h.visible = true; m.red = red;
  m.r = red ? rand(.6, 1) : rand(cfg.rMin, cfg.rMax);
  /* bigger rocks take more laser hits, and far more on the far planets (cfg.hp). A red one stops getting tougher after Saturn, so its cores stay within reach */
  m.hp = Math.ceil((m.r < .8 ? 1 : m.r < 1.1 ? 2 : m.r < 1.4 ? 3 : m.r < 1.8 ? 4 : 5) * (red ? Math.min(2, cfg.hp) : cfg.hp)) * (red ? 2 : 1); m.fl = 0; m.m.scale.setScalar(1);
  m.h.scale.setScalar(m.r);
  m.h.position.set(
    aim ? ship.position.x + (Math.random() - .5) * (red ? 1.2 : 2.5) : (Math.random() * 2 - 1) * bx * 1.2,
    aim ? ship.position.y + (Math.random() - .5) * (red ? 1 : 2) : (Math.random() * 2 - 1) * by * 1.2, -150);
  m.vz = Math.random() * 10; m.vx = (Math.random() - .5) * 1.2; m.vy = (Math.random() - .5) * 1.2;
  if (red) { m.vx *= .25; m.vy *= .25; }   // it barely drifts, so it stays a fair target
  m.sx = (Math.random() - .5) * 3; m.sy = (Math.random() - .5) * 3;
  m.mat.emissive.setHex(red ? 0xff0018 : aim && SV.buildings.radar ? 0xff2a2a : 0x000000);
  m.mat.color.setHex(red ? 0xff4a4a : m.col); m.mat.emissiveIntensity = .75;
  m.halo.visible = red; m.ring.visible = red && !!SV.buildings.radar; if (m.tail) m.tail.visible = !red;
}

/* ---------- enemies ----------
   Short waves of alien ships at set points of the flight (DEST[].en = drones, gunships, waves). They fly in, hold
   ahead of the ship at EN_Z, strafe and shoot slow purple bolts at where the ship is. Their eye flares for a moment
   before each shot, so it can be read and dodged; the shield stops a bolt like a meteor. Shot down, they drop coins.
   Meteors come at half rate while a wave is on, and a wave that is not shot down leaves after EN_LIFE seconds. */
const EN_Z = -30, EN_LIFE = 16, EN_AT = {2: [.3, .65], 3: [.25, .52, .8], 4: [.15, .36, .57, .78]};
/* every = seconds between volleys, burst = shots per volley (sp = how far a burst opens), fan = bolts fired side by side,
   lead = how much it aims ahead of a moving ship, sw/amp = strafe speed and width, tel = seconds its eye flares before firing.
   From Uranus on come interceptors (fast, and they lead their shots: change direction to shake them off) and, from Neptune,
   heavies (a flat fan of bolts: go over or under it). hp is multiplied by the planet's eh; volleys and bursts come faster with its ef.
   Bosses: Uranus, Neptune and Pluto end with the mothership, which cycles a wide fan, a line of bolts along the ship's path, a tall
   fan and a pair of drones. Proxima b ends with the Star Devourer: a wide fan, a line, a cross, a tall fan and drones; under half its
   health it is enraged: it shoots and strafes faster and turns to a cross, a sweep across the ship's height, a ring (stay inside it or
   get out), a diagonal cross, a longer line and interceptors. A boss takes its hit points from DEST[].bh, shows them in a bar, holds the
   flight's progress while it is there, leaves after `life` seconds and drops red cores; a nova only takes `nova` of its health */
const ENT = {
  drone: {hp: 2, r: 1.35, col: 0x8a5cf0, eye: 0xff4dd2, every: 2.2, burst: 1, coins: 3, s: 1.5},
  gun: {hp: 6, r: 1.9, col: 0x3d4a6b, eye: 0x5dff9e, every: 2.8, burst: 3, sp: 1.4, coins: 6, s: 2.1},
  dart: {hp: 3, r: 1.3, col: 0x1fb5a8, eye: 0xffb62e, every: 2.3, burst: 2, lead: .7, sw: 2, amp: .6, coins: 5, s: 1.6},
  hvy: {hp: 9, r: 2.2, col: 0x8a3348, eye: 0xff7a3d, every: 3.6, burst: 1, fan: 5, tel: .7, sw: .6, coins: 9, s: 2.4},
  boss: {r: 3.2, col: 0x3a2a6b, eye: 0xff2a4a, every: 2.9, burst: 1, tel: .8, sw: .5, amp: .25, life: 32, coins: 24, cores: 4, nova: .2, s: 4.4, boss: 1},
  lord: {r: 4.2, col: 0x33101f, eye: 0xff7a1a, every: 3.4, burst: 1, tel: .7, sw: .45, amp: .3, life: 60, coins: 30, cores: 10, nova: .08, s: 5.6, boss: 2}
};
function makeEnemy(t) {
  const h = G(S2), body = G(h); h.visible = false; body.scale.setScalar(t.s);
  const mat = M(t.col, {emissive: 0x000000, emissiveIntensity: .8}), o = {w: .04, cast: false, recv: false}, nl = {line: false, cast: false, recv: false};
  const eye = glow(t.eye, 1.6, .9); eye.position.set(0, -.05, .55);
  let hot = null, sp = null, rg = null;
  if (t === ENT.dart) {   // an arrowhead: nose at the ship, swept wings, a tail fin
    body.add(mk(new THREE.ConeGeometry(.34, 1.5, 6).rotateX(Math.PI / 2), mat, 0, 0, .1, o));
    [-1, 1].forEach(k => { const w = mk(new THREE.BoxGeometry(.95, .06, .4), t.col, k * .55, 0, -.35, o); w.rotation.y = k * .55; body.add(w); });
    body.add(mk(new THREE.BoxGeometry(.06, .42, .4), t.col, 0, .22, -.45, o));
    body.add(mk(new THREE.SphereGeometry(.16, 10, 8), B(t.eye), 0, .13, .2, nl));
    eye.position.set(0, 0, .9);
  } else if (t === ENT.hvy) {   // an armoured block with a row of five cannons
    body.add(mk(new THREE.CylinderGeometry(.62, .78, .5, 8), mat, 0, 0, 0, o));
    body.add(mk(new THREE.SphereGeometry(.3, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), B(t.eye), 0, .25, 0, nl));
    [-1, 1].forEach(k => body.add(mk(new THREE.BoxGeometry(.3, .62, .9), t.col, k * .86, 0, 0, o)));
    for (let i = -2; i <= 2; i++) body.add(mk(new THREE.CylinderGeometry(.06, .06, .6, 8).rotateX(Math.PI / 2), 0x8d93b5, i * .24, -.12, .6, {w: .03, cast: false, recv: false}));
    eye.position.set(0, -.1, .8);
  } else if (t.boss > 1) {   // the Star Devourer: a dark star of six spikes that turns around a burning maw, inside a ring of embers turning the other way
    hot = B(t.eye); sp = G(body); rg = G(body);
    body.add(mk(new THREE.IcosahedronGeometry(.52, 0), mat, 0, 0, 0, o));
    for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3, c = mk(new THREE.ConeGeometry(.16, .8, 5), mat, Math.cos(a) * .74, Math.sin(a) * .74, 0, o); c.rotation.z = a - Math.PI / 2; sp.add(c); }
    body.add(mk(new THREE.TorusGeometry(.3, .07, 6, 24), hot, 0, 0, .38, nl), mk(new THREE.SphereGeometry(.2, 14, 10), hot, 0, 0, .32, nl));
    [-1, 1].forEach(k => body.add(mk(new THREE.SphereGeometry(.07, 8, 6), hot, k * .3, .3, .36, nl)));
    rg.add(mk(new THREE.TorusGeometry(1.06, .03, 6, 48), hot, 0, 0, 0, nl));
    for (let i = 0; i < 3; i++) rg.add(mk(new THREE.OctahedronGeometry(.1), hot, Math.cos(i * 2.094) * 1.06, Math.sin(i * 2.094) * 1.06, 0, nl));
    eye.position.set(0, 0, .62);
  } else if (t.boss) {   // a wide saucer with a lit rim, a dark dome and a glowing core underneath
    const hull = mk(new THREE.SphereGeometry(.62, 28, 14), mat, 0, 0, 0, o); hull.scale.set(1.3, .34, 1.3); body.add(hull);
    body.add(mk(new THREE.SphereGeometry(.4, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), 0x1d1540, 0, .12, 0, o));
    body.add(mk(new THREE.TorusGeometry(.82, .05, 6, 40).rotateX(Math.PI / 2), B(t.eye), 0, 0, 0, nl));
    for (let i = 0; i < 8; i++) body.add(mk(new THREE.SphereGeometry(.05, 8, 6), B(0xffc533), Math.cos(i * Math.PI / 4) * .66, .1, Math.sin(i * Math.PI / 4) * .66, nl));
    body.add(mk(new THREE.SphereGeometry(.22, 14, 10), B(t.eye), 0, -.2, 0, nl));
    [-1, 1].forEach(k => body.add(mk(new THREE.BoxGeometry(.5, .07, .26), t.col, k * 1.02, 0, 0, o)));
    eye.position.set(0, -.2, .3);
  } else {
    const hull = mk(new THREE.SphereGeometry(.62, 18, 12), mat, 0, 0, 0, {w: .05, cast: false, recv: false}); hull.scale.set(1.25, .45, 1.25); body.add(hull);
    body.add(mk(new THREE.SphereGeometry(.32, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), B(t.eye), 0, .2, 0, nl));
    [-1, 1].forEach(k => body.add(mk(new THREE.BoxGeometry(.75, .08, .34), t.col, k * .98, 0, 0, o)));
    if (t.burst > 1) [-1, 1].forEach(k => body.add(mk(new THREE.CylinderGeometry(.07, .07, .7, 8).rotateX(Math.PI / 2), 0x8d93b5, k * .45, -.12, .45, {w: .03, cast: false, recv: false})));
  }
  body.add(eye);
  return {h, body, mat, eye, t, hot, sp, rg, on: false, out: false, rage: false, hp: 1, hp0: 1, fl: 0, x0: 0, y0: 0, ph: 0, ft: 0, shots: 0, rep: 0, pat: 0, ax: 0, ay: 0, ad: 0, vol: 0, life: 0};
}
/* pools hold two waves of each type, because a wave that is not shot down is still leaving when the next one comes */
const ens = [[ENT.drone, 6], [ENT.gun, 3], [ENT.dart, 4], [ENT.hvy, 2], [ENT.boss, 1], [ENT.lord, 1]].flatMap(([t, n]) => Array.from({length: n}, () => makeEnemy(t)));
const ebs = [], ebGeo = new THREE.SphereGeometry(.2, 10, 8), ebMat = B(0xf3d6ff), _ed = new THREE.Vector3();
for (let i = 0; i < 60; i++) { const h = G(S2); h.visible = false; h.add(new THREE.Mesh(ebGeo, ebMat)); h.add(glow(0xb44dff, 1.9, .95)); ebs.push({h, on: false, vx: 0, vy: 0, vz: 0}); }
function clearEnemies() {
  ens.forEach(e => { e.on = false; e.h.visible = false; });
  ebs.forEach(b => { b.on = false; b.h.visible = false; });
  enBusy = false; bossE = null; bossBar();
}
/* the boss's health bar under the flight's progress bar; it turns hot when the Star Devourer is enraged */
function bossBar() {
  const e = bossE; show('bbar', !!e); if (!e) return;
  $('bname').textContent = tr(e.t.boss > 1 ? 'boss2N' : 'bossN'); $('bbar').classList.toggle('rage', e.rage);
  $('bhp').style.width = Math.max(0, e.hp / e.hp0 * 100) + '%';
}
/* from = where it starts (the mothership's bay); without it, it flies in from the distance */
function putEnemy(t, x0, y0, ft, from) {
  const e = ens.find(e => !e.on && e.t === t); if (!e) return;
  e.on = true; e.out = false; e.h.visible = true; e.hp = e.hp0 = t.boss ? cfg.bh : Math.ceil(t.hp * cfg.eh); e.fl = 0; e.life = 0; e.shots = 0; e.vol = 0; e.rep = 0;
  if (t.boss) { e.rage = false; if (e.hot) { e.hot.color.setHex(t.eye); e.eye.material.color.setHex(t.eye); } bossE = e; bossBar(); }
  e.x0 = x0; e.y0 = y0; e.ph = Math.random() * 6.283; e.ft = ft;
  if (from) e.h.position.copy(from); else e.h.position.set(x0, y0 + 6, -120);
}
function spawnWave() {
  const [nd, ng, nw, ni = 0, nh = 0] = cfg.en, T = ENT, boss = cfg.boss && waveI === nw;   // the boss is the last wave, with two interceptors as escort
  const list = boss ? [T.dart, cfg.boss > 1 ? T.lord : T.boss, T.dart] : [].concat(Array(nd).fill(T.drone), Array(ng).fill(T.gun), Array(ni).fill(T.dart), Array(nh).fill(T.hvy));
  list.forEach((t, i) => putEnemy(t, (list.length < 2 ? 0 : i / (list.length - 1) * 2 - 1) * bx * .7, t.boss ? by * .45 : rand(-.3, .6) * by, 1.6 + i * .6));   // they open fire one after another, not all at once
  floatTxt(tr(boss ? cfg.boss > 1 ? 'boss2Ft' : 'bossFt' : 'enemyFt'), ship.position, 'rd'); sfx('warn');
}
function eBolt(p, tx, ty) {
  const b = ebs.find(b => !b.on); if (!b) return;
  _ed.set(tx - p.x, ty - p.y, -p.z).setLength(cfg.eb);   // the ship is at z 0
  b.on = true; b.h.visible = true; b.h.position.set(p.x, p.y - .1, p.z + .8); b.vx = _ed.x; b.vy = _ed.y; b.vz = _ed.z;
}
function fireEnemy(e) {
  const p = e.h.position, t = e.t, sx = ship.position.x, sy = ship.position.y, T = -p.z / cfg.eb;
  /* where the ship will be if it keeps going: a lead shot is beaten by slowing down or turning back */
  const lx = THREE.MathUtils.clamp(sx + vx * T, -bx, bx) - sx, ly = THREE.MathUtils.clamp(sy + vy * T, -by, by) - sy, k = t.lead || 0;
  if (t.boss > 1) {
    /* one pattern per volley. Every one is a few bolts in a line, aimed at where the ship is when the eye stops flaring, so
       each one has a way out: over or under a flat fan, sideways from a tall one, diagonally from a cross, straight from a
       diagonal cross. The sweep (rep bolts, one after another along a line fixed at the first) is dodged up or down */
    const R = e.rage, v = e.shots ? e.pat : (e.pat = e.vol++ % (R ? 6 : 5)), fan = (n, ux, uy, d = 1.7) => { for (let i = -n; i <= n; i++) if (i || !uy) eBolt(p, sx + i * ux * d, sy + i * uy * d); };
    if (v === (R ? 5 : 4)) { [-1, 1].forEach(s => putEnemy(R ? ENT.dart : ENT.drone, THREE.MathUtils.clamp(p.x + s * 5, -bx, bx), rand(-.5, .2) * by, 1.6 + s * .3, p)); sfx('warn'); return; }
    if (!R) {
      if (v === 0) fan(3, 1, 0); else if (v === 1) for (let i = 0; i < 3; i++) eBolt(p, sx + lx * i / 2, sy + ly * i / 2);
      else if (v === 2) { fan(2, 1, 0); fan(2, 0, 1); } else { eBolt(p, sx, sy); fan(2, 0, 1); }
    } else if (v === 0) { fan(2, 1, 0); fan(2, 0, 1); }
    else if (v === 1) { if (!e.shots) { e.rep = 6; e.ad = sx > 0 ? -2 : 2; e.ax = sx - e.ad * 2.5; e.ay = sy; } eBolt(p, e.ax + e.ad * e.shots, e.ay); }
    else if (v === 2) for (let i = 0; i < 8; i++) eBolt(p, sx + Math.cos(i * Math.PI / 4) * 2.5, sy + Math.sin(i * Math.PI / 4) * 2.5);
    else if (v === 3) { fan(2, 1, 1, 1.25); fan(2, 1, -1, 1.25); eBolt(p, sx, sy); }
    else for (let i = 0; i < 4; i++) eBolt(p, sx + lx * i / 3, sy + ly * i / 3);
  } else if (t.boss) {
    const v = e.vol++ % 4;
    if (v === 3) { [-1, 1].forEach(s => putEnemy(ENT.drone, THREE.MathUtils.clamp(p.x + s * 4, -bx, bx), rand(-.5, .2) * by, 1.6 + s * .3, p)); sfx('warn'); return; }
    if (v === 1) for (let i = 0; i < 3; i++) eBolt(p, sx + lx * i / 2, sy + ly * i / 2);
    else for (let i = v ? -2 : -3; i <= (v ? 2 : 3); i++) eBolt(p, sx + (v ? 0 : i * 1.7), sy + (v ? i * 1.7 : 0));
  } else if (t.fan) for (let i = 0; i < t.fan; i++) eBolt(p, sx + (i - (t.fan - 1) / 2) * 1.7, sy);
  else eBolt(p, sx + lx * k + (e.shots && t.sp ? (e.shots === 1 ? t.sp : -t.sp) : 0), sy + ly * k);   // a gunship's burst fans out, so staying on the move beats it
  sfx('eshot');
}
function hurtEnemy(e, dmg, mute) {
  e.hp -= dmg;
  /* under half its health the Star Devourer is enraged: it glows white-hot and changes how it moves and shoots */
  if (e.t.boss > 1 && !e.rage && e.hp > 0 && e.hp <= e.hp0 / 2) { e.rage = true; e.hot.color.setHex(0xfff3b0); e.eye.material.color.setHex(0xfff3b0); floatTxt(tr('rageFt'), ship.position, 'rd'); sfx('warn'); }
  if (e === bossE) { if (e.hp <= 0) bossE = null; bossBar(); }
  if (e.hp > 0) { e.fl = .1; boom(e.h.position, 2, 5); if (!mute) sfx('tink'); return; }
  const p = e.h.position;
  e.on = false; e.h.visible = false;
  boom(p, 24, 9); shatter(p, e.t.r); if (!mute) sfx('pop');
  if (mode !== 'flight') return;
  killsRun++;
  for (let i = 0; i < e.t.coins + (e.t.cores || 0); i++) {
    const q = freePick(i < e.t.coins ? 'coin' : 'core'); if (!q) continue;
    placePick(q, THREE.MathUtils.clamp(p.x + rand(-1, 1), -bx, bx), THREE.MathUtils.clamp(p.y + rand(-.8, .8), -by, by), p.z - i * 2.5);
  }
}
/* returns whether a wave is still fighting, so the meteor rate can drop meanwhile */
function stepEnemies(dt, t) {
  let busy = false;
  for (const e of ens) {
    if (!e.on) continue;
    const p = e.h.position; e.life += dt;
    if (mode !== 'flight' || e.life > (e.t.life || EN_LIFE)) e.out = true;
    if (e.out && e === bossE) { bossE = null; bossBar(); }
    if (e.out) { p.y += 14 * dt; p.z -= 40 * dt; if (p.z < -160) { e.on = false; e.h.visible = false; } continue; }
    busy = true;
    p.z += (EN_Z - p.z) * Math.min(1, dt * 1.5);
    const w = (e.t.sw || .9) * (e.rage ? 1.7 : 1), sw = Math.sin(t * w + e.ph);
    if (e.sp) { e.sp.rotation.z += dt * (e.rage ? 1.6 : .5); e.rg.rotation.z -= dt * (e.rage ? 2.4 : .9); }
    p.x += (THREE.MathUtils.clamp(e.x0 + sw * bx * (e.t.amp || .35), -bx, bx) - p.x) * Math.min(1, dt * (w > 1 ? 4 : 2));
    p.y += (e.y0 + Math.sin(t * 1.3 + e.ph) * by * .25 - p.y) * Math.min(1, dt * 2);
    e.body.rotation.z = -Math.cos(t * w + e.ph) * (e.t.boss ? .08 : .3);
    if (e.fl > 0) e.fl -= dt;
    e.mat.emissive.setHex(e.fl > 0 ? 0xffffff : 0x000000);
    let tel = false;
    if (p.z > EN_Z - 6) {   // it only shoots once it is in place
      e.ft -= dt; tel = e.ft < (e.t.tel || .45);
      if (e.ft <= 0) { fireEnemy(e); if (++e.shots < (e.rep || e.t.burst)) e.ft = e.rep ? .16 : .2 / cfg.ef; else { e.shots = 0; e.rep = 0; e.ft = e.t.every / cfg.ef * (e.rage ? .7 : 1) * rand(.85, 1.2); } }   // bursts and volleys come faster on the far planets
    }
    e.eye.scale.setScalar(tel ? 2.8 + Math.sin(t * 40) * .5 : 1.6);
  }
  for (const b of ebs) {
    if (!b.on) continue;
    const p = b.h.position, z0 = p.z;
    p.x += b.vx * dt; p.y += b.vy * dt; p.z += b.vz * dt;
    if (mode === 'flight' && invul <= 0) {
      const dx = p.x - ship.position.x, dy = p.y - ship.position.y, rr = .28 + rspec.hb;
      if (dx * dx + dy * dy < rr * rr && p.z > -1.2 && z0 < 1.2) { hit(b); continue; }
    }
    if (p.z > 12) { b.on = false; b.h.visible = false; }
  }
  return busy;
}

/* coins, crystals and power-ups */
const POW = [
  {id: 'magnet', c: 0xff5b6e, w: .35},
  {id: 'shield', c: 0x4fc8ff, w: .3},
  {id: 'x2', c: 0xffc94d, w: .25},
  {id: 'life', c: 0xff7eb6, w: .1}
];
const coinGeo = new THREE.CylinderGeometry(.35, .35, .09, 18).rotateX(Math.PI / 2);
const coinMat = M(0xffc94d, {emissive: 0x6a4a00, emissiveIntensity: .45});
const pk = [];
function addPick(kind) {
  const h = G(S2); h.visible = false;
  const body = G(h);
  const q = {h, body, kind, on: false, pull: false, type: null, icons: {}, gl: null};
  if (kind === 'coin') body.add(mk(coinGeo, coinMat, 0, 0, 0, {w: .03, cast: false, recv: false}));
  else if (kind === 'cryst') {
    body.add(mk(new THREE.OctahedronGeometry(.35, 0).scale(1, 1.6, 1), M(0x6ff3ff, {emissive: 0x1a9fc4, emissiveIntensity: .8}), 0, 0, 0, {w: .03, cast: false, recv: false}));
    h.add(glow(0x6ff3ff, 2.4, .6));
  } else if (kind === 'core') {
    body.add(mk(new THREE.OctahedronGeometry(.42, 0), M(0xff3348, {emissive: 0xd00020, emissiveIntensity: .9}), 0, 0, 0, {w: .03, cast: false, recv: false}));
    h.add(glow(0xff2038, 3, .75));
  } else {
    h.add(new THREE.Mesh(new THREE.SphereGeometry(.6, 20, 14), M(0xffffff, {transparent: true, opacity: .25, depthWrite: false})));
    const ring = mk(new THREE.TorusGeometry(.72, .04, 6, 32), 0xffffff, 0, 0, 0, {line: false, cast: false});
    body.add(ring);
    q.gl = glow(0xffffff, 2.6, .55); h.add(q.gl);
    const hs = new THREE.Shape();
    hs.moveTo(0, -.25); hs.bezierCurveTo(-.05, -.15, -.3, -.05, -.3, .08); hs.bezierCurveTo(-.3, .22, -.12, .28, 0, .14);
    hs.bezierCurveTo(.12, .28, .3, .22, .3, .08); hs.bezierCurveTo(.3, -.05, .05, -.15, 0, -.25);
    const o = {cast: false, recv: false, w: .025};
    q.icons.magnet = mk(new THREE.TorusGeometry(.2, .07, 6, 14, Math.PI).rotateZ(Math.PI), 0xff5b6e, 0, .05, 0, o);
    q.icons.shield = mk(new THREE.CylinderGeometry(.26, .26, .08, 6).rotateX(Math.PI / 2), 0x4fc8ff, 0, 0, 0, o);
    q.icons.x2 = G(null);
    q.icons.x2.add(mk(coinGeo.clone().scale(.6, .6, 1), coinMat, -.1, .05, 0, o), mk(coinGeo.clone().scale(.6, .6, 1), coinMat, .1, -.05, .05, o));
    q.icons.life = mk(new THREE.ExtrudeGeometry(hs, {depth: .1, bevelEnabled: false}).translate(0, 0, -.05), 0xff7eb6, 0, 0, 0, o);
    Object.values(q.icons).forEach(m => { m.visible = false; body.add(m); });
  }
  pk.push(q);
}
for (let i = 0; i < 60; i++) addPick('coin');
for (let i = 0; i < 4; i++) addPick('cryst');
for (let i = 0; i < 16; i++) addPick('core');
for (let i = 0; i < 3; i++) addPick('pow');
const freePick = kind => pk.find(q => q.kind === kind && !q.on);
function placePick(q, x, y, z) { q.on = true; q.pull = false; q.h.visible = true; q.h.position.set(x, y, z); }
function offPick(q) { q.on = false; q.pull = false; q.h.visible = false; }
const cl1 = v => Math.max(-1, Math.min(1, v));
function spawnCoins() {
  const pat = Math.random() * 4 | 0, fx0 = rand(-.8, .8), fy0 = rand(-.7, .7), fx1 = rand(-.8, .8), fy1 = rand(-.7, .7);
  for (let i = 0; i < 5; i++) {
    const q = freePick('coin'); if (!q) return;
    let fx = fx0, fy = fy0;
    if (pat === 1) { fx = fx0 + (fx1 - fx0) * i / 4; fy = fy0 + (fy1 - fy0) * i / 4; }
    else if (pat === 2) fy = fy0 - .3 + Math.sin(i / 4 * Math.PI) * .6;
    else if (pat === 3) fx = fx0 * .5 + (i % 2 ? .35 : -.35);
    placePick(q, cl1(fx) * bx, cl1(fy) * by, -150 - i * 6);
  }
}
function spawnCrystal() {
  const q = freePick('cryst'); if (!q) return;
  placePick(q, (Math.random() < .5 ? -1 : 1) * .92 * bx, rand(-.8, .8) * by, -150);
}
/* red cores come out where the red meteor broke, pulled inside the lane so the ship can always reach them */
function dropCores(p) {
  for (let i = 0; i < cfg.core; i++) {
    const q = freePick('core'); if (!q) return;
    placePick(q, THREE.MathUtils.clamp(p.x + (i ? rand(-.8, .8) : 0), -bx, bx), THREE.MathUtils.clamp(p.y + (i ? rand(-.6, .6) : 0), -by, by), p.z - i * 4);
  }
}
function spawnPow() {
  const q = freePick('pow'); if (!q) return;
  let r = Math.random(), t = POW[0];
  for (const p of POW) { if (r < p.w) { t = p; break; } r -= p.w; }
  if (t.id === 'life' && lives >= maxLives) t = POW[2];
  q.type = t.id;
  for (const k in q.icons) q.icons[k].visible = k === t.id;
  q.gl.material.color.setHex(t.c);
  placePick(q, rand(-.7, .7) * bx, rand(-.6, .6) * by, -150);
}
function grab(q) {
  offPick(q);
  if (q.kind === 'coin') { const n = pw.x2 > 0 ? 2 : 1; coinsRun += n; floatTxt('+' + n, ship.position, ''); sfx('coin'); }
  else if (q.kind === 'cryst') { crystRun++; floatTxt('+10', ship.position, 'cy'); sfx('cryst'); }
  else if (q.kind === 'core') { coresRun++; floatTxt(tr('coreFt'), ship.position, 'rd'); sfx('core'); }
  else {
    const t = POW.find(p => p.id === q.type), d = 8 * pwMul();
    if (t.id === 'magnet') pw.magnet = d;
    else if (t.id === 'x2') pw.x2 = d;
    else if (t.id === 'shield') { if (!shieldOn || shieldSrc === 'pw') { shieldOn = true; shieldSrc = 'pw'; shieldT = 12 * pwMul(); } }
    else { lives = Math.min(maxLives, lives + 1); setLives(lives); }
    floatTxt(item('pow', t.id), ship.position, 'pw'); sfx(t.id === 'life' ? 'life' : 'power');
  }
  updLoot();
}

/* explosions */
const parts = [];
const pGeo = new THREE.IcosahedronGeometry(.2, 0);
for (let i = 0; i < 90; i++) {
  const m = new THREE.Mesh(pGeo, B([0xffb24a, 0xff5b4f, 0xfff2a8][i % 3], {transparent: true, blending: THREE.AdditiveBlending, depthWrite: false}));
  m.visible = false; S2.add(m); parts.push({m, v: new THREE.Vector3(), life: 0, max: 1});
}
function boom(p, n, pwr) {
  let k = 0;
  for (const q of parts) {
    if (q.m.visible) continue;
    q.m.visible = true; q.m.position.copy(p);
    q.v.set(Math.random() - .5, Math.random() - .5, Math.random() - .5).normalize().multiplyScalar(pwr * (.4 + Math.random()));
    q.life = 0; q.max = .5 + Math.random() * .6;
    if (++k >= n) break;
  }
}
function stepParts(dt) {
  parts.forEach(q => {
    if (!q.m.visible) return;
    q.life += dt; const p = q.life / q.max;
    if (p >= 1) { q.m.visible = false; return; }
    q.m.position.addScaledVector(q.v, dt);
    q.m.scale.setScalar(1.6 * (1 - p) + .2); q.m.material.opacity = 1 - p;
  });
}

/* rock shards thrown when a laser breaks a meteor */
const frags = [];
for (let i = 0; i < 36; i++) {
  const m = new THREE.Mesh(metGeos[1], M(metCols[i % 3]));
  m.visible = false; S2.add(m); frags.push({m, v: new THREE.Vector3(), life: 0, max: 1, s: 1, rx: 0, ry: 0});
}
function shatter(p, r) {
  let k = 0;
  for (const q of frags) {
    if (q.m.visible) continue;
    q.m.visible = true; q.m.position.copy(p);
    q.v.set(Math.random() - .5, Math.random() - .5, 0).normalize().multiplyScalar(3 + Math.random() * 6); q.v.z = 14 + Math.random() * 16;
    q.life = 0; q.max = .45 + Math.random() * .35; q.s = r * (.22 + Math.random() * .2);
    q.rx = (Math.random() - .5) * 14; q.ry = (Math.random() - .5) * 14;
    if (++k >= 5) break;
  }
}
function stepFrags(dt) {
  for (let i = 0; i < frags.length; i++) {
    const q = frags[i]; if (!q.m.visible) continue;
    q.life += dt; const p = q.life / q.max;
    if (p >= 1) { q.m.visible = false; continue; }
    q.m.position.addScaledVector(q.v, dt);
    q.m.rotation.x += q.rx * dt; q.m.rotation.y += q.ry * dt;
    q.m.scale.setScalar(q.s * (1 - p * p));
  }
}

/* lasers: red bolts that fly forward (-z), drawn as two instanced meshes that share one matrix buffer: a soft red halo
   and, on top, a solid red body with a hot core (same geometry, vertex colors; drawn in that order with no depth write).
   Plain blending instead of additive keeps them red over the purple sky. Each bolt only differs in its matrix */
const NL = 48, lasers = [];
const lasGeo = layers => {
  const parts = layers.map(([r, c]) => [new THREE.CylinderGeometry(r * .25, r, 1, 6).rotateX(Math.PI / 2).toNonIndexed(), new THREE.Color(c)]);
  const n = parts.reduce((a, q) => a + q[0].attributes.position.count, 0), pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
  let o = 0;
  parts.forEach(([g, c]) => { pos.set(g.attributes.position.array, o * 3); for (let i = 0; i < g.attributes.position.count; i++, o++) col.set([c.r, c.g, c.b], o * 3); });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
};
const lasMesh = new THREE.InstancedMesh(lasGeo([[.11, 0xff1020], [.05, 0xffb8a4]]), new THREE.MeshBasicMaterial({vertexColors: true, transparent: true, depthWrite: false, fog: false}), NL);
const lasHalo = new THREE.InstancedMesh(lasGeo([[.26, 0xff0a1e]]), new THREE.MeshBasicMaterial({vertexColors: true, transparent: true, opacity: .3, depthWrite: false, fog: false}), NL);
lasHalo.instanceMatrix = lasMesh.instanceMatrix;
lasMesh.frustumCulled = lasHalo.frustumCulled = false; lasMesh.count = lasHalo.count = 0; lasMesh.renderOrder = 1;
S2.add(lasHalo, lasMesh);
for (let i = 0; i < NL; i++) lasers.push({on: false, x: 0, y: 0, z: 0, vx: 0, sp: 0, w: 1, len: 1, dmg: 1, pierce: 0, last: null});
const _lp = new THREE.Vector3(), _lq = new THREE.Quaternion(), _ls = new THREE.Vector3(), _lm = new THREE.Matrix4();
/* big = the charged shot: one thick bolt from the nose, CHG_DMG times a normal bolt, that goes through everything */
function shoot(big) {
  const f = rspec.fire, xs = big ? [0] : f.x, dmg = f.dmg + arsv('power');
  for (let i = 0; i < xs.length; i++) {
    let b = null;
    for (let j = 0; j < NL; j++) if (!lasers[j].on) { b = lasers[j]; break; }
    if (!b) break;
    const x = xs[i];
    b.on = true; b.x = ship.position.x + x; b.y = ship.position.y; b.z = x ? -.6 : -1.8;
    b.vx = Math.sign(x) * (f.fan || 0); b.sp = f.sp; b.w = f.w; b.len = f.len; b.dmg = dmg; b.pierce = SV.arsenal.pierce; b.last = null;
    if (big) { b.w = Math.max(5, f.w * 2.5); b.len = f.len * 1.8; b.dmg = dmg * CHG_DMG; b.pierce = 99; }
  }
  muzT = big ? .16 : .07; sfx(big ? 'blast' : 'laser', rspec.lvl);
}
/* a meteor that passes the ship or gets shot down counts the same: one more dodged, one more for the streak */
function cleared() {
  dodged++; combo++; bestRun = Math.max(bestRun, combo);
  if (combo % 10 === 0) { streakRun++; floatTxt(tr('streakFt'), ship.position, 'st'); updLoot(); sfx('streak'); }
  $('dodged').textContent = dodged;
}
function zap(m, dmg, mute) {
  m.hp -= dmg;
  if (m.hp > 0) { m.fl = .12; boom(m.h.position, 2, 5); sfx('tink'); return; }
  m.on = false; m.h.visible = false;
  boom(m.h.position, m.red ? 14 : 6, 7); shatter(m.h.position, m.r); if (!mute) sfx('pop');
  if (mode !== 'flight') return;
  if (m.red) { redsRun++; dropCores(m.h.position); }
  if (!m.seen) cleared();
}
/* nova: a one-use bomb that breaks every meteor in flight at once (red ones still drop their cores) */
function nova() {
  if (mode !== 'flight' || SV.novas < 1) return;
  SV.novas--; save(); updNova();
  for (const m of mets) if (m.on) zap(m, 1e9, true);
  for (const e of ens) if (e.on && !e.out) hurtEnemy(e, e.t.boss ? e.hp0 * e.t.nova : 1e9, true);   // a nova only dents a boss
  ebs.forEach(b => { b.on = false; b.h.visible = false; });
  boom(ship.position, 30, 16); shake = .6; sfx('boom');
  $('flash').animate([{opacity: .7, background: '#fff'}, {opacity: 0, background: '#ffd0d0'}], {duration: 600});
}
function stepLasers(dt, spd) {
  let n = 0;
  for (let i = 0; i < NL; i++) {
    const b = lasers[i]; if (!b.on) continue;
    const z0 = b.z; b.z -= b.sp * dt; b.x += b.vx * dt;
    if (b.z < -75) { b.on = false; continue; }   // short range: big rocks still have to be dodged by weak ships
    /* swept test along z: the bolt and the meteor close in fast, so compare where each was and where it is now */
    for (let j = 0; j < mets.length; j++) {
      const m = mets[j]; if (!m.on || m === b.last) continue;
      const p = m.h.position, dx = p.x - b.x, dy = p.y - b.y, rr = m.r * .9 + b.w * .11;
      if (dx * dx + dy * dy > rr * rr || p.z + m.r < b.z - b.len || p.z - m.r - (spd + m.vz) * dt > z0) continue;
      zap(m, b.dmg);
      /* a piercing bolt keeps going; it remembers the rock it just hit so it does not hit it again on the next frame */
      if (b.pierce-- > 0) { b.last = m; continue; }
      b.on = false; break;
    }
    if (b.on) for (const e of ens) {
      if (!e.on || e.out || e === b.last) continue;
      const p = e.h.position, dx = p.x - b.x, dy = p.y - b.y, rr = e.t.r + b.w * .11;
      if (dx * dx + dy * dy > rr * rr || p.z < b.z - b.len - e.t.r || p.z > z0 + e.t.r) continue;
      hurtEnemy(e, b.dmg);
      if (b.pierce-- > 0) { b.last = e; continue; }
      b.on = false; break;
    }
    if (!b.on) continue;
    _lq.set(0, Math.sin(-b.vx / b.sp / 2), 0, 1).normalize();
    lasMesh.setMatrixAt(n++, _lm.compose(_lp.set(b.x, b.y, b.z - b.len / 2), _lq, _ls.set(b.w, b.w, b.len)));
  }
  lasMesh.count = lasHalo.count = n; lasMesh.instanceMatrix.needsUpdate = true;
}
/* clears everything flying around between runs; `btn` shows the touch fire button */
function clearFx(btn) {
  parts.forEach(q => { q.m.visible = false; });
  frags.forEach(q => { q.m.visible = false; });
  lasers.forEach(b => { b.on = false; });
  lasMesh.count = lasHalo.count = 0; fireT = 0; muzT = 0; muzzle.visible = false; muzzle.scale.setScalar(2);
  chg = 0; chgOn = false; fireBtn.classList.remove('chg');
  firePtr = null; fireBtn.classList.remove('on'); show('fire', !!btn && touchUI); show('nova', !!btn && SV.novas > 0);
}

/* ---------- base buildings ---------- */
const smallDish = new THREE.SphereGeometry(.26, 14, 6, 0, Math.PI * 2, 0, .8).rotateX(Math.PI).translate(0, .26, 0);
function buildMesh(id, l) {
  const g = new THREE.Group();
  if (id === 'mine') {
    g.add(mk(new THREE.BoxGeometry(.85, .28, .85), 0x9ea3bf, 0, .14, 0));
    g.add(mk(new THREE.BoxGeometry(.5, .26, .5), 0x5b6088, 0, .41, 0));
    const h = .7 + l * .25;
    for (let i = 0; i < 3; i++) { const a = i * Math.PI * 2 / 3; g.add(mk(new THREE.CylinderGeometry(.035, .05, h, 6), 0xdfe3f0, Math.cos(a) * .2, .54 + h / 2, Math.sin(a) * .2)); }
    g.add(mk(new THREE.CylinderGeometry(.28, .28, .07, 12), 0xff5b4f, 0, .54 + h, 0));
    const sp = G(g, 0, .54 + h * .45, 0);
    sp.add(mk(new THREE.ConeGeometry(.13, .5, 8).rotateX(Math.PI), 0xffc94d));
    g.userData.spin = sp;
    for (let i = 0; i < 2 + l * 2; i++) {
      const a = i * 2.3 + .4, r = .5 + (i % 2) * .12;
      const c = mk(new THREE.OctahedronGeometry(.11, 0).scale(1, 2.4, 1), M(0x6ff3ff, {emissive: 0x1a9fc4, emissiveIntensity: .7}), Math.cos(a) * r, .2, Math.sin(a) * r, {w: .02});
      c.rotation.set((i % 3 - 1) * .4, a, (i % 2 - .5) * .5); g.add(c);
    }
    if (l >= 2) g.add(mk(new THREE.CylinderGeometry(.15, .15, .5, 12), 0xeff0f8, .5, .25, -.45));
    if (l >= 3) g.add(mk(new THREE.CylinderGeometry(.15, .15, .5, 12), 0xeff0f8, -.5, .25, -.45));
    const gl = glow(0x6ff3ff, 1.8 + l * .3, .35); gl.position.y = .4; g.add(gl);
  } else if (id === 'tower') {
    g.add(mk(new THREE.CylinderGeometry(.32, .38, .18, 8), 0x9ea3bf, 0, .09, 0));
    g.add(mk(new THREE.CylinderGeometry(.13, .2, 1.5, 8), 0xeff0f8, 0, .9, 0));
    g.add(mk(new THREE.CylinderGeometry(.44, .34, .34, 8), M(0x9ff3ff, {emissive: 0x1a6f8a, emissiveIntensity: .5}), 0, 1.8, 0));
    g.add(mk(new THREE.CylinderGeometry(.48, .48, .06, 8), 0x4a5788, 0, 1.99, 0));
    g.add(mk(new THREE.ConeGeometry(.3, .3, 8), 0xff5b4f, 0, 2.17, 0));
    blinker(g, 0, 2.42, 0, 0xff4d5e, 1.2, .4, .06);
  } else if (id === 'lab') {
    g.add(mk(new THREE.CylinderGeometry(.56, .6, .16, 16), 0x9ea3bf, 0, .08, 0));
    g.add(mk(new THREE.SphereGeometry(.5, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), 0xf4f5fb, 0, .16, 0));
    const f = G(g); f.rotation.y = AZ;
    f.add(mk(new THREE.BoxGeometry(.32, .2, .06), B(0xffd36b), 0, .36, .45, {line: false}));
    f.add(mk(new THREE.BoxGeometry(.4, .28, .04), 0x3d6ee0, 0, .36, .43));
    g.add(mk(new THREE.CylinderGeometry(.02, .02, .42, 6), 0x9ea3bf, -.18, .78, -.1));
    blinker(g, -.18, 1.0, -.1, 0x7dff9a, 1.6, .2, .05);
    const d = G(g, .25, .62, -.15); d.rotation.z = -.7;
    d.add(mk(smallDish, M(0xf6f6fc, {side: THREE.DoubleSide}), 0, 0, 0, {line: false}));
  } else if (id === 'bank') {
    g.add(mk(new THREE.BoxGeometry(.95, .4, .55), 0xeff0f8, 0, .2, 0));
    g.add(mk(new THREE.BoxGeometry(.97, .08, .57), 0x3d6ee0, 0, .38, 0));
    [-1, 1].forEach(s => {
      g.add(mk(new THREE.CylinderGeometry(.17, .17, .65, 14), 0xffc94d, s * .28, .74, 0));
      g.add(mk(new THREE.SphereGeometry(.17, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), 0xffc94d, s * .28, 1.06, 0));
    });
    g.add(mk(new THREE.CylinderGeometry(.05, .05, .4, 8).rotateZ(Math.PI / 2), 0x9ea3bf, 0, .9, 0));
    const f = G(g); f.rotation.y = AZ;
    f.add(mk(new THREE.BoxGeometry(.22, .26, .04), B(0xffd36b), 0, .17, .3, {line: false}));
  } else if (id === 'radar') {
    g.add(mk(new THREE.CylinderGeometry(.3, .36, .14, 8), 0x9ea3bf, 0, .07, 0));
    g.add(mk(new THREE.CylinderGeometry(.05, .07, 1.1, 6), 0xdfe3f0, 0, .65, 0));
    const sp = G(g, 0, 1.2, 0);
    sp.add(mk(new THREE.BoxGeometry(.5, .06, .06), 0x4a5788));
    [-1, 1].forEach(s => {
      const d = G(sp, s * .26, 0, 0); d.rotation.z = -s * .9;
      d.add(mk(smallDish, M(0xf6f6fc, {side: THREE.DoubleSide}), 0, 0, 0, {line: false}));
    });
    g.userData.spin = sp;
    blinker(g, 0, 1.32, 0, 0xff4d5e, .9, .1, .04);
  }
  if (g.userData.spin) dyn(g.userData.spin);
  return bake(g);
}
const plots = {};
BLD.forEach(b => {
  const g = G(world, b.x, T, b.z);
  const mkr = G(g);
  for (let i = 0; i < 10; i++) {
    const a = i / 10 * Math.PI * 2;
    const d = new THREE.Mesh(new THREE.BoxGeometry(.16, .04, .07), B(0xffd36b));
    d.position.set(Math.cos(a) * .62, .03, Math.sin(a) * .62); d.rotation.y = -a; mkr.add(d);
  }
  const gl = glow(0xffd36b, 1.6, .35); gl.position.y = .2; mkr.add(gl);
  bake(mkr); mkr.visible = false;
  plots[b.id] = {g, mkr, b: null, anim: 1};
});
function placeBuilding(id, anim) {
  const p = plots[id];
  if (p.b) { p.g.remove(p.b); unbake(p.b); p.b = null; }
  const l = SV.buildings[id];
  if (!l) return;
  p.b = buildMesh(id, l); p.g.add(p.b);
  p.anim = anim ? 0 : 1;
  if (anim) p.b.scale.setScalar(.001);
}
const easeBack = x => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
let tween = null, focused = false;
function focusOn(p, k) {
  const dir = cam.position.clone().sub(ctl.target).normalize();
  tween = {t: 0, p0: cam.position.clone(), t0: ctl.target.clone(), t1: p.clone(), p1: p.clone().add(dir.multiplyScalar(dist * k))};
}
ctl.addEventListener('start', () => { tween = null; });
function baseTick(t, dt) {
  if (tween && mode === 'base') {
    tween.t = Math.min(1, tween.t + dt / 1.1);
    const k = 1 - Math.pow(1 - tween.t, 3);
    ctl.target.lerpVectors(tween.t0, tween.t1, k);
    cam.position.lerpVectors(tween.p0, tween.p1, k);
    if (tween.t >= 1) { if (tween.rm) ctl.minDistance = dist * .45; tween = null; }
  }
  if (tab === 'hangar' && mode === 'base') rk.rotation.y += dt * .4;
  else if (!tween && ctl.minDistance < dist * .45) ctl.minDistance = Math.min(dist * .45, cam.position.distanceTo(ctl.target));
  for (const id in plots) {
    const p = plots[id];
    p.mkr.visible = tab === 'build' && !SV.buildings[id];
    if (p.mkr.visible) p.mkr.scale.setScalar(1 + .08 * Math.sin(t * 4));
    if (p.b) {
      if (p.anim < 1) { p.anim = Math.min(1, p.anim + dt / .6); p.b.scale.setScalar(Math.max(.001, easeBack(p.anim))); }
      if (p.b.userData.spin) p.b.userData.spin.rotation.y += dt * 2;
    }
  }
}
function setPadRocket() {
  pad.remove(rk); unbake(rk);
  ({rk, flame, fl} = makeRocket(rspec, AZ));
  rk.position.y = .5; pad.add(rk); padId = rspec.id;
}

/* ---------- sound (all synthesized with Web Audio) ---------- */
const AKEY = 'seleneMoonBase.audio';
const AUD = (() => { try { return Object.assign({music: true, sfx: true}, JSON.parse(localStorage.getItem(AKEY) || '{}')); } catch (e) { return {music: true, sfx: true}; } })();
const MUSV = .24, SFXV = .8;
let ac = null, master, mBus, sBus, verb, echo, noiseBuf, musTimer = 0, nextBar = 0, barN = 0, engine = null, coinK = 0, coinLast = 0;
const hz = m => 440 * Math.pow(2, (m - 69) / 12);
function audioInit() {
  if (ac) { if (ac.state === 'suspended' && !document.hidden) ac.resume(); return; }
  const C = window.AudioContext || window.webkitAudioContext; if (!C) return;
  try { ac = new C(); } catch (e) { return; }
  master = ac.createGain(); master.gain.value = AUD.sfx ? 1 : 0;
  const comp = ac.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4;
  master.connect(comp); comp.connect(ac.destination);
  verb = ac.createConvolver();
  { const n = ac.sampleRate * 3.4 | 0, b = ac.createBuffer(2, n, ac.sampleRate);
    for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 2.8); }
    verb.buffer = b; }
  const vOut = ac.createGain(); vOut.gain.value = .55; verb.connect(vOut); vOut.connect(master);
  mBus = ac.createGain(); mBus.gain.value = AUD.music ? MUSV : 0; mBus.connect(master);
  const mSend = ac.createGain(); mSend.gain.value = .8; mBus.connect(mSend); mSend.connect(verb);
  echo = ac.createDelay(2); echo.delayTime.value = .7;
  const fb = ac.createGain(); fb.gain.value = .32; const eF = ac.createBiquadFilter(); eF.frequency.value = 2200;
  echo.connect(eF); eF.connect(fb); fb.connect(echo); eF.connect(mBus);
  sBus = ac.createGain(); sBus.gain.value = SFXV; sBus.connect(master);
  const sSend = ac.createGain(); sSend.gain.value = .22; sBus.connect(sSend); sSend.connect(verb);
  noiseBuf = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
  { const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  if (ac.state === 'suspended') ac.resume();
  if (AUD.music) startMusic();
  if (mode === 'flight') engineOn();
}
['pointerdown', 'keydown', 'touchend'].forEach(ev => addEventListener(ev, audioInit, {capture: true, passive: true}));
document.addEventListener('visibilitychange', () => {
  if (!ac) return;
  if (document.hidden) ac.suspend();
  else ac.resume().then(() => { if (nextBar < ac.currentTime) { nextBar = ac.currentTime + .2; barN = 0; } });
});

function tone(f, t, dur, o = {}) {
  const osc = ac.createOscillator(), e = ac.createGain();
  osc.type = o.type || 'sine'; osc.frequency.setValueAtTime(f, t);
  if (o.f2) osc.frequency.exponentialRampToValueAtTime(o.f2, t + (o.glide || dur));
  if (o.det) osc.detune.value = o.det;
  const g = o.g == null ? .3 : o.g, a = o.a || .005;
  e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(g, t + a);
  if (o.hold) e.gain.setValueAtTime(g, t + a + o.hold);
  e.gain.exponentialRampToValueAtTime(.0001, t + dur);
  osc.connect(e); e.connect(o.bus || sBus); osc.start(t); osc.stop(t + dur + .05);
  return e;
}
function noise(t, dur, o = {}) {
  const s = ac.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
  const fl = ac.createBiquadFilter(); fl.type = o.type || 'lowpass'; fl.Q.value = o.q || .7;
  fl.frequency.setValueAtTime(o.f || 1200, t); if (o.f2) fl.frequency.exponentialRampToValueAtTime(o.f2, t + (o.glide || dur));
  const e = ac.createGain(), g = o.g == null ? .3 : o.g, a = o.a || .005;
  e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(g, t + a);
  if (o.hold) e.gain.setValueAtTime(g, t + a + o.hold);
  e.gain.exponentialRampToValueAtTime(.0001, t + dur);
  s.connect(fl); fl.connect(e); e.connect(sBus); s.start(t, Math.random()); s.stop(t + dur + .05);
}

/* music: soft pad + echoing bells, 64 bpm, 4-chord loop */
const BEAT = 60 / 64, BAR = BEAT * 4;
const CHORDS = [
  {b: 41, p: [57, 60, 64, 69], m: [72, 76, 79, 81, 84]},
  {b: 40, p: [55, 59, 62, 67], m: [71, 74, 76, 79, 83]},
  {b: 38, p: [57, 60, 64, 65], m: [69, 72, 74, 76, 81]},
  {b: 43, p: [55, 59, 62, 64], m: [71, 74, 76, 79, 83]}
];
const ARP = [[0, 2, -1, 4, -1, 3, 1, -1], [-1, 1, -1, 3, 2, -1, 4, -1], [2, -1, 0, -1, 3, -1, -1, 1], [-1, 4, 2, -1, -1, 3, -1, 0]];
const ARP_F = [[0, -1, -1, 2, 1, -1, 3, -1], [1, -1, 4, -1, 2, 3, -1, 0], [2, 0, -1, 3, -1, 4, 1, -1], [3, -1, 1, 2, -1, 4, -1, 0]];
function padNote(m, t, dur) {
  const f = hz(m), lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900; lp.Q.value = .4;
  const e = ac.createGain();
  e.gain.setValueAtTime(0, t); e.gain.linearRampToValueAtTime(.05, t + 2.2);
  e.gain.setValueAtTime(.05, t + dur - .4); e.gain.linearRampToValueAtTime(0, t + dur + 2.4);
  lp.connect(e); e.connect(mBus);
  [-7, 7].forEach(d => { const o = ac.createOscillator(); o.type = 'triangle'; o.frequency.value = f; o.detune.value = d; o.connect(lp); o.start(t); o.stop(t + dur + 2.5); });
}
function bell(m, t, g) {
  const f = hz(m), e = tone(f, t, 2.2, {g, a: .01, bus: mBus});
  e.connect(echo);
  tone(f * 2, t, .8, {g: g * .25, a: .005, bus: mBus});
}
function scheduleBar(t, n) {
  const ci = Math.floor(n / 2) % 4, c = CHORDS[ci], fl = mode !== 'base' && mode !== 'launch';
  if (n % 2 === 0) {
    c.p.forEach(m => padNote(m, t, BAR * 2));
    tone(hz(c.b), t, BAR * 2 + 1, {g: .12, a: 1.2, hold: BAR * 1.4, bus: mBus});
  }
  const pat = (fl ? ARP_F : ARP)[(n + ci) % 4];
  pat.forEach((k, i) => { if (k >= 0) bell(c.m[k], t + i * BEAT / 2 + (i % 2 ? .02 : 0), fl ? .045 : .04); });
  if (fl) for (let i = 0; i < 4; i++) noise(t + i * BEAT, .09, {type: 'highpass', f: 7000, g: i % 2 ? .012 : .02});
}
function musTick() {
  if (!ac || !AUD.music) return;
  if (ac.state === 'running') {
    if (nextBar < ac.currentTime) nextBar = ac.currentTime + .1;
    while (nextBar < ac.currentTime + 1.2) { scheduleBar(nextBar, barN); nextBar += BAR; barN++; }
  }
  musTimer = setTimeout(musTick, 300);
}
function startMusic() { clearTimeout(musTimer); barN = 0; nextBar = ac.currentTime + .15; musTick(); }

/* sound effects */
const SFX = {
  tap: t => tone(880, t, .09, {type: 'triangle', g: .12}),
  open: t => { tone(587, t, .12, {type: 'triangle', g: .1}); tone(880, t + .06, .16, {type: 'triangle', g: .09}); },
  close: t => { tone(784, t, .1, {type: 'triangle', g: .08}); tone(523, t + .05, .14, {type: 'triangle', g: .07}); },
  coin: t => {
    const now = performance.now(); coinK = now - coinLast < 450 ? Math.min(coinK + 1, 6) : 0; coinLast = now;
    const k = Math.pow(2, coinK / 12 * 2);
    tone(988 * k, t, .08, {type: 'triangle', g: .14}); tone(1319 * k, t + .06, .22, {type: 'triangle', g: .13});
  },
  cryst: t => [1568, 2093, 2637, 3136].forEach((f, i) => tone(f, t + i * .05, .6, {g: .09})),
  power: t => { tone(320, t, .4, {type: 'triangle', f2: 1280, glide: .32, g: .14}); tone(1760, t + .3, .7, {g: .1}); tone(2217, t + .36, .7, {g: .07}); },
  life: t => [72, 76, 79, 84].forEach((m, i) => tone(hz(m + 12), t + i * .07, .5, {type: 'triangle', g: .1})),
  streak: t => [79, 83, 86].forEach((m, i) => tone(hz(m), t + i * .06, .3, {type: 'triangle', g: .1})),
  whoosh: t => noise(t, .45, {type: 'bandpass', f: 1400, f2: 300, q: 1.2, g: .14, a: .08}),
  hit: t => { noise(t, .45, {f: 2200, f2: 180, g: .45}); tone(150, t, .4, {f2: 45, g: .5}); },
  shield: t => { tone(1500, t, .35, {type: 'triangle', f2: 600, g: .14}); noise(t, .3, {type: 'highpass', f: 3500, g: .16}); },
  boom: t => { noise(t, 1.4, {f: 1400, f2: 70, g: .55}); tone(110, t, 1.1, {f2: 30, g: .55}); },
  /* laser: a soft falling zap; k = ship level, each level a little lower and fuller */
  laser: (t, k = 1) => {
    tone(1500 - k * 110, t, .14, {type: 'triangle', f2: 240, glide: .11, g: .05 + k * .005});
    if (k > 2) tone(760 - k * 40, t, .12, {type: 'sawtooth', f2: 110, glide: .1, g: .012 + k * .003});
    if (k > 4) noise(t, .07, {type: 'highpass', f: 5200, g: .03});
  },
  warn: t => { tone(440, t, .16, {type: 'square', g: .05}); tone(330, t + .2, .22, {type: 'square', g: .05}); },
  eshot: t => tone(700, t, .16, {type: 'sawtooth', f2: 240, g: .04}),
  tink: t => { tone(620, t, .07, {type: 'triangle', f2: 380, g: .07}); noise(t, .05, {type: 'highpass', f: 4000, g: .04}); },
  pop: t => { noise(t, .3, {f: 2000, f2: 220, g: .24}); tone(230, t, .24, {f2: 70, g: .22}); tone(900, t, .1, {type: 'triangle', f2: 420, g: .05}); },
  blast: t => { tone(900, t, .45, {type: 'sawtooth', f2: 70, glide: .35, g: .1}); tone(1800, t, .3, {type: 'triangle', f2: 200, glide: .25, g: .09}); noise(t, .25, {type: 'highpass', f: 3000, g: .08}); },
  ready: t => { tone(1320, t, .09, {type: 'triangle', g: .07}); tone(1980, t + .07, .16, {type: 'triangle', g: .07}); },
  core: t => [784, 1175, 1568].forEach((f, i) => tone(f, t + i * .06, .5, {type: 'triangle', g: .1})),
  beep: t => tone(660, t, .2, {type: 'triangle', g: .16}),
  go: t => { tone(990, t, .5, {type: 'triangle', g: .16}); tone(1320, t, .5, {g: .08}); },
  launch: t => { noise(t, 4.2, {f: 220, f2: 1600, glide: 2.5, g: .32, a: .8, hold: 1.6}); tone(55, t, 3.5, {type: 'sawtooth', f2: 90, g: .07, a: .6, hold: 1.4}); },
  win: t => {
    [72, 76, 79, 84].forEach((m, i) => tone(hz(m), t + i * .13, i === 3 ? 1.4 : .4, {type: 'triangle', g: .14}));
    [64, 67, 72].forEach(m => tone(hz(m), t + .39, 1.4, {g: .07, a: .05}));
  },
  lose: t => [67, 64, 60, 55].forEach((m, i) => tone(hz(m), t + i * .2, i === 3 ? 1.1 : .35, {type: 'triangle', g: .11})),
  buy: t => { tone(1319, t, .1, {type: 'triangle', g: .13}); tone(1760, t + .08, .45, {type: 'triangle', g: .13}); noise(t + .08, .25, {type: 'highpass', f: 6000, g: .05}); },
  build: t => {
    tone(170, t, .3, {f2: 60, g: .4}); noise(t, .3, {f: 700, f2: 150, g: .25});
    [1047, 1319, 1568].forEach((f, i) => tone(f, t + .3 + i * .08, .6, {type: 'triangle', g: .09}));
  },
  claim: t => [76, 79, 84, 88].forEach((m, i) => tone(hz(m), t + i * .07, .5, {type: 'triangle', g: .11})),
  nope: t => { tone(240, t, .12, {type: 'square', g: .045}); tone(180, t + .1, .2, {type: 'square', g: .045}); },
  collect: t => { for (let i = 0; i < 5; i++) { tone(988 * (1 + i * .06), t + i * .07, .08, {type: 'triangle', g: .1}); tone(1319 * (1 + i * .06), t + i * .07 + .05, .2, {type: 'triangle', g: .09}); } }
};
function sfx(name, a) { if (!ac || !AUD.sfx || ac.state !== 'running') return; SFX[name](ac.currentTime + .01, a); }
function engineOn() {
  if (!ac || engine) return;
  const s = ac.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
  const fl = ac.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = 320; fl.Q.value = .8;
  const g = ac.createGain(); g.gain.setValueAtTime(0, ac.currentTime); g.gain.linearRampToValueAtTime(.09, ac.currentTime + .8);
  s.connect(fl); fl.connect(g); g.connect(sBus); s.start();
  engine = {s, g, fl};
}
function engineOff() {
  if (!engine) return;
  const {s, g} = engine, t = ac.currentTime;
  g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t); g.gain.linearRampToValueAtTime(0, t + .6); s.stop(t + .7);
  engine = null;
}
function labelAudio() {
  [['music', 'b-mus'], ['sfx', 'b-sfx']].forEach(([k, id]) => {
    const b = $(id), on = AUD[k];
    b.classList.toggle('off', !on); b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', tr(k === 'music' ? (on ? 'musicOn' : 'musicOff') : (on ? 'soundOn' : 'soundOff')));
  });
}
function setAudio(k, on) {
  AUD[k] = on;
  try { localStorage.setItem(AKEY, JSON.stringify(AUD)); } catch (e) {}
  labelAudio();
  if (!ac) return;
  const bus = k === 'music' ? mBus : master, t = ac.currentTime;
  bus.gain.cancelScheduledValues(t); bus.gain.setValueAtTime(bus.gain.value, t);
  bus.gain.linearRampToValueAtTime(on ? (k === 'music' ? MUSV : 1) : 0, t + .3);
  if (k === 'music') { if (on) startMusic(); else clearTimeout(musTimer); }
}
setAudio('music', AUD.music); setAudio('sfx', AUD.sfx);
$('b-mus').addEventListener('click', () => { audioInit(); setAudio('music', !AUD.music); });
$('b-sfx').addEventListener('click', () => { audioInit(); setAudio('sfx', !AUD.sfx); sfx('tap'); });
addEventListener('keydown', e => { if (e.code === 'KeyM' && !e.repeat) { audioInit(); setAudio('music', !AUD.music); } });

/* ---------- UI ---------- */
const coarse = matchMedia('(pointer: coarse)').matches;
/* the fire button is for touch screens: known from the start on phones, or learned at the first real touch on hybrids */
let touchUI = coarse;
const fireBtn = $('fire');
addEventListener('pointerdown', e => {
  if (touchUI || e.pointerType !== 'touch') return;
  touchUI = true; if (mode === 'flight') show('fire', true);
}, {capture: true, passive: true});
const show = (id, on) => { $(id).hidden = !on; };
const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.1C.9 8.6 2.8 4.5 6.6 4.5c2.2 0 3.7 1.3 4.4 2.6.7-1.3 2.2-2.6 4.4-2.6 3.8 0 5.7 4.1 4.2 7.4C19.5 16.4 12 21 12 21z"/></svg>';
function renderHearts() { $('hearts').innerHTML = HEART.repeat(maxLives); setLives(lives); }
function setLives(n) { [...$('hearts').children].forEach((h, i) => h.classList.toggle('lost', i >= n)); }
let fading = false;
function fadeTo(fn) {
  if (fading) return; fading = true;
  $('fade').style.opacity = 1;
  setTimeout(() => { fn(); $('fade').style.opacity = 0; fading = false; }, 520);
}
let ftN = 0;
function floatTxt(txt, pos, cls) {
  tmpV.copy(pos).project(cam2);
  if (tmpV.z > 1) return;
  const d = document.createElement('div');
  d.className = 'ft ' + cls; d.textContent = txt;
  d.style.left = ((tmpV.x + 1) / 2 * innerWidth + (Math.random() - .5) * 60) + 'px';
  d.style.top = ((1 - tmpV.y) / 2 * innerHeight - 30 - (ftN++ % 3) * 26) + 'px';
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 900);
}
const rawLoot = () => coinsRun + crystRun * 10 + streakRun * 5;
function updLoot() { $('loot').textContent = fmt(rawLoot()); $('coreN').textContent = coresRun; }
function updNova() { $('nova-n').textContent = SV.novas; show('nova', mode === 'flight' && SV.novas > 0); }
const hintTxt = () => tr('hintKeys') + (SV.arsenal.charge ? tr('hintCharge') : '') + (SV.novas ? tr('hintNova') : '');
/* red cores: with the infinite cheat on they are never checked or spent, so nothing has to be given back later */
const payCores = n => { if (!SV.inf) { if (SV.cores < n) return false; SV.cores -= n; } return true; };
let pwSig = -1;
function renderPw() {
  const sig = Math.ceil(Math.max(0, pw.magnet)) * 1e6 + Math.ceil(Math.max(0, pw.x2)) * 1e4 + (shieldOn ? (shieldSrc === 'pw' ? Math.ceil(shieldT) + 2 : 1) : 0);
  if (sig === pwSig && lastPw !== '') return;
  pwSig = sig;
  const a = [];
  if (pw.magnet > 0) a.push(tr('pwMagnet') + ' ' + Math.ceil(pw.magnet) + ' s');
  if (pw.x2 > 0) a.push('×2 ' + Math.ceil(pw.x2) + ' s');
  if (shieldOn) a.push(shieldSrc === 'pw' ? tr('pwShield') + ' ' + Math.ceil(shieldT) + ' s' : tr('pwShield'));
  const s = a.map(x => '<span>' + x + '</span>').join('');
  if (s !== lastPw) { $('pws').innerHTML = s; lastPw = s; }
}
const pending = () => {
  const l = SV.buildings.mine; if (!l) return 0;
  return Math.floor(Math.min(MINE.cap[l], Math.max(0, Date.now() - SV.lastCollect) / 60000 * MINE.rate[l]));
};
function collect() {
  const p = pending(); if (p <= 0) return;
  SV.credits += p; SV.lastCollect = Date.now(); save(); sfx('collect'); refreshBase(); renderSheet();
}
function refreshBase() {
  if (SV.inf) SV.credits = INF_CR;
  $('cred').textContent = SV.inf ? '∞' : fmt(SV.credits);
  $('cores').textContent = SV.inf ? '∞' : fmt(SV.cores);
  const p = pending();
  show('collect', p >= 1); $('collect').innerHTML = tr('collect', {n: '<b>' + fmt(p) + '</b>'});
  show('mdot', MISSIONS.some(m => !SV.claimed.includes(m.id) && m.get() >= m.goal));
}

let tab = null;
function openSheet(t) {
  if (tab === t) { closeSheet(); return; }
  if (tab === 'hangar') leaveHangar(false);
  if (focused && t !== 'build') { focusOn(TGT, 1); focused = false; }
  tab = t; show('sheet', true); sfx('open');
  $('sheet').classList.toggle('side', t === 'hangar');
  document.querySelectorAll('#bar button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  if (t === 'hangar') enterHangar();
  $('sh-b').scrollTop = 0;
  renderSheet();
  /* eight destinations do not fit at once: bring the chosen one into view */
  if (t === 'travel') { const c = $('sh-b').querySelector('.card.sel'); if (c) c.scrollIntoView({block: 'center'}); }
}
function closeSheet(quick) {
  if (!quick) sfx('close');
  if (tab === 'hangar') leaveHangar(quick);
  tab = null; show('sheet', false); $('sheet').classList.remove('side');
  document.querySelectorAll('#bar button').forEach(b => b.classList.remove('on'));
  if (focused && !quick) focusOn(TGT, 1);
  focused = false;
}

/* hangar: the camera moves in on the rocket and the panel sits to its right */
const UP = new THREE.Vector3(0, 1, 0);
let hsel = null, padId = SV.rocket, hFrom = null;
function previewRocket(id) {
  if (padId === id) return;
  const ry = rk.rotation.y;
  pad.remove(rk); unbake(rk);
  ({rk, flame, fl} = makeRocket(RK[id], AZ));
  rk.position.y = .5; rk.rotation.y = ry; pad.add(rk); padId = id;
}
function enterHangar() {
  hsel = SV.rocket; ctl.autoRotate = false; idle = -1; ctl.minDistance = 3;
  hFrom = hFrom || {p: cam.position.clone(), t: ctl.target.clone()};
  const wide = innerWidth >= 760, D = wide ? 10.5 : 16;
  const p = rk.getWorldPosition(new THREE.Vector3()); p.y += 1.3;
  const f = new THREE.Vector3(0, 0, 1).applyQuaternion(rk.children[0].getWorldQuaternion(new THREE.Quaternion()));
  f.y = 0; f.normalize().applyAxisAngle(UP, .55);
  const dir = f.multiplyScalar(Math.cos(.3)).add(new THREE.Vector3(0, Math.sin(.3), 0)).normalize();
  const vis = 2 * D * Math.tan(cam.fov * Math.PI / 360), tgt = p.clone();
  if (wide) tgt.addScaledVector(new THREE.Vector3().crossVectors(UP, dir).normalize(), (Math.min(400, innerWidth * .42) / 2 + 12) / innerWidth * vis * cam.aspect);
  else tgt.y -= vis * .2;
  tween = {t: 0, p0: cam.position.clone(), t0: ctl.target.clone(), t1: tgt, p1: tgt.clone().addScaledVector(dir, D)};
}
function leaveHangar(quick) {
  if (padId !== SV.rocket) setPadRocket();
  rk.rotation.y = 0; hsel = null; idle = 0;
  if (!quick && hFrom) tween = {t: 0, p0: cam.position.clone(), t0: ctl.target.clone(), t1: hFrom.t, p1: hFrom.p, rm: true};
  hFrom = null;
}

/* 3D thumbnails for the hangar, shop and build sheets */
function upgMesh(id) {
  const g = new THREE.Group();
  if (id === 'magnet') {
    g.add(mk(new THREE.TorusGeometry(.5, .17, 10, 26, Math.PI), 0xff5b4f, 0, .1, 0));
    [-1, 1].forEach(s => g.add(mk(new THREE.CylinderGeometry(.17, .17, .32, 14), 0xdfe3f0, s * .5, -.06, 0)));
    g.add(mk(coinGeo, coinMat, 0, -.55, .1, {w: .03}));
  } else if (id === 'engines') {
    g.add(mk(new THREE.CylinderGeometry(.38, .38, .6, 18), 0xeff0f8, 0, .55, 0));
    g.add(mk(new THREE.CylinderGeometry(.41, .41, .12, 18), 0xff5b4f, 0, .4, 0));
    g.add(mk(new THREE.CylinderGeometry(.22, .4, .42, 18), 0x4a5788, 0, .08, 0));
    g.add(new THREE.Mesh(new THREE.ConeGeometry(.3, .95, 14).rotateX(Math.PI).translate(0, -.6, 0), B(0xffa040)));
    g.add(new THREE.Mesh(new THREE.ConeGeometry(.17, .6, 12).rotateX(Math.PI).translate(0, -.45, 0), B(0xfff2a8)));
  } else {
    g.add(mk(new THREE.BoxGeometry(.9, .7, .7), 0xd99a4e));
    [[0, .33, .36, .9, .08, .02], [0, -.33, .36, .9, .08, .02], [-.41, 0, .36, .08, .7, .02], [.41, 0, .36, .08, .7, .02], [0, 0, .36, .1, .8, .02]].forEach(([x, y, z, w, h, d], i) => {
      const m = mk(new THREE.BoxGeometry(w, h, d), 0x9c6a35, x, y, z, {line: false}); if (i === 4) m.rotation.z = .72; g.add(m);
    });
    g.add(mk(coinGeo, coinMat, -.15, .58, 0, {w: .03}), mk(coinGeo, coinMat, .2, .55, .05, {w: .03}));
  }
  return g;
}
function arsMesh(id) {
  const g = new THREE.Group(), red = () => B(0xff2a3c), o = {w: .03};
  const bolt = (x, y, r, len) => g.add(mk(new THREE.CylinderGeometry(r * .3, r, len, 10), red(), x, y, 0, o));
  if (id === 'rate') { bolt(-.42, -.25, .11, .7); bolt(0, .2, .11, .7); bolt(.42, -.25, .11, .7); }
  else if (id === 'power') bolt(0, 0, .3, 1.3);
  else if (id === 'pierce') { bolt(0, 0, .1, 1.7); const r = mk(metGeos[0], M(metCols[0]), 0, -.05, 0, o); r.scale.setScalar(.42); g.add(r); }
  else if (id === 'charge') { bolt(0, .35, .2, .9); g.add(mk(new THREE.SphereGeometry(.4, 16, 12), B(0xff8a92), 0, -.4, 0, o)); }
  else { g.add(mk(new THREE.IcosahedronGeometry(.42, 0), B(0xffd24a), 0, 0, 0, o)); for (let i = 0; i < 8; i++) { const a = i / 8 * 6.283, m = mk(new THREE.ConeGeometry(.12, .42, 6).translate(0, .68, 0), red(), 0, 0, 0, o); m.rotation.z = a; g.add(m); } }
  return g;
}
let THUMB = null;
function makeThumbs() {
  const S = 160, out = {}, cvs = document.createElement('canvas'); cvs.width = cvs.height = S;
  let r;
  try { r = new THREE.WebGLRenderer({canvas: cvs, antialias: true, alpha: true, preserveDrawingBuffer: true}); } catch (e) { return out; }
  r.setPixelRatio(1); r.setSize(S, S, false); r.setClearColor(0x000000, 0);
  const sc = new THREE.Scene();
  sc.add(new THREE.HemisphereLight(0xc9c0ff, 0x2a1f55, .6));
  const l = new THREE.DirectionalLight(0xfff1dc, .9); l.position.set(4, 7, 6); sc.add(l);
  const l2 = new THREE.DirectionalLight(0x8f6dff, .45); l2.position.set(-5, 2, -4); sc.add(l2);
  const c = new THREE.PerspectiveCamera(30, 1, .1, 100);
  const shot = (key, obj, el = .32, az = .6) => {
    sc.add(obj); obj.updateMatrixWorld(true);
    const box = new THREE.Box3();
    obj.traverse(o => { if (o.isMesh && o.material.blending !== THREE.AdditiveBlending) box.expandByObject(o); });
    const ctr = box.getCenter(new THREE.Vector3()), R = box.getSize(new THREE.Vector3()).length() / 2;
    c.position.copy(ctr).add(new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(R / Math.sin(15 * Math.PI / 180) * .92));
    c.lookAt(ctr);
    r.render(sc, c);
    const o2 = document.createElement('canvas'); o2.width = o2.height = S; o2.getContext('2d').drawImage(cvs, 0, 0);
    out[key] = o2; sc.remove(obj);
  };
  ROCKETS.forEach(s => { const m = makeRocket(s, 0); m.flame.visible = false; shot('r_' + s.id, m.rk, .2, .5); });
  UPG.forEach(u => shot('u_' + u.id, upgMesh(u.id), .25, .35));
  ARS.map(a => a.id).concat('nova').forEach(id => shot('a_' + id, arsMesh(id), .2, .3));
  BLD.forEach(b => shot('b_' + b.id, buildMesh(b.id, b.p.length), .45, .7));
  r.dispose(); r.forceContextLoss();
  return out;
}
function fillThumbs() {
  document.querySelectorAll('#sh-b .thumb[data-k]').forEach(el => {
    const src = THUMB && THUMB[el.dataset.k]; if (!src || el.firstChild) return;
    const cv2 = document.createElement('canvas'); cv2.width = cv2.height = src.width;
    cv2.getContext('2d').drawImage(src, 0, 0); el.appendChild(cv2);
  });
}

const thumb = k => `<span class="thumb" data-k="${k}"></span>`;
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const LOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const tag = s => `<span class="tag">${CHECK}${s}</span>`;
const dots = (l, n) => `<span class="dots">${Array.from({length: n}, (_, i) => `<i class="${i < l ? 'on' : ''}"></i>`).join('')}</span>`;
const stat = (l, f) => `<span class="stat"><span>${l}</span><span class="meter"><i style="width:${Math.round(Math.min(1, f) * 100)}%"></i></span></span>`;
const price = (n, act, id) => `<button class="btn" data-act="${act}" data-id="${id}" data-cost="${n}">${fmt(n)} ◎</button>`;
const cprice = (n, act, id) => `<button class="btn core" data-act="${act}" data-id="${id}" data-core="${n}">${n} ◆</button>`;
const SHEETS = {
  travel: () => {
    const c = DORDER.map(id => {
      const d = DEST[id], dt = item('dest', id), ok = unlocked(id);
      return `<button class="card${choice === id ? ' sel' : ''}${ok ? '' : ' lock'}" data-act="dest" data-id="${id}"><i class="sw ${id}"></i><span class="info"><b>${dt.n}</b><small>${dt.km}</small><small>${ok ? dt.diff + ' · ≈' + fmt(d.rew) + ' ◎' : '<span class="lk">' + LOCK + tr('reach', {name: item('dest', d.unlock).name}) + '</span>'}</small></span></button>`;
    }).join('');
    return `<div class="grid2">${c}</div><p class="note">${tr('rocketNote', {name: '<b>' + item('rockets', rspec.id).name + '</b>', n: maxL()})}</p><button class="go" data-act="launch">${tr('launchTo', {name: item('dest', choice).name})}</button>`;
  },
  hangar: () => ROCKETS.map(r => {
    const own = SV.rockets.includes(r.id), eq = SV.rocket === r.id, ok = !r.unlock || SV.reached[r.unlock] > 0, rt = item('rockets', r.id);
    let b;
    if (eq) b = tag(tr('equipped'));
    else if (own) b = `<button class="btn alt" data-act="equip" data-id="${r.id}">${tr('equip')}</button>`;
    else if (!ok) b = `<span class="lockt">${LOCK}${item('dest', r.unlock).n}</span>`;
    else b = price(r.price, 'buyr', r.id);
    return `<div class="card hc${hsel === r.id ? ' sel' : ''}" data-act="hsel" data-id="${r.id}" tabindex="0" role="button" aria-label="${tr('view', {name: rt.name})}">${thumb('r_' + r.id)}<div class="info"><b>${rt.name}</b><small>${rt.perk}</small>${stat(tr('lives'), r.lives / 5)}${stat(tr('agility'), r.sx / 13)}${stat(tr('laser'), Math.sqrt(r.fire.dps / DPS_MAX))}</div>${b}</div>`;
  }).join(''),
  shop: () => UPG.map(u => {
    const l = SV.upgrades[u.id], ut = item('upgrades', u.id);
    return `<div class="card">${thumb('u_' + u.id)}<div class="info"><b>${ut.n}</b><small>${ut.d}</small>${dots(l, 3)}</div>${l >= 3 ? tag(tr('maxed')) : price(UPG_P[l], 'upg', u.id)}</div>`;
  }).join('') + `<h3 class="sec">${tr('arsenal')}<small>${tr('arsenalNote')}</small></h3>` + ARS.map(a => {
    const l = SV.arsenal[a.id], n = a.p.length, at = item('arsenalItems', a.id);
    return `<div class="card">${thumb('a_' + a.id)}<div class="info"><b>${at.n}</b><small>${at.d}</small>${n > 1 ? dots(l, n) : ''}</div>${l >= n ? tag(tr(n > 1 ? 'maxed' : 'equipped')) : cprice(a.p[l], 'ars', a.id)}</div>`;
  }).join('') + (() => {
    const at = item('arsenalItems', 'nova');
    return `<div class="card">${thumb('a_nova')}<div class="info"><b>${at.n}</b><small>${at.d}</small>${dots(SV.novas, NOVA.max)}</div>${SV.novas >= NOVA.max ? tag(tr('full')) : cprice(NOVA.p, 'nova', 'nova')}</div>`;
  })(),
  build: () => BLD.map(b => {
    const l = SV.buildings[b.id], multi = b.p.length > 1, bt = item('buildings', b.id);
    return `<div class="card">${thumb('b_' + b.id)}<div class="info"><b>${bt.n}</b><small>${bt.d}</small>${multi ? dots(l, b.p.length) : ''}</div>${l >= b.p.length ? tag(multi ? tr('maxed') : tr('built')) : price(b.p[l], 'build', b.id)}</div>`;
  }).join(''),
  missions: () => MISSIONS.map(m => {
    const v = Math.min(m.goal, m.get()), done = v >= m.goal, c = SV.claimed.includes(m.id);
    return `<div class="card${c ? ' done' : ''}"><div class="info"><b>${item('missions', m.id)}</b>${stat(fmt(v) + ' / ' + fmt(m.goal), v / m.goal)}</div>${c ? tag(tr('claimed')) : `<button class="btn${done ? '' : ' ghost'}" data-act="claim" data-id="${m.id}">+${m.rew} ◎</button>`}</div>`;
  }).join('')
};

let toastT = 0;
function nope(b, msg) {
  sfx('nope');
  b.classList.remove('shake'); void b.offsetWidth; b.classList.add('shake');
  say(b, msg);
}
function say(b, msg, ok) {
  const t = $('toast'), r = b.getBoundingClientRect();
  t.textContent = msg; t.hidden = false; t.classList.toggle('ok', !!ok);
  t.style.left = Math.min(innerWidth - 100, Math.max(100, r.left + r.width / 2)) + 'px';
  t.style.top = (ok ? r.bottom + 8 : r.top - 8) + 'px';
  t.classList.remove('in'); void t.offsetWidth; t.classList.add('in');
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 1500);
}
function renderSheet() {
  if (!tab) return;
  $('sh-t').textContent = tr('t_' + tab);
  const st = $('sh-b').scrollTop;
  $('sh-b').innerHTML = SHEETS[tab]();
  if (!THUMB && (tab === 'hangar' || tab === 'shop' || tab === 'build')) THUMB = makeThumbs();
  fillThumbs();
  $('sh-b').scrollTop = st;
}
$('sh-b').addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled || mode !== 'base') return;
  const a = b.dataset.act, id = b.dataset.id;
  if (b.dataset.cost && SV.credits < +b.dataset.cost) { nope(b, tr('noFunds')); return; }
  if (b.dataset.core && !SV.inf && SV.cores < +b.dataset.core) { nope(b, tr('noCores')); return; }
  if (a === 'claim' && b.classList.contains('ghost')) { nope(b, tr('notDone')); return; }
  if (a === 'hsel') { if (hsel !== id) { hsel = id; previewRocket(id); sfx('tap'); renderSheet(); } return; }
  if (a === 'dest') { if (!unlocked(id)) return; sfx('tap'); choice = id; SV.lastDest = id; save(); }
  else if (a === 'launch') { startLaunch(); return; }
  else if (a === 'equip') { if (!SV.rockets.includes(id)) return; SV.rocket = id; rspec = RK[id]; setPadRocket(); save(); sfx('tap'); }
  else if (a === 'buyr') {
    const r = RK[id];
    if (SV.rockets.includes(id) || SV.credits < r.price || (r.unlock && !SV.reached[r.unlock])) return;
    SV.credits -= r.price; SV.rockets.push(id); SV.rocket = id; rspec = r; setPadRocket(); save(); sfx('buy');
  } else if (a === 'upg') {
    const l = SV.upgrades[id];
    if (l >= 3 || SV.credits < UPG_P[l]) return;
    SV.credits -= UPG_P[l]; SV.upgrades[id]++; save(); sfx('buy');
  } else if (a === 'ars') {
    const it = ARS.find(x => x.id === id), l = SV.arsenal[id];
    if (!it || l >= it.p.length || !payCores(it.p[l])) return;
    SV.arsenal[id]++; save(); sfx('buy');
  } else if (a === 'nova') {
    if (SV.novas >= NOVA.max || !payCores(NOVA.p)) return;
    SV.novas++; save(); sfx('buy');
  } else if (a === 'build') {
    const bd = BLD.find(x => x.id === id), l = SV.buildings[id];
    if (l >= bd.p.length || SV.credits < bd.p[l]) return;
    if (id === 'mine' && l) collect();
    SV.credits -= bd.p[l]; SV.buildings[id]++;
    if (id === 'mine' && !l) SV.lastCollect = Date.now();
    save(); placeBuilding(id, true); sfx('build');
    focusOn(plots[id].g.getWorldPosition(new THREE.Vector3()), .5); focused = true;
  } else if (a === 'claim') {
    const m = MISSIONS.find(x => x.id === id);
    if (!m || SV.claimed.includes(id) || m.get() < m.goal) return;
    SV.claimed.push(id); SV.credits += m.rew; save(); sfx('claim');
  }
  refreshBase(); renderSheet();
});
document.querySelectorAll('#bar button').forEach(b => b.addEventListener('click', () => openSheet(b.dataset.tab)));
$('sh-x').addEventListener('click', () => closeSheet());
$('sh-b').addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.hc')) { e.preventDefault(); e.target.click(); } });
$('collect').addEventListener('click', collect);

/* cheat: type the word "dinero" (or "cash"; no M, which toggles music) anywhere to switch infinite credits on or off.
   Touch screens have no keyboard, so five quick taps on the credits pill ask for the word. */
const INF_CR = 1e9, CHEATS = ['dinero', 'cash'];
function cheat(word) {
  if (!CHEATS.includes(word.trim().toLowerCase())) return false;
  SV.inf = !SV.inf;
  if (SV.inf) SV.infBack = SV.credits; else SV.credits = SV.infBack;  // switching off gives back the credits you had
  save(); sfx(SV.inf ? 'claim' : 'tap'); refreshBase(); renderSheet();
  say($('cred'), tr(SV.inf ? 'cheatOn' : 'cheatOff'), true);
  return true;
}
let typed = '';
addEventListener('keydown', e => {
  if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
  typed = (typed + e.key.toLowerCase()).slice(-12);
  if (CHEATS.some(w => typed.endsWith(w) && cheat(w))) typed = '';
});
let taps = 0, tapT = 0;
$('cred').parentElement.addEventListener('click', () => {
  taps = performance.now() - tapT < 600 ? taps + 1 : 1; tapT = performance.now();
  if (taps < 5) return;
  taps = 0;
  const w = prompt('🔑'); if (w) cheat(w);
});

/* controls */
const keys = {};
const KM = {ArrowLeft: 'l', ArrowRight: 'r', ArrowUp: 'u', ArrowDown: 'd', KeyA: 'l', KeyD: 'r', KeyW: 'u', KeyS: 'd'};
/* Space fires while it is held. Away from the base its default action is cancelled so it neither scrolls nor presses a focused button */
const flightKeys = () => mode === 'launch' || mode === 'flight' || mode === 'arriving';
addEventListener('keydown', e => {
  const k = KM[e.code];
  if (k) { keys[k] = true; if (mode !== 'base') e.preventDefault(); }
  if (e.code === 'Space') { fireKey = true; if (flightKeys()) e.preventDefault(); }
  if (e.code === 'KeyN' && !e.repeat) nova();
  if (e.code === 'Escape' && tab) closeSheet();
});
addEventListener('keyup', e => {
  const k = KM[e.code]; if (k) keys[k] = false;
  if (e.code === 'Space') { fireKey = false; if (flightKeys()) e.preventDefault(); }
});
addEventListener('blur', () => { for (const k in keys) keys[k] = false; fireKey = false; });
/* touch fire button: its own element, so it never starts a steering drag; it keeps its pointer while the other thumb steers */
fireBtn.addEventListener('pointerdown', e => {
  e.preventDefault();
  if (firePtr !== null || mode !== 'flight') return;
  firePtr = e.pointerId; fireBtn.classList.add('on'); hideGesture();
  try { fireBtn.setPointerCapture(e.pointerId); } catch (_) {}
});
['pointerup', 'pointercancel', 'lostpointercapture'].forEach(ev => fireBtn.addEventListener(ev, e => {
  if (e.pointerId === firePtr) { firePtr = null; fireBtn.classList.remove('on'); }
}));
fireBtn.addEventListener('contextmenu', e => e.preventDefault());
/* nova button: shown on every device while there is a nova left, it also tells how many are held */
$('nova').addEventListener('pointerdown', e => { e.preventDefault(); hideGesture(); nova(); });
$('nova').addEventListener('contextmenu', e => e.preventDefault());
/* drag steering (touch, pen or mouse): drag anywhere and the ship follows the finger's movement, like a trackpad.
   One pixel of finger travel moves the ship DRAG_GAIN pixels on screen, so a short thumb swipe crosses the lane. */
/* CAM_FOLLOW: share of the ship's motion the chase camera takes; drag keeps the world gain it had with the old .4 follow */
const DRAG_GAIN = 1.4, CAM_FOLLOW = .85, DRAG_FOLLOW = .4;
const chase = new THREE.Vector2(), chaseV = new THREE.Vector2();
const drag = {id: null, x: 0, y: 0, tx: 0, ty: 0};
cv.addEventListener('pointerdown', e => {
  if (mode !== 'flight' || drag.id !== null) return;
  drag.id = e.pointerId; drag.x = e.clientX; drag.y = e.clientY;
  drag.tx = ship.position.x; drag.ty = ship.position.y;
  hideGesture();
});
addEventListener('pointermove', e => {
  if (e.pointerId !== drag.id) return;
  /* world units per screen pixel at the ship's depth; the camera follows part of the motion, so divide that part out */
  const k = DRAG_GAIN * 2 * 9 * Math.tan(THREE.MathUtils.degToRad(cam2.fov / 2)) / innerHeight / (1 - DRAG_FOLLOW);
  drag.tx = THREE.MathUtils.clamp(drag.tx + (e.clientX - drag.x) * k, -bx, bx);
  drag.ty = THREE.MathUtils.clamp(drag.ty - (e.clientY - drag.y) * k, -by, by);
  drag.x = e.clientX; drag.y = e.clientY;
});
['pointerup', 'pointercancel'].forEach(ev => addEventListener(ev, e => { if (e.pointerId === drag.id) drag.id = null; }));

/* gesture hint: animated arrows shown at the start of each flight on touch screens, gone at the first touch */
function hideGesture() {
  const g = $('gest'); if (g.hidden || g.classList.contains('off')) return;
  g.classList.add('off'); setTimeout(() => { g.hidden = true; }, 400);
}

/* ---------- game flow ---------- */
function startLaunch() {
  if (!unlocked(choice)) return;
  cfg = DEST[choice]; SV.lastDest = choice; save();
  closeSheet(true); tween = null; ctl.minDistance = dist * .45;
  mode = 'launch'; lt = -3;
  ctl.enabled = false; ctl.autoRotate = false;
  savedPos.copy(cam.position).sub(ctl.target).setLength(dist).add(TGT);
  look.copy(ctl.target);
  launchOff.copy(cam.position).sub(ctl.target).setLength(17);
  show('top', false); show('bar', false);
}
function stepLaunch(dt) {
  lt += dt;
  const go = tr('liftoff'), s = lt < 0 ? String(Math.ceil(-lt)) : lt < 1.3 ? go : '';
  if ($('count').textContent !== s) {
    $('count').textContent = s;
    if (s === go) { sfx('go'); sfx('launch'); } else if (s) sfx('beep');
  }
  if (lt > 4.4) fadeTo(startFlight);
}
function startFlight() {
  cfg = DEST[choice]; rspec = RK[SV.rocket]; mode = 'flight'; engineOn();
  maxLives = maxL(); lives = maxLives;
  prog = 0; dodged = 0; invul = 1.2; spawnT = 1; shake = 0; vx = vy = 0; chase.set(0, 0); chaseV.set(0, 0);
  combo = 0; bestRun = 0; coinsRun = 0; crystRun = 0; streakRun = 0; hitRun = false;
  coresRun = 0; redsRun = 0; redN = 0; redAt = Math.round(rand(8, 16));   // the first red meteor shows up early
  killsRun = 0; waveI = 0; clearEnemies();
  pw.magnet = 0; pw.x2 = 0; shieldOn = !!rspec.shieldRegen; shieldSrc = shieldOn ? 'perk' : ''; shieldT = 0; regenT = 0; lastPw = '';
  coinT = 1.2; crystT = rand(5, 9); powT = powInt() * .6;
  renderHearts(); $('dodged').textContent = '0'; updLoot(); pbarEl.style.width = '0%'; pbLast = 0; $('pws').innerHTML = '';
  setShip(rspec);
  S2.add(ship); ship.position.set(0, 0, 0); ship.rotation.set(0, 0, 0); ship.visible = true;
  mets.forEach(m => { m.on = false; m.h.visible = false; });
  pk.forEach(offPick);
  clearFx(true); $('nova-n').textContent = SV.novas; $('fhint').textContent = hintTxt();
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();   // Space must not press a button
  streaks.visible = true;
  for (const k in PL) PL[k].visible = k === choice;
  ctl2.enabled = false; ctl2.autoRotate = false;
  $('count').textContent = '';
  $('dest-name').textContent = tr('headingTo', {name: item('dest', cfg.id).name});
  show('hud', true); show('msg', false); show('top', false); show('bar', false);
  drag.id = null; aimRing.visible = true;
  clearTimeout(hintT);
  if (coarse) { $('fhint').classList.add('off'); $('gest').classList.remove('off'); show('gest', true); }
  else { $('fhint').classList.remove('off'); hintT = setTimeout(() => $('fhint').classList.add('off'), 4500); }
  cv.style.cursor = 'default';
}
let hintT = 0, pbLast = 0;
const pbarEl = $('pbar');
function hit(m) {
  m.on = false; m.h.visible = false;
  boom(m.h.position, 18, 7);
  if (shieldOn) {
    shieldOn = false; shieldT = 0; if (rspec.shieldRegen) regenT = rspec.shieldRegen;
    invul = .6; shake = .4; floatTxt(tr('shieldBroken'), ship.position, 'pw'); sfx('shield');
    return;
  }
  sfx(lives > 1 ? 'hit' : 'boom');
  lives--; setLives(lives); invul = rspec.inv; shake = .8; combo = 0; hitRun = true;
  $('flash').animate([{opacity: .55}, {opacity: 0}], {duration: 450});
  if (lives <= 0) {
    mode = 'over'; ship.visible = false; engineOff(); show('fire', false); show('nova', false);
    boom(ship.position, 50, 10);
    setTimeout(() => finishRun(false), 1100);
  }
}
function setupArrive() {
  mode = 'explore'; engineOff();
  mets.forEach(m => { m.on = false; m.h.visible = false; }); clearEnemies();
  pk.forEach(offPick);
  clearFx();
  streaks.visible = false;
  cfg.obj.position.set(0, 0, 0); cfg.obj.scale.setScalar(cfg.S);
  orb.rotation.set(.22, 0, 0); orb.add(ship);
  ship.position.set(cfg.R, 0, 0); ship.rotation.set(0, 0, 0); ship.visible = true;
  cam2.position.set(cfg.R * .9, cfg.R * .3, cfg.R * 1.6);
  ctl2.target.set(0, -cfg.R * .22, 0); ctl2.minDistance = cfg.R * .75; ctl2.maxDistance = cfg.R * 4;
  ctl2.enabled = true; ctl2.autoRotate = !RM; ctl2.update();
  cv.style.cursor = '';
  finishRun(true);
}
let lastRun = null;
/* fills the results panel from the last run (called again when the language changes) */
function renderResult() {
  const R = lastRun; if (!R) return;
  const dt = item('dest', R.id);
  $('msg-t').textContent = R.win ? dt.title : tr('outOfLives');
  $('msg-p').textContent = R.win ? dt.fact + ' ' + tr('dragOrbit') : tr('lossText', {pct: R.pct, name: dt.name, keep: R.keep});
  const rows = [[tr('coins'), fmt(R.coins)], [tr('crystals'), R.cryst + ' × 10'], [tr('streaks'), R.streaks + ' × 5'], [tr('multiplier'), '×' + dec(R.mult)]];
  if (R.win) rows.push([tr('arrivalBonus'), '+' + R.bonus], [tr('livesLeft'), '+' + R.lifeB]);
  rows.push([tr('cores'), '+' + R.cores + ' ◆']);
  $('res').innerHTML = rows.map(([a, b]) => '<span>' + a + '</span><b>' + b + '</b>').join('');
}
function finishRun(win) {
  const mult = cfg.mult * (1 + upv('cargo')) * (rspec.loot || 1);
  const loot = Math.round(rawLoot() * mult);
  const r = {mult, loot, bonus: 0, lifeB: 0, total: 0};
  if (win) {
    r.bonus = Math.round(cfg.bonus * (SV.buildings.bank ? 1.25 : 1)); r.lifeB = lives * 10;
    r.total = loot + r.bonus + r.lifeB;
    SV.reached[cfg.id]++; if (!hitRun) SV.stats.flawless++;
  } else r.total = Math.max(10, Math.round(loot * (SV.buildings.bank ? .75 : .5)));
  SV.credits += r.total; SV.stats.runs++; SV.stats.dodged += dodged; SV.stats.coins += coinsRun;
  SV.cores += coresRun; SV.stats.reds += redsRun; SV.stats.kills += killsRun;   // cores are kept in full, win or lose
  SV.stats.bestStreak = Math.max(SV.stats.bestStreak, bestRun);
  save(); sfx(win ? 'win' : 'lose');
  lastRun = {win, id: cfg.id, mult, bonus: r.bonus, lifeB: r.lifeB, coins: coinsRun, cryst: crystRun, streaks: streakRun, cores: coresRun,
    pct: Math.round(prog * 100), keep: SV.buildings.bank ? 75 : 50};
  renderResult();
  show('again', !win); show('hud', false); show('gest', false); show('fire', false); show('nova', false); aimRing.visible = false; drag.id = null; firePtr = null; show('msg', true);
  const t0 = performance.now();
  const step = () => {
    const k = Math.min(1, (performance.now() - t0) / 900);
    $('res-tot').textContent = '+' + fmt(r.total * (1 - Math.pow(1 - k, 3))) + ' ◎';
    if (k < 1) requestAnimationFrame(step);
  };
  step();
}
function goHome() {
  fadeTo(() => {
    mode = 'base'; ctl2.enabled = false; engineOff();
    cam.position.copy(savedPos); ctl.target.copy(TGT); ctl.enabled = true; idle = 0; ctl.update();
    show('msg', false); show('hud', false); show('gest', false); show('top', true); show('bar', true); clearFx();
    $('count').textContent = ''; cv.style.cursor = '';
    applySave();
  });
}
$('again').addEventListener('click', () => fadeTo(startFlight));
$('home').addEventListener('click', goHome);

function drawFlight(t, dt) {
  const flying = mode === 'flight' || mode === 'arriving';
  if (mode === 'flight') {
    if (!bossE) prog = Math.min(1, prog + dt / cfg.dur);   // the planet waits while a boss is there, so the fight is not cut short by the arrival
    const pb = Math.round(prog * 400); if (pb !== pbLast) { pbLast = pb; pbarEl.style.width = pb / 4 + '%'; }
    if (prog >= 1) { mode = 'arriving'; show('fire', false); show('nova', false); fadeTo(setupArrive); }
    fireT -= dt;
    /* holding fire keeps shooting as always; with the charged shot bought it also charges, and letting go once it is
       ready (CHG_T seconds) fires the big bolt. The release is read here, so every way of letting go counts */
    if (fireKey || firePtr !== null) {
      if (fireT <= 0) { shoot(); fireT = 1 / (rspec.fire.rate * (1 + arsv('rate'))); }
      if (SV.arsenal.charge && !chgOn && (chg += dt) >= CHG_T) { chgOn = true; fireBtn.classList.add('chg'); sfx('ready'); }
    } else {
      if (chgOn) { shoot(true); fireT = Math.max(fireT, .15); fireBtn.classList.remove('chg'); }
      chg = 0; chgOn = false;
    }
    if (pw.magnet > 0) pw.magnet -= dt;
    if (pw.x2 > 0) pw.x2 -= dt;
    if (shieldOn && shieldSrc === 'pw') { shieldT -= dt; if (shieldT <= 0) { shieldOn = false; if (rspec.shieldRegen) regenT = rspec.shieldRegen; } }
    if (!shieldOn && rspec.shieldRegen) { regenT -= dt; if (regenT <= 0) { shieldOn = true; shieldSrc = 'perk'; } }
    renderPw();
  }
  const spd = cfg.spd + prog * cfg.acc;
  if (flying) {
    const sp = rspec.sx * (1 + upv('engines'));
    let tx, ty, k;
    if (drag.id !== null && mode === 'flight') {
      /* steer toward the dragged point; the rocket's agility still caps the speed */
      const cap = sp * 1.5;
      tx = THREE.MathUtils.clamp((drag.tx - ship.position.x) * 10, -cap, cap);
      ty = THREE.MathUtils.clamp((drag.ty - ship.position.y) * 10, -cap, cap);
      k = Math.min(1, dt * 12);
    } else {
      tx = ((keys.r ? 1 : 0) - (keys.l ? 1 : 0)) * sp; ty = ((keys.u ? 1 : 0) - (keys.d ? 1 : 0)) * sp * .8;
      k = Math.min(1, dt * 7);
    }
    vx += (tx - vx) * k; vy += (ty - vy) * k;
    ship.position.x = THREE.MathUtils.clamp(ship.position.x + vx * dt, -bx, bx);
    ship.position.y = THREE.MathUtils.clamp(ship.position.y + vy * dt, -by, by);
    ship.rotation.z = -vx * .05; ship.rotation.x = vy * .035;
  }
  if (invul > 0) invul -= dt;
  if (mode !== 'over') ship.visible = invul <= 0 || mode === 'explore' || Math.floor(t * 14) % 2 === 0;
  bubble.visible = shieldOn && (mode === 'flight' || mode === 'arriving');
  bubble.material.opacity = .16 + .08 * Math.sin(t * 6);
  R2.flame.visible = true;
  R2.flame.scale.set(1, .85 + Math.random() * .4, 1);
  R2.fl.intensity = 2;

  if (mode !== 'explore') {
    if (mode === 'flight') {
      if (waveI < cfg.en[2] && prog >= EN_AT[cfg.en[2]][waveI]) { waveI++; spawnWave(); }
      spawnT -= dt * (enBusy ? .5 : 1); if (spawnT <= 0) { spawn(); spawnT = cfg.int * (1 - prog * .5) * (.6 + Math.random() * .8); }
      coinT -= dt; if (coinT <= 0) { spawnCoins(); coinT = 2.2; }
      crystT -= dt; if (crystT <= 0) { spawnCrystal(); crystT = 12; }
      powT -= dt; if (powT <= 0) { spawnPow(); powT = powInt(); }
    }
    for (const m of mets) {
      if (!m.on) continue;
      const p = m.h.position, z0 = p.z;
      p.z += (spd + m.vz) * dt; p.x += m.vx * dt; p.y += m.vy * dt;
      m.m.rotation.x += m.sx * dt; m.m.rotation.y += m.sy * dt;
      if (m.red) { const k = .5 + .5 * Math.sin(t * 9); m.mat.emissiveIntensity = .5 + k * .7; m.halo.scale.setScalar(4.2 + k * 1.6); m.ring.rotation.z += dt * 2; }
      if (m.fl > 0) { m.fl -= dt; m.m.scale.setScalar(1 + Math.max(0, m.fl) * 1.4); }   // a laser hit that did not break it
      if (mode === 'flight' && invul <= 0) {
        const dx = p.x - ship.position.x, dy = p.y - ship.position.y, rr = m.r * .85 + rspec.hb;
        if (dx * dx + dy * dy < rr * rr && p.z > -1.4 - m.r * .8 && z0 < 1.6 + m.r * .8) { hit(m); continue; }
      }
      if (!m.seen && p.z > 2) {
        m.seen = true;
        if (mode === 'flight' && Math.abs(p.x - ship.position.x) < 2.6 && Math.abs(p.y - ship.position.y) < 2.2) sfx('whoosh');
        if (mode === 'flight') cleared();
      }
      if (p.z > 25) { m.on = false; m.h.visible = false; }
    }
    enBusy = stepEnemies(dt, t);
    const magR = upv('magnet') + (rspec.magnet || 0) + (pw.magnet > 0 ? 4 : 0);
    for (const q of pk) {
      if (!q.on) continue;
      const p = q.h.position, z0 = p.z;
      p.z += spd * dt;
      q.body.rotation.y += dt * 3;
      if (mode === 'flight') {
        const dx = ship.position.x - p.x, dy = ship.position.y - p.y, d = Math.hypot(dx, dy);
        const pr = q.kind === 'core' ? magR + 2 : magR;   // red cores come to the ship from a little further, magnet or not
        if (pr > 0 && p.z > -20 && p.z < 1.5 && d < .9 + pr) q.pull = true;
        if (q.pull) {
          /* a pulled pickup stops streaming past with the meteors and flies to the ship; if it kept the stream's speed it
             would hover a few units behind the ship and chase it to the end of the flight */
          const k = Math.min(1, dt * 9);
          p.z = z0; p.x += dx * k; p.y += dy * k; p.z += (ship.position.z - p.z) * k;
          if (p.distanceTo(ship.position) < 1.1) { grab(q); continue; }
        } else if (d < .9 + (q.kind === 'pow' ? .3 : 0) && p.z > -1.6 && z0 < 1.6) { grab(q); continue; }
      }
      if (p.z > 20) offPick(q);
    }
    stepLasers(dt, spd);
    stepStreaks(dt, spd);
    cfg.obj.position.set(cfg.px, cfg.py, -140 + prog * 80);
    cfg.obj.scale.setScalar(cfg.s0 + prog * cfg.s1);
    shake = Math.max(0, shake - dt * 1.5);
    const sx = (Math.random() - .5) * shake, sy = (Math.random() - .5) * shake;
    /* chase camera, close behind the ship: it trails it with a soft lag, so the ship drifts toward the side it is moving
       to and then the view eases after it. Look-ahead and bank use a slowed copy of the ship's speed (chaseV), so a tap
       on the arrows never jerks the view; that is what made it dizzy. The aim ring still marks the ship's lane. */
    const cx = 1 - Math.exp(-dt * 3), cy = 1 - Math.exp(-dt * 4), cv = 1 - Math.exp(-dt * 2);
    chaseV.x += (vx - chaseV.x) * cv; chaseV.y += (vy - chaseV.y) * cv;
    chase.x += (ship.position.x * CAM_FOLLOW - chase.x) * cx; chase.y += (ship.position.y * CAM_FOLLOW - chase.y) * cy;
    cam2.position.set(chase.x + sx, chase.y + 2 + sy, 7.5);
    cam2.lookAt(chase.x + chaseV.x * .06 + sx, chase.y - .8 + chaseV.y * .07 + sy, -14);
    cam2.rotateZ(-chaseV.x * .005);
    const af = rspec.fire;
    aimRing.children.forEach((r, i) => {
      const x = af.x[i]; r.visible = x !== undefined; if (!r.visible) return;
      r.position.set(ship.position.x + x + Math.sign(x) * (af.fan || 0) * (-AIM_Z - (x ? .6 : 1.8)) / af.sp, ship.position.y, AIM_Z);
    });
  } else {
    orb.rotation.y += dt * .2;
    if (!benching) ctl2.update();
  }
  cfg.obj.userData.spin.rotation.y += dt * .1;
  /* the muzzle glow swells while a charged shot builds up and throbs once it is ready */
  const cp = mode === 'flight' && SV.arsenal.charge ? Math.min(1, chg / CHG_T) : 0;
  if (cp > .25) { muzzle.visible = ship.visible; muzzle.scale.setScalar(.6 + cp * 1.5 + (chgOn ? Math.sin(t * 22) * .3 : 0)); }
  else if (muzT > 0) { muzT -= dt; muzzle.visible = muzT > 0 && ship.visible; if (muzT <= 0) muzzle.scale.setScalar(2); }
  else if (muzzle.visible) { muzzle.visible = false; muzzle.scale.setScalar(2); }
  stepParts(dt); stepFrags(dt);
  sky2.position.copy(cam2.position);
  renderer.render(S2, cam2);
}

function applySave() {
  rspec = RK[SV.rocket];
  setPadRocket();
  BLD.forEach(b => placeBuilding(b.id, false));
  if (!unlocked(choice)) choice = 'earth';
  refreshBase(); renderSheet();
}
applySave();

function applyLang(l) {
  LANG = l;
  try { localStorage.setItem(LKEY, l); } catch (e) {}
  document.documentElement.lang = l;
  document.title = tr('title');
  document.querySelectorAll('[data-i18n]').forEach(e => { e.textContent = tr(e.dataset.i18n); });
  document.querySelectorAll('[data-i18n-aria]').forEach(e => e.setAttribute('aria-label', tr(e.dataset.i18nAria)));
  document.querySelectorAll('[data-i18n-title]').forEach(e => e.setAttribute('title', tr(e.dataset.i18nTitle)));
  const lb = $('b-lang');
  lb.textContent = l.toUpperCase(); lb.setAttribute('aria-label', tr('langSwitch')); lb.title = tr('langSwitch');
  $('fhint').textContent = hintTxt();
  if (cfg) $('dest-name').textContent = tr('headingTo', {name: item('dest', cfg.id).name});
  lastPw = ''; pwSig = -1; if (mode === 'flight') renderPw();
  labelAudio(); renderResult(); refreshBase(); renderSheet();
}
applyLang(LANG);
$('b-lang').addEventListener('click', () => { applyLang(LANG === 'es' ? 'en' : 'es'); sfx('tap'); });

resize();

/* ---------- FPS counter and adaptive quality ---------- */
/* FPS = real frames per second (capped by the display). "max" = what the game could produce without that cap.
   About once a second one full frame (logic + render) is timed, forcing the GPU to finish it by reading back one pixel
   before stopping the clock; the median of the last samples is the fallback reading. At 60 Hz the machine idles most of
   the time at low power, so that figure reads low: bench() does the real measurement, drawing flat out for almost a
   second without waiting for the display (the game does not advance meanwhile). */
const fpsEl = $('fps'), fpsN = $('fps-n'), fpsC = $('fps-c'), glc = renderer.getContext(), px1 = new Uint8Array(4), capS = [];
let fN = 0, fT0 = performance.now(), capNext = fT0 + 1500, capGap = 1000, slowN = 0, curDpr = Q.dpr, fpsTxt = '', capTxt = '';
function degrade() {
  if (curDpr > Q.minDpr + .01) {
    curDpr = Math.max(Q.minDpr, curDpr - .25);
    renderer.setPixelRatio(curDpr); starMat.uniforms.pr.value = curDpr;
  } else if (sun.castShadow) sun.castShadow = false;
  else if (Q.stars > 3000) starGeo.setDrawRange(0, Q.stars = 3000);
  else return;
  capS.length = 0;
}
/* The tier is only a first guess: phones hide their real core count and memory, so a fast iPhone can start at a low
   pixel ratio and look pixelated. After the first base benchmark, raise the ratio (up to the screen's own, max 3)
   while the estimated maximum stays at or above 120 FPS. Render cost is assumed to grow with the pixel count. */
let sharpened = false;
function sharpen(cap) {
  sharpened = true;
  const top = Math.min(devicePixelRatio || 1, 3);
  let d = curDpr;
  while (d + .25 <= top + .001 && cap * Math.pow(curDpr / (d + .25), 2) >= 120) d += .25;
  if (d < curDpr + .01) return false;
  curDpr = d; renderer.setPixelRatio(d); starMat.uniforms.pr.value = d;
  capS.length = 0; capB.base = capB.flight = 0;   // measure again at the new resolution
  return true;
}
let secT = 0;
function frame(ms) {
  const t = ms / 1000, dt = Math.min(.05, t - last); last = t;
  starMat.uniforms.t.value = t;
  const base = mode === 'base' || mode === 'launch';
  if (base) { if (mode === 'launch') stepLaunch(dt); draw(t, dt); }
  else drawFlight(t, dt);
  secT += dt;
  if (secT > 1) { secT = 0; if (mode === 'base') refreshBase(); }
  return base;
}
const capB = {base: 0, flight: 0}, bootMs = performance.now();
function showCap(v) {
  const c = String(Math.round(v));
  if (c !== capTxt) fpsC.textContent = capTxt = c;
}
/* real measurement: half a second for the CPU and GPU to leave their idle state, then frames are counted, each one
   finished by the GPU. It runs by itself once in the base and once at the start of the first flight. */
function bench(dur = 900) {
  if (fading || benching) return;
  const ms = last * 1000, t0 = performance.now();
  let n = 0, tA = 0, tn = t0, b = true;
  benching = true;
  while (tn - t0 < dur) {
    if (!tA && tn - t0 >= dur * .55) { tA = tn; n = 0; }
    b = frame(ms);
    glc.readPixels(0, 0, 1, 1, glc.RGBA, glc.UNSIGNED_BYTE, px1);
    n++; tn = performance.now();
  }
  benching = false;
  const k = b ? 'base' : 'flight';
  capB[k] = n * 1000 / (tn - tA);
  if (k === 'base' && !sharpened && sharpen(capB[k])) return;
  showCap(capB[k]);
  capNext = tn + 500;
}
fpsEl.addEventListener('click', () => { fpsEl.blur(); bench(); });
const loop = (ms) => {
  const pre = performance.now(), probe = pre >= capNext;
  if (probe) glc.readPixels(0, 0, 1, 1, glc.RGBA, glc.UNSIGNED_BYTE, px1);   // flush whatever the GPU still had queued
  const now = probe ? performance.now() : pre;
  const base = frame(ms);
  const sk = base ? 'base' : 'flight';
  if (!benching && !document.hidden && !fading && !capB[sk]) {
    if (mode === 'base' && now - bootMs > 1500) bench();
    else if (mode === 'flight' && prog < .03) bench(700);
  }
  if (capB[sk]) showCap(capB[sk]);
  if (probe) {
    glc.readPixels(0, 0, 1, 1, glc.RGBA, glc.UNSIGNED_BYTE, px1);
    const end = performance.now();
    capS.push(end - now); if (capS.length > 5) capS.shift();
    /* if the probe itself is expensive (over 10 ms including the wait), space it out so it is not noticeable */
    capGap = end - pre > 10 ? Math.min(8000, capGap * 2) : 1000;
    capNext = now + capGap * (.9 + Math.random() * .2);
  }
  fN++;
  if (now - fT0 >= 500) {
    const fps = fN * 1000 / (now - fT0), f = String(Math.round(fps));
    if (f !== fpsTxt) fpsN.textContent = fpsTxt = f;
    fN = 0; fT0 = now;
    if (capS.length >= 3) {
      /* median: an isolated hitch (shader compile, garbage collection) does not count */
      const so = capS.slice().sort((a, b) => a - b), h = so.length >> 1, med = Math.max(.05, so.length & 1 ? so[h] : (so[h - 1] + so[h]) / 2);
      if (!capB[sk]) showCap(1000 / med);
      /* adaptive quality: if the game really runs under 50 FPS (not a background tab, which runs at 1 FPS) and the
         frame itself eats most of the interval, step quality down after about 3 s like that */
      slowN = fps < 50 && fps > 8 && med > 600 / fps && !document.hidden ? slowN + 1 : 0;
      if (slowN >= 6) { slowN = 0; degrade(); }
    }
  }
  requestAnimationFrame(loop);
};
requestAnimationFrame(loop);
}
