import { FloatType, NearestFilter, HalfFloatType, UnsignedByteType, RenderTarget, RenderPipeline, WebGPURenderer, WebGPUCoordinateSystem, type Camera, type Node, type Scene, type PerspectiveCamera } from 'three/webgpu';
import { reference, positionView, viewZToPerspectiveDepth, normalView, emissive, mrt, output as sceneOutput, velocity, texture, rtt, float, mix, pass, renderOutput, screenSize, smoothstep, screenCoordinate, screenUV, uniform, vec2, vec3, vec4, Fn } from 'three/tsl';
import { upscale, Upscaler } from '@pmndrs/upscaler';
import { ssao } from 'three/addons/tsl/display/SSAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import type { AntialiasMode } from './settings';

export async function initialize(canvas: HTMLCanvasElement, power: WebGLPowerPreference) {
  const renderer = new WebGPURenderer({ canvas, powerPreference: power === 'default' ? undefined : power, trackTimestamp: true });
  try { await renderer.init(); } catch (error) { renderer.dispose(); throw error; }
  if (renderer.coordinateSystem !== WebGPUCoordinateSystem) {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) {
      // r183 reads this constructor-only setting when allocating its preview and pass buffers.
      // Fallback context capabilities become available only after init().
      (renderer as unknown as { _outputBufferType: number })._outputBufferType = UnsignedByteType;
    }
  }
  return renderer;
}

export function capabilities(renderer: WebGPURenderer) {
  if (renderer.coordinateSystem === WebGPUCoordinateSystem) {
    // r183 exposes the initialized GPUDevice through its concrete backend.
    const { device } = renderer.backend as unknown as { device: Parameters<typeof Upscaler.isSupported>[0] };
    return { backend: 'webgpu' as const, temporalSupported: Upscaler.isSupported(device), label: 'WebGPU', gpu: device.adapterInfo?.description || device.adapterInfo?.architecture || '未知',
      vendor: device.adapterInfo?.vendor || '未知', limit: device.limits.maxTextureDimension2D,
      samples: new Set(device.features.has('core-features-and-limits') ? [4] : []), hdr: true };
  }
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const hdr = renderer.getOutputBufferType() === HalfFloatType;
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const samples: number[] = Array.from(gl.getInternalformatParameter(gl.RENDERBUFFER, hdr ? gl.RGBA16F : gl.RGBA8, gl.SAMPLES));
  const depth: Int32Array = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, gl.SAMPLES);
  return { backend: 'webgl2' as const, temporalSupported: false, label: 'WebGL 2 · 新渲染器回退', gpu: debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : '未知',
    vendor: debug ? String(gl.getParameter(debug.UNMASKED_VENDOR_WEBGL)) : '未知',
    limit: Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), ...gl.getParameter(gl.MAX_VIEWPORT_DIMS)),
    samples: new Set(samples.filter(n => depth.includes(n))), hdr };
}

export function gpuTimer(renderer: WebGPURenderer) {
  const backend = renderer.backend as unknown as { trackTimestamp: boolean };
  const supported = backend.trackTimestamp && (renderer.coordinateSystem === WebGPUCoordinateSystem
    || Boolean((renderer.getContext() as WebGL2RenderingContext).getExtension('EXT_disjoint_timer_query_webgl2')));
  backend.trackTimestamp = false;
  let settling: Promise<void> = Promise.resolve();
  let pending = false, generation = 0, started = 0, next = 0, id = 0, at = 0, ms: number | null = null;
  return {
    begin(now: number) {
      backend.trackTimestamp = supported && !pending && now >= next;
      if (backend.trackTimestamp) started = now;
    },
    end(onResolved?: (sampleId: number, at: number) => void) {
      if (!backend.trackTimestamp) return;
      pending = true;
      const token = generation;
      const result = renderer.resolveTimestampsAsync();
      backend.trackTimestamp = false;
      next = started + 80;
      settling = result.then(value => {
        if (token === generation && value !== undefined && value > 0) {
          ms = value; at = started; id++;
          onResolved?.(id, at);
        }
      }).catch(() => { ms = null; }).finally(() => { pending = false; });
    },
    drained() { return settling; },
    clear() { generation++; ms = null; backend.trackTimestamp = false; },
    get reading() { return !supported ? '驱动未提供计时' : ms === null ? '等待采样' : ms.toFixed(2) + ' ms'; },
    get sample() { return { supported, ms, sampleId: id, ageMs: ms === null ? null : performance.now() - at }; },
  };
}

