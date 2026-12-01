import type { WebGPURenderer } from 'three/webgpu';
import { createRenderBackend, watchGraphicsLifecycle } from './render-backend';
import type * as Modern from './modern-rendering';
import type { FrameBudget } from './frame-budget';
import { streetCell, streetCellSize, type PackedStreet } from './street-geometry';
import { ParkedActorGroup } from './parked-actor-group';
import {
  AmbientLight, Box3, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, CircleGeometry, Color, CylinderGeometry, DirectionalLight, DynamicDrawUsage, ExtrudeGeometry, FogExp2, Group, InstancedMesh, MathUtils, Matrix4, Mesh,
  Float32BufferAttribute, Light, LineBasicMaterial, LineDashedMaterial, LineSegments,
  MeshBasicMaterial, MeshLambertMaterial, MeshStandardMaterial, NearestFilter, Object3D, PCFShadowMap,
  PerspectiveCamera, PlaneGeometry, Points, Quaternion, RepeatWrapping, RingGeometry, Scene, Shape, SphereGeometry, SpotLight, SRGBColorSpace,
  Sprite, SpriteMaterial, Vector3, WebGLRenderer, WebGLRenderTarget, HalfFloatType, UnsignedByteType,
} from 'three';
import type { Arena } from './arena';
import { resolveMuzzleClearance } from './player-shot';
import { clawModel } from './grapple';
import { BotOcclusion } from './bot-occlusion';
import { GpuTimer } from './gpu-timer';
import { StreetDebugOverlay } from './street-debug';
import { batchOpaqueMeshes } from './opaque-batch';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Rifle, type Corpse, type Enemy, type RangeCombat } from './combat';
import { battleWeapons, controls, defaultOptics, gaitStep, optics, compatibleOptics, hasLowerRail, canAttachLaser, isUtility, room, shadowSizes, textureFilters,
  view, weapon, weaponOrder, weapons, type Attachments, type MapId, type Optic, type WeaponId } from './config';
import { skinAtlas, type SkinId } from './skins';
import { createEnemyAtlas, createFriendlyAtlas, enemyColors, friendlyColors, friendlySkinTone } from './enemy-skin';
import { bendableLimb } from './limb';
import { characterSurface } from './character-surface';
import { batchRigidMeshes } from './opaque-batch';
import { RocketSmoke } from './rocket-smoke';
import { tacticalUnitKey } from './tactical-view';
import type { TacticalPlayerDebug } from './tactical-player';
import { vehicleGunOrigin, type VehicleDebugRoute, type Xm30Crew } from './xm30';
import { seededRandom } from './terrain';
import { cityGround } from './city-terrain';
import { vehicleSpecs, type VehicleKind } from './vehicle-spec';
import { DesertVisuals, skyColor } from './desert-visuals';
import { UrbanMaterials } from './urban-materials';
import { SkyClouds } from './urban-nature';
import { daylightAt } from './environment';
import { NightVisionPass } from './night-vision';
import type { UrbanLayout } from './cqb';
import { coverLevel } from './cover';
import { chassisPose, type Fleet, type Transport } from './transport';
import type { Player } from './player';
import type { AntialiasMode, Settings } from './settings';
import { SharpenPass } from './sharpen';
import type { PlayerPose, RemotePlayer } from './multiplayer';

const msaaSamples = { off: 0, fxaa: 0, msaa2: 2, msaa4: 4, temporal: 0 } as const;
const localHeadLayer = 2;
const uiLayer = 4;
const effectWarmupLayer = 5;
const localScopeWeaponLayer = 3;
const spotTriangle = new CircleGeometry(1, 3).rotateZ(-Math.PI / 2);
const spotOutline = new MeshBasicMaterial({ color: 0x221514, depthTest: false, depthWrite: false,
  fog: false, toneMapped: false, transparent: true });
const spotFill = spotOutline.clone();
spotFill.color.setHex(0xffffff);
const friendlySpot = new Color(0x62caff), hostileSpot = new Color(0xff6249), playerSpot = new Color(0xffd25a);
const guardSpot = new Color(0x7de1a1);

function uploadInstances(mesh: InstancedMesh, count: number) {
  mesh.count = count;
  if (!count) return;
  for (const attribute of [mesh.instanceMatrix, mesh.instanceColor]) {
    if (!attribute) continue;
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, count * attribute.itemSize);
    attribute.needsUpdate = true;
  }
}

function botMarkers() {
  const group = new Group();
  const marker = new Object3D();
  const offset = new Vector3();
  let outline: InstancedMesh, fill: InstancedMesh;
  let count = 0, capacity = 0;
  const priority = new Mesh(spotTriangle, spotOutline.clone());
  priority.layers.set(uiLayer);
  priority.material.color.copy(playerSpot);
  priority.renderOrder = 32;
  group.add(priority);
  const batch = (material: MeshBasicMaterial, order: number) => {
    const mesh = new InstancedMesh(spotTriangle, material, capacity);
    mesh.layers.set(uiLayer);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    group.add(mesh);
    return mesh;
  };
  return {
    group,
    begin(population: number, camera: PerspectiveCamera) {
      count = 0;
      priority.visible = false;
      marker.quaternion.copy(camera.quaternion);
      if (population <= capacity) return;
      if (capacity) for (const mesh of [outline, fill]) {
        mesh.removeFromParent();
        mesh.dispose();
      }
      capacity = Math.max(64, 2 ** Math.ceil(Math.log2(population)));
      outline = batch(spotOutline, 30);
      fill = batch(spotFill, 31);
      fill.setColorAt(0, playerSpot);
      fill.instanceColor!.setUsage(DynamicDrawUsage);
    },
    add(x: number, y: number, z: number, scale: number, friendly: boolean, designated: boolean, guard = false) {
      marker.position.set(x, y, z);
      marker.scale.setScalar(scale);
      marker.updateMatrix();
      outline.setMatrixAt(count, marker.matrix);
      marker.scale.setScalar(scale * .75);
      marker.updateMatrix();
      fill.setMatrixAt(count, marker.matrix);
      fill.setColorAt(count++, friendly ? guard ? guardSpot : friendlySpot : designated ? playerSpot : hostileSpot);
      if (designated) {
        priority.visible = true;
        priority.position.copy(marker.position).add(offset.set(0, 1.23 * scale, 0).applyQuaternion(marker.quaternion));
        priority.quaternion.copy(marker.quaternion);
        priority.scale.setScalar(scale * .48);
      }
    },
    finish() {
      if (!capacity) return;
      uploadInstances(outline, count);
      uploadInstances(fill, count);
    },
  };
}

const box = new BoxGeometry(1, 1, 1);
const materials = {
};

function floorTexture() {
  const tile = document.createElement('canvas');
  tile.width = tile.height = 256;
  const paint = tile.getContext('2d')!;
  const random = seededRandom(51);
  const image = paint.createImageData(tile.width, tile.height);
  for (let i = 0; i < image.data.length; i += 4) {
    const grain = random() * 32;
    image.data.set([167 + grain, 141 + grain, 99 + grain, 255], i);
  }
  paint.putImageData(image, 0, 0);
  const texture = new CanvasTexture(tile);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.repeat.set(room.length / 8, room.width / 8);
  return texture;
}

const gunMetal = new MeshStandardMaterial({ color: 0x75808a, roughness: 0.42, metalness: 0.32 });
const darkMetal = new MeshStandardMaterial({ color: 0x454e59, roughness: 0.60, metalness: 0.24 });

function rocketModel() {
  const rocket = new Group();
  const olive = new MeshLambertMaterial({ color: 0xa4af74 });
  for (const [front, rear, length, z] of [[0.026, 0.065, 0.13, -0.105], [0.065, 0.033, 0.085, 0.0025], [0.033, 0.022, 0.047, 0.069]]) {
    const section = new Mesh(new CylinderGeometry(rear, front, length, 7), olive);
    section.rotation.x = Math.PI / 2;
    section.position.z = z;
    rocket.add(section);
  }
  return rocket;
}

const grenadeBody = new SphereGeometry(.054, 10, 8);
const grenadePaint = new MeshStandardMaterial({ color: 0x596844, roughness: .81 });
function fragMesh() {
  const shell = new Group();
  shell.add(new Mesh(grenadeBody, grenadePaint));
  const cap = new Mesh(box, darkMetal);
  cap.position.y = .056;
  cap.scale.set(.039, .024, .028);
  const lever = new Mesh(box, gunMetal);
  lever.position.set(.04, .027, 0);
  lever.rotation.z = -.45;
  lever.scale.set(.014, .072, .018);
  shell.add(cap, lever);
  return shell;
}

function weaponMesh(id: WeaponId) {
  if (id === 'm67') {
    const shell = new Group();
    const frag = fragMesh();
    frag.position.set(.20, -.22, -.27);
    shell.add(frag);
    return { shell, magazine: new Group(), heldMagazine: new Group() };
  }
  const shell = new Group();
  function panel(x: number, y: number, z: number, w: number, h: number, d: number, material = gunMetal) {
    const part = new Mesh(box, material);
    part.position.set(x, y, z);
    part.scale.set(w, h, d);
    shell.add(part);
    return part;
  }
  if (id === 'repair') {
    const housing = new MeshStandardMaterial({ color: 0xe49b32, roughness: .66 });
    panel(.20, -.18, -.31, .105, .095, .25, housing);
    panel(.20, -.257, -.235, .068, .125, .075, darkMetal).rotation.x = .22;
    panel(.20, -.24, -.36, .087, .075, .113, gunMetal);
    panel(.20, -.18, -.478, .066, .062, .137, darkMetal);
    panel(.20, -.18, -.556, .087, .078, .035, gunMetal);
    return { shell, magazine: new Group(), heldMagazine: new Group() };
  }
  if (id === 'bandage') {
    const linen = new MeshStandardMaterial({ color: 0xdbccab, roughness: .93 });
    const label = new MeshStandardMaterial({ color: 0x9b9174, roughness: .82 });
    const roll = new Mesh(new CylinderGeometry(.063, .063, .135, 20), linen);
    roll.rotation.z = Math.PI / 2;
    roll.position.set(.20, -.2, -.30);
    shell.add(roll);
    panel(.20, -.165, -.30, .048, .063, .11, label);
    panel(.21, -.193, -.375, .11, .019, .06, linen);
    return { shell, magazine: new Group(), heldMagazine: new Group() };
  }
  if (id === 'designator') {
    panel(.20, -.18, -.31, .122, .102, .23, gunMetal);
    panel(.20, -.17, -.431, .084, .07, .022, darkMetal);
    panel(.20, -.17, -.446, .038, .029, .012, new MeshStandardMaterial({ color: 0x7b3730, roughness: .3 }));
    panel(.20, -.24, -.27, .056, .11, .065, darkMetal);
    return { shell, magazine: new Group(), heldMagazine: new Group() };
  }
  if (id === 'grapple') {
    const claw = clawModel();
    claw.scale.setScalar(.75);
    claw.rotation.x = -Math.PI / 2;
    claw.position.set(.20, -.19, -.32);
    shell.add(claw);
    panel(.20, -.22, -.23, .12, .07, .09, new MeshStandardMaterial({ color: 0x9e8050, roughness: .9 }));
    return { shell, magazine: new Group(), heldMagazine: new Group() };
  }
  if (id === 'gsh18') {
    panel(0.20, -0.17, -0.278, 0.068, 0.067, 0.182, darkMetal);
    panel(0.20, -0.215, -0.273, 0.063, 0.046, 0.155, gunMetal);
    panel(0.20, -0.267, -0.225, 0.063, 0.112, 0.070, gunMetal).rotation.x = 0.25;
    const geometry = new BoxGeometry(0.043, 0.09, 0.048);
    return { shell, magazine: new Mesh(geometry, darkMetal), heldMagazine: new Mesh(geometry, darkMetal) };
  }
  if (id === 'rpg7') {
    const tube = new Mesh(new CylinderGeometry(0.048, 0.048, 0.98, 8), gunMetal);
    tube.rotation.x = Math.PI / 2;
    tube.position.set(0.20, -0.18, -0.035);
    shell.add(tube);
    panel(0.20, -0.275, -0.22, 0.048, 0.141, 0.059, darkMetal);
    panel(0.20, -0.24, -0.40, 0.050, 0.075, 0.054, darkMetal);
    return { shell, magazine: rocketModel(), heldMagazine: rocketModel() };
  }
  if (id === 'm250') {
    const tan = new MeshStandardMaterial({ color: 0xa78a61, roughness: .73 });
    panel(.20, -.185, -.30, .10, .115, .36, tan);
    panel(.20, -.172, -.49, .10, .087, .20, tan);
    panel(.20, -.184, -.642, .038, .039, .23, darkMetal);
    panel(.20, -.184, -.755, .062, .062, .14, tan);
    panel(.20, -.090, -.33, .064, .056, .09, darkMetal);
    panel(.20, -.154, -.093, .07, .045, .22, tan);
    panel(.20, -.217, .005, .068, .133, .045, tan);
    panel(.20, -.264, -.221, .061, .13, .053, tan).rotation.x = .20;
    for (const side of [-1, 1]) {
      for (let i = 0; i < 5; i++) panel(.20 + side * .051, -.173, -.415 - i * .031, .006, .018, .017, darkMetal);
    }
    const pouch = new BoxGeometry(.15, .15, .19);
    return { shell, magazine: new Mesh(pouch, tan), heldMagazine: new Mesh(pouch, tan) };
  }
  panel(0.20, -0.19, -0.30, 0.078, 0.090, 0.23);
  panel(0.20, -0.134, -0.31, 0.063, 0.035, 0.20);
  panel(0.20, -0.188, -0.45, 0.086, 0.08, 0.12, darkMetal);
  panel(0.20, -0.18, -0.542, 0.036, 0.036, 0.19);
  panel(0.20, -0.209, -0.104, 0.063, id === 'm4a1' ? 0.103 : 0.071, 0.185, darkMetal).rotation.x = 0.15;
  panel(0.20, -0.273, -0.22, 0.052, 0.126, 0.055, darkMetal).rotation.x = 0.26;
  for (const side of [-1, 1]) {
    panel(0.20 + side * 0.041, -0.185, -0.31, 0.008, 0.023, 0.115, darkMetal);
  }
  if (id === 'mk17') {
    const tan = new MeshStandardMaterial({ color: 0xb4a184, roughness: 0.75 });
    panel(0.20, -0.158, -0.34, 0.091, 0.098, 0.31, tan);
    panel(0.20, -0.18, -0.114, 0.078, 0.104, 0.16, tan);
    panel(0.20, -0.180, -0.62, 0.034, 0.034, 0.19, darkMetal);
    const optic = new Mesh(new CylinderGeometry(0.040, 0.035, 0.19, 9), tan);
    optic.name = 'scope-body';
    optic.rotation.x = Math.PI / 2;
    optic.position.set(0.20, -0.050, -0.33);
    shell.add(optic);
    panel(0.20, -0.107, -0.33, 0.045, 0.015, 0.092, darkMetal);
    const geometry = new BoxGeometry(0.052, 0.165, 0.082);
    return { shell, magazine: new Mesh(geometry, darkMetal), heldMagazine: new Mesh(geometry, darkMetal) };
  }
  if (id === 'm4a1') {
    panel(0.20, -0.115, -0.34, 0.062, 0.016, 0.11, darkMetal);
    panel(0.20, -0.18, -0.587, 0.047, 0.047, 0.142, darkMetal);
    for (let i = 0; i < 5; i += 1) panel(0.20, -0.143, -0.40 - i * 0.021, 0.08, 0.015, 0.009);
  }
  const outline = new Shape();
  outline.moveTo(-0.060, 0.069);
  outline.lineTo(0.025, 0.069);
  outline.quadraticCurveTo(0.027, -0.015, 0.091, -0.091);
  outline.lineTo(0.030, -0.125);
  outline.quadraticCurveTo(-0.048, -0.043, -0.060, 0.069);
  const geometry = new ExtrudeGeometry(outline, { depth: 0.046, bevelEnabled: false, curveSegments: 6 });
  geometry.rotateY(Math.PI / 2);
  geometry.translate(-0.023, 0, 0);
  return { shell, magazine: new Mesh(geometry, darkMetal), heldMagazine: new Mesh(geometry, darkMetal) };
}

function weaponSights(shell: Group, id: WeaponId) {
  if (id === 'm67' || isUtility(id)) return;
  const [height, rearZ, frontZ] = {
    gsh18: [-0.108, -0.211, -0.350],
    akm: [-0.082, -0.236, -0.584],
    m4a1: [-0.044, -0.228, -0.584],
    rpg7: [-0.045, -0.255, -0.43],
    mk17: [-0.076, -0.228, -0.584],
    m250: [-0.046, -0.235, -0.72],
  }[id];
  const rear = new Vector3(0.20, height, rearZ);
  const front = new Vector3(0.20, height, frontZ);
  const embeddedScope = shell.getObjectByName('scope-body');
  if (embeddedScope) shell.remove(embeddedScope);
  const iron = new Group();
  shell.add(iron);
  {
    const part = (x: number, bottom: number, z: number, width: number, top: number, depth: number) => {
      const mesh = new Mesh(box, darkMetal);
      mesh.position.set(x, (bottom + top) / 2, z);
      mesh.scale.set(width, top - bottom, depth);
      iron.add(mesh);
    };
    const rearBase = Math.min(height - 0.035, id === 'gsh18' ? -0.141 : -0.130);
    const frontBase = id === 'gsh18' ? -0.139 : id === 'rpg7' ? -0.147 : -0.168;
    part(0.20, rearBase, rearZ, 0.046, height - 0.010, 0.028);
    for (const x of [0.184, 0.216]) part(x, height - 0.010, rearZ, 0.012, height + 0.005, 0.016);
    const post = new Mesh(new CylinderGeometry(0, 0.017, height - frontBase, 4), darkMetal);
    post.position.set(0.20, (frontBase + height) / 2, frontZ);
    post.rotation.y = Math.PI / 4;
    iron.add(post);
  }
  type Sight = { model: Group; rear: Vector3; front: Vector3; eyeRelief: number };
  const sights: Partial<Record<Optic, Sight>> = {
    iron: { model: iron, rear, front, eyeRelief: id === 'gsh18' ? 0.31 : 0.11 },
  };
  for (const optic of compatibleOptics(id)) {
    if (optic === 'iron') continue;
    const model = new Group();
    const reflex = optic === 'dot' || optic === 'holo';
    const radius = optic === 'scope8' ? .043 : optic === 'scope4' ? .036 : .029;
    const length = optic === 'scope8' ? .265 : optic === 'scope4' ? .16
      : optic === 'scope2' ? .105 : .034;
    const z = id === 'gsh18' ? -.254 : id === 'rpg7' ? -.345 : optic === 'scope8' ? -.385 : -.36;
    const receiverTop = ({ akm: -.116, m4a1: -.107, mk17: -.100, m250: -.063,
      gsh18: -.134, rpg7: -.132 } as const)[id];
    const y = receiverTop + radius + .014;
    const tube = new Mesh(new CylinderGeometry(radius, radius, length, 12, 1, true), darkMetal);
    tube.rotation.x = Math.PI / 2;
    tube.position.set(0.20, y, z);
    const rim = new Mesh(new RingGeometry(radius - 0.005, radius, 12), gunMetal);
    rim.position.set(0.20, y, z + length / 2);
    const mount = new Mesh(box, darkMetal);
    mount.position.set(.20, receiverTop + .006, z);
    mount.scale.set(.041, .020, Math.min(.069, Math.max(.031, length * .42)));
    model.add(mount);
    if (optic === 'holo') {
      for (const side of [-1, 1]) {
        const post = new Mesh(box, darkMetal);
        post.position.set(.20 + side * .03, y, z);
        post.scale.set(.007, .058, .034);
        const edge = new Mesh(box, darkMetal);
        edge.position.set(.20, y + side * .029, z);
        edge.scale.set(.060, .007, .034);
        model.add(post, edge);
      }
    } else model.add(tube, rim);
    if (reflex) {
      const dot = new Mesh(new CircleGeometry(.0012, 12), new MeshBasicMaterial({
        color: 0xff2424, depthWrite: false, toneMapped: false,
      }));
      dot.position.set(.20, y, z - length * .49);
      model.add(dot);
      if (optic === 'holo') {
        const ring = new Mesh(new RingGeometry(.0065, .007, 28), dot.material);
        ring.position.copy(dot.position);
        model.add(ring);
      }
    }
    shell.add(model);
    sights[optic] = {
      model, rear: new Vector3(0.20, y, z + length / 2), front: new Vector3(0.20, y, z - length / 2),
      eyeRelief: id === 'gsh18' ? .25 : reflex ? .15 : .085,
    };
  }
  return sights;
}

const lowerRailZ = (id: WeaponId) => id === 'm250' ? -.53 : -.464;
const upperRailMount = (id: WeaponId) => id === 'gsh18'
  ? { y: -.125, z: -.326 } : { y: -.126, z: lowerRailZ(id) - .045 };

