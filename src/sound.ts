import { Vector3, type Camera } from 'three';
import type { WeaponId } from './config';

type Cue = 'rifle' | 'rocket' | 'report' | 'blast' | 'reload' | 'empty' | 'low' | 'foot' | 'hurt' | 'pass' | 'impact'
  | 'engine' | 'tracks' | 'turret' | 'cannon' | 'cannonReport' | 'suona' | 'airBuzz' | 'jetPass' | 'jetEngine' | 'airCannon';
type VehicleLoop = 'engine' | 'tracks' | 'turret' | 'jetEngine' | 'airCannon';

const duration: Record<Cue, number> = {
  rifle: .14, rocket: .46, report: .85, blast: 1.65, reload: .13, empty: .095, low: .10, foot: .23,
  hurt: .23, pass: .14, impact: .23, engine: 2, tracks: 2, turret: 1.5, cannon: .32, cannonReport: 1.25, suona: .46,
  airBuzz: 1.1, jetPass: 3.2, jetEngine: 2, airCannon: .4,
};
const hurtRates = [.82, .94, 1.07, 1.22];
const hurtHarmonics = Array.from({ length: 20 }, (_, index) => {
  const hz = (index + 1) * 152;
  const formant = (center: number, width: number) => Math.exp(-(((hz - center) / width) ** 2));
  return (.34 + formant(730, 155) + .68 * formant(1120, 185) + .27 * formant(2450, 280)) / (index + 2);
});

export class RangeSound {
  private context?: AudioContext;
  private output?: GainNode;
  private flybyOutput?: GainNode;
  private readonly buffers = new Map<Cue, AudioBuffer>();
  private readonly loops = new Map<VehicleLoop, { source: AudioBufferSourceNode; gain: GainNode; pan: StereoPannerNode }>();
  private readonly forward = new Vector3();
  private readonly up = new Vector3();
  private readonly listenerPosition = new Vector3();
  private readonly vehiclePosition = new Vector3();

  constructor(private readonly volume: () => number) {}

  dispose() {
    const context = this.context;
    this.context = undefined;
    this.buffers.clear();
    this.loops.clear();
    if (context && context.state !== 'closed') void context.close().catch(() => {});
  }

  unlock() {
    try {
      const context = this.context ??= new AudioContext();
      if (!this.output) {
        this.output = context.createGain();
        this.output.gain.value = 0;
        this.output.connect(context.createDynamicsCompressor()).connect(context.destination);
        this.flybyOutput = context.createGain();
        this.flybyOutput.connect(this.output);
        for (const cue of ['engine', 'tracks', 'turret', 'jetEngine', 'airCannon'] as const) this.loop(cue);
        for (const cue of ['rifle', 'report', 'rocket', 'blast', 'pass', 'impact', 'hurt'] as const) this.buffer(cue);
      }
      void context.resume().catch(() => {});
    } catch (error) { console.warn('Audio unavailable', error); }
  }

  active(active: boolean) {
    if (!this.context || !this.output) return;
    const now = this.context.currentTime;
    this.output.gain.setTargetAtTime(active ? this.volume() : 0, now, .025);
  }