export function shadowProfiler(renderer: WebGPURenderer, sun: Camera, flashlight: Camera, worldScene: Scene, overlayScene: Scene) {
  const backend = renderer.backend as unknown as { trackTimestamp: boolean; getTimestamp(uid: string): number | null };
  type Light = 'sun' | 'flashlight';
  type Pass = { light: Light; cpuMs: number; calls: number; width: number; height: number; uid?: string };
  let passes: Pass[] = [];
  let gpu: { sampleId: number; at: number; sunMs: number | null; flashlightMs: number | null } | null = null;
  let frameId: number | undefined;
  let gpuPasses: { label: string; uid: string }[] = [];
  let benchmarkGpu: { sampleId: number; frameId: number; values: Record<string, number> } | null = null;
  let benchmarkCpu: { sceneUpdateMs: number; renderListMs: number } | null = null;
  const calls = () => renderer.info.render.drawCalls;
  return {
    draw(enabled: boolean, draw: () => void, cullSun?: () => () => void, benchmarkId?: number) {
      passes = [];
      frameId = benchmarkId;
      gpuPasses = [];
      const cpu = benchmarkCpu = frameId === undefined ? null : { sceneUpdateMs: 0, renderListMs: 0 };
      if (!enabled) gpu = null;
      if (!enabled && !cullSun) { draw(); return; }
      const inspector = renderer.inspector;
      const begin = inspector.beginRender;
      const render = renderer.render;
      const matrixUpdate = worldScene.updateMatrixWorld;
      const drawing = renderer.drawingPipeline;
      const beginList = drawing.beginRenderList, finishList = drawing.finishRenderList;
      let current: Pass | undefined;
      if (cpu) {
        const starts: number[] = [];
        worldScene.updateMatrixWorld = function (force) {
          const start = performance.now();
          try { matrixUpdate.call(this, force); }
          finally { cpu.sceneUpdateMs += performance.now() - start; }
        };
        drawing.beginRenderList = function (list) {
          starts.push(performance.now());
          return beginList.call(this, list);
        };
        drawing.finishRenderList = function (list) {
          try { return finishList.call(this, list); }
          finally {
            const start = starts.pop();
            if (start !== undefined && !starts.length) cpu.renderListMs += performance.now() - start;
          }
        };
      }
      if (enabled) inspector.beginRender = function (uid, scene, camera, target) {
        if (frameId !== undefined && backend.trackTimestamp) {
          const name = target?.texture.name ?? '';
          const label = camera === sun ? 'sunShadow' : camera === flashlight ? 'flashlightShadow'
            : scene === worldScene ? 'world' : scene === overlayScene ? 'overlay'
              : name.startsWith('SSAONode.') ? 'ssao' : name.startsWith('UnrealBloomPass.') ? 'bloom'
                : !target ? 'canvasOutput' : 'otherPost';
          gpuPasses.push({ uid, label });
        }
        if (current && (camera === sun || camera === flashlight) && target) {
          current.width = target.width;
          current.height = target.height;
          if (backend.trackTimestamp) current.uid = uid;
        }
        begin.call(this, uid, scene, camera, target);
      };
      renderer.render = function (scene, camera) {
        if (camera !== sun && camera !== flashlight) return render.call(this, scene, camera);
        const start = enabled ? performance.now() : 0;
        const restore = camera === sun ? cullSun?.() : undefined;
        if (!enabled) {
          try { render.call(this, scene, camera); }
          finally { restore?.(); }
          return;
        }
        const pass: Pass = { light: camera === sun ? 'sun' : 'flashlight', cpuMs: 0, calls: 0, width: 0, height: 0 };
        const outer = current;
        current = pass;
        const before = calls();
        try { render.call(this, scene, camera); }
        finally {
          restore?.();
          pass.cpuMs = performance.now() - start;
          pass.calls = calls() - before;
          passes.push(pass);
          current = outer;
        }
      };
      try { draw(); }
      finally {
        renderer.render = render;
        inspector.beginRender = begin;
        if (cpu) {
          worldScene.updateMatrixWorld = matrixUpdate;
          drawing.beginRenderList = beginList;
          drawing.finishRenderList = finishList;
        }
      }
    },
    finishSample() {
      const measured = passes.filter(pass => pass.uid !== undefined);
      const sampledFrame = frameId, sampledPasses = gpuPasses;
      return (sampleId: number, at: number) => {
        const time = (light: Light) => {
          const values = measured.filter(pass => pass.light === light).map(pass => backend.getTimestamp(pass.uid!));
          return values.length && values.every(ms => ms !== null) ? values.reduce<number>((sum, ms) => sum + ms!, 0) : null;
        };
        gpu = { sampleId, at, sunMs: time('sun'), flashlightMs: time('flashlight') };
        if (sampledFrame !== undefined) {
          const values: Record<string, number> = {};
          for (const { uid, label } of sampledPasses) {
            const ms = backend.getTimestamp(uid);
            if (ms !== null && Number.isFinite(ms)) values[label] = (values[label] ?? 0) + ms;
          }
          benchmarkGpu = { sampleId, frameId: sampledFrame, values };
        }
      };
    },
    get reading() {
      return { passes: passes.map(({ light, cpuMs, calls, width, height }) => ({ light, cpuMs, calls, width, height })),
        gpu: gpu && { sampleId: gpu.sampleId, ageMs: performance.now() - gpu.at, sunMs: gpu.sunMs, flashlightMs: gpu.flashlightMs } };
    },
    get benchmark() { return { cpu: benchmarkCpu, gpu: benchmarkGpu }; },
  };
}

