import { validSharedXm30, validXm30Request, type SharedXm30, type Xm30Request } from './shared-xm30';
import { matchShots, validMatchAid, validMatchMark, type BattleFrame, type MatchAid, type MatchMark, type MatchShot } from './shared-battle';

export type MatchPlayer = { id: string; name: string; location: string; slot: number };
export type PlayerPose = {
  x: number; y: number; z: number; yaw: number; pitch: number; gait: number; stride: number;
  pose: number; prone: number; seated: number; sprint: number; hp: number;
  area?: string; xm30?: SharedXm30; ride?: Xm30Request;
  battle?: BattleFrame; shots?: MatchShot[]; mark?: MatchMark; aid?: MatchAid;
  chunkX?: number; chunkZ?: number;
};
export type RemotePlayer = MatchPlayer & { latency?: number; pose?: PlayerPose };
type Offer = MatchPlayer & { key: string; description: RTCSessionDescriptionInit };
type Peer = { rtc: RTCPeerConnection; player: RemotePlayer; key?: string; channel?: RTCDataChannel; seen: number; revision: number };
type Message = { kind: 'ping' | 'pong'; time: number } | { kind: 'pose'; pose: PlayerPose; revision: number }
  | { kind: 'roster'; players: RemotePlayer[]; revision: number };

const endpoint = import.meta.env.VITE_MATCH_API ?? '/api/match';
const poseFields: (keyof PlayerPose)[] = ['x', 'y', 'z', 'yaw', 'pitch', 'gait', 'stride', 'pose', 'prone', 'seated', 'sprint', 'hp'];
const validPose = (pose: PlayerPose) => pose && poseFields.every(field => Number.isFinite(pose[field]));
const directServers = [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }];

async function visitorCountry(signal: AbortSignal) {
  try {
    const trace = await fetch('/cdn-cgi/trace', { signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]), cache: 'no-store' });
    if (trace.ok) return (await trace.text()).match(/^loc=([A-Z]{2})\r?$/m)?.[1];
  } catch { /* The server can still use its own location metadata. */ }
  return undefined;
}

async function gather(rtc: RTCPeerConnection, description: RTCSessionDescriptionInit, report: (message: string) => void) {
  await rtc.setLocalDescription(description);
  if (rtc.iceGatheringState !== 'complete') {
    await new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        rtc.removeEventListener('icegatheringstatechange', change);
        resolve();
      };
      const change = () => { if (rtc.iceGatheringState === 'complete') finish(); };
      const timer = window.setTimeout(finish, 10_000);
      rtc.addEventListener('icegatheringstatechange', change);
    });
  }
  const local = rtc.localDescription?.toJSON();
  const counts = new Map<string, number>();
  for (const candidate of local?.sdp?.matchAll(/^a=candidate:.*? typ (\w+)/gm) ?? []) {
    const type = candidate[1];
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  const types = [...counts].map(([type, count]) => `${({ host: '本地', srflx: 'STUN', relay: 'TURN' } as Record<string, string>)[type] ?? type} ${count}`).join(' / ');
  report(`ICE 候选${rtc.iceGatheringState === 'complete' ? '收集完成' : '等待超时'} · ${types || '0 个候选'}`);
  return local;
}

export class Match {
  private readonly id = crypto.randomUUID();
  private readonly peers = new Map<string, Peer>();
  private readonly accepting = new Set<string>();
  private readonly abort = new AbortController();
  private timer = 0;
  private heartbeat = 0;
  private sentAt = 0;
  private revision = 0;
  private localPose?: PlayerPose;
  private iceServers?: Promise<RTCIceServer[]>;
  private host?: MatchPlayer;
  private pollFailures = 0;
  private guestRoster: RemotePlayer[] = [];
  code = '';
  self!: MatchPlayer;
  latency?: number;
  world!: MatchWorld;

  constructor(readonly isHost: boolean, readonly mode: MatchMode, private readonly forceTurn: boolean,
    private readonly notify: (message: string, ended?: boolean) => void, readonly report: (message: string) => void) {}

  get running() { return !this.abort.signal.aborted; }
  get sharedXm30() {
    const state = this.guestRoster.find(player => player.id === 'host')?.pose?.xm30;
    return validSharedXm30(state) ? state : undefined;
  }

  get players(): readonly RemotePlayer[] {
    return this.mode === 'p2p' && this.isHost ? [...this.peers.values()].filter(peer => peer.channel?.readyState === 'open').map(peer => peer.player)
      : this.guestRoster.filter(player => player.id !== this.self?.id);
  }