function weaponRails(shell: Group, id: WeaponId) {
  const bipod = new Group(), grip = new Group(), laser = new Group(), flashlight = new Group();
  function part(group: Group, x: number, y: number, z: number, w: number, h: number, d: number, material: MeshBasicMaterial | MeshStandardMaterial = darkMetal) {
    const mesh = new Mesh(box, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    group.add(mesh);
    return mesh;
  }
  const fore = lowerRailZ(id);
  if (hasLowerRail(id)) {
    part(bipod, .20, -.238, fore, .077, .029, .055);
    for (const side of [-1, 1]) {
      part(bipod, .20 + side * .057, -.331, fore, .018, .205, .022).rotation.z = side * .44;
      part(bipod, .20 + side * .104, -.426, fore, .036, .012, .045);
    }
    part(grip, .20, -.249, fore, .052, .05, .066);
    part(grip, .20, -.324, fore, .040, .139, .048);
    for (let n = 0; n < 4; n++) part(grip, .20, -.294 - n * .023, fore, .044, .008, .050, gunMetal);
    shell.add(bipod, grip);
  }
  if (canAttachLaser(id)) {
    const { y, z } = upperRailMount(id);
    part(laser, .229, y, z, .034, .027, .059);
    part(laser, .229, y, z - .032, .017, .013, .006, new MeshBasicMaterial({ color: 0xff4141 }));
    shell.add(laser);
    part(flashlight, .161, y - .012, z, .049, .048, .11);
    part(flashlight, .161, y - .012, z - .058, .043, .042, .009, new MeshBasicMaterial({ color: 0xffedbd }));
    shell.add(flashlight);
  }
  return { bipod, grip, laser, flashlight };
}

function suonaMesh() {
  const root = new Group();
  const wood = new MeshStandardMaterial({ color: 0x572619, roughness: .67 });
  const brass = new MeshStandardMaterial({ color: 0xc89448, metalness: .36, roughness: .32 });
  for (const [near, far, length, z, material] of [
    [.018, .037, .34, -.32, wood], [.037, .106, .14, -.56, brass],
    [.018, .018, .06, -.14, brass],
  ] as const) {
    const part = new Mesh(new CylinderGeometry(near, far, length, 14, 1, true), material);
    part.rotation.x = Math.PI / 2;
    part.position.set(.20, -.19, z);
    root.add(part);
  }
  const rim = new Mesh(new RingGeometry(.095, .106, 14), brass);
  rim.rotation.y = Math.PI;
  rim.position.set(.20, -.19, -.63);
  root.add(rim);
  return root;
}

const runKeys = [
  [0, 0.61, -0.24, -0.12],
  [0.14, 0.12, -0.51, -0.20],
  [0.34, -0.53, -0.15, 0.42],
  [0.50, -0.42, -1.26, 0.28],
  [0.69, 0.82, -1.48, 0.04],
  [0.86, 0.93, -0.62, -0.13],
  [1, 0.61, -0.24, -0.12],
] as const;

function runningJoint(phase: number, index: 1 | 2 | 3) {
  const next = runKeys.findIndex(key => key[0] > phase);
  const from = runKeys[next - 1], to = runKeys[next];
  return MathUtils.lerp(from[index], to[index], MathUtils.smoothstep(phase, from[0], to[0]));
}

export function operative(shared?: CanvasTexture, ids: readonly WeaponId[] = weaponOrder, gpu = Boolean(shared),
  modern?: typeof Modern, root = new Group()) {
  const rig = new Group();
  root.add(rig);
  const texture = shared ?? new CanvasTexture(document.createElement('canvas'));
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = texture.minFilter = NearestFilter;
  const skin = new MeshLambertMaterial({ map: texture, alphaTest: 0.35 });
  function piece(w: number, h: number, d: number, u: number, v: number,
    pixelsW: number, pixelsH: number, pixelsD: number, segment = 0, length = pixelsH, rows = 1) {
    const geometry = new BoxGeometry(w, h, d, 1, rows, 1);
    const { uv } = geometry.attributes;
    const row = v + pixelsD + segment;
    const rects = [
      [u + pixelsD + pixelsW, row, pixelsD, length],
      [u, row, pixelsD, length],
      [u + pixelsD, v, pixelsW, pixelsD],
      [u + pixelsD + pixelsW, v, pixelsW, pixelsD],
      [u + 2 * pixelsD + pixelsW, row, pixelsW, length],
      [u + pixelsD, row, pixelsW, length],
    ];
    let start = 0;
    rects.forEach(([x, y, width, height], index) => {
      const count = index === 2 || index === 3 ? 4 : (rows + 1) * 2;
      for (let corner = start; corner < start + count; corner += 1) {
        const px = x + MathUtils.lerp(0.02, width - 0.02, uv.getX(corner));
        const py = y + MathUtils.lerp(0.02, height - 0.02, 1 - uv.getY(corner));
        uv.setXY(corner, px / 64, 1 - py / 32);
      }
      start += count;
    });
    return new Mesh(geometry, skin);
  }

  const body = new Group();
  rig.add(body);
  const torso = piece(0.45, 0.65, 0.24, 16, 16, 8, 12, 4, 0, 12, 5);
  const torsoTop = 0.17 + 0.65 / 2;
  const torsoVertices = torso.geometry.attributes.position;
  const torsoRest = torsoVertices.clone();
  const neck = piece(0.155, 0.15, 0.15, 0, 0, 8, 8, 8, 5, 2, 3);
  const neckSkin = new MeshLambertMaterial({ color: shared ? enemyColors.wrap : 0xffe3cd });
  neck.material = neckSkin;
  const neckVertices = neck.geometry.attributes.position;
  const neckRest = neckVertices.clone();
  const head = piece(0.36, 0.36, 0.36, 0, 0, 8, 8, 8);
  const chest = new Group();
  torso.position.y = 0.17;
  head.position.y = 0.72;
  chest.add(torso, head, neck);
  rig.add(chest);

  const legs = [-0.115, 0.115].map(x => {
    const pivot = new Group();
    pivot.position.set(x, 0.84, 0);
    const knee = new Group();
    knee.position.y = -0.42;
    const leg = bendableLimb(skin, 0, 0.22, 0.207, gpu);
    const foot = new Group();
    foot.position.y = -0.42;
    const shoe = piece(0.19, 0.10, 0.27, 0, 16, 4, 12, 4, 10, 2);
    shoe.position.set(0, 0.055, -0.065);
    foot.add(shoe);
    knee.add(foot);
    pivot.add(knee);
    body.add(pivot);
    return { pivot, knee, foot, leg, shoe };
  });
  for (const { leg } of legs) body.add(leg.mesh);

  const upper = new Group();
  const suona = shared ? undefined : suonaMesh();
  if (suona) {
    suona.visible = false;
    upper.add(suona);
  }
  upper.position.set(0, 1.26, 0);
  const arms = [-1, 1].map(side => {
    const arm = bendableLimb(skin, 40, 0.17, 0.115, gpu);
    const palm = piece(0.105, 0.11, 0.105, 40, 16, 4, 12, 4, 10, 2);
    chest.add(arm.mesh, palm);
    return { side, arm, palm };
  });
  const models = new Map(ids.map(id => {
    const model = weaponMesh(id);
    if (shared && gpu) batchRigidMeshes(model.shell);
    upper.add(model.shell, model.magazine);
    chest.add(model.heldMagazine);
    return [id, { ...model, sights: shared ? undefined : weaponSights(model.shell, id), rails: shared ? undefined : weaponRails(model.shell, id) }] as const;
  }));
  let attachedWeapon: WeaponId | undefined;
  const muzzle = new Mesh(box, new MeshBasicMaterial({ color: 0xffdf87 }));
  muzzle.position.set(0.20, -0.19, -0.62);
  muzzle.scale.set(0.09, 0.09, 0.18);
  muzzle.visible = false;
  upper.add(muzzle);
  chest.add(upper);


  if (!shared) {
    head.layers.set(localHeadLayer);
    neck.layers.set(localHeadLayer);
    upper.traverse(object => object.layers.set(localScopeWeaponLayer));
    for (const { heldMagazine } of models.values()) {
      heldMagazine.traverse(object => object.layers.set(localScopeWeaponLayer));
    }
    rig.traverse(object => {
      if (object instanceof Mesh && !(object.material instanceof MeshBasicMaterial)) object.castShadow = true;
    });
  }

  const armDirection = new Vector3();
  const shoulder = new Vector3(), elbow = new Vector3(), hand = new Vector3();
  const armPose = new Vector3();
  const grip = new Vector3(), insert = new Vector3(), pouch = new Vector3();
  const slide = new Vector3(), elbowGuide = new Vector3(), gaze = new Vector3();
  const localLift = new Vector3();
  const muzzleInPlayer = new Vector3();
  const inverseChest = new Quaternion();
  const elbowGuideAim = new Vector3();
  const walkDown = new Vector3(0, -1, 0);
  const footAxis = new Vector3(1, 0, 0);
  const walkAnkle = new Vector3(), walkKnee = new Vector3(), walkLine = new Vector3(), walkBend = new Vector3();
  const walkFootRotation = new Quaternion(), walkHipRotation = new Quaternion(), walkShinRotation = new Quaternion();
  const localFoot = new Quaternion(), inverseHip = new Quaternion();
  head.rotation.order = 'YXZ';
  const legStart = new Vector3(), legHinge = new Vector3(), legEnd = new Vector3();
  const hipInChest = new Vector3(), joinedVertex = new Vector3(), deformedVertex = new Vector3(), neckTop = new Vector3();
  const hipToChest = new Quaternion();
  const headFrame = new Matrix4();
  const headTarget = new Quaternion();
  const headOrigin = new Vector3();
  const worldUp = new Vector3(0, 1, 0);
  const cameraOffset = new Vector3();

  const chestWorld = new Quaternion(), aimRotation = new Quaternion();
  const aimEye = new Vector3(), aimMount = new Vector3(), sightFront = new Vector3();
  const armWorld = new Vector3();
  const supportProbe = new Vector3();
  const aimPoint = new Vector3(), barrelForward = new Vector3(), desiredBarrel = new Vector3();
  const barrelCorrection = new Quaternion();
  let currentSight: { shell: Group; sight: { rear: Vector3; front: Vector3 } } | undefined;

  function eyePosition(out: Vector3) {
    return head.localToWorld(out.set(0.069, 0.055, -0.14));
  }

  const surface = gpu ? characterSurface(root, skin, neckSkin.color, [
    { mesh: torso, kind: 5 }, { mesh: neck, kind: 6 }, { mesh: head, kind: 0 },
    ...legs.flatMap(({ leg, shoe }, i) => [{ mesh: leg.mesh, kind: i + 1 }, { mesh: shoe, kind: 0 }]),
    ...arms.flatMap(({ arm, palm }, i) => [{ mesh: arm.mesh, kind: i + 3 }, { mesh: palm, kind: 0 }]),
  ], [...legs.map(({ leg }) => leg.pose), ...arms.map(({ arm }) => arm.pose)], modern) : undefined;

  return {
    root,
    surface,
    retainedWeapons: [...models.values()].flatMap(model => [model.shell, model.magazine, model.heldMagazine]),
    get texture() { return texture; },
    hideWeapon() { upper.visible = false; },
    setBotSkin(atlas: CanvasTexture, neckColor: number) {
      skin.map = atlas;
      if (surface) surface.mesh.material.map = atlas;
      if (neckSkin.color.getHex() !== neckColor) neckSkin.color.setHex(neckColor);
    },
    eyePosition,
    headPosition(out: Vector3) {
      return head.getWorldPosition(out);
    },
    async setSkin(id: SkinId) {
      const atlas = await skinAtlas(id);
      texture.image = atlas;
      texture.needsUpdate = true;
      const [r, g, b] = atlas.getContext('2d')!.getImageData(12, 13, 1, 1).data;
      neckSkin.color.setHex((r << 16) | (g << 8) | b);
    },
    muzzlePosition(out: Vector3) {
      return muzzle.getWorldPosition(out);
    },
    barrelRay(origin: Vector3, direction: Vector3) {
      muzzle.getWorldPosition(origin);
      upper.getWorldQuaternion(chestWorld);
      direction.set(0, 0, -1).applyQuaternion(chestWorld);
    },
    railPoint(id: WeaponId, rail: 'lower' | 'upper', out: Vector3) {
      const model = models.get(id);
      if (!model?.shell.visible) return;
      if (rail === 'lower' && hasLowerRail(id)) {
        return model.shell.localToWorld(out.set(.20, -.236, lowerRailZ(id)));
      }
      if (rail === 'upper' && canAttachLaser(id)) {
        const { y, z } = upperRailMount(id);
        return model.shell.localToWorld(out.set(.229, y, z));
      }
    },
    weaponAnchor(out: Vector3) {
      return upper.getWorldPosition(out);
    },
    sightRay(origin: Vector3, direction: Vector3, spreadX: number, spreadY: number) {
      if (!currentSight) return false;
      const { shell, sight } = currentSight;
      shell.localToWorld(origin.copy(sight.rear));
      sightFront.copy(sight.front);
      const length = sight.rear.z - sight.front.z;
      sightFront.x += spreadX * length;
      sightFront.y += spreadY * length;
      direction.copy(shell.localToWorld(sightFront)).sub(origin).normalize();
      return true;
    },
    sightPoint(out: Vector3) {
      if (!currentSight) return undefined;
      const { shell, sight } = currentSight;
      return shell.localToWorld(out.copy(sight.rear).lerp(sight.front, .45).add(localLift.set(0, .023, 0)));
    },
    update(player: Pick<Player, 'aimPose' | 'aimsOverCover' | 'backPose' | 'bodyYaw' | 'canAim' | 'coverMovePose' |
      'coverRestHeight' | 'coverRestYaw' | 'divePose' | 'firstPerson' | 'gait' | 'jogBlend' | 'pitch' | 'pose' | 'pronePose' |
      'seatedPose' | 'slidePose' | 'sprintBlend' | 'stride' | 'turnDirection' | 'turnPhase' | 'turnWeight' |
      'vaultPose' | 'yaw'> & { windowVaultPose?: number; roofLean?: number; atEyeView?: boolean;
      arena: { map?: MapId; position: { x: number; y: number; z: number } }; cover: Pick<Player['cover'], 'attached' | 'backYaw' | 'height' | 'leanRoom'> },
      combat: Pick<RangeCombat, 'rifle' | 'shotUntil' | 'time'> & { armed?: boolean; grenadeArmed?: boolean }, dt = 0, cameraPosition?: Vector3,
      updateView?: (eye: Vector3) => PerspectiveCamera, optic?: Optic, showWeapon?: { yaw: number; pitch: number }, kit?: Attachments,
      thirdPersonAim?: (camera: PerspectiveCamera, point: Vector3) => void) {
      const { x, y, z } = player.arena.position;
      root.position.set(x, y, z);
      const backWeight = player.backPose;
      const roofLean = player.roofLean ?? 0;
      const turn = Math.atan2(Math.sin(player.coverRestYaw - player.bodyYaw), Math.cos(player.coverRestYaw - player.bodyYaw));
      root.rotation.y = player.bodyYaw + turn * backWeight * (1 - MathUtils.smoothstep(roofLean, .04, .8));
      const cameraRelative = cameraPosition && !player.firstPerson
        ? cameraOffset.copy(cameraPosition).sub(root.position) : undefined;
      const forwardX = -Math.sin(root.rotation.y), forwardZ = -Math.cos(root.rotation.y);
      const horizontal = cameraRelative ? Math.hypot(cameraRelative.x, cameraRelative.z) : 0;
      const cameraFront = cameraRelative ? forwardX * cameraRelative.x + forwardZ * cameraRelative.z : 0;
      const torsoPitchWeight = horizontal > 0.001 ? MathUtils.smoothstep(-cameraFront / horizontal, 0, 0.25) : 1;
      const facingError = Math.atan2(Math.sin(player.yaw - root.rotation.y), Math.cos(player.yaw - root.rotation.y));
      const windowDuck = player.windowVaultPose ?? 0;
      const pose = Math.max(player.pose, windowDuck);
      const prone = player.pronePose;
      const hasWeapon = combat.armed !== false;
      upper.visible = true;
      const reload = hasWeapon ? combat.rifle.reloadProgress(combat.time) : null;
      const reloadWeight = reload === null ? 0
        : MathUtils.smoothstep(reload, 0, 0.15) * (1 - MathUtils.smoothstep(reload, 0.89, 1));
      const reloadRoll = prone * reloadWeight;
      const seated = player.seatedPose;
      const tilt = -prone * Math.PI / 2;
      const sprint = player.sprintBlend;
      const stride = player.stride;
      const proneSupport = prone * (1 - MathUtils.smoothstep(stride, .06, .40));
      const phase = player.gait;
      const sliding = player.slidePose;
      const dive = player.divePose;
      const jog = player.jogBlend * (1 - sprint);
      const run = (sprint + jog) * stride * (1 - prone) * (1 - pose) * (1 - seated);
      const walk = (1 - sprint - jog) * (1 - prone) * (1 - pose) * (1 - seated) * (1 - sliding) * (1 - dive)
        * (1 - player.vaultPose) * MathUtils.smoothstep(stride, 0.01, 0.24);
      const crouchWalk = pose * (1 - prone) * (1 - seated) * (1 - sliding) * (1 - dive)
        * (1 - player.vaultPose) * MathUtils.smoothstep(stride, 0.01, 0.24);
      const turning = player.turnWeight * (1 - Math.max(walk, run, crouchWalk, prone, seated, backWeight));
      const turnSway = Math.cos(player.turnPhase) * turning * 0.027;
      const bob = (1 - Math.cos(phase * 2)) * stride * MathUtils.lerp(0.014 + .014 * jog, 0.003, crouchWalk);
      const walkSway = Math.cos(phase) * (walk * 0.023 + crouchWalk * 0.060) + turnSway;
      const hipHeight = MathUtils.lerp(MathUtils.lerp(0.84 - pose * 0.365 - bob - walk * 0.055
        - crouchWalk * 0.035 - turning * 0.035, 0.21, prone),
        0.145 + bob * 0.5, seated) - sliding * 0.17 - windowDuck * 0.23;
      rig.position.set(0, 0, 0);
      const groundFloor = player.arena.map === 'push' && y < .18 ? 0 : undefined;
      let sole = Infinity;
      rig.rotation.set(-run * (0.13 - 0.065 * jog) - dive * 0.12, 0, run * 0.025 * Math.sin(phase));
      body.rotation.set(tilt, -proneSupport * .13 - Math.sin(phase) * (run * 0.095 + walk * 0.055 + crouchWalk * 0.15)
        + Math.sin(player.turnPhase) * turning * 0.12 * player.turnDirection,
        Math.cos(phase) * (run * 0.035 + walk * 0.025 + crouchWalk * 0.095));
      body.position.set(walkSway, hipHeight - 0.84 * Math.cos(tilt), 0.07 * pose - 0.84 * Math.sin(tilt));
      chest.position.set(walkSway + Math.sin(phase) * stride * 0.012, hipHeight + .09 * (1 - prone) - seated * .055,
        MathUtils.lerp(.02, -.135, prone) + seated * .075);
      const leanSide = MathUtils.lerp(1, -player.coverMovePose, Math.min(1, Math.abs(player.coverMovePose) * 2.2))
        * player.cover.leanRoom;
      const coverLean = seated * Math.acos(MathUtils.clamp((player.coverRestHeight - 0.25) / 0.93, 0.35, 1));
      const lowLean = roofLean * Math.max(pose, seated);
      chest.position.y += proneSupport * (.04 + player.aimPose * .025) + reloadRoll * .04
        - roofLean * 0.07 + lowLean * .58;
      chest.position.z -= roofLean * .28;
      const pitchGain = MathUtils.lerp(player.pitch < 0 ? .16 : .58, .09, prone);
      const chestPitch = player.pitch * torsoPitchWeight * pitchGain;
      chest.rotation.set((tilt - pose * 0.22 - crouchWalk * 0.24 - sprint * 0.05 + chestPitch)
        * (1 - backWeight) + seated * 0.05 - windowDuck * 0.43 - roofLean * 0.66 + proneSupport * .10,
        Math.sin(phase) * stride * (1 - prone) * (0.09 + 0.05 * sprint + crouchWalk * 0.05) * (1 - backWeight)
        + MathUtils.clamp(facingError, -0.65, 0.65) * player.aimPose - Math.sin(player.turnPhase) * turning * 0.09
        - proneSupport * .16 - reloadRoll * .19,
        coverLean * leanSide * (1 - lowLean) - Math.cos(phase) * crouchWalk * 0.035);
      chest.position.y -= seated * (1 - Math.abs(leanSide)) * (1 - Math.cos(coverLean)) * 0.86 * (1 - lowLean);
      head.position.y = 0.72 - windowDuck * 0.045;
      head.position.z = -pose * 0.075 - roofLean * 0.06;
      for (const [index, { pivot, knee, foot, leg, shoe }] of legs.entries()) {
        const cycle = phase + index * Math.PI;
        const swing = Math.sin(cycle) * stride;
        const lift = Math.max(0, Math.cos(cycle)) * stride;
        const thigh = MathUtils.lerp(index === 0 ? pose * 1.44 : -pose * 0.52,
          index === 0 ? 1.43 : 2.12, seated);
        const shin = MathUtils.lerp(index === 0 ? pose * 0.06 : -pose * 1.62,
          index === 0 ? 1.49 : 0.47, seated);
        const step = swing * (0.46 + sprint * 0.29) * (1 - pose * 0.48) * (1 - prone * 0.55) * (1 - seated * 0.84);
        const runPhase = MathUtils.euclideanModulo(cycle / (2 * Math.PI), 1);
        pivot.rotation.x = MathUtils.lerp(thigh + step, runningJoint(runPhase, 1) * (1 - .37 * jog), run)
          + player.vaultPose * 0.75 + sliding * (index === 0 ? 0.45 : 0.24);
        pivot.rotation.z = (index === 0 ? -1 : 1) * (prone * (0.22 + 0.12 * swing)
          + pose * (index === 0 ? 0.05 : 0.20)) + proneSupport * (index === 0 ? .08 : .26);
        knee.rotation.x = MathUtils.lerp(shin - thigh - lift * 0.47 * (1 - prone * 0.36) * (1 - seated * 0.9),
          runningJoint(runPhase, 2) * (1 - .31 * jog), run) - player.vaultPose * 1.2 - sliding * 0.32;
        knee.rotation.z = index === 1 ? -proneSupport * .39 : 0;
        const ankle = -shin - step * 0.58 + lift * 0.27 * (1 - seated) + prone * 0.92
          + (index === 1 ? -pose * 1.14 * (1 - seated) : 0);
        foot.rotation.x = MathUtils.lerp(ankle, runningJoint(runPhase, 3) * (1 - .30 * jog), run);
        foot.rotation.y = (index === 0 ? 1 : -1) * (0.18 * pose + 0.42 * prone);
        const planting = Math.max(walk, crouchWalk, turning);
        if (planting > 0) {
          // The supporting foot stays on the ground for 60% of each cycle.
          const turnStep = turning > Math.max(walk, crouchWalk);
          const footPhase = turnStep ? MathUtils.euclideanModulo((player.turnPhase + index * Math.PI) / (2 * Math.PI), 1) : runPhase;
          const supportTime = crouchWalk > walk ? 0.62 : 0.60;
          const supporting = footPhase <= supportTime;
          const swingTime = MathUtils.clamp((footPhase - supportTime) / (1 - supportTime), 0, 1);
          const stanceTime = Math.min(footPhase / supportTime, 1);
          const reach = (turnStep ? 0.045 : MathUtils.lerp(gaitStep.walk * .60, gaitStep.kneel * .62, crouchWalk))
            * MathUtils.lerp(0.28, 1, Math.max(stride, turning));
          const footZ = MathUtils.lerp(-reach, reach, stanceTime)
            - 2 * reach * MathUtils.smoothstep(swingTime, 0, 1);
          const heel = footPhase < 0.13 ? 0.21 * (1 - MathUtils.smoothstep(footPhase, 0, 0.13)) : 0;
          const toe = 0.34 * MathUtils.smoothstep(footPhase, 0.41, supportTime) * (1 - MathUtils.smoothstep(footPhase, supportTime, 0.78));
          const swingHeel = 0.21 * MathUtils.smoothstep(footPhase, 0.84, 1);
          const footPitch = (heel + swingHeel) * (1 - crouchWalk * 0.9) - toe * (1 - crouchWalk * 0.36);
          const swingArc = supporting ? 0 : Math.sin(Math.PI * swingTime);
          const liftHeight = swingArc * (turnStep ? 0.065 : MathUtils.lerp(0.102, 0.036, crouchWalk));
          const soleHeight = liftHeight - 0.005 * Math.cos(footPitch)
            - Math.min(0.20 * Math.sin(footPitch), -0.07 * Math.sin(footPitch));
          const side = index === 0 ? -1 : 1;
          const spread = side * (crouchWalk * (0.045 + swingArc * 0.028) + (turnStep ? turning * 0.03 : 0));
          walkAnkle.set(pivot.position.x + spread, soleHeight, footZ + (turnStep ? side * player.turnDirection * 0.05 : 0));
          inverseChest.copy(body.quaternion).invert();
          walkAnkle.sub(body.position).applyQuaternion(inverseChest);
          walkLine.subVectors(walkAnkle, pivot.position);
          const length = MathUtils.clamp(walkLine.length(), 0.02, 0.8399);
          walkLine.normalize();
          walkBend.set(0, 0, -1).addScaledVector(walkLine, walkLine.z).normalize();
          walkKnee.copy(walkLine).multiplyScalar(length * 0.5)
            .addScaledVector(walkBend, Math.sqrt(0.42 ** 2 - (length * 0.5) ** 2));
          walkHipRotation.setFromUnitVectors(walkDown, armDirection.copy(walkKnee).normalize());
          walkShinRotation.setFromUnitVectors(walkDown, armDirection.copy(walkLine).multiplyScalar(length).sub(walkKnee).normalize());
          inverseHip.copy(walkHipRotation).invert();
          localFoot.copy(walkShinRotation).invert().multiply(inverseChest)
            .multiply(walkFootRotation.setFromAxisAngle(footAxis, footPitch));
          pivot.quaternion.slerp(walkHipRotation, planting);
          knee.quaternion.slerp(inverseHip.multiply(walkShinRotation), planting);
          foot.quaternion.slerp(localFoot, planting);
        }
        legStart.copy(pivot.position).y += 0.085;
        legHinge.copy(knee.position).applyQuaternion(pivot.quaternion).add(pivot.position);
        legEnd.set(0, 0.048, -0.035).applyQuaternion(foot.quaternion).add(foot.position)
          .applyQuaternion(knee.quaternion).add(knee.position)
          .applyQuaternion(pivot.quaternion).add(pivot.position);
        if (groundFloor !== undefined) body.updateWorldMatrix(true, false);
        const legFloor = leg.update(legStart, legHinge, legEnd, pivot.quaternion, 0, groundFloor === undefined ? undefined : body.matrixWorld);
        if (groundFloor !== undefined) {
          shoe.updateWorldMatrix(true, false);
          const transform = shoe.matrixWorld.elements;
          sole = Math.min(sole, transform[13] - .095 * Math.abs(transform[1])
            - .05 * Math.abs(transform[5]) - .135 * Math.abs(transform[9]));
          sole = Math.min(sole, legFloor);
        }
      }
      if (groundFloor !== undefined) rig.position.y = Math.max(0, groundFloor - sole);
      const ready = player.aimPose * (1 - reloadWeight) * (1 - sprint);
      const lowReady = (1 - player.aimPose) * (1 - reloadWeight) * (1 - pose) * (1 - prone) * (1 - seated);
      const crawl = prone * stride;
      const firing = hasWeapon && combat.time < combat.shotUntil;
      const id = combat.rifle.id;
      if (gpu && attachedWeapon !== id) {
        for (const model of models.values()) {
          model.shell.removeFromParent(); model.magazine.removeFromParent(); model.heldMagazine.removeFromParent();
        }
        const active = models.get(id)!;
        upper.add(active.shell, active.magazine); chest.add(active.heldMagazine);
        attachedWeapon = id;
      }
      for (const [key, model] of models) {
        model.shell.visible = key === id && hasWeapon;
        model.magazine.visible = model.heldMagazine.visible = false;
      }
      const { shell: prop, magazine, heldMagazine, sights, rails } = models.get(id)!;
      if (rails) {
        rails.bipod.visible = kit?.lower === 'bipod';
        rails.grip.visible = kit?.lower === 'grip';
        rails.laser.visible = Boolean(kit?.laser);
        rails.flashlight.visible = Boolean(kit?.flashlight);
      }
      if (id === 'm67') prop.visible = hasWeapon && (combat.rifle.ammo > 0 || Boolean(combat.grenadeArmed));
      if (suona) suona.visible = !hasWeapon;
      const sight = hasWeapon ? sights?.[optic ?? defaultOptics[id]] ?? sights?.iron : undefined;
      currentSight = sight && { shell: prop, sight };
      if (sights) for (const part of Object.values(sights)) part.model.visible = part === sight;
      const pistol = id === 'gsh18', launcher = id === 'rpg7';
      upper.rotation.set(-chest.rotation.x + player.pitch * ready - lowReady * 0.45, 0, -sprint * 0.24);
      upper.position.set(0, MathUtils.lerp(0.34 + ready * 0.12 - lowReady * 0.08, 0.48, prone),
        MathUtils.lerp(-0.03 - sprint * 0.12 + lowReady * 0.08, 0.15 + 0.11 * Math.sin(phase) * crawl, prone));
      if (ready > 0) {
        // Match the rear of the weapon to the cheek before solving either hand.
        localLift.set(0.20, -0.19, -0.10).applyEuler(upper.rotation);
        grip.set(0.12, -0.10, -0.27).applyEuler(upper.rotation);
        armPose.copy(head.position).add(grip).sub(localLift);
        upper.position.lerp(armPose, ready * (1 - prone));
      }
      if (pistol) {
        const standing = (1 - pose) * (1 - prone) * (1 - seated);
        armPose.set(-0.13, 0.32 + ready * 0.26, -0.13 - ready * 0.29);
        upper.position.lerp(armPose, standing);
      } else if (launcher) {
        upper.rotation.x = -chest.rotation.x + player.pitch * ready;
        localLift.set(0.20, -0.18, -0.06).applyEuler(upper.rotation);
        upper.position.copy(head.position)
          .add(armPose.set(0.29, -0.22 + prone * 0.28, -0.03 - prone * 0.05)).sub(localLift);
      }
      if (reloadRoll > 0) {
        upper.rotation.x = -chest.rotation.x + MathUtils.lerp(player.pitch * ready, -.06, reloadRoll);
      }
      if (!hasWeapon) {
        upper.position.set(.02, .43 + ready * .15, -.08);
        upper.rotation.set(-chest.rotation.x - .37 + ready * .30, 0, -.06);
      }
      if (showWeapon) {
        upper.position.set(pistol && hasWeapon ? .18 : .35, .53, -.15);
        upper.rotation.set(0, 1.43, Math.sin(combat.time * 2) * .045);
      }
      const kick = firing ? 0.04 : 0;
      prop.position.z = kick;
      muzzle.position.y = pistol ? -0.17 : -0.18;
      muzzle.position.z = (pistol ? -0.382 : launcher ? -0.65 : id === 'mk17' ? -0.715 : id === 'm250' ? -.83 : id === 'repair' ? -.574 : -.659) + kick;
      if (player.aimsOverCover) {
        muzzleInPlayer.copy(muzzle.position).applyEuler(upper.rotation).add(upper.position)
          .applyQuaternion(chest.quaternion).add(chest.position);
        const anchorHeight = localLift.copy(upper.position).applyQuaternion(chest.quaternion).y + chest.position.y;
        const rise = (player.cover.height + 0.13 - Math.min(anchorHeight, muzzleInPlayer.y)) * player.aimPose;
        if (rise > 0) {
          inverseChest.copy(chest.quaternion).invert();
          upper.position.add(localLift.set(0, rise, 0).applyQuaternion(inverseChest));
        }
      }
      magazine.position.set(0.20, launcher ? -0.18 : -0.28,
        (launcher ? -0.55 : pistol ? -0.224 : -0.33) + kick);
      magazine.visible = hasWeapon && id !== 'm67' && (launcher ? combat.rifle.ammo > 0 || (reload !== null && reload >= 0.72)
        : reload === null || reload < 0.20 || reload >= 0.72);
      heldMagazine.visible = hasWeapon && reload !== null && reload >= 0.45 && reload < 0.72;
      const gazeYaw = MathUtils.clamp(facingError, -Math.PI / 2, Math.PI / 2);
      inverseChest.copy(chest.quaternion).invert();
      let targetYaw = showWeapon?.yaw ?? gazeYaw;
      let targetPitch = showWeapon?.pitch ?? MathUtils.lerp(player.pitch, MathUtils.clamp(player.pitch, 0.06, 0.42), prone);
      if (player.cover.attached && !player.canAim) {
        const forward = (player.cover.backYaw ?? root.rotation.y) - Math.PI - root.rotation.y;
        targetYaw = MathUtils.clamp(Math.atan2(Math.sin(forward), Math.cos(forward)), -Math.PI / 2, Math.PI / 2);
        targetYaw = MathUtils.lerp(targetYaw, -player.coverMovePose * 1.25, Math.min(1, Math.abs(player.coverMovePose) * 2.4));
        targetPitch = Math.max(0.08, targetPitch);
      } else if (cameraPosition && cameraRelative && cameraFront >= 0 && horizontal > 0.001) {
        head.getWorldPosition(cameraOffset);
        cameraOffset.subVectors(cameraPosition, cameraOffset);
        const front = forwardX * cameraOffset.x + forwardZ * cameraOffset.z;
        const right = -forwardZ * cameraOffset.x + forwardX * cameraOffset.z;
        targetYaw = Math.atan2(-right, Math.max(0, front));
        targetPitch = MathUtils.clamp(Math.atan2(cameraOffset.y, Math.hypot(right, front)), -0.75, 0.9);
      }
      if (reload !== null) {
        armPose.set(0.20, -0.19, -0.30 + kick).applyEuler(upper.rotation).add(upper.position)
          .sub(head.position).applyQuaternion(chest.quaternion).normalize();
        const weaponPitch = Math.asin(MathUtils.clamp(armPose.y, -1, 1));
        targetPitch = MathUtils.lerp(targetPitch, Math.max(weaponPitch, targetPitch - 0.28), reloadWeight * 0.55);
        targetYaw = MathUtils.lerp(targetYaw, MathUtils.clamp(Math.atan2(-armPose.x, -armPose.z), -1.1, 1.1),
          reloadWeight * 0.75);
      }
      const turnRate = player.cover.attached ? 5 : 12;
      if (player.canAim && prone > 0.8) targetPitch = Math.max(targetPitch, 0.04);
      gaze.set(-Math.sin(targetYaw) * Math.cos(targetPitch), Math.sin(targetPitch),
        -Math.cos(targetYaw) * Math.cos(targetPitch));
      headTarget.setFromRotationMatrix(headFrame.lookAt(headOrigin, gaze, worldUp)).premultiply(inverseChest);
      head.quaternion.slerp(headTarget, 1 - Math.exp(-turnRate * dt));
      // The lower torso follows the pelvis, while the shoulders keep their chest pose.
      inverseChest.copy(chest.quaternion).invert();
      hipInChest.set(0, 0.79, 0).applyQuaternion(body.quaternion).add(body.position)
        .sub(chest.position).applyQuaternion(inverseChest).sub(torso.position);
      hipToChest.copy(inverseChest).multiply(body.quaternion);
      surface?.setTorso(hipInChest, hipToChest);
      if (!surface) for (let i = 0; i < torsoVertices.count; i += 1) {
        joinedVertex.fromBufferAttribute(torsoRest, i);
        deformedVertex.set(joinedVertex.x * 0.95, joinedVertex.y + 0.325, joinedVertex.z)
          .applyQuaternion(hipToChest).add(hipInChest);
        joinedVertex.lerp(deformedVertex, 1 - MathUtils.smoothstep(joinedVertex.y, -0.325, 0.08));
        torsoVertices.setXYZ(i, joinedVertex.x, joinedVertex.y, joinedVertex.z);
      }
      if (!surface) {
        torsoVertices.needsUpdate = true;
        torso.geometry.computeVertexNormals();
        torso.geometry.computeBoundingSphere();
      }
      neckTop.set(0, -0.145, 0).applyQuaternion(head.quaternion).add(head.position);
      surface?.setNeck(neckTop, head.quaternion);
      if (!surface) for (let i = 0; i < neckVertices.count; i += 1) {
        joinedVertex.fromBufferAttribute(neckRest, i);
        const t = (joinedVertex.y + 0.075) / 0.15;
        deformedVertex.set(joinedVertex.x, torsoTop - 0.075, joinedVertex.z);
        joinedVertex.y = 0;
        joinedVertex.applyQuaternion(head.quaternion).add(neckTop);
        deformedVertex.lerp(joinedVertex, t);
        neckVertices.setXYZ(i, deformedVertex.x, deformedVertex.y, deformedVertex.z);
      }
      if (!surface) {
        neckVertices.needsUpdate = true;
        neck.geometry.computeVertexNormals();
        neck.geometry.computeBoundingSphere();
      }
      if (updateView) {
        const camera = updateView(eyePosition(aimEye));
        if (sight) {
          const lift = MathUtils.smoothstep(player.aimPose, 0, 0.98) * (1 - reloadWeight);
          if (lift > 0) {
            // Match the sight axis in world space, then solve the weapon in the chest frame.
            chest.getWorldQuaternion(chestWorld).invert();
            aimRotation.copy(chestWorld).multiply(camera.quaternion);
            if (player.atEyeView) aimEye.copy(camera.position);
            aimMount.set(0, 0, -sight.eyeRelief).applyQuaternion(camera.quaternion).add(aimEye);
            chest.worldToLocal(aimMount).sub(localLift.copy(sight.rear).applyQuaternion(aimRotation));
            upper.position.lerp(aimMount, lift);
            upper.quaternion.slerp(aimRotation, lift);
          }
        }
        if (!player.atEyeView && player.canAim && hasWeapon && reload === null && thirdPersonAim && id !== 'm67') {
          thirdPersonAim(camera, aimPoint);
          desiredBarrel.copy(chest.worldToLocal(aimPoint)).sub(upper.position);
          const distance = desiredBarrel.length();
          if (distance > .001) {
            desiredBarrel.divideScalar(distance);
            // Keep very close targets in front of the muzzle by drawing the weapon in.
            const reach = Math.max(distance, muzzle.position.length() + .08);
            upper.position.addScaledVector(desiredBarrel, distance - reach);
            const along = Math.sqrt(reach ** 2 - muzzle.position.x ** 2 - muzzle.position.y ** 2);
            // In weapon space the target lies on the barrel axis, offset from the weapon pivot.
            barrelForward.set(muzzle.position.x, muzzle.position.y, -along).normalize().applyQuaternion(upper.quaternion);
            upper.quaternion.premultiply(barrelCorrection.setFromUnitVectors(barrelForward, desiredBarrel));
          }
        }
      }
      if (reloadRoll > 0) {
        const clearance = Math.max(0, muzzle.getWorldPosition(armWorld).y - (y + .14));
        const drop = Math.min(clearance, .15 * reloadRoll);
        upper.position.add(localLift.set(0, -drop, 0).applyQuaternion(chest.getWorldQuaternion(chestWorld).invert()));
      }
      if (groundFloor !== undefined && hasWeapon) {
        // Leave room for the palms under the weapon before solving both arms.
        supportProbe.set(.20, -.22, -.45 + kick).applyQuaternion(upper.quaternion).add(upper.position);
        chest.localToWorld(supportProbe);
        const lift = groundFloor + .095 - supportProbe.y;
        if (lift > 0) upper.position.add(localLift.set(0, lift, 0).applyQuaternion(chest.getWorldQuaternion(chestWorld).invert()));
      }
      for (const { side, arm, palm } of arms) {
        const left = side < 0;
        const crawlReach = Math.sin(phase + (left ? 0 : Math.PI)) * crawl;
        shoulder.set(side * 0.20, torsoTop - 0.04, 0);
        elbow.set(side * (left ? 0.23 : 0.31), 0.11 - (left ? pose * 0.12 : 0),
          left ? -0.24 : -0.06 + sprint * 0.08)
          .lerp(armPose.set(side * (left ? 0.24 : 0.33), left ? 0.66 : 0.51, -0.16 + crawlReach * 0.11), prone);
        elbow.y -= lowReady * 0.12;
        grip.set(left ? (pistol && hasWeapon ? 0.17 : 0.14) : 0.20, -0.22,
          (left ? (pistol && hasWeapon ? -0.245 : -0.45) : -0.22) + kick)
        if (id === 'm67' && hasWeapon) grip.set(left ? .15 : .21, -.23, -.268);
        else if (left && kit?.lower === 'grip') grip.set(.18, -.31, (id === 'm250' ? -.53 : -.464) + kick);
        grip.applyEuler(upper.rotation).add(upper.position);
        hand.copy(grip);
        if (left && crawl > 0 && !launcher) {
          hand.lerp(armPose.set(-0.26, 0.68 + crawlReach * 0.25, -0.19 + Math.max(0, crawlReach) * 0.10), crawl);
        }
        if (left && reload !== null) {
          insert.set(0.20, launcher ? -0.18 : -0.36, magazine.position.z).applyEuler(upper.rotation).add(upper.position);
          pouch.set(-0.16, 0.18, -0.17 + reloadRoll * 0.14);
          pouch.lerp(armPose.set(-0.12, .32, -.10), proneSupport);
          slide.set(0.135, -0.16, -0.22).applyEuler(upper.rotation).add(upper.position);
          if (reload < 0.18) hand.copy(grip).lerp(insert, MathUtils.smoothstep(reload, 0, 0.18));
          else if (reload < 0.45) hand.copy(insert).lerp(pouch, MathUtils.smoothstep(reload, 0.18, 0.45));
          else if (reload < 0.72) hand.copy(pouch).lerp(insert, MathUtils.smoothstep(reload, 0.45, 0.72));
          else if (reload < 0.86) hand.copy(insert).lerp(slide, MathUtils.smoothstep(reload, 0.72, 0.86));
          else hand.copy(slide).lerp(grip, MathUtils.smoothstep(reload, 0.86, 1));
          elbowGuide.copy(shoulder).lerp(hand, 0.52).add(armPose.set(-0.16, -0.10, 0.10));
          elbow.lerp(elbowGuide, reloadWeight);
          elbow.z += reloadRoll * 0.06;
          if (proneSupport > .001) {
            chest.localToWorld(armWorld.copy(hand));
            armWorld.y = Math.max(armWorld.y, y + .18);
            hand.lerp(chest.worldToLocal(armWorld), proneSupport);
          }
          heldMagazine.position.copy(hand).y += 0.07;
          heldMagazine.rotation.copy(upper.rotation);
        }
        if (ready > 0) {
          armDirection.subVectors(hand, shoulder);
          const distance = armDirection.length();
          armDirection.normalize();
          elbowGuideAim.subVectors(elbow, shoulder);
          elbowGuideAim.addScaledVector(armDirection, -elbowGuideAim.dot(armDirection)).normalize();
          const bend = Math.sqrt(Math.max(0, 0.275 ** 2 - (distance / 2) ** 2));
          armPose.copy(shoulder).lerp(hand, 0.5).addScaledVector(elbowGuideAim, bend);
          elbow.lerp(armPose, ready * (1 - prone));
        }
        if (proneSupport > .001) {
          armWorld.copy(shoulder).lerp(hand, left ? .48 : .12);
          chest.localToWorld(armWorld);
          const sin = Math.sin(root.rotation.y), cos = Math.cos(root.rotation.y);
          const outside = left ? -.075 : .14;
          const behind = left ? 0 : .19;
          armWorld.x += cos * outside + sin * behind;
          armWorld.z += -sin * outside + cos * behind;
          armWorld.y = Math.max(y + (left ? .072 : .075), (groundFloor ?? -Infinity) + .10);
          const support = proneSupport * (left ? 1 - reloadWeight : 1);
          elbow.lerp(chest.worldToLocal(armWorld), support);
        }
        if (groundFloor !== undefined) {
          for (const joint of [shoulder, elbow, hand]) {
            chest.localToWorld(supportProbe.copy(joint));
            const clearance = joint === hand ? .095 : .122;
            if (supportProbe.y >= groundFloor + clearance) continue;
            supportProbe.y = groundFloor + clearance;
            joint.copy(chest.worldToLocal(supportProbe));
          }
        }
        palm.position.copy(hand);
        palm.rotation.copy(upper.rotation);
        arm.update(shoulder, elbow, hand, undefined, proneSupport);
      }
      muzzle.visible = firing;
      surface?.update();
    },
  };
}

const bulletMaterial = new MeshBasicMaterial({ name: 'bullet-head', color: 0xfff5cb });
const trailMaterial = new MeshBasicMaterial({ name: 'bullet-trail', color: 0xffa32a, transparent: true, opacity: 0.65, depthWrite: false });
const blastOpacitySteps = 12;
const axis = new Vector3(0, 0, 1);
const healthBarPlane = new PlaneGeometry(1, 1);
const healthBarBackground = new MeshBasicMaterial({ color: 0x19232a, fog: false, toneMapped: false });
const healthBarFill = new MeshBasicMaterial({ color: 0x82e65c, fog: false, toneMapped: false });
const friendlyBarFill = new MeshBasicMaterial({ color: 0x58caff, fog: false, toneMapped: false });
const healthBarWidth = 0.68;

const xmCamouflage = [0xbba27b, 0x927955, 0xd5bf95, 0xa69063].map(color => new MeshLambertMaterial({ color }));
const xmRunner = new MeshLambertMaterial({ color: 0x393831 });
const xmMetal = new MeshLambertMaterial({ color: 0x56544a });
function xm30Mesh() {
  const root = new Group();
  const part = (parent: Group, x: number, y: number, z: number, w: number, h: number, d: number, material = xmCamouflage[0]) => {
    const mesh = new Mesh(box, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  };
  part(root, 0, 1.16, .1, 3.35, 1.22, 7.55);
  part(root, 0, 1.63, -2.73, 3.38, .24, 2.25, xmCamouflage[2]).rotation.x = -.20;
  part(root, 0, 1.76, .71, 3.38, .34, 4.78, xmCamouflage[2]);
  part(root, 0, 1.25, 3.82, 2.14, 1.25, .12, xmCamouflage[1]);
  const wheelGeometry = new CylinderGeometry(.39, .39, .20, 12);
  for (const side of [-1, 1]) {
    part(root, side * 1.52, .55, 0, .62, .94, 7.05, xmRunner);
    for (let i = 0; i < 7; i++) {
      const wheel = new Mesh(wheelGeometry, xmCamouflage[1]);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(side * 1.74, .52, -2.96 + i * .98);
      wheel.castShadow = true;
      root.add(wheel);
    }
    for (let i = 0; i < 9; i++) part(root, side * 1.76, 1.25, -3.15 + i * .78, .18, .71, .77, xmCamouflage[(i + (side + 1)) % 4]);
  }
  const turret = new Group();
  turret.name = 'xm30-turret';
  turret.position.y = 2.6;
  root.add(turret);
  part(turret, 0, -.08, .12, 2.55, .87, 2.8);
  for (const side of [-1, 1]) {
    part(turret, side * 1.21, -.08, -.79, .27, .78, 1.07, xmCamouflage[1]).rotation.y = side * .28;
    part(turret, side * .86, .13, .2, .71, .39, 1.64, xmCamouflage[2]);
  }
  const cannon = new Group();
  cannon.name = 'xm30-cannon';
  turret.add(cannon);
  part(cannon, 0, 0, -1.31, .52, .37, .65, xmMetal);
  part(cannon, 0, 0, -2.07, .15, .15, 1.62, xmMetal);
  part(cannon, 0, 0, -2.91, .21, .19, .27, xmRunner);
  const station = new Group();
  station.name = 'xm30-station';
  station.position.set(0, 3.05, .04);
  root.add(station);
  part(station, 0, .08, 0, .42, .32, .54, xmCamouflage[1]);
  const secondary = new Group();
  secondary.position.y = .11;
  secondary.name = 'xm30-secondary';
  station.add(secondary);
  part(secondary, 0, 0, -.57, .10, .10, .90, xmRunner);
  for (let i = 0; i < 65; i++) {
    const z = -3 + ((i * 24) % 67) * .092;
    const x = -.85 + ((i * 16) % 43) * .04;
    part(turret, x, .362, z * .36, .12 + (i % 3) * .08, .012, .11, xmCamouflage[(i + 1) % 4]);
  }
  for (let i = 0; i < 43; i++) {
    const z = -1.55 + ((i * 23) % 50) * .09;
    const x = -1.55 + ((i * 17) % 50) * .062;
    part(root, x, 1.936, z, .12 + (i % 3) * .08, .012, .13, xmCamouflage[(i + 1) % 4]);
  }
  for (const group of [root, turret, cannon, station, secondary]) batchOpaqueMeshes(group);
  return root;
}

function transportMesh(kind: VehicleKind = 'aav7', wrecked = false) {
  if (kind === 'xm30') return xm30Mesh();
  const model = new Group();
  const hull = new MeshLambertMaterial({ color: wrecked ? 0x51443a : 0x888369 });
  const track = new MeshLambertMaterial({ color: 0x3d3a31 });
  const trim = new MeshLambertMaterial({ color: wrecked ? 0x725340 : 0xbcb18a });
  const part = (x: number, y: number, z: number, w: number, h: number, d: number, material = hull) => {
    const mesh = new Mesh(box, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(w, h, d);
    mesh.castShadow = mesh.receiveShadow = true;
    model.add(mesh);
    return mesh;
  };
  if (kind !== 'aav7') {
    const { width, length, track: wheelTrack } = vehicleSpecs[kind];
    const truck = kind === 'truck';
    const glass = new MeshLambertMaterial({ color: wrecked ? 0x372e2a : 0x3b5159 });
    const wheelRadius = truck ? .53 : .42;
    const wheelHeight = wheelRadius * 2;
    part(0, wheelHeight * .88, 0, width * .83, .32, length * .94, track);
    part(0, truck ? 1.18 : .99, 0, width * .91, .56, length * .89);
    part(0, truck ? 2.05 : 1.47, truck ? -2.63 : -.40, width * .82, truck ? 1.31 : .72, truck ? 1.75 : 2.12);
    part(0, truck ? 2.21 : 1.51, truck ? -3.52 : -1.48, width * .68, truck ? .49 : .36, .055, glass);
    part(0, .76, -length / 2 + .14, width * .96, .23, .22, track);
    if (truck) {
      part(0, 1.52, .85, width * .90, .30, 4.7, trim);
      for (const side of [-1, 1]) part(side * width * .455, 1.76, .85, .10, .48, 4.7);
      part(0, 1.72, 3.23, width * .90, .44, .14, trim);
    } else {
      part(0, 1.25, -1.94, width * .86, .24, .95, trim);
      part(0, 1.25, 1.71, width * .90, .22, 1.15, trim);
    }
    for (const side of [-1, 1]) {
      part(side * width * .42, truck ? 2.17 : 1.51, truck ? -2.58 : -.44, .055, .39, truck ? 1.00 : 1.45, glass);
      for (const axle of truck ? [-2.65, 1.65, 2.68] : [-1.61, 1.61]) {
        if (wrecked && side === -1 && axle < 0) continue;
        const wheel = new Mesh(new CylinderGeometry(wheelRadius, wheelRadius, truck ? .34 : .28, 12), track);
        wheel.rotation.z = Math.PI / 2;
        wheel.position.set(side * wheelTrack, wheelRadius, axle);
        wheel.castShadow = true;
        model.add(wheel);
      }
    }
    if (wrecked) part(-width * .46, truck ? 1.61 : 1.09, truck ? -2.56 : -.18, .11, .73, .71, trim).rotation.y = -.33;
    batchOpaqueMeshes(model);
    return model;
  }
  part(0, 1.22, 0.15, 3.0, 1.53, 6.6);
  part(0, 0.98, -3.15, 2.96, .65, 1.24).rotation.x = -0.42;
  part(0, 2.03, 0.38, 2.95, 0.29, 5.10, trim);
  part(0, 2.26, -1.33, 1.14, 0.22, 1.21);
  const hatch = part(0, 1.31, 3.47, 2.20, 1.20, 0.16, trim);
  if (wrecked) {
    hatch.rotation.z = -.16;
    part(-.35, 2.183, .82, 1.32, .018, 2.3, track).rotation.y = .19;
    part(1.51, 1.36, -.94, .025, .62, 1.35, track).rotation.x = -.36;
  }
  for (const side of [-1, 1]) {
    part(side * 1.28, .52, 0, .64, .85, 6.74, track);
    for (let i = 0; i < 6; i += 1) {
      if (wrecked && side < 0 && (i === 1 || i === 2)) continue;
      const wheel = new Mesh(new CylinderGeometry(.34, .34, .10, 10), hull);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(side * 1.62, .49, -2.68 + i * 1.05);
      model.add(wheel);
    }
  }
  batchOpaqueMeshes(model);
  return model;
}

const proxyClothes = new MeshLambertMaterial({ color: enemyColors.cloth });
const proxySkin = new MeshLambertMaterial({ color: enemyColors.wrap });
function enemyProxy() {
  const group = new Group();
  const body = new InstancedMesh(box, proxyClothes, 512);
  const head = new InstancedMesh(box, proxySkin, 512);
  body.frustumCulled = head.frustumCulled = false;
  body.count = head.count = 0;
  group.add(body, head);
  const dummy = new Object3D();
  return {
    group,
    set(index: number, target: Pick<Enemy, 'x' | 'y' | 'z' | 'yaw'>) {
      dummy.position.set(target.x, target.y + 0.72, target.z);
      dummy.rotation.y = target.yaw;
      dummy.scale.set(.47, 1.36, .29);
      dummy.updateMatrix();
      body.setMatrixAt(index, dummy.matrix);
      dummy.position.y = target.y + 1.58;
      dummy.scale.setScalar(.31);
      dummy.updateMatrix();
      head.setMatrixAt(index, dummy.matrix);
    },
    finish(count: number) {
      body.count = head.count = count;
      body.instanceMatrix.needsUpdate = head.instanceMatrix.needsUpdate = true;
    },
  };
}

function targetHealthBar() {
  const root = new Group();
  const background = new Mesh(healthBarPlane, healthBarBackground);
  const fill = new Mesh(healthBarPlane, healthBarFill);
  background.scale.set(healthBarWidth + 0.035, 0.095, 1);
  fill.scale.set(healthBarWidth, 0.06, 1);
  fill.position.z = 0.006;
  root.add(background, fill);
  root.traverse(object => object.layers.set(uiLayer));
  return { root, fill };
}

function crowdProxy() {
  const group = new Group();
  const health = new Group();
  const clothing = new MeshLambertMaterial({ name: 'bot-proxy-clothing' });
  const skin = new MeshLambertMaterial({ name: 'bot-proxy-skin' });
  const body = new InstancedMesh(box, clothing, 512);
  const head = new InstancedMesh(box, skin, 512);
  const legs = new InstancedMesh(box, clothing, 1024);
  const arms = new InstancedMesh(box, clothing, 1024);
  const rifle = new InstancedMesh(box, new MeshLambertMaterial({ name: 'bot-proxy-rifle', color: 0x363835 }), 512);
  const background = new InstancedMesh(healthBarPlane, healthBarBackground, 512);
  const fill = new InstancedMesh(healthBarPlane, new MeshBasicMaterial({ name: 'bot-proxy-health', fog: false, toneMapped: false }), 512);
  background.layers.set(uiLayer);
  fill.layers.set(uiLayer);
  group.add(body, head, legs, arms, rifle);
  health.add(background, fill);
  const meshes = [body, head, legs, arms, rifle, background, fill];
  const white = new Color();
  for (const mesh of [body, head, legs, arms, fill]) mesh.setColorAt(0, white);
  for (const mesh of meshes) {
    mesh.frustumCulled = false;
    mesh.count = 0;
  }
  const root = new Object3D(), part = new Object3D();
  let healthCount = 0;
  const matrix = new Matrix4();
  const enemy = new Color(enemyColors.cloth), friendly = new Color(friendlyColors.uniform);
  const friendlyVest = new Color(friendlyColors.vest);
  const enemyHead = new Color(enemyColors.wrap), friendlyHead = new Color(friendlyColors.helmet);
  const put = (mesh: InstancedMesh, index: number, x: number, y: number, z: number,
    width: number, height: number, depth: number, pitch = 0) => {
    part.position.set(x, y, z);
    part.rotation.set(pitch, 0, 0);
    part.scale.set(width, height, depth);
    part.updateMatrix();
    mesh.setMatrixAt(index, matrix.multiplyMatrices(root.matrix, part.matrix));
  };
  return {
    group,
    health,
    meshes,
    set(index: number, target: Enemy, pose: { x: number; y: number; z: number; yaw: number; gait: number; stride: number },
      camera: Quaternion, groundFloor?: number) {
      const bot = target.cqb!;
      const team = bot.team === 'friendly';
      const drop = .41 * bot.crouch + .62 * bot.seated + .73 * bot.divePose + .32 * bot.slidePose;
      const hip = Math.max(.17, .76 - drop);
      const backTurn = Math.atan2(Math.sin(bot.coverRestYaw - pose.yaw), Math.cos(bot.coverRestYaw - pose.yaw));
      root.position.set(pose.x, pose.y, pose.z);
      root.rotation.set(0, pose.yaw + backTurn * bot.backPose, 0);
      root.updateMatrix();
      put(body, index, 0, hip + .32, 0, .42, .57, .27);
      put(head, index, 0, hip + .76, -.08 * bot.aimPose, .30, .31, .30);
      body.setColorAt(index, team ? friendlyVest : enemy);
      head.setColorAt(index, team ? friendlyHead : enemyHead);
      for (let side = 0; side < 2; side += 1) {
        const x = side ? .12 : -.12;
        const stride = Math.sin(pose.gait + side * Math.PI) * pose.stride * (1 - bot.backPose);
        const height = Math.max(hip, .28 + bot.seated * .22);
        const pitch = stride * -.65 + bot.seated * (side ? 1.32 : .65);
        const extent = height / 2 * Math.abs(Math.cos(pitch)) + .10 * Math.abs(Math.sin(pitch));
        const center = groundFloor === undefined ? hip / 2 : Math.max(hip / 2, groundFloor - pose.y + extent);
        put(legs, index * 2 + side, x, center, stride * .14 - bot.seated * (side ? .33 : .15), .18, height, .20, pitch);
        put(arms, index * 2 + side, x * 2.25, hip + .30 + bot.aimPose * .14, -bot.aimPose * .20,
          .14, .41, .16, stride * .44 + bot.aimPose * 1.25);
        legs.setColorAt(index * 2 + side, team ? friendly : enemy);
        arms.setColorAt(index * 2 + side, team ? friendly : enemy);
      }
      put(rifle, index, .09, hip + .20 + bot.aimPose * .32, -.31, .09, .09, .53, (1 - bot.aimPose) * -.45);
      if (!team) return;
      root.position.y += hip + 1.02;
      root.quaternion.copy(camera);
      root.updateMatrix();
      const fraction = target.health.hp / target.health.maxHp;
      put(background, healthCount, 0, 0, 0, healthBarWidth + .035, .095, 1);
      put(fill, healthCount, healthBarWidth * (fraction - 1) / 2, 0, .006, healthBarWidth * fraction, .06, 1);
      fill.setColorAt(healthCount++, friendlyBarFill.color);
    },
    finish(count: number) {
      for (const mesh of meshes) {
        uploadInstances(mesh, mesh === legs || mesh === arms ? count * 2 : mesh === background || mesh === fill ? healthCount : count);
      }
      healthCount = 0;
    },
  };
}

export const detailedCqbLimit = (population: number, scoped: boolean) =>
  population < 64 ? Infinity : scoped ? 32 : population >= 160 ? 16 : 24;

function corpseModels() {
  const group = new Group();
  const rigs = new Map<string, { geometry: BufferGeometry; material: Mesh['material'] }[]>();
  const batches = new Map<string, InstancedMesh[][]>();
  const dummy = new Object3D();
  const batchSize = 128;
  let previous: readonly Corpse[] | undefined;
  let rendered = 0;

  function bake(atlas: CanvasTexture, skinTone: number) {
    const model = operative(atlas, ['akm'], false);
    model.setBotSkin(atlas, skinTone);
    model.update({
      arena: { position: { x: 0, y: 0, z: 0 } }, yaw: 0, bodyYaw: 0, gait: 0, stride: 0,
      aimPose: 0, canAim: false, cover: { attached: false, backYaw: undefined, height: 0, leanRoom: 1 },
      firstPerson: false, aimsOverCover: false, backPose: 0, coverMovePose: 0, coverRestHeight: 0, coverRestYaw: 0,
      divePose: 0, jogBlend: 0, pitch: 0, pose: 0, pronePose: 0, seatedPose: 0, slidePose: 0, sprintBlend: 0,
      turnDirection: 0, turnPhase: 0, turnWeight: 0, vaultPose: 0,
    }, { rifle: new Rifle('akm'), shotUntil: 0, time: 0 });
    model.hideWeapon();
    model.root.updateMatrixWorld(true);
    const surfaces = new Map<Mesh['material'], BufferGeometry[]>();
    model.root.traverseVisible(child => {
      if (!(child instanceof Mesh)) return;
      const geometry: BufferGeometry = child.geometry.index ? child.geometry.toNonIndexed() : child.geometry.clone();
      geometry.applyMatrix4(child.matrixWorld);
      const pieces = surfaces.get(child.material) ?? [];
      pieces.push(geometry);
      surfaces.set(child.material, pieces);
    });
    return [...surfaces].map(([material, pieces]) => {
      const geometry = mergeGeometries(pieces);
      geometry.computeBoundingBox();
      for (const piece of pieces) piece.dispose();
      return { geometry, material };
    });
  }

  return {
    group,
    update(corpses: readonly Corpse[], player: CanvasTexture, friendly: CanvasTexture, hostile: CanvasTexture) {
      if (corpses !== previous) {
        for (const entries of batches.values()) for (const batch of entries) for (const mesh of batch) mesh.dispose();
        group.clear();
        batches.clear();
        previous = corpses;
        rendered = 0;
      }
      for (; rendered < corpses.length; rendered += 1) {
        const corpse = corpses[rendered];
        const key = corpse.player ? 'player' : corpse.team;
        let rig = rigs.get(key);
        if (!rig) {
          const texture = corpse.player ? player : corpse.team === 'friendly' ? friendly : hostile;
          rig = bake(texture, corpse.team === 'friendly' ? friendlySkinTone : enemyColors.wrap);
          rigs.set(key, rig);
        }
        const entries = batches.get(key) ?? [];
        batches.set(key, entries);
        let batch = entries.at(-1);
        if (!batch || batch[0].count === batchSize) {
          batch = rig.map(({ geometry, material }) => new InstancedMesh(geometry, material, batchSize));
          for (const mesh of batch) mesh.count = 0;
          group.add(...batch);
          entries.push(batch);
        }
        const offset = Math.max(...rig.map(({ geometry }) =>
          corpse.faceUp ? geometry.boundingBox!.max.z : -geometry.boundingBox!.min.z));
        dummy.position.set(corpse.x, corpse.y + offset + .01, corpse.z);
        dummy.rotation.set(corpse.faceUp ? Math.PI / 2 : -Math.PI / 2, corpse.yaw, 0, 'YXZ');
        dummy.updateMatrix();
        for (const mesh of batch) {
          mesh.setMatrixAt(mesh.count++, dummy.matrix);
          mesh.instanceMatrix.needsUpdate = true;
          mesh.boundingSphere = null;
        }
      }
    },
  };
}

export class Rendering {
  private readonly cqb: boolean;
  private readonly botLasers = new LineSegments(new BufferGeometry(),
    new LineBasicMaterial({ color: 0x53ff65, transparent: true, opacity: .75, depthWrite: false }));
  private readonly botDebugPaths = new LineSegments(new BufferGeometry(),
    new LineBasicMaterial({ vertexColors: true, transparent: true, depthTest: false, depthWrite: false }));
  private readonly botDebugTargets = new LineSegments(new BufferGeometry(),
    new LineDashedMaterial({ vertexColors: true, transparent: true, depthTest: false, depthWrite: false, dashSize: 1.6, gapSize: .9 }));
  private readonly streetDebug = new StreetDebugOverlay();
  private botDebugVisible = false;
  private tacticalPaths = false;
  private tacticalSelection: ReadonlySet<string> = new Set();
  setTacticalSelection(selection: ReadonlySet<string>) { this.tacticalSelection = selection; }
  private tacticalVisibleSquads: ReadonlySet<number> = new Set();
  setTacticalVisibility(visibleSquads: ReadonlySet<number>) { this.tacticalVisibleSquads = visibleSquads; }
  get botDebugEnabled() { return this.botDebugVisible; }
  setTacticalPaths(enabled: boolean) {
    this.tacticalPaths = enabled;
    this.botDebugTime = -Infinity;
    this.botDebugPaths.visible = enabled || this.botDebugVisible;
    this.botDebugTargets.visible = enabled || this.botDebugVisible;
  }
  private botDebugTime = -Infinity;
  private authorityBotDebug?: ReturnType<RangeCombat['botDebugRoutes']>;
  private authorityVehicleDebug?: VehicleDebugRoute[];
  private authorityPlayerDebug?: TacticalPlayerDebug;
  private readonly debugLeaderLabels = new Group();
  private readonly debugLeaderMaterials = new Map<boolean, SpriteMaterial>();

  setAuthorityBotDebug(routes: ReturnType<RangeCombat['botDebugRoutes']>, vehicles: VehicleDebugRoute[], player?: TacticalPlayerDebug) {
    this.authorityBotDebug = routes;
    this.authorityVehicleDebug = vehicles;
    this.authorityPlayerDebug = player;
  }

  toggleBotDebug() {
    this.botDebugVisible = !this.botDebugVisible;
    this.botDebugTime = -Infinity;
    this.botDebugPaths.visible = this.botDebugVisible || this.tacticalPaths;
    this.botDebugTargets.visible = this.botDebugVisible || this.tacticalPaths;
    this.streetDebug.root.visible = this.botDebugVisible;
    this.debugLeaderLabels.visible = this.botDebugVisible;
    return this.botDebugVisible;
  }

  private drawDebugLeaders(combat: RangeCombat, time: number) {
    let count = 0;
    for (const actor of combat.targets) {
      if (!actor.cqb.isLeader || actor.health.hp <= 0 || actor.cqb.retreatExited) continue;
      const friendly = actor.cqb.team === 'friendly';
      if (this.tacticalPaths && !friendly && !this.tacticalVisibleSquads.has(actor.cqb.squadId)) continue;
      let material = this.debugLeaderMaterials.get(friendly);
      if (!material) {
        const label = document.createElement('canvas');
        label.width = 96; label.height = 40;
        const ctx = label.getContext('2d')!;
        ctx.fillStyle = '#10202aee';
        ctx.fillRect(0, 0, label.width, label.height);
        ctx.font = 'bold 26px sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = friendly ? '#88d9ff' : '#ff9f8b';
        ctx.fillText('班长', 48, 20);
        const map = new CanvasTexture(label);
        map.colorSpace = SRGBColorSpace;
        material = new SpriteMaterial({ map, depthTest: false, depthWrite: false, toneMapped: false });
        this.debugLeaderMaterials.set(friendly, material);
      }
      let label = this.debugLeaderLabels.children[count++] as Sprite | undefined;
      if (!label) {
        label = new Sprite(material);
        label.layers.set(uiLayer);
        label.renderOrder = 13;
        this.debugLeaderLabels.add(label);
      }
      label.material = material;
      const t = MathUtils.clamp((time - actor.poseAt) / actor.poseInterval, 0, 1);
      const { previous, next } = actor;
      label.position.set(MathUtils.lerp(previous.x, next.x, t),
        MathUtils.lerp(previous.y, next.y, t) + actor.boxes[1].bounds.max.y - actor.y + .75,
        MathUtils.lerp(previous.z, next.z, t));
      const scale = MathUtils.clamp(this.camera.position.distanceTo(label.position) * .019, .58, 5);
      label.scale.set(scale, scale * 40 / 96, 1);
      label.visible = true;
    }
    for (let i = count; i < this.debugLeaderLabels.children.length; i++) this.debugLeaderLabels.children[i].visible = false;
  }

  private drawBotDebug(combat: RangeCombat, crews?: Xm30Crew | readonly Xm30Crew[]) {
    if ((!this.botDebugVisible && !this.tacticalPaths) || (combat.time >= this.botDebugTime && combat.time - this.botDebugTime < .075)) return;
    this.botDebugTime = combat.time;
    const paths: number[] = [], pathColors: number[] = [];
    const targets: number[] = [], targetColors: number[] = [];
    for (const { position, team, squadId, route, strategic, contact } of this.authorityBotDebug ?? combat.botDebugRoutes()) {
      if (!this.botDebugVisible && (team !== 'friendly' || !this.tacticalSelection.has(tacticalUnitKey({ kind: 'squad', id: squadId })))) continue;
      const color = team === 'friendly' ? [.12, .65, 1] : [1, .26, .12];
      let previous = position;
      for (const waypoint of route) {
        paths.push(previous.x, previous.y + .07, previous.z, waypoint.x, waypoint.y + .07, waypoint.z);
        pathColors.push(...color, ...color);
        previous = waypoint;
      }
      if (strategic.length) {
        const quiet = color.map(channel => channel * .42);
        for (const waypoint of strategic) {
          paths.push(previous.x, previous.y + .04, previous.z, waypoint.x, waypoint.y + .04, waypoint.z);
          pathColors.push(...quiet, ...quiet);
          previous = waypoint;
        }
      }
      if (contact) {
        targets.push(position.x, position.y + 1.65, position.z, contact.x, contact.y + .25, contact.z);
        targetColors.push(...color, ...color);
      }
    }
    const vehicles = this.authorityVehicleDebug ?? ((!crews ? [] : Array.isArray(crews) ? crews : [crews]) as readonly Xm30Crew[])
      .filter(crew => !crew.vehicle.destroyed).map(crew => crew.debugRoute(combat));
    for (const vehicle of vehicles) {
      if (!this.botDebugVisible && !this.tacticalSelection.has(tacticalUnitKey({ kind: 'vehicle', id: vehicle.id }))) continue;
      const color = [.72, .94, .20];
      let from = vehicle.position;
      for (const node of vehicle.route) {
        paths.push(from.x, from.y + .12, from.z, node.x, node.y + .12, node.z);
        pathColors.push(...color, ...color);
        from = node;
      }
      for (const { from: origin, to: target } of vehicle.targets) {
        targets.push(origin.x, origin.y, origin.z, target.x, target.y, target.z);
        targetColors.push(...color, ...color);
      }
    }
    const local = this.tacticalPaths && this.authorityPlayerDebug;
    if (local && (this.botDebugVisible || this.tacticalSelection.has(tacticalUnitKey({ kind: 'player', id: 0 })))) {
      const color = [.34, .9, 1];
      let previous = local.position;
      for (const waypoint of local.route) {
        paths.push(previous.x, previous.y + .09, previous.z, waypoint.x, waypoint.y + .09, waypoint.z);
        pathColors.push(...color, ...color);
        previous = waypoint;
      }
      if (local.aim) {
        const { origin, target } = local.aim;
        targets.push(origin.x, origin.y, origin.z, target.x, target.y, target.z);
        targetColors.push(...color, ...color);
      }
    }
    for (const [line, positions, colors] of [
      [this.botDebugPaths, paths, pathColors],
      [this.botDebugTargets, targets, targetColors],
    ] as const) {
      line.geometry.dispose();
      line.geometry = new BufferGeometry();
      line.geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
      line.geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
      if (line === this.botDebugTargets) line.computeLineDistances();
    }
  }
  windowDpi?: number;
  readonly camera = new PerspectiveCamera(view.follow.fov, 1, 0.055, view.far);
  readonly renderer: WebGLRenderer | WebGPURenderer;
  readonly backendLabel: string;
  readonly backend: 'webgpu' | 'webgl2';
  private readonly legacy?: WebGLRenderer;
  private temporalSupported = false;
  private temporalPreparing = false;
  private temporalView?: string;
  private temporalVehicle?: Transport;
  private temporalFailed = false;
  onGraphicsChange?: () => void;
  get temporalStatus() {
    if (this.temporalFailed && this.settings.antialias === 'temporal') return '时域升频初始化失败，已切换到兼容抗锯齿';
    if (this.activeAntialias !== 'temporal') return '';
    return this.modernPost?.temporalReady ? '时域重建已启用' : '正在准备时域重建';
  }
  private modernPost?: ReturnType<typeof Modern.createPost>;
  static async create(canvas: HTMLCanvasElement, settings: Settings, fleet: Fleet, layout: UrbanLayout) {
    const { renderer, modern } = await createRenderBackend(canvas, settings);
    try { return new Rendering(canvas, settings, fleet, layout, renderer, modern); }
    catch (error) { renderer.dispose(); throw error; }
  }
  setFrameLoop(callback: ((now: number) => void) | null) { this.renderer.setAnimationLoop(callback); }

  watchGraphics(signal: AbortSignal, notify: Parameters<typeof watchGraphicsLifecycle>[2]) {
    watchGraphicsLifecycle(this.renderer, signal, notify);
  }
  readonly scene = new Scene();
  private readonly overlayScene = new Scene();
  readonly gpu: string;
  readonly vendor: string;
  readonly maxAnisotropy: number;
  private readonly supportedSamples: Set<number>;
  private readonly hdr: boolean;
  private readonly sun = new DirectionalLight(0xfff0d7, 2.25);
  private readonly sunDisk = new Group();
  private readonly ambient = new AmbientLight(0xe0edff, .72);
  private readonly daySky = new Color(skyColor);
  private readonly nightSky = new Color(0x03060d);
  private readonly urbanMaterials: UrbanMaterials;
  private readonly clouds: SkyClouds;
  private readonly nightPass = new NightVisionPass();
  private readonly flashlight = new SpotLight(0xffecd0, 0, 52, .43, .65, 2);
  nightVision = false;
  private readonly disabledUpperAccessories = new Set<WeaponId>();

  upperAccessoryEnabled(id: WeaponId) { return !this.disabledUpperAccessories.has(id); }

  toggleUpperAccessory(id: WeaponId) {
    if (!this.settings.attachments[id]?.flashlight) return;
    if (this.disabledUpperAccessories.has(id)) this.disabledUpperAccessories.delete(id);
    else this.disabledUpperAccessories.add(id);
  }
  private readonly sunOffset = new Vector3();
  private readonly shadowRight = new Vector3();
  private readonly shadowUp = new Vector3();
  private readonly botOcclusion = new BotOcclusion();
  private readonly pushScenery: DesertVisuals[] = [];
  private readonly pushPreviews = new Map<number, Group>();
  private occludedBots = 0;
  private botDrawMs = 0;
  private submitMs = 0;
  private readonly drawGroupByObject = new WeakMap<Object3D, string>();
  private readonly newPrograms: { id: number; pass: string; group?: string; material: string; materialUuid: string }[] = [];
  private botPhases = { filterMs: 0, occlusionBuildMs: 0, occlusionTestMs: 0, detailedMs: 0, proxyMs: 0, uploadMs: 0,
    alive: 0, candidates: 0, rangeRejected: 0, frustumRejected: 0, created: 0 };
  private measureBots = false;
  private diagnosticMode = 0;
  private shadowUpdated = false;
  get diagnosticLabel() { return ['正常', '全部简化', '隐藏BOT绘制', '关闭BOT遮挡'][this.diagnosticMode]; }
  cycleDiagnosticMode() {
    this.diagnosticMode = (this.diagnosticMode + 1) % 4;
    this.sun.shadow.needsUpdate = this.sun.castShadow;
  }
  private readonly gpuTimer: Pick<GpuTimer, 'begin' | 'clear' | 'reading' | 'sample'> & {
    end(onResolved?: (sampleId: number, at: number) => void): void; drained?: () => Promise<void>;
  };
  private readonly shadowProfiler?: ReturnType<typeof Modern.shadowProfiler>;
  benchmarkFrameId?: number;
  benchmarkViewport?: readonly [number, number];
  shadowRefreshMode: 'adaptive' | 'every-frame' | 'conditional' = 'conditional';
  private profilingGpu = false;
  private samplingGpu = false;
  private get upscaleGpuReading() {
    const timings = this.modernPost?.temporalUpscaler?.gpuTimings;
    return timings?.size ? `${Array.from(timings.values()).reduce((sum, ms) => sum + ms, 0).toFixed(2)} ms` : '无采样';
  }
  get hudGpuMs() {
    const sample = this.gpuTimer.sample;
    return (sample.ageMs ?? Infinity) < 700 ? sample.ms : null;
  }
  private shadowAt = -Infinity;
  private readonly shadowCameraPosition = new Vector3();
  private readonly shadowCameraDelta = new Vector3();
  private shadowArc = 0;
  private readonly shadowCullBox = new Box3();
  private readonly shadowCullMatrix = new Matrix4();
  private readonly culledSunGroups: Group[] = [];
  private readonly restoreSunCasters = () => {
    for (const group of this.culledSunGroups) group.visible = true;
    this.culledSunGroups.length = 0;
  };
  private readonly cullSunCasters = () => {
    const camera = this.sun.shadow.camera;
    this.desert.cullSunCasters(camera, this.culledSunGroups, this.shadowCullBox, this.shadowCullMatrix);
    for (const scenery of this.pushScenery)
      scenery.cullSunCasters(camera, this.culledSunGroups, this.shadowCullBox, this.shadowCullMatrix);
    return this.restoreSunCasters;
  };
  private readonly floorMap = floorTexture();
  private post?: { composer: EffectComposer; output: OutputPass; fxaa?: FXAAPass; sharpen?: SharpenPass };
  private deviceBox?: { width: number; height: number; dpr: number; cssWidth: number; cssHeight: number };
  private deviceWidth = 1;
  private deviceHeight = 1;
  private displayRatio = 0;
  private resizePending = false;
  private readonly observer: ResizeObserver;
  private readonly bufferLimit: { width: number; height: number };
  private readonly model = operative();
  private loadoutPreview?: { scene: Scene; camera: PerspectiveCamera; parent: Object3D };
  private readonly previewPoint = new Vector3();
  private readonly previewUpperRail = new Vector3();
  private readonly previewLowerRail = new Vector3();
  private readonly enemyTexture = new CanvasTexture(createEnemyAtlas());
  private readonly friendlyTexture = new CanvasTexture(createFriendlyAtlas());
  private readonly matchRifle = new Rifle('akm');
  private readonly matchAvatars = new Map<number, {
    actor: ReturnType<typeof operative>; nameplate: Sprite; id?: string; current?: PlayerPose;
  }>();
  private readonly enemyModels: { actor: ReturnType<typeof operative>; health: ReturnType<typeof targetHealthBar> }[] = [];
  private readonly spottedMarkers = botMarkers();
  private readonly silhouettes = enemyProxy();
  private readonly crowd = crowdProxy();
  private readonly corpses = corpseModels();
  private cqbModels = { full: 0, coarse: 0 };
  private desert: DesertVisuals;
  private flightVelocity?: { speedX: number; speedZ: number; x?: number; y?: number; z?: number };
  private readonly transportModels = new Map<Transport, Group>();
  private scoped = false;
  private readonly chasePivot = new Vector3();
  private readonly chaseTravel = new Vector3();
  private readonly chaseEnd = new Vector3();
  private chaseVehicle?: Transport;
  private chaseFraction = 1;
  private readonly enemyPose = { x: 0, y: 0, z: 0, yaw: 0, gait: 0, stride: 0 };
  private readonly impact = new Mesh(box, new MeshBasicMaterial({ color: 0xffe2a0 }));
  private readonly tracerModels: { head: Mesh; trail: Mesh; rocket?: Group }[] = [];
  private readonly blastModels: InstancedMesh[] = [];
  private readonly blastTransform = new Matrix4();
  private readonly rocketSmoke: RocketSmoke;

  async waitForInitialGpuWork() {
    if (this.backend !== 'webgpu' || !('backend' in this.renderer)) return;
    const backend = this.renderer.backend as unknown as { device?: { queue: { onSubmittedWorkDone(): Promise<void> } } };
    await backend.device?.queue.onSubmittedWorkDone();
  }
  private readonly blastGeometry = new SphereGeometry(1, 12, 8);
  private readonly anchor = new Vector3();
  private readonly eyes = new Vector3();
  private readonly barrel = new Vector3();
  private readonly visualGroups = new Map<string, Group>();
  private readonly overlayGroups = new Map<string, Group>();
  private readonly hiddenGroups = new Set<string>();
  private visibleObjects = 0;
  private shadowObjects = 0;
  private readonly drawGroups = new Map<string, number>();
  private readonly terrainDrawGroups = new Map<string, number>();

  private constructor(canvas: HTMLCanvasElement, readonly settings: Settings, private fleet: Fleet, layout: UrbanLayout, renderer: WebGLRenderer | WebGPURenderer, readonly modern?: typeof Modern) {
    this.rocketSmoke = new RocketSmoke(modern);
    this.urbanMaterials = new UrbanMaterials(1, modern);
    this.cqb = Boolean(layout);
    this.botDebugPaths.visible = this.botDebugTargets.visible = false;
    this.botDebugPaths.frustumCulled = this.botDebugTargets.frustumCulled = false;
    this.botDebugPaths.renderOrder = this.botDebugTargets.renderOrder = 12;
    this.debugLeaderLabels.visible = false;
    this.scene.add(this.streetDebug.root, this.botDebugPaths, this.botDebugTargets);
    this.botLasers.frustumCulled = this.botLasers.visible = false;
    this.scene.add(this.botLasers);
    this.renderer = renderer;
    renderer.info.autoReset = false;
    if (renderer instanceof WebGLRenderer) {
      this.legacy = renderer;
      this.backendLabel = 'WebGL 2 · 原版';
      this.backend = 'webgl2';
      this.maxAnisotropy = Math.max(1, renderer.capabilities.getMaxAnisotropy());
      const gl = renderer.getContext() as WebGL2RenderingContext;
      this.gpuTimer = new GpuTimer(gl);
      const [viewportWidth, viewportHeight] = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
      const maxAttachment = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), renderer.capabilities.maxTextureSize);
      this.bufferLimit = { width: Math.min(viewportWidth, maxAttachment), height: Math.min(viewportHeight, maxAttachment) };
      this.hdr = Boolean(gl.getExtension('EXT_color_buffer_float'));
      const colorSamples = gl.getInternalformatParameter(gl.RENDERBUFFER, this.hdr ? gl.RGBA16F : gl.RGBA8, gl.SAMPLES) as Int32Array;
      const depthSamples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, gl.SAMPLES) as Int32Array;
      // WebGL may round a requested sample count up to the nearest supported count.
      this.supportedSamples = new Set(Array.from(colorSamples).filter(samples => depthSamples.includes(samples)));
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      this.gpu = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) || '无法获取') : '无法获取';
      this.vendor = info ? String(gl.getParameter(info.UNMASKED_VENDOR_WEBGL) || '无法获取') : '无法获取';
    } else {
      const caps = modern!.capabilities(renderer);
      this.backendLabel = caps.label;
      this.backend = caps.backend;
      this.temporalSupported = caps.temporalSupported;
      this.gpu = caps.gpu;
      this.vendor = caps.vendor;
      this.maxAnisotropy = renderer.getMaxAnisotropy();
      this.bufferLimit = { width: caps.limit, height: caps.limit };
      this.supportedSamples = caps.samples;
      this.hdr = caps.hdr;
      this.gpuTimer = modern!.gpuTimer(renderer);
      if (this.backend === 'webgpu') this.shadowProfiler = modern!.shadowProfiler(renderer, this.sun.shadow.camera, this.flashlight.shadow.camera, this.scene, this.overlayScene);
    }
    this.addVisual('bot-debug-labels', this.debugLeaderLabels, true);
    this.applyTextureFiltering();
    this.scene.background = new Color(skyColor);
    this.scene.fog = new FogExp2(skyColor, 0.00039);
    this.sun.position.set(-40, 80, 53);
    const shadowCamera = this.sun.shadow.camera;
    Object.assign(shadowCamera, { near: 1, far: 480 });
    this.sun.shadow.normalBias = 0.05;
    this.sun.shadow.bias = -0.00015;
    this.scene.add(this.ambient, this.sun);
    this.flashlight.castShadow = true;
    this.flashlight.shadow.mapSize.set(512, 512);
    this.flashlight.shadow.camera.near = .05;
    this.flashlight.shadow.bias = -.0002;
    this.scene.add(this.flashlight, this.flashlight.target);
    this.camera.layers.enable(localHeadLayer);
    this.camera.layers.enable(localScopeWeaponLayer);
    const sun = new Mesh(new SphereGeometry(1, 20, 14), new MeshBasicMaterial({ color: 0xfff1a0, fog: false }));
    this.sunDisk.add(sun);
    this.sunDisk.scale.setScalar(12);
    this.scene.add(this.sunDisk, this.sun.target);
    this.renderer.shadowMap.type = PCFShadowMap;
    this.applyShadows();

    this.clouds = new SkyClouds(layout.seed ?? 'CQB', modern);
    this.addVisual('sky', this.clouds.mesh);
    this.desert = new DesertVisuals(this.floorMap, layout, this.urbanMaterials);
    this.addWrecks(layout);
    this.addVisual('desert', this.desert.root);
    if (layout.push) for (const preview of layout.push.previews) {
      if (layout.push.loaded.includes(preview.index)) continue;
      const group = new Group();
      for (const material of ['sandstone', 'concrete'] as const) {
        const cells = preview.cells.filter(c => c.material === material);
        if (!cells.length) continue;
        const mesh = new InstancedMesh(box, this.urbanMaterials.get(material, true), cells.length);
        const dummy = new Object3D();
        cells.forEach((cell, i) => { dummy.position.set(cell.x, cell.height / 2, cell.z); dummy.scale.set(cell.w, cell.height, cell.d);
          dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix); });
        mesh.computeBoundingSphere(); group.add(mesh);
      }
      this.pushPreviews.set(preview.index, group); this.addVisual('desert', group);
    }
    this.addVisual('enemy-proxies', this.silhouettes.group);
    this.addVisual('corpses', this.corpses.group);
    this.addVisual('enemies', this.crowd.group);
    this.addVisual('enemies', this.crowd.health, true);
    this.addVisual('spotted-enemies', this.spottedMarkers.group, true);
    this.addVisual('player', this.model.root);
    this.enemyTexture.magFilter = NearestFilter;
    this.enemyTexture.colorSpace = SRGBColorSpace;
    this.friendlyTexture.magFilter = this.friendlyTexture.minFilter = NearestFilter;
    this.friendlyTexture.colorSpace = SRGBColorSpace;
    this.impact.scale.setScalar(0.065);
    this.impact.visible = false;
    this.addVisual('impact', this.impact);
    this.addVisual('rocket-smoke', this.rocketSmoke.visual);
    this.applyQuality();
    this.applyAntialiasing();
    this.observer = new ResizeObserver(([entry]) => {
      const box = entry.devicePixelContentBoxSize?.[0];
      this.deviceBox = box && {
        width: box.inlineSize, height: box.blockSize, dpr: window.devicePixelRatio,
        cssWidth: canvas.clientWidth, cssHeight: canvas.clientHeight,
      };
      this.resizePending = true;
    });
    try {
      this.observer.observe(canvas, { box: 'device-pixel-content-box' });
    } catch {
      this.observer.observe(canvas);
    }
  }

  dispose() {
    for (const { nameplate } of this.matchAvatars.values()) {
      nameplate.material.map?.dispose();
      nameplate.material.dispose();
      nameplate.removeFromParent();
    }
    this.renderer.setAnimationLoop(null);
    this.observer.disconnect();
    this.stopLoadoutPreview();
    this.disposePostProcessing();
    this.sun.shadow.dispose();
    this.flashlight.shadow.dispose();
    this.gpuTimer.clear();
    this.rocketSmoke.dispose();
    this.streetDebug.dispose();
    for (const material of this.debugLeaderMaterials.values()) { material.map?.dispose(); material.dispose(); }
    this.debugLeaderLabels.clear();
    this.desert.dispose();
    for (const scenery of this.pushScenery) scenery.dispose();
    this.clouds.dispose();
    this.urbanMaterials.dispose();
    this.nightPass.dispose();
    const geometries = new Set<BufferGeometry>(), disposedMaterials = new Set<Mesh['material']>();
    const disposeObject = (object: Object3D) => {
      if (!(object instanceof Mesh || object instanceof LineSegments)) return;
      if (!geometries.has(object.geometry)) { geometries.add(object.geometry); object.geometry.dispose(); }
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if (!disposedMaterials.has(material)) { disposedMaterials.add(material); material.dispose(); }
      }
    };
    this.scene.traverse(disposeObject);
    this.overlayScene.traverse(disposeObject);
    for (const actor of [this.model, ...this.enemyModels.map(entry => entry.actor)])
      for (const weapon of actor.retainedWeapons) weapon.traverse(disposeObject);
    for (const texture of [this.floorMap, this.enemyTexture, this.friendlyTexture, this.model.texture]) texture.dispose();
    if (this.gpuTimer.drained) void this.gpuTimer.drained().then(() => this.renderer.dispose());
    else { this.renderer.dispose(); this.legacy?.forceContextLoss(); }
  }

  switchCity(fleet: Fleet, layout: UrbanLayout) {
    this.streetDebug.update(undefined, () => 0);
    const scenery = new DesertVisuals(this.floorMap, layout, this.urbanMaterials);
    this.desert.dispose();
    for (const id of ['desert', 'wrecks']) {
      const group = this.visualGroups.get(id);
      if (!group) continue;
      group.traverse(child => {
        if (!(child instanceof Mesh)) return;
        child.geometry.dispose();
        (Array.isArray(child.material) ? child.material : [child.material]).forEach(material => material.dispose());
      });
      group.clear();
    }
    this.desert = scenery;
    this.fleet = fleet;
    this.sun.shadow.needsUpdate = true;
    this.addVisual('desert', scenery.root);
    this.addWrecks(layout);
  }

  preparePushChunk(layout: UrbanLayout, proxyBuildings?: UrbanLayout['architecture'], geometry?: PackedStreet) {
    const scenery = new DesertVisuals(this.floorMap, layout, this.urbanMaterials, true, proxyBuildings, geometry);
    this.trackVisual('desert', scenery.root);
    return scenery;
  }

  preparePushOcclusion(index: number, solids: UrbanLayout['solids']) {
    this.botOcclusion.preparePushIndex(index, solids);
    if (index < 0) this.botOcclusion.activatePushIndex(index);
  }

  commitPushChunk(index: number, layout: UrbanLayout, sections: readonly DesertVisuals[]) {
    const preview = this.pushPreviews.get(index);
    for (const scenery of sections) {
      this.pushScenery.push(scenery);
      this.visualGroups.get('desert')!.add(scenery.root);
    }
    preview?.traverse(child => { if (child instanceof InstancedMesh) child.dispose(); });
    preview?.removeFromParent();
    this.pushPreviews.delete(index);
    this.botOcclusion.activatePushIndex(index);
    this.desert.appendLights(layout);
    this.sun.shadow.needsUpdate = true;
  }

  private addWrecks(layout?: UrbanLayout) {
    if (layout) {
      const ground = (x: number, z: number) => layout.terrain ? cityGround(layout.terrain, x, z) : 0;
      for (const { x, z, yaw, kind = 'aav7' } of layout.wrecks) {
        const wreck = transportMesh(kind, true);
        const pose = chassisPose(x, z, yaw, ground, kind);
        wreck.position.set(x, pose.y, z);
        wreck.quaternion.copy(pose.rotation);
        this.addVisual('wrecks', wreck);
      }
    }
  }

  private addVisual(groupId: string, object: Object3D, overlay = false) {
    // Native WebGL keeps its direct overlay draw. The modern pipeline composites a separate scene.
    const separate = overlay && !this.legacy;
    const groups = separate ? this.overlayGroups : this.visualGroups;
    const scene = separate ? this.overlayScene : this.scene;
    let group = groups.get(groupId);
    if (!group) {
      group = new Group();
      group.visible = !this.hiddenGroups.has(groupId);
      groups.set(groupId, group);
      scene.add(group);
    }
    this.trackVisual(groupId, object);
    group.add(object);
  }

  private trackVisual(groupId: string, object: Object3D) {
    object.traverse(child => {
      this.drawGroupByObject.set(child, groupId);
      if (child instanceof Mesh || child instanceof Points || child instanceof Sprite) {
        let terrainLayer: string | undefined;
        if (groupId === 'desert') for (let node: Object3D | null = child; node; node = node.parent) {
          if (!node.name.startsWith('terrain:')) continue;
          terrainLayer = node.name.slice('terrain:'.length);
          break;
        }
        let shadowPass = false;
        child.onBeforeRender = () => {
          if (!this.profilingGpu || shadowPass || child instanceof InstancedMesh && child.count === 0) return;
          this.visibleObjects++;
          this.drawGroups.set(groupId, (this.drawGroups.get(groupId) ?? 0) + 1);
          if (terrainLayer) this.terrainDrawGroups.set(terrainLayer, (this.terrainDrawGroups.get(terrainLayer) ?? 0) + 1);
        };
        child.onBeforeShadow = () => {
          shadowPass = true;
          if (this.profilingGpu && (!(child instanceof InstancedMesh) || child.count > 0)) this.shadowObjects++;
        };
        child.onAfterShadow = () => { shadowPass = false; };
      }
    });
  }

  setSkin(id: SkinId) {
    return this.model.setSkin(id);
  }

  startLoadoutPreview() {
    if (this.loadoutPreview) return;
    const scene = new Scene();
    scene.background = new Color(0x192523);
    const camera = new PerspectiveCamera(37, 1, .05, 20);
    camera.layers.enable(localHeadLayer);
    camera.layers.enable(localScopeWeaponLayer);
    camera.position.set(.04, 1.11, -3.45);
    camera.lookAt(0, .99, 0);
    const key = new DirectionalLight(0xffe6c0, 2.35);
    key.position.set(-2.4, 3.2, -4);
    const fill = new DirectionalLight(0x9ff1e2, 1.65);
    fill.position.set(2, 2.5, 2.7);
    const base = new Mesh(new CylinderGeometry(.65, .76, .075, 40),
      new MeshStandardMaterial({ color: 0x3f514b, roughness: .95 }));
    base.position.y = -.038;
    const parent = this.model.root.parent!;
    this.model.root.visible = true;
    scene.add(this.model.root, base, key, fill, new AmbientLight(0xe8fff2, 1.25));
    this.loadoutPreview = { scene, camera, parent };
    this.resize();
  }

  drawLoadoutPreview(rifle: Rifle, armed: boolean, time: number, dt: number, gaze: { yaw: number; pitch: number }) {
    const preview = this.loadoutPreview;
    if (!preview) return undefined;
    const { clientWidth: width, clientHeight: height } = this.renderer.domElement;
    if (!width || !height) return undefined;
    if (this.resizePending || this.displayRatio !== window.devicePixelRatio) this.resize();
    preview.camera.aspect = width / height;
    preview.camera.updateProjectionMatrix();
    this.model.update({
      arena: { position: { x: 0, y: 0, z: 0 } }, yaw: 0, bodyYaw: 0, gait: 0, stride: 0,
      aimPose: 0, canAim: false, cover: { attached: false, backYaw: undefined, height: 0, leanRoom: 1 },
      firstPerson: false, aimsOverCover: false, backPose: 0, coverMovePose: 0, coverRestHeight: 0, coverRestYaw: 0,
      divePose: 0, jogBlend: 0, pitch: 0, pose: 0, pronePose: 0, seatedPose: 0, slidePose: 0, sprintBlend: 0,
      turnDirection: 0, turnPhase: 0, turnWeight: 0, vaultPose: 0,
    }, { rifle, armed, time, shotUntil: 0 }, dt, undefined, undefined, this.settings.optics[rifle.id], gaze, this.settings.attachments[rifle.id]);
    this.renderer.info.reset();
    this.renderer.setRenderTarget(null);
    this.renderer.render(preview.scene, preview.camera);
    return {
      optic: this.model.sightPoint(this.previewPoint)?.project(preview.camera),
      upper: this.model.railPoint(rifle.id, 'upper', this.previewUpperRail)?.project(preview.camera),
      lower: this.model.railPoint(rifle.id, 'lower', this.previewLowerRail)?.project(preview.camera),
    };
  }

  stopLoadoutPreview() {
    if (!this.loadoutPreview) return;
    this.resetTemporalHistory();
    this.loadoutPreview.parent.add(this.model.root);
    this.loadoutPreview.scene.traverse(object => {
      if (object instanceof Mesh) {
        object.geometry.dispose();
        (object.material as MeshStandardMaterial).dispose();
      }
    });
    this.loadoutPreview = undefined;
    this.resizePending = true;
  }

  get activeAnisotropy() {
    const limit = Math.min(this.settings.anisotropy, this.maxAnisotropy);
    return textureFilters.reduce((active, value) => value <= limit ? value : active, 1);
  }

  applyTextureFiltering() {
    this.floorMap.anisotropy = this.activeAnisotropy;
    this.floorMap.needsUpdate = true;
    this.urbanMaterials.filtering(this.activeAnisotropy);
  }

  supportsAntialias(mode: AntialiasMode) {
    if (mode === 'temporal') return this.temporalSupported && !this.temporalFailed;
    return msaaSamples[mode] === 0 || this.supportedSamples.has(msaaSamples[mode]);
  }

  get activeAntialias(): AntialiasMode {
    const mode = this.settings.antialias;
    if (this.supportsAntialias(mode)) return mode;
    return this.supportsAntialias('msaa2') ? 'msaa2' : 'fxaa';
  }

  private disposePostProcessing() {
    this.modernPost?.dispose();
    this.modernPost = undefined;
    this.temporalPreparing = false;
    if (this.post) {
      this.post.fxaa?.dispose();
      this.post.sharpen?.dispose();
      this.post.output.dispose();
      this.post.composer.dispose();
      this.post = undefined;
    }
  }

  applyAntialiasing() {
    this.disposePostProcessing();
    const mode = this.activeAntialias;
    if (this.modern && !this.legacy) {
      this.modernPost = this.modern.createPost(this.renderer as WebGPURenderer, this.scene, this.overlayScene, this.camera, mode, this.settings.sharpen, this.hdr, uiLayer, {
        ambientOcclusion: this.backend === 'webgpu' && this.settings.ambientOcclusion,
        bloom: this.backend === 'webgpu' && this.settings.bloom,
      });
      this.resize();
      return;
    }
    {
      const target = new WebGLRenderTarget(1, 1, {
        type: this.hdr ? HalfFloatType : UnsignedByteType,
        samples: msaaSamples[mode], resolveDepthBuffer: false,
      });
      const composer = new EffectComposer(this.legacy!, target);
      const output = new OutputPass();
      const fxaa = mode === 'fxaa' ? new FXAAPass() : undefined;
      const sharpen = this.settings.sharpen ? new SharpenPass() : undefined;
      composer.addPass(new RenderPass(this.scene, this.camera));
      composer.addPass(this.nightPass);
      composer.addPass(output);
      if (fxaa) composer.addPass(fxaa);
      if (sharpen) composer.addPass(sharpen);
      this.post = { composer, output, fxaa, sharpen };
    }
    this.resize();
  }

  applyShadows() {
    const size = Math.min(shadowSizes[this.settings.shadows], this.bufferLimit.width);
    const shadow = this.sun.shadow;
    this.renderer.shadowMap.enabled = this.sun.castShadow = size > 0;
    shadow.autoUpdate = false;
    shadow.needsUpdate = size > 0;
    const extent = this.settings.shadows === 'high' ? 54 : 44;
    Object.assign(shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent });
    shadow.camera.updateProjectionMatrix();
    if (size && shadow.mapSize.x === size) return;
    shadow.dispose();
    shadow.map = null;
    if (size) shadow.mapSize.setScalar(size);
  }

  // A future visibility pass can submit only groups proven fully occluded.
  setOccludedGroups(groups: ReadonlySet<string>) {
    for (const id of this.hiddenGroups) {
      if (!groups.has(id)) {
        for (const groups of [this.visualGroups, this.overlayGroups]) {
          const group = groups.get(id);
          if (group) group.visible = true;
        }
        this.hiddenGroups.delete(id);
      }
    }
    for (const id of groups) {
      this.hiddenGroups.add(id);
      for (const visualGroups of [this.visualGroups, this.overlayGroups]) {
        const group = visualGroups.get(id);
        if (group) group.visible = false;
      }
    }
  }

  private prepareTemporal() {
    const post = this.modernPost;
    const instance = post?.temporalUpscaler;
    if (!instance || this.temporalPreparing) return;
    this.temporalPreparing = true;
    void instance.prepare().then(() => {
      if (this.modernPost === post) this.onGraphicsChange?.();
    }, error => {
      if (this.modernPost !== post) return;
      console.warn('Temporal upscaler failed to initialize', error);
      this.temporalFailed = true;
      this.applyAntialiasing();
      this.onGraphicsChange?.();
    });
  }

  resetTemporalHistory() { this.modernPost?.resetHistory(); }

  setFlightVelocity(velocity?: { speedX: number; speedZ: number; x?: number; y?: number; z?: number }) {
    if (Boolean(velocity) !== Boolean(this.flightVelocity)) this.desert.regional?.resetObserver();
    this.flightVelocity = velocity;
  }

  applyQuality() {
    this.resize();
  }

  resize() {
    const canvas = this.renderer.domElement;
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) {
      this.resizePending = true;
      return;
    }
    this.resizePending = false;
    this.displayRatio = window.devicePixelRatio || 1;
    const box = this.deviceBox;
    const exact = box && box.cssWidth === width && box.cssHeight === height && box.dpr === this.displayRatio;
    this.deviceWidth = this.benchmarkViewport?.[0] ?? Math.max(1, exact ? box.width : Math.round(width * this.displayRatio));
    this.deviceHeight = this.benchmarkViewport?.[1] ?? Math.max(1, exact ? box.height : Math.round(height * this.displayRatio));
    const scale = Math.min(this.activeAntialias === 'temporal' ? 1 : this.settings.scale, this.bufferLimit.width / this.deviceWidth,
      this.bufferLimit.height / this.deviceHeight);
    const bufferWidth = Math.max(1, Math.round(this.deviceWidth * scale));
    const bufferHeight = Math.max(1, Math.round(this.deviceHeight * scale));
    this.renderer.setSize(bufferWidth, bufferHeight, false);
    this.post?.composer.setSize(bufferWidth, bufferHeight);
    this.modernPost?.setRenderScale(this.settings.scale);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  updateCamera(player: Player, combat: RangeCombat, dt: number, scope = 0, alpha = 1,
    spectator?: { position: Vector3; yaw: number; pitch: number; fov?: number; flight?: boolean;
      quaternion?: { x: number; y: number; z: number; w: number } }, predictedRecoil = 0) {
    if (this.resizePending || (window.devicePixelRatio || 1) !== this.displayRatio) this.resize();
    const optic = this.settings.optics[combat.rifle.id];
    const magnification = optics[optic].magnification;
    if (!combat.armed || !player.firstPerson || magnification === 1) scope = 0;
    this.scoped = scope >= 0.48;
    const vehicle = this.fleet.occupied;
    const gunSight = vehicle?.gunnery && !vehicle.gunnerLocked;
    const viewKey = spectator ? spectator.flight ? 'flight:' + spectator.fov : spectator.fov ? 'tactical' : 'spectator' : vehicle
      ? gunSight ? 'sight:' + vehicle.selectedGun + ':' + vehicle.scopePower : 'chase'
      : player.firstPerson ? 'first-person' : 'third-person';
    if (viewKey !== this.temporalView || vehicle !== this.temporalVehicle) {
      this.resetTemporalHistory();
      this.temporalView = viewKey;
      this.temporalVehicle = vehicle;
    }
    this.model.root.visible = !vehicle && (!spectator || Boolean(spectator.fov));
    const height = spectator?.fov ? spectator.position.y - player.arena.ground(spectator.position.x, spectator.position.z) : 0;
    const near = MathUtils.clamp(height * .004, .055, 1.1);
    if (this.camera.near !== near) {
      this.camera.near = near;
      this.camera.updateProjectionMatrix();
    }
    if (spectator) {
      this.scoped = false;
      this.camera.layers.enable(localHeadLayer);
      this.camera.layers.enable(localScopeWeaponLayer);
      this.camera.position.copy(spectator.position);
      const q = spectator.quaternion;
      if (q) this.camera.quaternion.set(q.x, q.y, q.z, q.w);
      else this.camera.rotation.set(spectator.pitch, spectator.yaw, 0, 'YXZ');
      this.camera.fov = spectator.fov ?? view.follow.fov;
      this.camera.updateProjectionMatrix();
      if (spectator.fov && !spectator.flight && !vehicle) {
        this.model.update(player, combat, dt, undefined, undefined, optic, undefined, this.settings.attachments[combat.rifle.id]);
      }
      return;
    }
    if (vehicle) {
      player.arena.setPlayerHead();
      if (vehicle.gunnery && !vehicle.gunnerLocked) {
        vehicleGunOrigin(vehicle, vehicle.selectedGun, this.camera.position);
        const gun = vehicle.crew[vehicle.selectedGun];
        const yaw = vehicle.cameraYaw + gun.recoilYaw, pitch = vehicle.cameraPitch + gun.recoil;
        this.chaseEnd.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
        const reach = vehicle.selectedGun ? 1.2 : 3;
        this.anchor.copy(this.chaseEnd).multiplyScalar(reach);
        const fraction = player.arena.cameraFraction(this.camera.position, this.anchor, vehicle.collider.handle);
        this.camera.position.addScaledVector(this.anchor, fraction);
        this.camera.lookAt(this.chaseEnd.add(this.camera.position));
        this.camera.fov = MathUtils.radToDeg(2 * Math.atan(Math.tan(MathUtils.degToRad(view.follow.fov / 2)) / vehicle.scopePower));
        this.camera.updateProjectionMatrix();
        this.scoped = true;
        return;
      }
      if (this.chaseVehicle !== vehicle) this.chaseFraction = 1;
      this.chaseVehicle = vehicle;
      const { x, z } = vehicle.pose(alpha);
      const yaw = vehicle.cameraYaw, pitch = vehicle.cameraPitch;
      const groundY = player.arena.botGround;
      const pivot = this.chasePivot.set(x, groundY(x, z) + vehicleSpecs[vehicle.kind].cameraHeight, z);
      const radius = 13 * Math.cos(pitch);
      const offset = this.chaseTravel.set(Math.sin(yaw) * radius, 13 * Math.sin(pitch), Math.cos(yaw) * radius);
      const ground = groundY(x + offset.x, z + offset.z) + 2.0;
      offset.y = Math.max(offset.y, ground - pivot.y);
      // Lift the orbit ray over the uphill shoulder before sweeping for walls and other vehicles.
      for (const sample of [.2, .4, .6, .8]) {
        const floor = groundY(x + offset.x * sample, z + offset.z * sample) + .55;
        offset.y = Math.max(offset.y, (floor - pivot.y) / sample);
      }
      const clear = player.arena.cameraFraction(pivot, offset, vehicle.collider.handle);
      this.chaseFraction = Math.min(clear, MathUtils.damp(this.chaseFraction, clear, 9, dt));
      this.chaseEnd.copy(pivot).addScaledVector(offset, this.chaseFraction);
      this.camera.position.copy(this.chaseEnd);
      this.camera.lookAt(pivot);
      if (vehicle.kind === 'xm30' && !vehicle.gunnerLocked) {
        const sight = this.camera.getWorldDirection(this.anchor);
        const hit = player.arena.shotDistance(pivot, sight, 1000, vehicle.collider.handle);
        vehicle.chaseAim.copy(pivot).addScaledVector(sight, hit ?? 1000);
        vehicle.hasChaseAim = true;
      }
      this.camera.fov = view.follow.fov;
      this.camera.updateProjectionMatrix();
      return;
    }
    this.chaseVehicle = undefined;
    player.updateRoofLean(dt);
    this.model.update(player, combat, dt, this.camera.position, eyes => {
      player.updateCamera(this.camera, dt, combat.rifle.recoil + predictedRecoil, eyes, combat.rifle.recoilYaw, scope, magnification);
      return this.camera;
    }, optic, undefined, this.settings.attachments[combat.rifle.id], (camera, point) => {
      camera.getWorldDirection(this.chaseTravel);
      combat.reticlePoint(player.arena, camera.position, this.chaseTravel, point);
    });
    player.arena.setPlayerHead(this.model.headPosition(this.eyes));
    if (player.atEyeView) this.camera.layers.disable(localHeadLayer);
    else this.camera.layers.enable(localHeadLayer);
    if (scope >= 0.86) this.camera.layers.disable(localScopeWeaponLayer);
    else this.camera.layers.enable(localScopeWeaponLayer);
  }

  aimRay(player: Player, origin: Vector3, direction: Vector3, spreadX = 0, spreadY = 0) {
    if (player.atEyeView && this.model.sightRay(origin, direction, spreadX, spreadY)) return;
    origin.copy(this.camera.position);
    direction.set(spreadX, spreadY, -1).normalize().applyQuaternion(this.camera.quaternion);
  }

  barrelRay(origin: Vector3, direction: Vector3) {
    this.model.barrelRay(origin, direction);
  }

  playerHead(out: Vector3) { return this.model.headPosition(out); }

  setFlashlight(origin?: Vector3, direction?: Vector3) {
    this.flashlight.visible = Boolean(origin && direction);
    if (!origin || !direction) return;
    this.flashlight.position.copy(origin);
    this.flashlight.target.position.copy(origin).addScaledVector(direction, 20);
    this.flashlight.intensity = 1200;
  }

  shotPose(player: Player, muzzle: Vector3, origin: Vector3, direction: Vector3, spreadX: number, spreadY: number) {
    this.unobstructedShotPose(player, this.anchor, muzzle, origin, direction, spreadX, spreadY);
    resolveMuzzleClearance(player.arena, this.anchor, muzzle, origin, direction, this.barrel);
  }

  unobstructedShotPose(player: Player, anchor: Vector3, muzzle: Vector3, origin: Vector3, direction: Vector3,
    spreadX: number, spreadY: number) {
    if (player.atEyeView) {
      this.aimRay(player, origin, direction, spreadX, spreadY);
      this.model.muzzlePosition(muzzle);
    } else {
      this.model.barrelRay(muzzle, direction);
      this.barrel.crossVectors(direction, this.camera.up).normalize();
      anchor.crossVectors(this.barrel, direction);
      direction.addScaledVector(this.barrel, spreadX).addScaledVector(anchor, spreadY).normalize();
      origin.copy(muzzle);
    }
    if (player.atEyeView) anchor.copy(this.camera.position);
    else this.model.weaponAnchor(anchor);
  }

  private drawTracers(combat: RangeCombat, alpha: number) {
    for (let index = 0; index < combat.projectiles.length; index += 1) {
      const projectile = combat.projectiles[index];
      let model = this.tracerModels[index];
      if (!model) {
        model = { head: new Mesh(box, bulletMaterial), trail: new Mesh(box, trailMaterial) };
        model.head.scale.set(0.042, 0.042, 0.36);
        this.addVisual('tracers', model.head);
        this.addVisual('tracers', model.trail);
        this.tracerModels.push(model);
      }
      const flying = projectile.stoppedAt === null;
      model.head.position.copy(projectile.previous).lerp(projectile.position, flying ? alpha : 1);
      model.head.quaternion.setFromUnitVectors(axis, projectile.direction);
      model.head.visible = flying && projectile.id !== 'rpg7';
      if (projectile.id === 'rpg7' && !model.rocket) {
        model.rocket = rocketModel();
        this.addVisual('tracers', model.rocket);
      }
      if (model.rocket) {
        model.rocket.visible = flying && projectile.id === 'rpg7';
        model.rocket.position.copy(model.head.position);
        this.barrel.subVectors(projectile.previous, projectile.position);
        if (this.barrel.lengthSq() < 1e-8) this.barrel.copy(projectile.direction).negate();
        model.rocket.quaternion.setFromUnitVectors(axis, this.barrel.normalize());
      }
      const age = combat.time - (projectile.stoppedAt ?? combat.time);
      const spec = projectile.id ? battleWeapons[projectile.id] : weapon;
      const length = Math.min(spec.trailLength, model.head.position.distanceTo(projectile.start))
        * Math.max(0, 1 - age / 0.065);
      model.trail.visible = length > 0.02;
      model.trail.position.copy(model.head.position).addScaledVector(projectile.direction, -length / 2);
      model.trail.quaternion.copy(model.head.quaternion);
      model.trail.scale.set(0.018, 0.018, length);
    }
    for (let index = combat.projectiles.length; index < this.tracerModels.length; index += 1) {
      this.tracerModels[index].head.visible = this.tracerModels[index].trail.visible = false;
      const rocket = this.tracerModels[index].rocket;
      if (rocket) rocket.visible = false;
    }
    for (const flash of this.blastModels) if (flash) flash.count = 0;
    for (const blast of combat.blasts) {
      const life = MathUtils.clamp((blast.until - combat.time) / 0.38, 0, 1);
      const index = Math.round(life * blastOpacitySteps) - 1;
      if (index < 0) continue;
      let flash = this.blastModels[index] ?? this.createBlastBatch(index);
      if (flash.count >= flash.instanceMatrix.count) {
        const previous = flash;
        flash = this.createBlastBatch(index, previous.instanceMatrix.count * 2, previous.material as MeshBasicMaterial);
        flash.instanceMatrix.array.set(previous.instanceMatrix.array);
        flash.count = previous.count;
        previous.removeFromParent();
        previous.dispose();
      }
      const size = 0.35 + (1 - life) * 4.2;
      this.blastTransform.makeScale(size, size, size).setPosition(blast.position);
      flash.setMatrixAt(flash.count++, this.blastTransform);
    }
    for (const flash of this.blastModels) {
      if (!flash) continue;
      flash.visible = flash.count > 0;
      if (flash.visible) flash.instanceMatrix.needsUpdate = true;
    }
  }

  private createBlastBatch(index: number, capacity = 64, material = new MeshBasicMaterial({
    color: 0xff992c, transparent: true, depthWrite: false, opacity: (index + 1) * .66 / blastOpacitySteps,
  })) {
    const batch = new InstancedMesh(this.blastGeometry, material, capacity);
    batch.instanceMatrix.setUsage(DynamicDrawUsage);
    batch.count = 0;
    batch.visible = false;
    batch.frustumCulled = false;
    this.addVisual('explosions', batch);
    this.blastModels[index] = batch;
    return batch;
  }

  private readonly grenadeModels: Group[] = [];
  private playerLaser?: LineSegments;
  private grenadeArc?: LineSegments;

  setGrenadePreview(points?: readonly Vector3[]) {
    if (!points || points.length < 2) {
      if (this.grenadeArc) this.grenadeArc.visible = false;
      return;
    }
    if (!this.grenadeArc) {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(new Float32Array(3 * 640), 3));
      this.grenadeArc = new LineSegments(geometry, new LineBasicMaterial({
        color: 0xd3f7bd, transparent: true, opacity: .64, depthWrite: false,
      }));
      this.grenadeArc.frustumCulled = false;
      this.addVisual('grenade-preview', this.grenadeArc);
    }
    const positions = this.grenadeArc.geometry.getAttribute('position');
    const count = Math.min(points.length - 1, positions.count / 2);
    for (let i = 0; i < count; i++) {
      positions.setXYZ(i * 2, points[i].x, points[i].y, points[i].z);
      positions.setXYZ(i * 2 + 1, points[i + 1].x, points[i + 1].y, points[i + 1].z);
    }
    positions.needsUpdate = true;
    this.grenadeArc.geometry.setDrawRange(0, count * 2);
    this.grenadeArc.visible = true;
  }

  setPlayerLaser(start?: Vector3, end?: Vector3) {
    if (!start || !end) {
      if (this.playerLaser) this.playerLaser.visible = false;
      return;
    }
    if (!this.playerLaser) {
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(new Float32Array(6), 3));
      this.playerLaser = new LineSegments(geometry, new LineBasicMaterial({ color: 0xff2020, toneMapped: false }));
      this.playerLaser.frustumCulled = false;
      this.addVisual('player-laser', this.playerLaser);
    }
    const points = this.playerLaser.geometry.getAttribute('position');
    points.setXYZ(0, start.x, start.y, start.z);
    points.setXYZ(1, end.x, end.y, end.z);
    points.needsUpdate = true;
    this.playerLaser.visible = true;
  }

  draw(combat: RangeCombat, alpha: number, dt: number, arena: Arena, crew?: Xm30Crew | readonly Xm30Crew[],
    profileGpu = false, tracePrograms = false, sampleGpu = profileGpu, frameBudget?: FrameBudget) {
    this.measureBots = profileGpu;
    for (const [index, grenade] of combat.grenades.entries()) {
      let model = this.grenadeModels[index];
      if (!model) {
        model = fragMesh();
        this.grenadeModels.push(model);
        this.addVisual('grenades', model);
      }
      model.visible = true;
      model.position.lerpVectors(grenade.previous, grenade.position, alpha);
    }
    for (let index = combat.grenades.length; index < this.grenadeModels.length; index++) {
      this.grenadeModels[index].visible = false;
    }
    const { arc, elevation, daylight } = daylightAt(combat.environmentTime);
    this.nightPass.enabled = this.nightVision;
    this.nightPass.uniforms.time.value = combat.time;
    (this.scene.background as Color).copy(this.nightSky).lerp(this.daySky, daylight);
    this.scene.fog!.color.copy(this.scene.background as Color);
    const regional = this.desert.regional !== undefined;
    const highView = regional && this.camera.position.y >= 90;
    const far = highView ? 96000 : regional ? 16000 : view.far;
    if (this.camera.far !== far) {
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
    (this.scene.fog as FogExp2).density = regional
      ? MathUtils.lerp(.00023, .000028, MathUtils.smoothstep(this.camera.position.y, 18, 550)) : .00039;
    this.ambient.intensity = MathUtils.lerp(arena.layout.plannedGround?.fixedRegion?.night ? .052 : .022, .72, daylight);
    this.sunDisk.visible = elevation > -.02;
    this.clouds.update(this.camera, this.desert.origin, combat.environmentTime, daylight);
    this.sunOffset.set(Math.cos(arc) * 205, Math.sin(arc) * 205 + 6, -32);
    this.sun.target.position.copy(this.camera.position);
    const shadow = this.sun.shadow;
    if (daylight === 0) {
      // Keep the light and shader layout stable, but skip the invisible sun pass.
      shadow.needsUpdate = false;
      this.shadowAt = -Infinity;
    } else if (this.sun.castShadow) {
      const time = combat.time + alpha * controls.fixedStep;
      const right = this.shadowRight.set(this.sunOffset.z, 0, -this.sunOffset.x).normalize();
      const up = this.shadowUp.crossVectors(this.sunOffset, right).normalize();
      const conditional = this.backend === 'webgpu' && this.shadowRefreshMode === 'conditional';
      const angularChange = conditional && Math.cos(arc - this.shadowArc) < Math.cos(MathUtils.degToRad(.5));
      const delta = this.shadowCameraDelta.subVectors(this.camera.position, this.shadowCameraPosition);
      const coverageChange = conditional
        ? Math.abs(delta.dot(right)) > shadow.camera.right * .08
          || Math.abs(delta.dot(up)) > shadow.camera.top * .08 || delta.lengthSq() > 64
        : delta.lengthSq() > 16;
      if (this.shadowRefreshMode === 'every-frame' || shadow.needsUpdate || time < this.shadowAt || time - this.shadowAt >= 1 / (frameBudget?.scenicShadowHz ?? 24)
        || angularChange || coverageChange) {
        shadow.needsUpdate = true;
        this.shadowAt = time;
        this.shadowArc = arc;
        this.shadowCameraPosition.copy(this.camera.position);
      }
      const texel = (shadow.camera.right - shadow.camera.left) / shadow.mapSize.x;
      for (const axis of [right, up]) {
        const projection = axis.dot(this.sun.target.position);
        this.sun.target.position.addScaledVector(axis, Math.round(projection / texel) * texel - projection);
      }
    }
    this.sun.position.copy(this.sun.target.position).add(this.sunOffset);
    this.sunDisk.position.copy(this.camera.position).addScaledVector(this.sunOffset, 5);
    this.sun.intensity = (2.4 + 2.5 * Math.max(0, elevation)) * daylight;
    this.drawTracers(combat, alpha);
    this.rocketSmoke.update(combat, this.renderer.domElement.height);
    for (const [vehicle, model] of this.transportModels) {
      if (this.fleet.vehicles.includes(vehicle)) continue;
      model.removeFromParent();
      this.transportModels.delete(vehicle);
    }
    for (const vehicle of this.fleet.vehicles) {
      let model = this.transportModels.get(vehicle);
      if (!model) {
        model = transportMesh(vehicle.kind);
        this.transportModels.set(vehicle, model);
        this.addVisual('transport', model);
      }
      const { x, z, yaw } = vehicle.pose(alpha);
      const { y, rotation } = chassisPose(x, z, yaw, (x, z) => vehicle.ground(x, z), vehicle.kind);
      model.position.set(x, y, z);
      model.quaternion.copy(rotation);
      if (vehicle.kind === 'xm30') {
        model.getObjectByName('xm30-turret')!.rotation.y = vehicle.crew[0].yaw - yaw;
        model.getObjectByName('xm30-cannon')!.rotation.x = vehicle.crew[0].pitch;
        model.getObjectByName('xm30-station')!.rotation.y = vehicle.crew[1].yaw - yaw;
        model.getObjectByName('xm30-secondary')!.rotation.x = vehicle.crew[1].pitch;
      }
    }
    const plannedBattle = Boolean(arena.layout.plannedGround);
    const occupiedTiles = arena.layout.push || plannedBattle ? new Set<string>() : undefined;
    if (occupiedTiles) {
      if (plannedBattle) {
        const objective = combat.pushRound?.point ?? combat.checkpoint?.point;
        for (const point of objective ? [arena.position, objective] : [arena.position])
          for (const dx of [-streetCellSize, 0, streetCellSize]) for (const dz of [-streetCellSize, 0, streetCellSize])
            occupiedTiles.add(streetCell(point.x + dx, point.z + dz));
      }
      for (const bot of combat.targets) {
        if (bot.health.hp > 0 && !bot.cqb.retreatExited && (plannedBattle || bot.moving || bot.shotUntil > combat.time))
          occupiedTiles.add(streetCell(bot.x, bot.z));
      }
      for (const player of combat.remotePlayers) occupiedTiles.add(streetCell(player.x, player.z));
      for (const vehicle of this.fleet.vehicles) if (!vehicle.destroyed && (plannedBattle || vehicle.occupied || Math.abs(vehicle.speed) > .2))
        occupiedTiles.add(streetCell(vehicle.x, vehicle.z));
    }
    this.urbanMaterials.updateNight(daylight);
    this.desert.update(this.camera, daylight, this.settings.lightingDistance, dt, frameBudget, occupiedTiles, this.flightVelocity);
    for (const scenery of this.pushScenery) scenery.update(this.camera, daylight, this.settings.lightingDistance, dt, frameBudget, occupiedTiles);
    this.shadowUpdated = this.sun.castShadow && this.sun.shadow.needsUpdate;
    const botDrawStart = performance.now();
    this.drawEnemies(combat, combat.time + alpha * controls.fixedStep, dt, arena);
    this.botDrawMs = performance.now() - botDrawStart;
    this.corpses.update(combat.corpses, this.model.texture, this.friendlyTexture, this.enemyTexture);
    if (this.botDebugVisible) {
      this.streetDebug.update(combat.streetDebugSegments, arena.botGround);
      this.drawDebugLeaders(combat, combat.time + alpha * controls.fixedStep);
    }
    this.drawBotDebug(combat, crew);
    this.impact.visible = combat.impact !== null && combat.time < combat.impactUntil;
    if (combat.impact) this.impact.position.copy(combat.impact);
    this.visibleObjects = 0;
    this.shadowObjects = 0;
    this.drawGroups.clear();
    this.terrainDrawGroups.clear();
    this.newPrograms.length = 0;
    this.renderer.info.reset();
    const submitStart = performance.now();
    const legacy = this.legacy;
    const renderBufferDirect = legacy?.renderBufferDirect;
    if (tracePrograms && legacy && renderBufferDirect) {
      legacy.renderBufferDirect = (...args) => {
        const programs = legacy.info.programs;
        const before = programs?.length ?? 0;
        renderBufferDirect.call(legacy, ...args);
        if (!programs || programs.length <= before) return;
        const [camera, , , material, object] = args;
        const pass = camera === this.sun.shadow.camera ? 'sun-shadow'
          : camera === this.flashlight.shadow.camera ? 'flashlight-shadow'
          : material === this.nightPass.material ? 'night-vision'
          : camera !== this.camera ? 'postprocess'
          : this.camera.layers.isEnabled(uiLayer) ? 'overlay' : 'world';
        for (let i = before; i < programs.length; i++) this.newPrograms.push({
          id: programs[i].id, pass, group: this.drawGroupByObject.get(object),
          material: material.name || material.type, materialUuid: material.uuid,
        });
      };
    }
    if (sampleGpu) this.gpuTimer.begin(submitStart);
    else if (this.samplingGpu) this.gpuTimer.clear();
    this.samplingGpu = sampleGpu;
    this.profilingGpu = profileGpu;
    try {
      if (this.modernPost) {
        const post = this.modernPost;
        const draw = () => post.draw(this.nightVision, this.nightPass.uniforms.time.value, profileGpu || tracePrograms);
        if (this.shadowProfiler) this.shadowProfiler.draw(profileGpu || tracePrograms, draw,
          this.shadowUpdated && this.shadowRefreshMode === 'conditional' ? this.cullSunCasters : undefined, this.benchmarkFrameId);
        else draw();
        this.prepareTemporal();
      }
      else if (this.post) this.post.composer.render();
      else this.renderer.render(this.scene, this.camera);
      if (legacy) {
        // World-space UI is composited after night vision; DOM HUD is above canvas.
        const mask = this.camera.layers.mask, background = this.scene.background;
        const autoClear = this.renderer.autoClear, update = this.scene.matrixWorldAutoUpdate;
        const shadowMap = legacy.shadowMap, shadowUpdate = shadowMap.autoUpdate, shadowNeeded = shadowMap.needsUpdate;
        try {
          this.camera.layers.set(uiLayer);
          this.scene.background = null;
          this.scene.matrixWorldAutoUpdate = false;
          this.renderer.autoClear = false;
          shadowMap.autoUpdate = false;
          shadowMap.needsUpdate = false;
          this.renderer.clearDepth();
          this.renderer.render(this.scene, this.camera);
        } finally {
          this.camera.layers.mask = mask;
          this.scene.background = background;
          this.scene.matrixWorldAutoUpdate = update;
          this.renderer.autoClear = autoClear;
          shadowMap.autoUpdate = shadowUpdate;
          shadowMap.needsUpdate = shadowNeeded;
        }
      }
    } finally {
      if (tracePrograms && legacy && renderBufferDirect) legacy.renderBufferDirect = renderBufferDirect;
      if (sampleGpu) this.gpuTimer.end(profileGpu || tracePrograms ? this.shadowProfiler?.finishSample() : undefined);
    }
    this.submitMs = performance.now() - submitStart;
  }

  private createEnemyModel() {
    const model = { actor: operative(this.enemyTexture, ['akm', 'm4a1', 'm250', 'mk17', 'rpg7'], true, this.modern,
      new ParkedActorGroup()), health: targetHealthBar() };
    model.actor.root.traverse(child => child.layers.set(0));
    model.actor.root.visible = model.health.root.visible = false;
    this.addVisual('enemies', model.actor.root);
    this.addVisual('bot-health', model.health.root, true);
    return model;
  }

  drawMatchPlayers(players: readonly RemotePlayer[], dt: number, time: number, map?: MapId) {
    for (const avatar of this.matchAvatars.values()) avatar.actor.root.visible = avatar.nameplate.visible = false;
    for (const { id, name, slot, pose } of players) {
      if (!pose) continue;
      let avatar = this.matchAvatars.get(slot);
      if (!avatar) {
        const actor = operative(this.friendlyTexture, ['akm'], true, this.modern);
        actor.setBotSkin(this.friendlyTexture, friendlySkinTone);
        actor.root.traverse(child => child.layers.set(0));
        const nameplate = new Sprite(new SpriteMaterial({ depthWrite: false, toneMapped: false }));
        nameplate.layers.set(uiLayer);
        this.scene.add(actor.root);
        this.addVisual('match-nameplates', nameplate, true);
        avatar = { actor, nameplate };
        this.matchAvatars.set(slot, avatar);
      }
      const { actor, nameplate } = avatar;
      if (avatar.id !== id) {
        avatar.id = id;
        avatar.current = undefined;
        const label = document.createElement('canvas');
        const ctx = label.getContext('2d')!;
        const font = '600 28px system-ui, sans-serif';
        ctx.font = font;
        label.width = Math.ceil(ctx.measureText(name).width) + 26;
        label.height = 44;
        ctx.font = font;
        ctx.fillStyle = '#101c21d9';
        ctx.fillRect(0, 0, label.width, label.height);
        ctx.fillStyle = '#b9f5ff';
        ctx.textBaseline = 'middle';
        ctx.fillText(name, 13, 22);
        nameplate.material.map?.dispose();
        nameplate.material.map = new CanvasTexture(label);
        nameplate.material.map.colorSpace = SRGBColorSpace;
        nameplate.material.needsUpdate = true;
        nameplate.scale.set(label.width / 165, label.height / 165, 1);
      }
      const prev = avatar.current ?? pose;
      const weight = Math.hypot(pose.x - prev.x, pose.y - prev.y, pose.z - prev.z) > 8 ? 1 : 1 - Math.exp(-20 * dt);
      const blend = (a: number, b: number) => MathUtils.lerp(a, b, weight);
      const turn = Math.atan2(Math.sin(pose.yaw - prev.yaw), Math.cos(pose.yaw - prev.yaw));
      const next = avatar.current = { ...pose, x: blend(prev.x, pose.x), y: blend(prev.y, pose.y), z: blend(prev.z, pose.z),
        yaw: prev.yaw + turn * weight, pitch: blend(prev.pitch, pose.pitch), gait: blend(prev.gait, pose.gait),
        stride: blend(prev.stride, pose.stride), pose: blend(prev.pose, pose.pose), prone: blend(prev.prone, pose.prone),
        seated: blend(prev.seated, pose.seated), sprint: blend(prev.sprint, pose.sprint) };
      actor.root.visible = nameplate.visible = pose.hp > 0;
      actor.update({ arena: { position: next, map }, yaw: next.yaw, bodyYaw: next.yaw, pitch: next.pitch,
        gait: next.gait, stride: next.stride, pose: next.pose, pronePose: next.prone, seatedPose: next.seated, sprintBlend: next.sprint,
        firstPerson: false, aimPose: 0, canAim: false, aimsOverCover: false, backPose: 0, coverMovePose: 0, coverRestHeight: 0,
        coverRestYaw: 0, divePose: 0, jogBlend: 0, slidePose: 0, turnDirection: 0, turnPhase: 0, turnWeight: 0, vaultPose: 0,
        cover: { attached: false, backYaw: undefined, height: 0, leanRoom: 1 },
      }, { rifle: this.matchRifle, armed: true, time, shotUntil: 0 }, dt);
      actor.headPosition(nameplate.position).y += .35;
    }
  }

  async prepareCharacters(population: number) {
    const count = Math.min(population, detailedCqbLimit(population, true));
    while (this.enemyModels.length < count) this.enemyModels.push(this.createEnemyModel());
    const surface = this.enemyModels[0]?.actor.surface;
    if (!surface) return;
    const staging = new Scene();
    staging.add(new Mesh(surface.geometry, surface.mesh.material));
    const visible = this.flashlight.visible;
    try {
      // Compile both light-count variants while the loading screen is still visible.
      for (const enabled of [false, true]) {
        this.flashlight.visible = enabled;
        await this.renderer.compileAsync(staging, this.camera, this.scene);
      }
    } finally { this.flashlight.visible = visible; }
  }

  async prepareEffects() {
    const { scene, post } = this;
    const renderer = this.renderer;
    this.urbanMaterials.prepareNight(renderer);
    const camera = new PerspectiveCamera(60, 1, .1, 10);
    camera.layers.set(effectWarmupLayer);
    const lamp = this.desert.lampGlowSample();
    const { geometry: smokeGeometry, material: smokeMaterial } = this.rocketSmoke.points;
    const sprite = this.rocketSmoke.visual;
    const smoke = sprite instanceof Sprite ? sprite.clone() : new Points(smokeGeometry, smokeMaterial);
    smoke.visible = true;
    smoke.frustumCulled = false;
    if (smoke instanceof Sprite) smoke.count = 1;
    const smokeRange = { ...smokeGeometry.drawRange };
    const samples: (Mesh | Points | Sprite)[] = [new Mesh(box, bulletMaterial), new Mesh(box, trailMaterial), smoke];
    for (let i = 0; i < blastOpacitySteps; i++) {
      const blast = this.createBlastBatch(i);
      blast.visible = true;
      blast.count = 1;
      blast.setMatrixAt(0, this.blastTransform.identity());
      blast.instanceMatrix.needsUpdate = true;
      samples.push(blast);
    }
    const overlay = new Group();
    const proxySamples: InstancedMesh[] = [];
    for (const mesh of this.crowd.meshes) {
      const sample = new InstancedMesh(mesh.geometry, mesh.material, 1);
      if (mesh.instanceColor) sample.setColorAt(0, new Color());
      if (mesh.layers.isEnabled(uiLayer)) {
        sample.layers.set(uiLayer);
        overlay.add(sample);
      } else samples.push(sample);
      proxySamples.push(sample);
    }
    if (lamp) {
      samples.push(lamp);
      renderer.initTexture(lamp.material.map!);
    }
    const staging = new Group();
    for (const [i, mesh] of samples.entries()) {
      mesh.layers.set(effectWarmupLayer);
      mesh.position.set((i % 4 - 1.5) * .35, Math.floor(i / 4) * .27, -2);
      mesh.scale.setScalar(.14);
      staging.add(mesh);
    }
    const lights: { light: Light; mask: number }[] = [];
    scene.traverse(object => {
      if (object instanceof Light && object.layers.test(this.camera.layers)) {
        lights.push({ light: object, mask: object.layers.mask });
        object.layers.enable(effectWarmupLayer);
      }
    });
    const originalTarget = renderer.getRenderTarget();
    const originalMRT = renderer instanceof WebGLRenderer ? null : renderer.getMRT();
    const shadows = this.legacy?.shadowMap;
    const shadowUpdate = shadows?.autoUpdate;
    const shadowNeeded = shadows?.needsUpdate;
    const flashlightVisible = this.flashlight.visible;
    try {
      // Allocate comparison depth textures before exercising a lit variant.
      if (shadows) shadows.autoUpdate = true;
      smokeGeometry.setDrawRange(0, 1);
      for (const enabled of [false, true]) {
        this.flashlight.visible = enabled;
        if (renderer instanceof WebGLRenderer) renderer.setRenderTarget(post!.composer.readBuffer);
        else {
          renderer.setRenderTarget(this.modernPost!.target);
          renderer.setMRT(this.modernPost!.mrt);
        }
        await renderer.compileAsync(staging, camera, scene);
        scene.add(staging);
        renderer.render(scene, camera);
        staging.removeFromParent();
      }
      // Exercise the real fullscreen pass with the same buffers as gameplay.
      if (post && this.legacy) this.nightPass.render(this.legacy, post.composer.writeBuffer, post.composer.readBuffer, 0, false);
      else {
        renderer.setRenderTarget(null);
        if (!(renderer instanceof WebGLRenderer)) renderer.setMRT(originalMRT);
        this.modernPost!.draw(true, 0);
      }
      // Warm the marker shaders with the target and scene used by this backend.
      camera.layers.set(uiLayer);
      if (renderer instanceof WebGLRenderer) renderer.setRenderTarget(null);
      else renderer.setRenderTarget(this.modernPost!.overlayTarget);
      await renderer.compileAsync(overlay, camera, this.legacy ? scene : this.overlayScene);
    } finally {
      staging.removeFromParent();
      smokeGeometry.setDrawRange(smokeRange.start, smokeRange.count);
      for (const flash of this.blastModels) {
        flash.removeFromParent();
        flash.layers.disable(effectWarmupLayer);
        flash.layers.enable(0);
        flash.scale.setScalar(1);
        flash.position.set(0, 0, 0);
        flash.count = 0;
        flash.visible = false;
        this.addVisual('explosions', flash);
      }
      lamp?.dispose();
      for (const sample of proxySamples) sample.dispose();
      this.flashlight.visible = flashlightVisible;
      for (const { light, mask } of lights) light.layers.mask = mask;
      if (shadows) shadows.autoUpdate = shadowUpdate!;
      if (shadows) shadows.needsUpdate = shadowNeeded!;
      if (renderer instanceof WebGLRenderer) renderer.setRenderTarget(originalTarget as WebGLRenderTarget | null);
      else {
        renderer.setMRT(originalMRT);
        renderer.setRenderTarget(originalTarget);
      }
    }
  }

  private drawEnemies(combat: RangeCombat, time: number, dt: number, arena: Arena) {
    const measured = this.measureBots;
    const phases = this.botPhases;
    this.botOcclusion.resetMetrics();
    for (const key of Object.keys(phases) as (keyof typeof phases)[]) phases[key] = 0;
    const filterStart = measured ? performance.now() : 0;
    let full = 0;
    let coarse = 0;
    let crowd = 0;
    this.occludedBots = 0;
    const lasers: number[] = [];
    const visible: { target: Enemy; distance: number }[] = [];
    for (const target of combat.targets) {
      if (target.health.hp <= 0) continue;
      phases.alive++;
      const distance = this.camera.position.distanceTo(this.anchor.set(target.x, target.y + 0.9, target.z));
      if (distance > 2500) { phases.rangeRejected++; continue; }
      if (!this.desert.inView(target.x, target.y + 0.9, target.z, 1)) { phases.frustumRejected++; continue; }
      visible.push({ target, distance });
    }
    visible.sort((a, b) => a.distance - b.distance);
    phases.candidates = visible.length;
    if (measured) phases.filterMs = performance.now() - filterStart;
    // This diagnostic skips bot models, health bars, markers and bot lasers; simulation continues.
    if (this.diagnosticMode === 2) visible.length = 0;
    this.spottedMarkers.begin(visible.length, this.camera);
    const buildStart = measured ? performance.now() : 0;
    if (visible.length && this.diagnosticMode !== 3) this.botOcclusion.update(this.camera, arena.layout.solids);
    if (measured) phases.occlusionBuildMs = performance.now() - buildStart;
    const markerScale = Math.tan(MathUtils.degToRad(this.camera.fov) / 2);
    const focused = combat.focusedEnemy;
    const fullLimit = detailedCqbLimit(combat.targets.length, this.scoped);
    for (const { target, distance } of visible) {
      const laser = target.cqb?.laser;
      let laserOrigin = laser?.origin;
      const pose = this.enemyPose;
      const t = MathUtils.clamp((time - target.poseAt) / target.poseInterval, 0, 1);
      const { previous, next } = target;
      pose.x = MathUtils.lerp(previous.x, next.x, t);
      pose.z = MathUtils.lerp(previous.z, next.z, t);
      pose.y = MathUtils.lerp(previous.y, next.y, t);
      const friendly = target.cqb.team === 'friendly';
      const designated = target === focused;
      if (friendly || designated || target.spottedUntil > combat.time) {
        const { min, max } = target.boxes[1].bounds;
        const scale = MathUtils.clamp(distance * markerScale * (friendly ? .010 : .0125), .0375, 1);
        this.spottedMarkers.add(pose.x + (min.x + max.x) / 2 - target.x, pose.y + max.y - target.y + .43,
          pose.z + (min.z + max.z) / 2 - target.z, scale, friendly, designated, target.cqb.pushGuard);
      }
      const testStart = measured ? performance.now() : 0;
      const hidden = this.diagnosticMode !== 3 && this.botOcclusion.hides(pose.x, pose.y, pose.z);
      if (measured) phases.occlusionTestMs += performance.now() - testStart;
      if (hidden) {
        this.occludedBots++;
        continue;
      }
      pose.yaw = previous.yaw + Math.atan2(Math.sin(next.yaw - previous.yaw), Math.cos(next.yaw - previous.yaw)) * t;
      pose.gait = MathUtils.lerp(previous.gait, next.gait, t);
      pose.stride = MathUtils.lerp(previous.stride, next.stride, t);
      const modelStart = measured ? performance.now() : 0;
      if (this.diagnosticMode !== 1 && (full < fullLimit
        && (!this.settings.lod || distance <= this.settings.characterLodDistance || (this.scoped && full < 32)))) {
        let model = this.enemyModels[full];
        if (!model) {
          phases.created++;
          model = this.createEnemyModel();
          this.enemyModels.push(model);
        }
        full += 1;
        const { actor, health } = model;
        const friendly = target.cqb?.team === 'friendly';
        actor.setBotSkin(friendly ? this.friendlyTexture : this.enemyTexture,
          friendly ? friendlySkinTone : enemyColors.wrap);
        actor.root.visible = true;
        const bot = target.cqb;
        const shelter = target.replicaShelter ?? (bot && bot.state !== 'cover' ? bot.cover : undefined);
        const aimPose = bot ? bot.aimPose : Number(target.seesPlayer && target.rifle.reloadAt === null);
        const aiming = aimPose > .15 && target.rifle.reloadAt === null;
        const height = shelter?.height ?? 0;
        actor.update({
          arena: { position: pose, map: arena.map }, yaw: pose.yaw, bodyYaw: pose.yaw, gait: pose.gait,
          stride: pose.stride, aimPose, canAim: aiming,
          cover: { attached: Boolean(shelter), backYaw: shelter?.backYaw, height, leanRoom: shelter?.leanRoom ?? 1 },
          firstPerson: false, aimsOverCover: Boolean(aiming && shelter && coverLevel(height) === 'low'),
          backPose: bot?.backPose ?? 0, coverMovePose: 0,
          coverRestHeight: bot?.coverRestHeight ?? 0, coverRestYaw: bot?.coverRestYaw ?? 0,
          divePose: bot?.divePose ?? 0, jogBlend: bot ? 1 - bot.sprint : 0, pitch: 0, pose: bot?.crouch ?? 0,
          pronePose: 0, seatedPose: bot?.seated ?? 0, slidePose: bot?.slidePose ?? 0, sprintBlend: bot?.sprint ?? 0,
          turnDirection: 0, turnPhase: 0, turnWeight: 0, vaultPose: 0,
        }, { rifle: target.rifle, shotUntil: target.shotUntil, time: combat.time, armed: !target.mortarServing }, dt);
        if (target.mortarServing) actor.hideWeapon();
        if (laser) laserOrigin = actor.muzzlePosition(this.barrel);
        health.root.visible = !this.tacticalPaths && friendly && (this.cqb || distance < 120 || (this.scoped && distance < 800));
        if (health.root.visible) {
          health.fill.material = friendlyBarFill;
          const fraction = target.health.hp / target.health.maxHp;
          health.root.position.set(pose.x, pose.y + 1.94 - .48 * (bot?.crouch ?? 0) - .64 * (bot?.seated ?? 0)
            - .9 * (bot?.divePose ?? 0), pose.z);
          health.root.quaternion.copy(this.camera.quaternion);
          health.fill.scale.x = healthBarWidth * fraction;
          health.fill.position.x = healthBarWidth * (fraction - 1) / 2;
        }
        if (measured) phases.detailedMs += performance.now() - modelStart;
      } else if (target.cqb && crowd < 512) {
        this.crowd.set(crowd++, target, pose, this.camera.quaternion, arena.map === 'push' && pose.y < .18 ? 0 : undefined);
        if (measured) phases.proxyMs += performance.now() - modelStart;
      } else if (coarse < 512) {
        this.silhouettes.set(coarse, pose);
        coarse += 1;
      }
      if (laser && laserOrigin) {
        this.anchor.copy(laser.end).sub(laserOrigin).clampLength(0, 500).add(laserOrigin);
        lasers.push(laserOrigin.x, laserOrigin.y, laserOrigin.z, this.anchor.x, this.anchor.y, this.anchor.z);
      }
    }
    const uploadStart = measured ? performance.now() : 0;
    for (let i = full; i < this.enemyModels.length; i += 1) {
      this.enemyModels[i].actor.root.visible = this.enemyModels[i].health.root.visible = false;
    }
    this.silhouettes.finish(coarse);
    this.crowd.finish(crowd);
    this.spottedMarkers.finish();
    if (measured) phases.uploadMs = performance.now() - uploadStart;
    this.cqbModels = { full, coarse: crowd };
    this.botLasers.visible = lasers.length > 0;
    if (lasers.length) {
      let vertices = this.botLasers.geometry.getAttribute('position');
      if (!vertices || vertices.array.length < lasers.length) {
        vertices = new Float32BufferAttribute(new Float32Array(Math.max(384, lasers.length * 2)), 3);
        this.botLasers.geometry.setAttribute('position', vertices);
      }
      (vertices.array as Float32Array).set(lasers);
      vertices.needsUpdate = true;
      this.botLasers.geometry.setDrawRange(0, lasers.length / 3);
    }
  }

  diagnosticSnapshot() {
    const canvas = this.renderer.domElement;
    return {
      mode: this.diagnosticLabel, botPhases: { ...this.botPhases },
      bots: { ...this.cqbModels, occluded: this.occludedBots, occlusion: { ...this.botOcclusion.metrics } },
      botPrepareMs: this.botDrawMs, submitMs: this.submitMs, gpu: this.gpuTimer.sample,
      submitCpuPhases: this.modernPost?.cpuPhases ?? null,
      shadowPass: this.shadowProfiler?.reading ?? null,
      ...(this.benchmarkFrameId !== undefined && { benchmarkRendering: this.shadowProfiler?.benchmark }),
      newPrograms: [...this.newPrograms],
      upscaleGpuPassesMs: Object.fromEntries(this.modernPost?.temporalUpscaler?.gpuTimings ?? []),
      calls: ('drawCalls' in this.renderer.info.render ? this.renderer.info.render.drawCalls : this.renderer.info.render.calls), triangles: this.renderer.info.render.triangles,
      drawGroups: Object.fromEntries(this.drawGroups), mainObjects: this.visibleObjects,
      terrainDrawGroups: Object.fromEntries(this.terrainDrawGroups),
      shadowObjects: this.shadowObjects, shadowUpdated: this.shadowUpdated,
      camera: { position: this.camera.position.toArray(), quaternion: this.camera.quaternion.toArray(), fov: this.camera.fov },
      regionalTerrain: this.desert.regional?.diagnostics,
      terrain: this.pushScenery.reduce((counts, scene) => ({
        coarse: counts.coarse + scene.counts.coarse, detail: counts.detail + scene.counts.detail,
        proxy: counts.proxy + scene.counts.proxy, released: counts.released + scene.counts.released,
        pinned: counts.pinned + scene.counts.pinned,
      }), { ...this.desert.counts }),
      buffer: [canvas.width, canvas.height],
      worldBuffer: this.modernPost ? [this.modernPost.target.width, this.modernPost.target.height] : [canvas.width, canvas.height],
      antialias: this.activeAntialias,
      temporalReady: this.modernPost?.temporalReady ?? false,
      ambientOcclusion: this.modernPost?.ambientOcclusion ?? false,
      aoPrepassDraws: 0,
      bloom: this.modernPost?.bloom ?? false,
      memory: { ...this.renderer.info.memory, programs: this.legacy?.info.programs?.length ?? null },
    };
  }

  diagnosticMetadata() {
    return { backend: this.backend, backendLabel: this.backendLabel, rendererPreference: this.settings.renderer, programTracing: Boolean(this.legacy), characterPipeline: this.modern ? 'gpu-surface-tsl-v1' : 'gpu-surface-v1', gpu: this.gpu, vendor: this.vendor, settings: structuredClone(this.settings),
      userAgent: navigator.userAgent, dpr: this.displayRatio, windowDpi: this.windowDpi,
      viewport: [this.deviceWidth, this.deviceHeight] };
  }

  stats(fps: number, average: number, frameMs: number) {
    const counts = this.renderer.info.render;
    const calls = 'drawCalls' in counts ? counts.drawCalls : counts.calls, triangles = counts.triangles;
    const canvas = this.renderer.domElement;
    const lod = this.settings.lod ? `${this.settings.characterLodDistance} m` : '关';
    const { coarse, detail } = this.desert.counts;
    const antialias = { off: '关', fxaa: 'FXAA', msaa2: '2× MSAA', msaa4: '4× MSAA', temporal: this.settings.scale === 1 ? '时域 AA' : '时域升频' }[this.activeAntialias];
    const shadows = this.sun.castShadow ? `${this.sun.shadow.mapSize.x}²` : '关';
    const draws = (...groups: string[]) => groups.reduce((sum, group) => sum + (this.drawGroups.get(group) ?? 0), 0);
    const scenery = draws('desert', 'wrecks'), vehicles = draws('transport');
    const bots = draws('enemies', 'bot-health', 'enemy-proxies', 'spotted-enemies', 'corpses');
    return [
      `FPS ${fps.toFixed(0)}  平均 ${average.toFixed(1)}  帧间隔 ${frameMs.toFixed(2)} ms`,
      `Draw Calls ${calls}  三角形 ${triangles}  绘制对象 ${this.visibleObjects}`,
      `场景提交 地图 ${scenery} · 载具 ${vehicles} · BOT/标记/尸体 ${bots} · 其他 ${this.visibleObjects - scenery - vehicles - bots} · 阴影 ${this.shadowObjects}`,
      `BOT 模型 ${this.cqbModels.full} 精细 / ${this.cqbModels.coarse} 简化 / ${this.occludedBots} 遮挡`,
      `精细 BOT：GPU 连续表面变形 · 身体合批`,
      `BOT 绘制准备 ${this.botDrawMs.toFixed(2)} ms · 渲染提交（CPU）${this.submitMs.toFixed(2)} ms`,
      `BOT 细分 筛选 ${this.botPhases.filterMs.toFixed(2)} · 遮挡建图 ${this.botPhases.occlusionBuildMs.toFixed(2)} / 测试 ${this.botPhases.occlusionTestMs.toFixed(2)} · 精细 ${this.botPhases.detailedMs.toFixed(2)} ms`,
      `F8 绘制对比：${this.diagnosticLabel}（不改变战斗模拟）`,
      `GPU 绘制 ${this.gpuTimer.reading}`,
      `${this.windowDpi ? `窗口 ${this.windowDpi} DPI · ` : ''}DPR ${this.displayRatio.toFixed(2)} · 画布 ${this.deviceWidth}×${this.deviceHeight} 物理像素`,
      `绘制缓冲 ${canvas.width}×${canvas.height} · 请求 ${Math.round(this.settings.scale * 100)}%`,
      ...(this.activeAntialias === 'temporal' && this.modernPost ? [`战场输入 ${this.modernPost.target.width}×${this.modernPost.target.height} → 输出 ${canvas.width}×${canvas.height}`] : []),
      ...(this.temporalStatus ? [this.temporalStatus] : []),
      ...(this.activeAntialias === 'temporal' ? [`GPU 升频计算 ${this.upscaleGpuReading}`] : []),
      `角色 LOD ${lod} · 地块 ${coarse} 低模 / ${detail} 精细`,
      `抗锯齿 ${antialias} · 锐化 ${this.settings.sharpen ? '开' : '关'} · 阴影 ${shadows} · 各向异性过滤 ${this.activeAnisotropy}×`,
      `${this.backendLabel} · ${this.settings.power} · ${this.vendor}`,
      this.gpu,
    ].join('\n');
  }
}
