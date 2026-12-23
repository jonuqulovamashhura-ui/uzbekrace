// Development-only asset preview: renders a GLB from six fixed angles into one contact sheet.
// Used by scripts/assets/preview.ts (Playwright) to produce docs/assets-preview/*.jpg; never
// part of the production build.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const q = new URLSearchParams(location.search);
const src = q.get('src')!;
const cols = Number(q.get('cols') ?? 3), rows = Number(q.get('rows') ?? 2);
const W = innerWidth, H = innerHeight;
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setSize(W, H);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = Number(q.get('exposure') ?? 1);
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x8d9299);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.03).texture;
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(3, 6, 4);
scene.add(sun);

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
loader.load(src, (gltf) => {
  const obj = gltf.scene;
  scene.add(obj);
  const box = new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
  const r = size.length() / 2;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(r * 12, r * 12), new THREE.MeshStandardMaterial({ color: 0x777b80, roughness: 0.9 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = box.min.y - 0.0005;
  scene.add(floor);
  let tris = 0;
  obj.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) tris += (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3; });
  // azimuth (deg, 0 = looking at the front which faces -z), elevation
  const views: [number, number][] = q.get('views') ? JSON.parse(q.get('views')!) : [[35, 18], [90, 6], [145, 18], [0, 8], [180, 8], [20, 62]];
  const cam = new THREE.PerspectiveCamera(28, (W / cols) / (H / rows), r * 0.05, r * 40);
  renderer.setScissorTest(true);
  renderer.autoClear = false;
  renderer.clear();
  views.forEach(([az, el], i) => {
    const a = THREE.MathUtils.degToRad(az), e = THREE.MathUtils.degToRad(el);
    const d = r / Math.sin(THREE.MathUtils.degToRad(cam.fov / 2)) * 0.82 * Number(q.get('zoom') ?? 1);
    cam.position.set(centre.x + Math.sin(a) * Math.cos(e) * d, centre.y + Math.sin(e) * d, centre.z - Math.cos(a) * Math.cos(e) * d);
    cam.lookAt(centre);
    const x = (i % cols) * (W / cols), y = H - (Math.floor(i / cols) + 1) * (H / rows);
    renderer.setViewport(x, y, W / cols, H / rows);
    renderer.setScissor(x, y, W / cols, H / rows);
    renderer.render(scene, cam);
  });
  (window as unknown as { __preview: unknown }).__preview = { tris: Math.round(tris), size: size.toArray().map((v) => +v.toFixed(3)), min: box.min.toArray().map((v) => +v.toFixed(3)) };
}, undefined, (e) => { (window as unknown as { __preview: unknown }).__preview = { error: String(e) }; });