export function createPost(renderer: WebGPURenderer, scene: Scene, overlayScene: Scene, camera: PerspectiveCamera, mode: AntialiasMode, sharpen: boolean, hdr: boolean, overlayLayer: number, effects = { ambientOcclusion: false, bloom: false }) {
  const world = pass(scene, camera, { samples: mode === 'msaa4' ? 4 : mode === 'msaa2' ? 2 : 0, type: hdr ? HalfFloatType : UnsignedByteType });
  const temporal = mode === 'temporal';
  const worldColor = world.getTextureNode();
  const useEmissive = effects.bloom || effects.ambientOcclusion;
  if (temporal || useEmissive) {
    const aoGeometry = effects.ambientOcclusion ? Fn(builder => {
      // Keep transparent geometry out of the depth/normal buffer used by SSAO.
      return builder.material.transparent || !builder.material.depthWrite
        ? vec4(0) : vec4(normalView, positionView.z.negate());
    })() : undefined;
    const outputs = mrt({
      output: sceneOutput,
      ...(temporal ? { velocity } : {}),
      ...(useEmissive ? { emissive } : {}),
      ...(aoGeometry ? { aoGeometry } : {}),
    });
    if (useEmissive) outputs.setBlendMode('emissive', outputs.getBlendMode('output'));
    if (aoGeometry) outputs.setBlendMode('aoGeometry', outputs.getBlendMode('output')).setClearColor('aoGeometry', 0, 0);
    world.setMRT(outputs);
  }
  const emissiveTexture = useEmissive ? world.getTextureNode('emissive') : undefined;
  const geometry = effects.ambientOcclusion ? world.getTextureNode('aoGeometry') : undefined;
  // Color attachments resolve with MSAA. Convert the resolved view distance to
  // projection depth at full float precision for SSAO's depth reconstruction.
  const resolvedDepth = geometry && (mode === 'msaa4' || mode === 'msaa2') ? rtt(Fn(() => {
    const distance = geometry.sample(screenUV).a;
    return vec4(distance.greaterThan(0).select(viewZToPerspectiveDepth(distance.max(.001).negate(), reference('near', 'float', camera), reference('far', 'float', camera)), 1), 0, 0, 1);
  })(), null, null, { type: FloatType, minFilter: NearestFilter, magFilter: NearestFilter }) : undefined;
  const occlusion = geometry && ssao(resolvedDepth ?? world.getTextureNode('depth'), geometry, camera);
  const shadedColor = occlusion ? Fn(() => {
    const color = worldColor.sample(screenUV);
    const emission = emissiveTexture!.sample(screenUV).rgb.min(color.rgb.max(0));
    const ao = occlusion.getTextureNode().sample(screenUV).r;
    return vec4(color.rgb.sub(emission).max(0).mul(mix(1, ao, .45)).add(emission), color.a);
  })() : worldColor;
  const aoColor = temporal && occlusion ? rtt(shadedColor) : undefined;
  const litColor = aoColor ?? shadedColor;
  if (occlusion) {
    occlusion.radius.value = .55;
    occlusion.intensity.value = .85;
  }
  const glow = effects.bloom ? bloom(emissiveTexture!, .22, .28, .18) : undefined;
  const upscaler = temporal
    ? upscale(litColor, world.getTextureNode('depth'), world.getTextureNode('velocity'), camera, { ratio: 1 })
    : undefined;
  const reconstructed = (upscaler ?? litColor) as Node<'vec4'>;
  const night = uniform(false), clock = uniform(0);
  const color = glow ? vec4(reconstructed.rgb.add(glow.rgb.mul(night.select(.35, 1))), reconstructed.a) : reconstructed;
  const nv = Fn(() => {
    const c = color.rgb.max(0), l = c.dot(vec3(.2126, .7152, .0722)), a = l.mul(26);
    const n = a.div(a.add(.18)), s = n.pow(1.3), h = n.oneMinus().pow(1.3);
    const mapped = s.mul(.82).div(s.add(h).max(.000001));
    const lifted = mix(c.mul(mapped.div(l.max(.000001))), vec3(mapped), .06);
    const peak = lifted.r.max(lifted.g).max(lifted.b);
    const grain = screenCoordinate.add(clock.mul(36).floor()).dot(vec2(12.9898,78.233)).sin().mul(43758.5453).fract().sub(.5);
    const v = screenUV.sub(.5);
    return vec4(lifted.div(peak.sub(.8).max(0).add(1)).mul(v.dot(v).mul(-.12).add(1)).mul(grain.mul(.045).add(1)).mul(.25), 1);
  })();
  const output = renderOutput(night.select(nv, color), renderer.toneMapping, renderer.outputColorSpace);
  const intermediateFormat = { type: hdr ? HalfFloatType : UnsignedByteType };
  const aaInput = mode === 'fxaa' ? rtt(output, null, null, intermediateFormat) : undefined;
  const aa = aaInput ? fxaa(aaInput) : output;
  const source = sharpen && !temporal ? rtt(aa, null, null, intermediateFormat) : undefined;
  const filtered = source && Fn(() => {
    const uv = screenUV, step = vec2(1).div(screenSize);
    const center = source.sample(uv);
    const x = vec2(step.x, 0), y = vec2(0, step.y);
    const a = source.sample(uv.sub(x)).rgb, b = source.sample(uv.add(x)).rgb;
    const c = source.sample(uv.sub(y)).rgb, d = source.sample(uv.add(y)).rgb;
    const low = center.rgb.min(a).min(b).min(c).min(d), high = center.rgb.max(a).max(b).max(c).max(d);
    const span = high.sub(low);
    const gain = (v: typeof span.x) => smoothstep(.015,.08,v).mul(.24).mul(float(1).sub(smoothstep(.18,.5,v).mul(.8)));
    const weight = vec3(gain(span.r),gain(span.g),gain(span.b));
    return vec4(center.rgb.add(weight.mul(center.rgb.sub(a.add(b).add(c).add(d).mul(.25)))).clamp(low, high), center.a);
  })();
  const overlay = new RenderTarget(1, 1, { type: UnsignedByteType });
  const markers = texture(overlay.texture, screenUV);
  const straight = vec4(markers.rgb.div(markers.a.max(.000001)), 1);
  const displayMarkers = renderOutput(straight, renderer.toneMapping, renderer.outputColorSpace);
  const pipeline = new RenderPipeline(renderer, mix(vec4((filtered || aa) as Node<'vec4'>), vec4(displayMarkers), markers.a));
  pipeline.outputColorTransform = false;
  let cpuPhases: { worldMs: number; overlayMs: number; postMs: number } | null = null;
  const updateWorld = world.updateBefore.bind(world);
  world.updateBefore = frame => {
    if (!cpuPhases) return updateWorld(frame);
    const start = performance.now();
    try {
      updateWorld(frame);
    } finally {
      cpuPhases.worldMs += performance.now() - start;
    }
  };
  return {
    target: world.renderTarget,
    overlayTarget: overlay,
    get cpuPhases() { return cpuPhases; },
    mrt: world.getMRT(),
    get temporalUpscaler() { return upscaler?.upscaler; },
    get temporalReady() { return upscaler?.upscaler?.isReady ?? false; },
    ambientOcclusion: Boolean(occlusion),
    bloom: Boolean(glow),
    setRenderScale(scale: number) {
      const inputScale = temporal ? scale : 1;
      world.setResolutionScale(inputScale);
      aoColor?.setResolutionScale(inputScale);
      resolvedDepth?.setResolutionScale(inputScale);
      if (occlusion) occlusion.resolutionScale = inputScale * .5;
    },
    resetHistory() { upscaler?.upscaler?.resetHistory(); },
    draw(enabled: boolean, time: number, profile = false) {
      const phases = cpuPhases = profile ? { worldMs: 0, overlayMs: 0, postMs: 0 } : null;
      const instance = upscaler?.upscaler;
      if (instance) {
        instance.settings.sharpness = sharpen ? .35 : 0;
        instance.gpuTiming = profile;
      }
      night.value = enabled;
      clock.value = time;
      overlay.setSize(renderer.domElement.width, renderer.domElement.height);
      const mask = camera.layers.mask, alpha = renderer.getClearAlpha();
      const previous = renderer.getRenderTarget();
      const overlayStart = phases ? performance.now() : 0;
      try {
        camera.layers.set(overlayLayer);
        renderer.setClearAlpha(0);
        renderer.setRenderTarget(overlay);
        renderer.render(overlayScene, camera);
      } finally {
        camera.layers.mask = mask;
        renderer.setClearAlpha(alpha);
        renderer.setRenderTarget(previous);
      }
      if (phases) phases.overlayMs = performance.now() - overlayStart;
      const postStart = phases ? performance.now() : 0;
      pipeline.render();
      if (phases) phases.postMs = Math.max(0, performance.now() - postStart - phases.worldMs);
    },
    dispose() {
      pipeline.dispose();
      if (upscaler) { upscaler.dispose(); velocity.setProjectionMatrix(null); }
      world.dispose();
      occlusion?.dispose();
      aoColor?.dispose();
      resolvedDepth?.dispose();
      glow?.dispose();
      overlay.dispose();
      for (const intermediate of [aaInput, source]) {
        intermediate?.renderTarget?.dispose();
        intermediate?.dispose();
      }
      aa.dispose();
    },
  };
}

export { surfaceMaterial } from './modern-character';
export * from './modern-materials';
