import { AmbientLight, CanvasTexture, Color, DirectionalLight, Mesh, MeshLambertMaterial, PerspectiveCamera, PlaneGeometry, MeshBasicMaterial, MeshStandardMaterial, BoxGeometry, PointLight, Scene, Vector3, WebGLRenderer, WebGLRenderTarget, WebGPUCoordinateSystem } from 'three';
import { operative } from '../src/rendering';
import { Rifle } from '../src/combat';
import { DesertVisuals } from '../src/desert-visuals';
import { UrbanMaterials } from '../src/urban-materials';
import { RocketSmoke } from '../src/rocket-smoke';
import { RangeCombat } from '../src/combat';
import { bakeCrowdFront, zombieAtlas } from '../src/zombie-art';
import type { UrbanLayout } from '../src/cqb';
import { createPushCity, generatePushChunk } from '../src/push-map';
import { FrameBudget } from '../src/frame-budget';
import { streetCell } from '../src/street-geometry';

async function check() { try {
  const errors: string[] = [];
  const originalError = console.error;
  console.error = (...args) => { errors.push(args.join(' ')); originalError(...args); };
  const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 32;
  const paint = canvas.getContext('2d')!;
  for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) {
    paint.fillStyle = `rgb(${50 + (x * 23) % 190},${40 + (y * 29) % 200},${60 + ((x + y) * 11) % 180})`;
    paint.fillRect(x, y, 1, 1);
  }
  const texture = new CanvasTexture(canvas);
  if (new URLSearchParams(location.search).has('fallback')) Object.defineProperty(navigator, 'gpu', { value: undefined });
  const modern = location.search.includes('modern') ? await import('../src/modern-rendering') : undefined;
  const probe = operative(texture, ['akm', 'mk17'], false), gpu = operative(texture, ['akm', 'mk17'], true, modern);
  const renderer = modern ? await modern.initialize(document.createElement('canvas'), 'high-performance') : new WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
  renderer.info.autoReset = false;
  renderer.setSize(320, 320); renderer.setPixelRatio(1);
  const gl = renderer instanceof WebGLRenderer ? renderer.getContext() : undefined;
  const debug = gl?.getExtension('WEBGL_debug_renderer_info');
  const adapter = renderer instanceof WebGLRenderer ? debug ? gl!.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl!.getParameter(gl!.RENDERER) : modern!.capabilities(renderer);
  const calls = () => 'drawCalls' in renderer.info.render ? renderer.info.render.drawCalls : renderer.info.render.calls;
  const scene = new Scene(); scene.background = new Color(0x11151b);
  const sun = new DirectionalLight(0xffffff, 2.2); sun.position.set(3, 6, 4); scene.add(sun, new AmbientLight(0xffffff, .7));
  const camera = new PerspectiveCamera(38, 1, .05, 30);
  const target = new WebGLRenderTarget(320, 320);
  if (modern && !(renderer instanceof WebGLRenderer)) {
    const stage = new Scene(), overlay = new Scene(), view = new PerspectiveCamera(50,1,.1,10);
    stage.background = new Color(0x24394f);
    view.position.z = 3;
    const wall = new Mesh(new PlaneGeometry(2,2),new MeshBasicMaterial({ color: 0xd52233 }));
    const marker = new Mesh(new PlaneGeometry(.36,.36),new MeshBasicMaterial({ color: 0x22df34 }));
    marker.layers.set(4); marker.position.x = .68;
    stage.add(wall);
    overlay.add(marker);
    const capture = document.createElement('canvas');
    capture.width = capture.height = 320;
    const ctx = capture.getContext('2d', { willReadFrequently:true })!;
    const read = () => {
      ctx.drawImage(renderer.domElement,0,0);
      return [ctx.getImageData(160,160,1,1).data, ctx.getImageData(238,160,1,1).data];
    };
    const modes = renderer.coordinateSystem === WebGPUCoordinateSystem
      ? ['off', 'fxaa', 'msaa4', 'temporal'] as const
      : ['off', 'fxaa', 'msaa4'] as const;
    for (const aa of modes) {
      const webgpu = renderer.coordinateSystem === WebGPUCoordinateSystem;
      const post = modern.createPost(renderer,stage,overlay,view,aa,aa !== 'off',true,4, { ambientOcclusion: webgpu, bloom: webgpu });
      if (aa === 'temporal') {
        post.setRenderScale(.67);
        const deadline = performance.now() + 10000;
        let resolvedFrames = 0;
        while (performance.now() < deadline && resolvedFrames < 8) {
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
          post.draw(false, performance.now() / 1000);
          if (post.temporalReady) resolvedFrames++;
        }
        if (!post.temporalReady) errors.push('Temporal upscaler did not initialize');
        if (post.target.width !== 214 || renderer.domElement.width !== 320) errors.push('Temporal input/output size mismatch');
      }
      post.draw(false,0);
      const [day, label] = read();
      // Three.js r187 evaluates RTT effects once per animation frame.
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      post.draw(true,1,true);
      const [night, nightLabel] = read();
      const phases = post.cpuPhases;
      if (!phases || !Object.values(phases).every(ms => Number.isFinite(ms) && ms >= 0))
        errors.push('Missing or invalid CPU submission timings '+aa);
      if (day[0] < day[1]+80 || label[1] < label[0]+80 || Math.abs(day[0]-night[0]) < 10
        || Math.abs(label[1]-nightLabel[1]) > 2) errors.push('World, night vision or overlay composite mismatch '+aa+' '+[...day,label[1],night[0],nightLabel[1]]);
      marker.visible = false;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      post.draw(false,0);
      const [, uncovered] = read();
      if (post.cpuPhases !== null) errors.push('Unprofiled draw retained CPU submission timings '+aa);
      if (uncovered[0] < uncovered[1]+80) errors.push('Hidden marker left stale overlay pixels '+aa+' '+[...uncovered]);
      marker.visible = true;
      post.dispose();
    }
    stage.remove(wall);
    overlay.remove(marker);
    if (renderer.coordinateSystem === WebGPUCoordinateSystem) {
      const fixtures = new Scene();
      fixtures.background = new Color(0x151515);
      const fixtureCamera = new PerspectiveCamera(48, 1, .1, 20);
      fixtureCamera.position.set(2.8, 2.1, 3.4);
      fixtureCamera.lookAt(0, .5, 0);
      fixtures.add(new AmbientLight(0xffffff, 1.6));
      const stone = new MeshStandardMaterial({ color: 0x999999 });
      const lampMat = new MeshStandardMaterial({ color: 0x101010, emissive: 0xffdc8f, emissiveIntensity: 2 });
      const plain = new MeshBasicMaterial({ color: 0xffffff });
      const floor = new Mesh(new BoxGeometry(6, .2, 6), stone);
      floor.position.y = -.1;
      const pillar = new Mesh(new BoxGeometry(1, 1.2, .8), stone);
      pillar.position.set(0, .6, 0);
      const lampMesh = new Mesh(new BoxGeometry(.28, .28, .15), lampMat);
      lampMesh.position.set(-.65, 1.45, .35);
      const whiteMesh = new Mesh(lampMesh.geometry, plain);
      whiteMesh.position.copy(lampMesh.position).setX(.65);
      fixtures.add(floor, pillar, lampMesh, whiteMesh);
      const drawFixture = async (ambientOcclusion: boolean, bloom: boolean) => {
        const post = modern.createPost(renderer, fixtures, overlay, fixtureCamera, 'msaa4', false, true, 4, { ambientOcclusion, bloom });
        for (let frame = 0; frame < 3; frame++) {
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
          post.draw(false, 0);
        }
        ctx.drawImage(renderer.domElement, 0, 0);
        const pixels = ctx.getImageData(0, 0, 320, 320).data;
        post.dispose();
        return pixels;
      };
      const baseline = await drawFixture(false, false);
      const occluded = await drawFixture(true, false);
      const glowing = await drawFixture(false, true);
      let shadowPixels = 0, glowPixels = 0, strongestShadow = 0;
      for (let i = 0; i < baseline.length; i += 4) {
        const darkening = baseline[i] - occluded[i];
        strongestShadow = Math.max(strongestShadow, darkening);
        if (darkening > 2) shadowPixels++;
        if (glowing[i] - baseline[i] > 4) glowPixels++;
      }
      if (shadowPixels < 20 || glowPixels < 20) errors.push('SSAO/bloom outputs missing: ' + [shadowPixels, glowPixels, strongestShadow]);
      for (const geo of [floor.geometry, pillar.geometry, lampMesh.geometry]) geo.dispose();
      for (const mat of [stone, lampMat, plain]) mat.dispose();
    }
    const smoke = new RocketSmoke(modern), combat = new RangeCombat();
    combat.rocketSmoke.push({ position: new Vector3(0,0,0), born: 0 });
    combat.time = .1;
    smoke.update(combat,320);
    stage.add(smoke.visual);
    renderer.render(stage,view);
    const liveSmoke = read()[0];
    combat.time += RangeCombat.smokeLifetime + 1;
    smoke.update(combat,320);
    renderer.render(stage,view);
    const expiredSmoke = read()[0];
    if (Math.abs(liveSmoke[0]-expiredSmoke[0]) < 12) errors.push('Rocket smoke failed live/expired pixel comparison');
    smoke.dispose();
    const reference = new WebGLRenderer();
    const skins = Array.from({ length: 5 }, (_,i) => zombieAtlas(i));
    const baseline = await bakeCrowdFront(reference, skins);
    const candidate = await bakeCrowdFront(renderer, skins);
    const centroid = (image: HTMLCanvasElement) => {
      const { data } = image.getContext('2d')!.getImageData(0,0,image.width,image.height);
      let sum = 0, height = 0;
      for (let i=3; i<data.length; i+=4) { sum += data[i]; height += data[i] * Math.floor((i/4)/image.width); }
      return { sum, y: height/sum };
    };
    for (const [i,front] of candidate.entries()) {
      const a = centroid(baseline[i].image), b = centroid(front.image);
      if (!b.sum || Math.abs(a.y-b.y)>2 || Math.abs(a.sum-b.sum)>a.sum*.06) errors.push('Crowd atlas mismatch '+i+' '+JSON.stringify([a,b]));
    }
    for (const tex of [...skins,...baseline,...candidate]) tex.dispose();
    reference.dispose(); reference.forceContextLoss();
    wall.geometry.dispose(); marker.geometry.dispose(); wall.material.dispose(); marker.material.dispose();
  }
  const base = {
    arena: { position: { x: 0, y: 0, z: 0 } }, yaw: .3, bodyYaw: .3, gait: 1.3, stride: 1,
    aimPose: 0, canAim: false, cover: { attached: false, backYaw: undefined as number | undefined, height: 0, leanRoom: 1 },
    firstPerson: false, aimsOverCover: false, backPose: 0, coverMovePose: 0, coverRestHeight: 0, coverRestYaw: 0,
    divePose: 0, jogBlend: 0, pitch: 0, pose: 0, pronePose: 0, seatedPose: 0, slidePose: 0, sprintBlend: 0,
    turnDirection: 0, turnPhase: 0, turnWeight: 0, vaultPose: 0,
  };
  const poses = [
    { name: 'walk', patch: {} }, { name: 'run', patch: { sprintBlend: 1, gait: 3.2 } },
    { name: 'kneel', patch: { pose: 1, gait: 2 } }, { name: 'prone', patch: { pronePose: 1 } },
    { name: 'dive', patch: { divePose: .6 } }, { name: 'slide', patch: { slidePose: .6 } },
    { name: 'aim', patch: { aimPose: 1, canAim: true } }, { name: 'seated', patch: { seatedPose: 1, pose: 1 } },
    { name: 'vault', patch: { vaultPose: .7 } }, { name: 'turn', patch: { turnWeight: 1, turnDirection: 1, turnPhase: 2 } },
    { name: 'reload', patch: { pronePose: 1, aimPose: .4 } },
    { name: 'cover', patch: { cover: { attached: true, backYaw: 1.2, height: 1.3, leanRoom: 1 }, backPose: .6, coverRestYaw: 1.1, coverRestHeight: .8 } },
  ];
  const results: { pose: string; angle: number; meanError: number; changedPixels: number; silhouetteMismatch: number; cpuCalls: number; gpuCalls: number }[] = [];
  const images: Record<string, string> = {};
  const rifle = new Rifle('akm');
  const footProbe = new Vector3();
  for (const [name, stance] of [['standing', {}], ['walking', { stride: 1 }], ['kneeling', { pose: 1, stride: .6 }],
    ['seated', { pose: 1, seatedPose: 1 }], ['prone', { pronePose: 1 }]] as const) {
    for (const gait of [0, 1, 2, 3, 4, 5, 6]) {
      probe.update({ ...base, stride: 0, gait, ...stance, arena: { ...base.arena, map: 'push' } },
        { rifle, shotUntil: 0, time: 2, armed: false }, 1 / 60);
      probe.root.updateMatrixWorld(true);
      let lowest = Infinity, lowestPart = '';
      probe.root.traverseVisible(object => {
        if (!(object instanceof Mesh)) return;
        const points = object.geometry.attributes.position;
        for (let i = 0; i < points.count; i++) {
          const vertexY = footProbe.fromBufferAttribute(points, i).applyMatrix4(object.matrixWorld).y;
          if (vertexY < lowest) { lowest = vertexY; lowestPart = object.geometry.type + JSON.stringify(object.geometry.parameters) + object.position.toArray(); }
        }
      });
      if (lowest < -.015) errors.push(`PUSH ${name} at gait ${gait} intersects flat ground by ${-lowest} m ${lowestPart}`);
    }
  }
  const muzzle = new Vector3(), barrel = new Vector3();
  for (const distance of [1.2, 2, 6, 40]) {
    for (const shoulder of [-.55, .55]) {
      const point = new Vector3(shoulder, 1.25, -distance);
      const state = { ...base, aimPose: 1, canAim: true };
      probe.update(state, { rifle, shotUntil: 0, time: 2 }, 1 / 60, undefined, () => {
        camera.position.set(shoulder, 1.65, 1.5);
        camera.lookAt(point);
        return camera;
      }, 'iron', undefined, undefined, (_camera, aim) => aim.copy(point));
      probe.barrelRay(muzzle, barrel);
      const miss = point.clone().sub(muzzle).cross(barrel).length();
      if (miss > .015) errors.push(`Third-person barrel missed by ${miss} m at ${distance} m, shoulder ${shoulder}`);
    }
  }
  const cpu = operative(texture, ['akm', 'mk17'], false);
  const render = async (actor: typeof cpu, warmShadows = false) => {
    scene.add(actor.root);
    renderer.setRenderTarget(target);
    if (warmShadows) {
      // Allocate the newly enabled light targets for each actor. r183 updates shadow maps once per animation frame.
      await renderer.compileAsync(scene, camera);
      renderer.render(scene, camera);
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    renderer.info.reset();
    renderer.render(scene, camera);
    const drawCalls = calls();
    const pixels = new Uint8Array(320 * 320 * 4);
    if (renderer instanceof WebGLRenderer) renderer.readRenderTargetPixels(target, 0, 0, 320, 320, pixels);
    else pixels.set(await renderer.readRenderTargetPixelsAsync(target, 0, 0, 320, 320));
    renderer.setRenderTarget(null); renderer.render(scene, camera);
    const image = renderer.domElement.toDataURL(); scene.remove(actor.root);
    return { pixels, calls: drawCalls, image };
  };
  for (const pose of poses) for (const angle of [0, 1.6, 3.2, 4.8]) {
    const state = { ...base, ...pose.patch, arena: { ...base.arena, map: 'push' as const } };
    rifle.reloadAt = pose.name === 'reload' ? 0 : null;
    const combat = { rifle, shotUntil: 0, time: pose.name === 'reload' ? .8 : 2 };
    cpu.update(state, combat, 1 / 60); gpu.update(state, combat, 1 / 60);
    camera.position.set(Math.sin(angle) * 5, 2.1, Math.cos(angle) * 5); camera.lookAt(0, .9, 0);
    const a = await render(cpu), b = await render(gpu);
    let difference = 0, changed = 0, silhouettes = 0;
    for (let i = 0; i < a.pixels.length; i += 4) {
      const error = Math.abs(a.pixels[i] - b.pixels[i]) + Math.abs(a.pixels[i+1] - b.pixels[i+1]) + Math.abs(a.pixels[i+2] - b.pixels[i+2]);
      difference += error; if (error > 15) changed++;
      const background = (p: Uint8Array) => p[i] === p[0] && p[i+1] === p[1] && p[i+2] === p[2];
      if (background(a.pixels) !== background(b.pixels)) silhouettes++;
    }
    results.push({ pose: pose.name, angle, meanError: difference / (320*320*3), changedPixels: changed, silhouetteMismatch: silhouettes,
      cpuCalls: a.calls, gpuCalls: b.calls });
    if (angle === 0 && ['walk','prone','reload','cover'].includes(pose.name)) { images[pose.name+'-cpu'] = a.image; images[pose.name+'-gpu'] = b.image; }
  }
  const roads: UrbanLayout = {
    size: { length: 60, width: 44, road: 8 }, spawn: { x: 0, y: 0, z: 0 },
    push: { loaded: [0], entries: [], enemySpawns: [], previews: [] },
    buildings: [], blocks: [], solids: [], stairs: [], wrecks: [], windows: [], squads: [],
    plazas: [{ x: 0, z: 0, w: 20, d: 18 }],
    roads: [{ x: 0, z: 0, w: 30, d: 8, main: true }, { x: 0, z: 0, w: 29, d: 5, angle: 1.05 }],
  };
  const surfaces = new UrbanMaterials(1,modern);
  const street = new DesertVisuals(texture, roads, surfaces);
  const streetScene = new Scene();
  streetScene.add(street.root, new AmbientLight(0xffffff, 2));
  const pixel = new Uint8Array(4);
  const previousFar = camera.far;
  camera.far = 150;
  camera.updateProjectionMatrix();
  const sampleStreet = async (x: number, z: number, height: number) => {
    camera.position.set(x, height, z + .04);
    camera.lookAt(x, 0, z);
    renderer.setRenderTarget(target);
    renderer.render(streetScene, camera);
    if (renderer instanceof WebGLRenderer) renderer.readRenderTargetPixels(target, 160, 160, 1, 1, pixel);
    else pixel.set((await renderer.readRenderTargetPixelsAsync(target,160,160,1,1)).subarray(0,4));
    return pixel[0] + pixel[1] + pixel[2];
  };
  for (const height of [7, 18, 45]) {
    const asphalt = await sampleStreet(0, 0, height);
    const plaza = await sampleStreet(7, 7, height);
    if (asphalt > plaza - 25) errors.push(`PUSH intersection asphalt is not visible inside the objective plaza from ${height} m`);
  }
  const layout = createPushCity('cc060c5dd7f017ee');
  const district = generatePushChunk(layout, 2);
  const objective = layout.checkpoints![2];
  const window = district.windows.filter(w => w.sill < 2)
    .sort((a, b) => Math.hypot(a.x - objective.x, a.z - objective.z) - Math.hypot(b.x - objective.x, b.z - objective.z))[0];
  if (!window) throw Error('Missing a ground-floor window near the reported C point');
  const key = streetCell(window.x, window.z);
  const tile = new DesertVisuals(texture, {
    ...district, streetProps: [], interiors: [], architecture: [],
    solids: district.solids.filter(s => streetCell(s.x, s.z) === key),
  }, surfaces, true, district.architecture);
  const lodBudget = new FrameBudget(10);
  camera.position.set(window.x + (window.normal === 'x' ? 4 : 0), 1.55, window.z + (window.normal === 'z' ? 4 : 0));
  camera.lookAt(window.x, 1.55, window.z);
  lodBudget.begin(performance.now() - 30);
  tile.update(camera, 1, 100, 1 / 60, lodBudget);
  if (tile.counts.proxy !== 1) errors.push('C point test did not start with a coarse building facade');
  lodBudget.finish();
  lodBudget.begin(performance.now() - 30);
  tile.update(camera, 1, 100, 1 / 60, lodBudget);
  if (tile.counts.detail !== 1 || tile.counts.proxy !== 0) errors.push('C point facade stayed coarse on an over-budget frame');
  tile.dispose();
  camera.far = previousFar;
  camera.updateProjectionMatrix();
  street.dispose();
  surfaces.dispose();
  // Exercise both custom shadow shaders and changing a pooled actor's weapon.
  renderer.shadowMap.enabled = true;
  sun.castShadow = true; sun.shadow.mapSize.set(512,512);
  sun.shadow.camera.left = sun.shadow.camera.bottom = -4; sun.shadow.camera.right = sun.shadow.camera.top = 4;
  const point = new PointLight(0xffffff, 1, 12); point.position.set(-2,3,1); point.castShadow = true; point.shadow.mapSize.set(128,128); scene.add(point);
  const floor = new Mesh(new PlaneGeometry(10,10),new MeshLambertMaterial({color:0x666666})); floor.rotation.x=-Math.PI/2; floor.position.y=-.02; floor.receiveShadow=true; scene.add(floor);
  for (const actor of [cpu,gpu]) actor.root.traverseVisible(object=>{ if(object instanceof Mesh)object.castShadow=true; });
  for (const id of ['mk17','akm'] as const) {
    const armed = new Rifle(id); armed.reloadAt=0;
    const state={...base,aimPose:1,canAim:true};
    for (const actor of [cpu,gpu]) actor.update(state,{rifle:armed,shotUntil:0,time:1},1/60);
    camera.position.set(3,2.5,4); camera.lookAt(0,.8,0);
    const a=await render(cpu,true),b=await render(gpu,true);
    let error=0; for(let i=0;i<a.pixels.length;i++)error+=Math.abs(a.pixels[i]-b.pixels[i]);
    const shadowError = error / (320*320*4);
    if (shadowError > .7) {
      errors.push('Shadow / weapon switch image mismatch: '+id+' mean '+shadowError);
      for (const [name, sample] of [['cpu',a],['gpu',b]] as const) {
        const debug = document.createElement('canvas'); debug.width=debug.height=320;
        const ctx = debug.getContext('2d')!, data = ctx.createImageData(320,320);
        data.data.set(sample.pixels); ctx.putImageData(data,0,0);
        images['shadow-readback-'+id+'-'+name]=debug.toDataURL();
      }
    }
    images['shadow-'+id+'-cpu']=a.image; images['shadow-'+id+'-gpu']=b.image;
  }
  renderer.shadowMap.enabled=false; scene.remove(floor,point); sun.castShadow=false;
  // Measure animation preparation only, with an equal number of characters and poses.
  const benchmark = (useGpu: boolean) => {
    const actors = Array.from({ length: 24 }, () => operative(texture, ['akm'], useGpu, modern));
    const times: number[] = [];
    for (let frame = 0; frame < 160; frame++) {
      const start = performance.now();
      for (let i = 0; i < actors.length; i++) actors[i].update({ ...base, gait: frame * .13 + i, aimPose: .7, canAim: true }, { rifle, shotUntil: 0, time: 2 }, 1/60);
      if (frame >= 40) times.push(performance.now() - start);
    }
    times.sort((a,b)=>a-b);
    return { meanMs: times.reduce((a,b)=>a+b,0)/times.length, medianMs: times[Math.floor(times.length/2)], p95Ms: times[Math.floor(times.length*.95)] };
  };
  const cpuBench = benchmark(false), gpuBench = benchmark(true);
  const renderBenchmark = async (useGpu: boolean) => {
    const actors = Array.from({ length: 24 }, (_, i) => {
      const actor = operative(texture, ['akm', 'm4a1', 'm250', 'mk17', 'rpg7'], useGpu, modern);
      actor.update({ ...base, arena: { position: { x: (i % 6 - 2.5)*.8, y: 0, z: Math.floor(i/6)*.7 } }, aimPose: 1, canAim: true }, { rifle, shotUntil: 0, time: 2 }, 1/60);
      scene.add(actor.root); return actor;
    });
    camera.position.set(0, 3, 9); camera.lookAt(0, 1, 1);
    const ext = gl?.getExtension('EXT_disjoint_timer_query_webgl2');
    const times: number[] = [], gpuTimes: number[] = [];
    let drawCalls = 0;
    for (let frame = 0; frame < 32; frame++) {
      const query = ext ? gl.createQuery() : null;
      if (query) gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
      renderer.info.reset();
      const started = performance.now(); renderer.render(scene,camera);
      const elapsed = performance.now() - started; drawCalls = calls();
      if (query) gl.endQuery(ext.TIME_ELAPSED_EXT);
      if (frame >= 8) times.push(elapsed);
      if (query) {
        await new Promise<void>((resolve, reject) => {
          const started = performance.now();
          const poll = () => {
            if (gl.getQueryParameter(query,gl.QUERY_RESULT_AVAILABLE)) {
              if (frame >= 8 && !gl.getParameter(ext.GPU_DISJOINT_EXT)) gpuTimes.push(gl.getQueryParameter(query,gl.QUERY_RESULT)/1e6);
              gl.deleteQuery(query); resolve();
            } else if (performance.now()-started > 5000) reject(Error('GPU query timeout'));
            else setTimeout(poll,10);
          }; setTimeout(poll,10);
        });
      }
    }
    for (const actor of actors) scene.remove(actor.root);
    images[useGpu ? 'crowd-gpu' : 'crowd-cpu'] = renderer.domElement.toDataURL();
    const mean = (values: number[]) => values.reduce((a,b)=>a+b,0)/values.length;
    return { calls: drawCalls, cpuSubmitMs: mean(times), gpuMs: gpuTimes.length ? mean(gpuTimes) : null };
  };
  const rendered = { cpu: await renderBenchmark(false), gpu: await renderBenchmark(true) };
  const pass = !errors.length && results.every(result => result.meanError < .7 && result.silhouetteMismatch < 80 && result.gpuCalls < result.cpuCalls);
  document.querySelector('#result')!.textContent = JSON.stringify({ pass, adapter, errors, results, benchmark: { cpu: cpuBench, gpu: gpuBench }, rendered, images });
  await fetch('/result', { method: 'POST', body: document.querySelector('#result')!.textContent });
} catch (error) {
  document.querySelector('#result')!.textContent = JSON.stringify({ pass: false, error: String(error), stack: (error as Error).stack });
  await fetch('/result', { method: 'POST', body: document.querySelector('#result')!.textContent });
} }
void check();