  private buffer(cue: Cue) {
    const cached = this.buffers.get(cue);
    if (cached) return cached;
    const context = this.context!;
    const seconds = duration[cue];
    const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * seconds), context.sampleRate);
    const samples = buffer.getChannelData(0);
    let slow = 0, medium = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const t = i / context.sampleRate;
      const n = Math.random() * 2 - 1;
      slow += .016 * (n - slow);
      medium += .16 * (n - medium);
      const tone = (frequency: number) => Math.sin(t * frequency * Math.PI * 2);
      const decay = (rate: number) => Math.exp(-t * rate);
      switch (cue) {
        case 'airBuzz': samples[i] = (.43 * medium + .26 * tone(140) + .2 * tone(70))
          * Math.pow(.5 + .5 * tone(70), 2) * (1 - decay(42)) * decay(1.8); break;
        case 'jetPass': samples[i] = (.55 * slow + .36 * medium + .11 * Math.sin(2 * Math.PI * (270 * t - 23 * t * t)))
          * Math.sin(Math.PI * t / duration.jetPass) ** 2; break;
        case 'jetEngine': samples[i] = .24 * slow + .22 * medium + .065 * tone(420) + .036 * tone(682) + .026 * tone(840); break;
        case 'airCannon': {
          const shot = (t * 70) % 1;
          const pulse = (1 - Math.exp(-shot * 34)) * Math.exp(-shot * 4.6);
          samples[i] = (1.1 * medium + .62 * n + .55 * tone(140) + .3 * tone(70)) * pulse;
          break;
        }
        case 'rifle': samples[i] = (.43 * n + .28 * tone(117)) * decay(38); break;
        case 'rocket': samples[i] = (.32 * medium + .28 * tone(54)) * decay(11)
          + .34 * n * (1 - decay(38)) * decay(9); break;
        case 'report': samples[i] = (.56 * medium + .27 * tone(175) + .16 * tone(390)) * decay(23)
          + (.37 * slow + .19 * tone(79)) * (1 - decay(75)) * decay(4.6); break;
        case 'blast': samples[i] = (.46 * n + .24 * medium) * decay(36)
          + (.45 * slow + .34 * tone(53) + .16 * tone(101)) * (1 - decay(80)) * decay(4.2)
          + .23 * medium * (1 - decay(11)) * decay(2.7); break;
        case 'reload': samples[i] = (.24 * n + .13 * tone(480)) * decay(50); break;
        case 'empty': samples[i] = (.18 * n + .22 * tone(920) + .08 * tone(1730)) * decay(64); break;
        case 'low': samples[i] = (.09 * n + .12 * tone(1020) + .09 * tone(1530)) * decay(42); break;
        case 'foot': samples[i] = (.48 * medium + .23 * slow + .13 * tone(68)) * decay(19); break;
        case 'hurt': {
          const phase = 2 * Math.PI * (178 * t - 106 * t * t) + .19 * tone(23);
          let voice = 0;
          for (let harmonic = 0; harmonic < hurtHarmonics.length; harmonic += 1) {
            voice += hurtHarmonics[harmonic] * Math.sin(phase * (harmonic + 1));
          }
          const envelope = (1 - decay(145)) * decay(9) * Math.min(1, (seconds - t) * 38);
          samples[i] = (.73 * voice + .14 * medium + .05 * n) * envelope;
          break;
        }
        case 'pass': {
          const envelope = Math.sin(Math.PI * t / seconds) ** 3;
          samples[i] = (.23 * n + .30 * Math.sin(2 * Math.PI * (1800 * t - 1900 * t * t))) * envelope;
          break;
        }
        case 'impact': samples[i] = (.44 * medium + .19 * tone(97)) * decay(30) + .15 * n * decay(62); break;
        case 'engine': samples[i] = .17 * tone(42) + .075 * tone(84) + .043 * tone(126) + .13 * slow; break;
        case 'tracks': samples[i] = (.77 * slow + .33 * medium + .08 * tone(58)) * (.73 + .27 * tone(16)); break;
        case 'turret': {
          const whine = Math.sin(2 * Math.PI * 232 * t + .38 * tone(18));
          samples[i] = (.21 * whine + .076 * tone(464) + .042 * tone(710) + .13 * medium) * (.83 + .17 * tone(34));
          break;
        }
        case 'cannon': {
          const thump = Math.sin(2 * Math.PI * (84 * t - 96 * t * t));
          const bolt = t - .079;
          const clack = bolt >= 0 ? (.27 * n + .19 * tone(530) + .15 * tone(1420)) * Math.exp(-bolt * 74) : 0;
          samples[i] = (.62 * n + .39 * medium) * decay(92)
            + (.66 * thump + .39 * slow) * (1 - decay(180)) * decay(19) + .34 * medium * decay(28) + clack;
          break;
        }
        case 'cannonReport': samples[i] = (.37 * medium + .31 * tone(147)) * decay(22)
          + (.56 * slow + .31 * tone(69) + .11 * tone(99)) * (1 - decay(68)) * decay(5.1); break;
        case 'suona': {
          const phase = 2 * Math.PI * (575 * t - 18 * (1 - decay(22)) / 22) + .64 * tone(7);
          const reed = .48 * Math.sin(phase) + .30 * Math.sin(phase * 2)
            + .20 * Math.sin(phase * 3) + .09 * Math.sin(phase * 5);
          samples[i] = (reed + medium * .08) * Math.min(t * 42, (seconds - t) * 14, 1);
          break;
        }
      }
      if (cue === 'engine' || cue === 'tracks' || cue === 'turret' || cue === 'jetEngine') {
        // A short fade at the loop boundary keeps procedural noise from clicking.
        samples[i] *= Math.min(1, t * 140, (seconds - t) * 140);
      }
    }
    this.buffers.set(cue, buffer);
    return buffer;
  }

  private loop(cue: VehicleLoop) {
    const context = this.context!;
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = this.buffer(cue);
    source.loop = true;
    gain.gain.value = 0;
    const pan = context.createStereoPanner();
    source.connect(gain).connect(pan).connect(this.output!);
    source.start();
    this.loops.set(cue, { source, gain, pan });
  }

  listen(camera: Camera) {
    this.listenerPosition.copy(camera.position);
    camera.getWorldDirection(this.forward);
    this.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    this.forward.cross(this.up).normalize();
  }

  private spatial(position: Vector3, max: number) {
    const offset = this.vehiclePosition.copy(position).sub(this.listenerPosition);
    const distance = offset.length();
    return {
      pan: distance > .01 ? offset.dot(this.forward) / distance : 0,
      gain: distance < max ? (1 - (distance / max) ** 2) / (1 + distance / (max * .08)) : 0,
      distance,
    };
  }

  private play(cue: Cue, volume: number, rate = 1, pan = 0, cutoff = 13500, delay = 0) {
    const context = this.context;
    if (!context || !this.output || context.state !== 'running' || volume < .0003) return;
    const source = context.createBufferSource();
    const gain = context.createGain();
    const panner = context.createStereoPanner();
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    source.buffer = this.buffer(cue);
    source.playbackRate.value = rate;
    gain.gain.value = volume;
    panner.pan.value = pan;
    source.connect(filter).connect(panner).connect(gain).connect(cue === 'jetPass' ? this.flybyOutput ?? this.output : this.output);
    source.onended = () => { source.disconnect(); filter.disconnect(); panner.disconnect(); gain.disconnect(); };
    source.start(context.currentTime + delay);
  }

  shot(id: WeaponId, position: Vector3, { local = false, lowMagazine = false } = {}) {
    const close = local ? { pan: 0, gain: 1, distance: 0 } : this.spatial(position, 280);
    const far = this.spatial(position, 2100);
    const distance = local ? 0 : far.distance;
    const reportGain = Math.max(0, 1 - (distance / 2100) ** 2)
      / (1 + distance / 230) ** 1.14;
    this.play(id === 'rpg7' ? 'rocket' : 'rifle', close.gain * .85, 1, close.pan, 10000 / (1 + close.distance / 150), Math.min(1, close.distance / 343));
    // The player's report arrives just after the muzzle crack, where it is easier to hear.
    this.play('report', reportGain * (id === 'rpg7' ? 1.22 : 1), id === 'rpg7' ? .77 : 1,
      local ? 0 : far.pan, Math.max(520, 3600 / (1 + distance / 380)), local ? .08 : distance / 343);
    if (lowMagazine) this.play('low', .62, 1, 0, 7600, .02);
  }

  cannonShot(position: Vector3) {
    const close = this.spatial(position, 360);
    const far = this.spatial(position, 2600);
    const rate = .97 + Math.random() * .06;
    this.play('cannon', close.gain * 1.32, rate, close.pan,
      11500 / (1 + close.distance / 100), close.distance / 343);
    const report = Math.max(0, 1 - (far.distance / 2600) ** 2) / (1 + far.distance / 285) ** 1.22;
    this.play('cannonReport', report * 1.04, rate, far.pan,
      Math.max(450, 3200 / (1 + far.distance / 245)), far.distance / 343 + .035);
  }

  airReport(position: Vector3, ambient: boolean) {
    const { pan, distance } = this.spatial(position, 10000);
    const gain = Math.max(0, 1 - distance / 10000) / (1 + distance / 1400);
    const delay = distance / 343;
    this.play('airBuzz', gain * .84, 1, pan, Math.max(520, 6500 / (1 + distance / 420)), delay);
    if (ambient) for (const offset of [0, .19, .42])
      this.play('blast', gain * .29, .78 + offset * .2, pan, 760, delay + .85 + offset);
  }

  jetPass(position: Vector3) {
    const { pan, distance } = this.spatial(position, 32000);
    const gain = Math.max(0, 1 - (distance / 32000) ** 2) / (1 + distance / 8200);
    this.play('jetPass', gain * 1.22, 1, pan, Math.max(550, 4400 / (1 + distance / 3200)), distance / 343);
  }

  aircraft(throttle: number | undefined, firing: boolean) {
    if (this.flybyOutput && this.context) this.flybyOutput.gain.setTargetAtTime(Number(throttle === undefined), this.context.currentTime, .02);
    this.updateLoop('jetEngine', throttle === undefined ? 0 : .26 + throttle * .32, .8 + (throttle ?? 0) * .52, 0);
    this.updateLoop('airCannon', firing ? 1.25 : 0, 1, 0, .009);
  }

  reload(stage: 'start' | 'finish') { this.play('reload', .8, stage === 'start' ? .82 : 1.32); }
  empty() { this.play('empty', .85, 1, 0, 8700, .035); }
  suona() { this.play('suona', .31, .97 + Math.random() * .06, 0, 5300); }
  foot(crouched: boolean, sprinting: boolean) { this.play('foot', crouched ? .075 : sprinting ? .15 : .105, .85 + Math.random() * .3); }

  botFoot(position: Vector3, crouched: boolean, sprinting: boolean) {
    const { pan, gain, distance } = this.spatial(position, 24);
    this.play('foot', gain * (crouched ? .032 : sprinting ? .072 : .052), .86 + Math.random() * .28,
      pan, 6500 / (1 + distance / 18));
  }

  botHurt(position: Vector3) {
    const { pan, gain, distance } = this.spatial(position, 72);
    const rate = hurtRates[Math.floor(Math.random() * hurtRates.length)];
    this.play('hurt', gain * .57, rate, pan, 6500 / (1 + distance / 28));
  }

  bullet(cue: 'pass' | 'impact' | 'blast', position: Vector3) {
    if (cue === 'blast') {
      const { pan, distance } = this.spatial(position, 1750);
      const gain = Math.max(0, 1 - (distance / 1750) ** 2) / (1 + distance / 820);
      this.play('blast', gain * 1.24, .96 + Math.random() * .08, pan,
        Math.max(620, 8200 / (1 + distance / 170)), distance / 343);
      return;
    }
    const { pan, gain } = this.spatial(position, cue === 'pass' ? 18 : 32);
    this.play(cue, gain * 1.35, .91 + Math.random() * .18, pan);
  }

  vehicle(position: Vector3 | undefined, speed: number, gear: number, occupied: boolean) {
    const spatial = position && !occupied ? this.spatial(position, 115) : { gain: Number(occupied), pan: 0 };
    const movement = Math.min(1, Math.abs(speed) / 26);
    const rolling = Math.min(1, Math.abs(speed) / 5);
    this.updateLoop('engine', spatial.gain * (.19 + movement * .22), .69 + movement * .74 + gear * .07, spatial.pan);
    this.updateLoop('tracks', spatial.gain * rolling * (.105 + movement * .085), .78 + movement * .55, spatial.pan);
  }

  turret(position: Vector3 | undefined, motion: number, occupied: boolean) {
    const spatial = position && !occupied ? this.spatial(position, 78) : { gain: Number(occupied), pan: 0 };
    this.updateLoop('turret', spatial.gain * motion * .14, .82 + motion * .35, spatial.pan);
  }

  private updateLoop(cue: VehicleLoop, rateGain: number, rate: number, pan: number, fade = .08) {
    const loop = this.loops.get(cue);
    if (!loop || !this.context) return;
    const now = this.context.currentTime;
    loop.gain.gain.setTargetAtTime(rateGain, now, fade);
    loop.source.playbackRate.setTargetAtTime(rate, now, .12);
    loop.pan.pan.setTargetAtTime(pan, now, .08);
  }
}