  private async api<T>(action: string, fields: object = {}, detached = false): Promise<T> {
    const timeout = AbortSignal.timeout(9000);
    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, mode: this.mode, code: this.code, id: this.id, ...fields }),
        signal: detached ? timeout : AbortSignal.any([timeout, this.abort.signal]),
        keepalive: detached,
      });
    } catch {
      throw new Error('无法连接匹配服务，请检查网络后重试。');
    }
    const result = await response.json().catch(() => null);
    if (!result || !response.ok) throw Object.assign(new Error(result?.error ?? '此地址没有可用的匹配服务，请使用试玩站链接。'), { status: response.status });
    return result;
  }

  async open(name: string, code: string, world: MatchWorld, password: string) {
    const location = visitorCountry(this.abort.signal);
    if (this.isHost) {
      this.report('向 Sites 请求创建房间。');
      const room = await this.api<{ code: string; host: MatchPlayer; world: MatchWorld }>('create', { name, country: await location, ...world, password });
      this.code = room.code;
      this.self = room.host;
      this.world = room.world;
      this.report('房间已创建，等待其他玩家加入。');
      if (this.mode === 'p2p' && this.forceTurn) await this.getIceServers();
      if (this.mode === 'p2p') this.poll();
    } else if (this.mode === 'relay') {
      this.code = code;
      this.report('向 Sites 校验中转密码和匹配码。');
      const room = await this.api<{ self: MatchPlayer; world: MatchWorld }>('join', { name, country: await location, password });
      this.self = room.self;
      this.world = room.world;
    } else {
      this.code = code;
      this.report('向 Sites 查询房间和 ICE 中继配置。');
      const rtc = await this.connection();
      try {
        const channel = rtc.createDataChannel('match', { ordered: false, maxRetransmits: 0 });
        this.report('收集本机 ICE 候选地址。');
        const description = await gather(rtc, await rtc.createOffer(), this.report);
        const room = await this.api<{ host: MatchPlayer; self: MatchPlayer; world: MatchWorld }>('join', { name, description, country: await location });
        this.host = room.host;
        this.self = room.self;
        this.world = room.world;
        this.report('Sites 已收到连接提议，等待房主应答。');
        const peer = this.addPeer(rtc, room.host);
        this.attach(peer, channel);
        for (let tries = 0; tries < 45 && this.running; tries++) {
          const { answer } = await this.api<{ answer?: RTCSessionDescriptionInit }>('poll');
          if (answer) {
            await rtc.setRemoteDescription(answer);
            this.report('信令握手完成，正在检查 ICE 路径并打开数据通道。');
            break;
          }
          await new Promise(resolve => window.setTimeout(resolve, 650));
        }
        if (!rtc.remoteDescription) throw new Error('主机未响应，请确认房间仍然在线。');
        await new Promise<void>((resolve, reject) => {
          if (channel.readyState === 'open') { resolve(); return; }
          const events = new AbortController();
          const finish = (error?: Error) => {
            clearTimeout(timeout);
            events.abort();
            if (error) reject(error); else resolve();
          };
          const failed = () => finish(new Error('握手成功，但 WebRTC 数据通道未能打开。'));
          const timeout = window.setTimeout(failed, 28_000);
          const { signal } = events;
          channel.addEventListener('open', () => finish(), { signal });
          channel.addEventListener('close', failed, { signal });
          this.abort.signal.addEventListener('abort', failed, { signal });
        });
      } catch (error) {
        rtc.close();
        throw error;
      }
    }
    if (!this.running) throw new Error('已离开房间。');
    if (this.mode === 'relay') {
      await this.relayFrame();
      this.report('Sites 中转已连接，可以加载地图。');
      this.pollRelay();
    } else this.heartbeat = window.setInterval(() => this.pulse(), 1000);
  }

  private getIceServers() {
    return this.iceServers ??= this.api<{ servers: RTCIceServer[] }>('ice').then(({ servers }) => {
      const hasTurn = servers.some(server => [server.urls].flat().some(url => /^turns?:/.test(url)));
      this.report(hasTurn ? '已取得 TURN 配置，ICE 会尝试允许的连接路径。' : '此房间当前可用 STUN，Sites 未返回 TURN 配置。');
      if (this.forceTurn && !hasTurn) throw new Error('房间没有可用的 TURN 中继配置。');
      return [...directServers, ...servers];
    }).catch(error => { this.iceServers = undefined; throw error; });
  }

  private async connection() {
    const rtc = new RTCPeerConnection({ iceServers: await this.getIceServers(), iceTransportPolicy: this.forceTurn ? 'relay' : 'all' });
    const warnings = new Set<string>();
    rtc.onicecandidateerror = ({ url, errorCode }) => {
      const warning = `${url || 'ICE 服务'} · ${errorCode}`;
      if (warnings.has(warning)) return;
      warnings.add(warning);
      this.report(`ICE 候选服务异常 · ${warning}`);
    };
    return rtc;
  }

  private addPeer(rtc: RTCPeerConnection, player: MatchPlayer, key?: string) {
    const peer: Peer = { rtc, player, key, seen: performance.now(), revision: 0 };
    this.peers.set(player.id, peer);
    rtc.onconnectionstatechange = () => {
      this.report(`${player.name} · WebRTC ${rtc.connectionState}`);
      if (rtc.connectionState === 'failed' || rtc.connectionState === 'closed') this.drop(peer);
    };
    rtc.oniceconnectionstatechange = () => this.report(`${player.name} · ICE ${rtc.iceConnectionState}`);
    return peer;
  }

  private async accept(offer: Offer) {
    const { description, key, ...player } = offer;
    this.accepting.add(player.id);
    let peer: Peer | undefined;
    try {
      this.report(`${player.name} · 已收到提议，正在收集房主的 ICE 候选。`);
      peer = this.addPeer(await this.connection(), player, key);
      if (!this.running) { this.drop(peer); return; }
      const current = peer;
      peer.rtc.ondatachannel = event => this.attach(current, event.channel);
      await peer.rtc.setRemoteDescription(description);
      const answer = await gather(peer.rtc, await peer.rtc.createAnswer(), message => this.report(`${player.name} · ${message}`));
      await this.api('answer', { guest: key, description: answer });
      this.report(`${player.name} · 信令应答已发送，正在等待数据通道。`);
    } catch (error) {
      this.report(`${player.name} · ${String((error as Error).message)}`);
      if (peer) this.drop(peer);
      else if (this.running) void this.api('drop', { guest: key }).catch(() => undefined);
    } finally { this.accepting.delete(player.id); }
  }

  private poll() {
    const run = async () => {
      try {
        const { guests } = await this.api<{ guests: Offer[] }>('poll');
        this.pollFailures = 0;
        for (const offer of guests) if (!this.peers.has(offer.id) && !this.accepting.has(offer.id)) void this.accept(offer);
      } catch (error) {
        if (this.running && ++this.pollFailures === 3) this.notify(String((error as Error).message));
        // A sleeping host can keep established peers even when the room lease expires.
      } finally {
        if (this.running) this.timer = window.setTimeout(run, 900);
      }
    };
    void run();
  }

  private attach(peer: Peer, channel: RTCDataChannel) {
    peer.channel = channel;
    channel.onopen = () => {
      peer.seen = performance.now();
      this.report(`${peer.player.name} · WebRTC 数据通道已打开。`);
      void this.reportRoute(peer);
      if (this.isHost) {
        void this.api('ready', { guest: peer.key }).catch(() => undefined);
        this.broadcast();
      }
    };
    channel.onclose = () => this.drop(peer);
    channel.onmessage = event => {
      if (typeof event.data !== 'string' || event.data.length > 50_000) return;
      let message: Message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (!message) return;
      peer.seen = performance.now();
      if (message.kind === 'ping' && Number.isFinite(message.time)) this.send(peer, { kind: 'pong', time: message.time });
      if (message.kind === 'pong' && Number.isFinite(message.time)) {
        peer.player.latency = Math.max(0, Math.round(performance.now() - message.time));
        if (!this.isHost) this.latency = peer.player.latency;
      }
      if (message.kind !== 'pose' && message.kind !== 'roster') return;
      if (!Number.isSafeInteger(message.revision) || message.revision <= peer.revision) return;
      if (this.isHost && message.kind === 'pose' && validPose(message.pose)) {
        peer.revision = message.revision;
        const { xm30: _xm30, battle: _battle, ride, shots, ...pose } = message.pose;
        peer.player.pose = { ...pose, ride: validXm30Request(ride) ? ride : undefined, shots: matchShots(shots),
          mark: validMatchMark(pose.mark) ? pose.mark : undefined, aid: validMatchAid(pose.aid) ? pose.aid : undefined };
      }
      if (!this.isHost && message.kind === 'roster' && Array.isArray(message.players)) {
        peer.revision = message.revision;
        this.guestRoster = message.players;
      }
    };
  }

  private async reportRoute(peer: Peer) {
    try {
      const stats = await peer.rtc.getStats();
      const reports = new Map<string, { type: string; selectedCandidatePairId?: string; localCandidateId?: string;
        remoteCandidateId?: string; candidateType?: string; relayProtocol?: string; protocol?: string }>();
      stats.forEach((entry, id) => reports.set(id, entry));
      const transport = [...reports.values()].find(entry => entry.type === 'transport' && entry.selectedCandidatePairId);
      const pair = reports.get(transport?.selectedCandidatePairId ?? '');
      if (!pair) return;
      const local = reports.get(pair.localCandidateId ?? '');
      const remote = reports.get(pair.remoteCandidateId ?? '');
      const relay = local?.candidateType === 'relay' || remote?.candidateType === 'relay';
      const protocol = local?.relayProtocol ?? local?.protocol;
      this.report(`${peer.player.name} · ${relay ? 'TURN 中继' : 'P2P 直连'}${protocol ? ` · ${protocol.toUpperCase()}` : ''}`);
    } catch { /* Stats may become unavailable if the channel closes. */ }
  }

  private async relayFrame() {
    const sent = performance.now();
    const { players } = await this.api<{ players: RemotePlayer[] }>('relay', { pose: this.localPose, latency: this.latency });
    this.latency = Math.round(performance.now() - sent);
    this.guestRoster = players;
  }

  private pollRelay() {
    const run = async () => {
      const next = performance.now() + (this.localPose ? 125 : 500);
      try {
        await this.relayFrame();
        if (this.pollFailures) this.report('Sites 中转已恢复。');
        this.pollFailures = 0;
      } catch (error) {
        if (!this.running) return;
        this.pollFailures++;
        if ([404, 410].includes((error as { status?: number }).status ?? 0) || this.pollFailures >= 5) {
          this.close();
          this.notify((error as Error).message, true);
        } else if (this.pollFailures === 1) this.report('Sites 中转暂时失联，正在重试。');
      } finally {
        if (this.running) this.timer = window.setTimeout(run, Math.max(0, next - performance.now()));
      }
    };
    this.timer = window.setTimeout(run, 125);
  }

  private send(peer: Peer, message: Message) {
    const { channel } = peer;
    if (channel?.readyState === 'open' && channel.bufferedAmount < 24_000) channel.send(JSON.stringify(message));
  }

  private broadcast() {
    const players = [{ ...this.self, pose: this.localPose }, ...this.players];
    const revision = ++this.revision;
    for (const peer of this.peers.values()) this.send(peer, { kind: 'roster', players, revision });
  }

  private pulse() {
    const time = performance.now();
    for (const peer of this.peers.values()) {
      if (time - peer.seen > 35_000) this.drop(peer);
      else this.send(peer, { kind: 'ping', time });
    }
    if (this.isHost) this.broadcast();
  }

  update(now: number, pose: PlayerPose) {
    if (!this.running || now < this.sentAt) return;
    this.sentAt = now + (this.isHost && pose.battle ? 125 : 50);
    this.localPose = pose;
    if (this.mode === 'relay') return;
    if (this.isHost) this.broadcast();
    else if (this.host) {
      const peer = this.peers.get(this.host.id);
      if (peer) this.send(peer, { kind: 'pose', pose, revision: ++this.revision });
    }
  }

  private drop(peer: Peer) {
    if (this.peers.get(peer.player.id) !== peer) return;
    this.peers.delete(peer.player.id);
    peer.rtc.close();
    if (!this.running) return;
    if (this.isHost) {
      void this.api('drop', { guest: peer.key }).catch(() => undefined);
      this.broadcast();
    } else {
      this.close();
      this.notify('与主机的连接已断开。', true);
    }
  }

  close() {
    if (!this.running) return;
    this.abort.abort();
    clearTimeout(this.timer);
    clearInterval(this.heartbeat);
    for (const peer of this.peers.values()) peer.rtc.close();
    this.peers.clear();
    this.guestRoster = [];
    if (this.code) void this.api(this.isHost ? 'close' : 'leave', {}, true).catch(() => undefined);
  }
}
import type { MapId } from './config';

export type MatchMode = 'p2p' | 'relay';
export type MatchWorld = { map: MapId; seed: string };
