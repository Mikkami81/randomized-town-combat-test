import { turnServers } from './turn.js';

const lifetime = 90_000;
const pendingLifetime = 60_000;
const relayLifetime = 20_000;
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const validId = value => typeof value === 'string' && /^[\da-f-]{36}$/i.test(value);
const validSdp = (description, type) => description?.type === type && typeof description.sdp === 'string'
  && description.sdp.length > 0 && description.sdp.length <= 24_000;
const playerId = async id => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id))),
  byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 24);

async function match(request, env) {
  const db = env.DB;
  if (request.method !== 'POST') return reply({ error: '请求方式无效。' }, 405);
  const body = await request.json().catch(() => null);
  if (!body || !validId(body.id)) return reply({ error: '匹配请求无效。' }, 400);
  const { action, id, code } = body;
  const mode = body.mode === 'relay' ? 'relay' : 'p2p';
  if (mode === 'relay' && (action === 'create' || action === 'join')) {
    if (!env.MATCH_RELAY_PASSWORD) return reply({ error: '站点中转尚未启用。' }, 503);
    if (body.password !== env.MATCH_RELAY_PASSWORD) return reply({ error: '站点中转密码错误。' }, 403);
  }
  const now = Date.now();
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 24) : '';
  const edgeCountry = request.cf?.country ?? body.country ?? request.headers.get('CF-IPCountry');
  const country = typeof edgeCountry === 'string' && /^[A-Z]{2}$/.test(edgeCountry) && edgeCountry !== 'XX' ? edgeCountry : '';
  const location = [country, request.cf?.region].filter(Boolean).join(' · ').slice(0, 80);
  if (action === 'create' && name) {
    const map = body.map ?? 'cqb';
    const seed = typeof body.seed === 'string' ? body.seed.trim().slice(0, 64) : '';
    if (!['cqb', 'random', 'push'].includes(map) || (map !== 'cqb' && !seed)) return reply({ error: '地图或种子无效。' }, 400);
    await db.batch([
      db.prepare('DELETE FROM match_relay WHERE code IN (SELECT code FROM match_rooms WHERE expires <= ?)').bind(now),
      db.prepare('DELETE FROM match_guests WHERE expires <= ? OR code IN (SELECT code FROM match_rooms WHERE expires <= ?)').bind(now, now),
      db.prepare('DELETE FROM match_rooms WHERE expires <= ?').bind(now),
    ]);
    for (let attempt = 0; attempt < 4; attempt++) {
      const next = Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => alphabet[byte % alphabet.length]).join('');
      const result = await db.prepare('INSERT OR IGNORE INTO match_rooms (code, host, name, location, expires, mode, map, seed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(next, id, name, location, now + lifetime, mode, map, seed).run();
      if (result.meta.changes) return reply({ code: next, host: { id: 'host', name, location, slot: 0 }, world: { map, seed } });
    }
    return reply({ error: '生成匹配码失败，请重试。' }, 503);
  }
  if (typeof code !== 'string' || !/^[A-HJ-NP-Z2-9]{8}$/.test(code)) return reply({ error: '请输入 8 位匹配码。' }, 400);
  const room = await db.prepare('SELECT host, name, location, mode, map, seed FROM match_rooms WHERE code = ? AND expires > ?').bind(code, now).first();
  if (!room) return reply({ error: '房间已关闭或匹配码不存在。' }, 404);
  if (room.mode !== mode) return reply({ error: '该匹配码属于另一种联机方式。' }, 409);
  const host = { id: 'host', name: room.name, location: room.location, slot: 0 };
  const isHost = id === room.host;
  const world = { map: room.map, seed: room.seed };
  if (action === 'ice' && mode === 'p2p') return reply({ servers: await turnServers(env, id) });

  if (action === 'join' && name && !isHost && (mode === 'relay' || validSdp(body.description, 'offer'))) {
    const publicId = await playerId(id);
    const [, , inserted] = await db.batch([
      db.prepare('DELETE FROM match_relay WHERE code = ? AND slot IN (SELECT slot FROM match_guests WHERE code = ? AND expires <= ?)')
        .bind(code, code, now),
      db.prepare('DELETE FROM match_guests WHERE code = ? AND expires <= ?').bind(code, now),
      db.prepare(`WITH RECURSIVE slots(slot) AS (SELECT 1 UNION ALL SELECT slot + 1 FROM slots WHERE slot < 7)
        INSERT OR IGNORE INTO match_guests (code, id, slot, name, location, offer, expires)
        SELECT ?, ?, slot, ?, ?, ?, ? FROM slots
        WHERE EXISTS (SELECT 1 FROM match_rooms WHERE code = ? AND host = ? AND expires > ?)
          AND slot NOT IN (SELECT slot FROM match_guests WHERE code = ?) ORDER BY slot LIMIT 1`)
        .bind(code, id, name, location, mode === 'relay' ? publicId : JSON.stringify(body.description),
          now + (mode === 'relay' ? relayLifetime : pendingLifetime), code, room.host, now, code),
    ]);
    const guest = await db.prepare('SELECT slot FROM match_guests WHERE code = ? AND id = ?').bind(code, id).first();
    if (!inserted.meta.changes && !guest) return reply({ error: '房间已满或已关闭。' }, 409);
    return reply({ host, self: { id: publicId, name, location, slot: guest.slot }, world });
  }
  if (action === 'relay' && mode === 'relay') {
    return relayFrame(db, { body, code, id, isHost, host, now });
  }
  if (mode === 'relay' && !['leave', 'close'].includes(action)) return reply({ error: '匹配请求无效。' }, 400);
  if (action === 'poll') {
    if (!isHost) {
      const guest = await db.prepare('SELECT answer FROM match_guests WHERE code = ? AND id = ? AND expires > ?').bind(code, id, now).first();
      if (!guest) return reply({ error: '加入请求已失效，请重试。' }, 404);
      return reply({ answer: guest.answer && JSON.parse(guest.answer) });
    }
    const [, guests] = await db.batch([
      db.prepare('UPDATE match_rooms SET expires = ? WHERE code = ? AND host = ?').bind(now + lifetime, code, id),
      db.prepare(`SELECT id, name, location, slot, offer FROM match_guests WHERE code = ? AND expires > ? AND answer IS NULL`).bind(code, now),
    ]);
    return reply({ guests: await Promise.all(guests.results.map(async ({ offer, id: key, ...guest }) =>
      ({ ...guest, id: await playerId(key), key, description: JSON.parse(offer) }))) });
  }
  if (action === 'answer' && isHost && validId(body.guest) && validSdp(body.description, 'answer')) {
    await db.prepare('UPDATE match_guests SET answer = ? WHERE code = ? AND id = ? AND expires > ?')
      .bind(JSON.stringify(body.description), code, body.guest, now).run();
    return reply({});
  }
  if (action === 'ready' && isHost && validId(body.guest)) {
    await db.prepare('UPDATE match_guests SET expires = ?, offer = ?, answer = ? WHERE code = ? AND id = ? AND answer IS NOT NULL')
      .bind(Number.MAX_SAFE_INTEGER, '', '', code, body.guest).run();
    return reply({});
  }
  if (action === 'leave' || (action === 'drop' && isHost && validId(body.guest))) {
    const guest = action === 'leave' ? id : body.guest;
    await db.batch([
      db.prepare('DELETE FROM match_relay WHERE code = ? AND slot = (SELECT slot FROM match_guests WHERE code = ? AND id = ?)').bind(code, code, guest),
      db.prepare('DELETE FROM match_guests WHERE code = ? AND id = ?').bind(code, guest),
    ]);
    return reply({});
  }
  if (action === 'close' && isHost) {
    await db.batch([
      db.prepare('DELETE FROM match_relay WHERE code = ?').bind(code),
      db.prepare('DELETE FROM match_guests WHERE code = ?').bind(code),
      db.prepare('DELETE FROM match_rooms WHERE code = ? AND host = ?').bind(code, id),
    ]);
    return reply({});
  }
  return reply({ error: '匹配请求无效。' }, 400);
}

const poseFields = ['x', 'y', 'z', 'yaw', 'pitch', 'gait', 'stride', 'pose', 'prone', 'seated', 'sprint', 'hp'];
const xm30Fields = ['x', 'z', 'yaw', 'speed', 'gear', 'hp'];
const token = value => typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
const validArea = value => typeof value === 'string' && value.length <= 32 && /^(-?\d+:-?\d+)?$/.test(value);
function xm30Motion(value) {
  if (!value || !xm30Fields.every(key => Number.isFinite(value[key])) || Math.abs(value.speed) > 25
    || ![0, 1, 2].includes(value.gear) || value.hp < 0 || value.hp > 1000
    || !Array.isArray(value.turrets) || value.turrets.length !== 4 || !value.turrets.every(Number.isFinite)) return;
  return { ...Object.fromEntries(xm30Fields.map(key => [key, value[key]])), turrets: value.turrets };
}

function relayPose(value, isHost) {
  const fields = [...poseFields, ...['chunkX', 'chunkZ'].filter(field => Number.isSafeInteger(value[field]))];
  const pose = Object.fromEntries(fields.map(key => [key, value[key]]));
  if (validArea(value.area)) pose.area = value.area;
  const { xm30, ride } = value;
  if (isHost && xm30 && token(xm30.id) && validArea(xm30.area)) {
    const motion = xm30Motion(xm30.motion);
    const seat = xm30.seat && token(xm30.seat.player) && token(xm30.seat.request)
      ? { player: xm30.seat.player, request: xm30.seat.request } : undefined;
    if (motion) pose.xm30 = { id: xm30.id, area: xm30.area, motion, seat };
  }
  if (!isHost && ride && token(ride.id) && token(ride.request)) {
    const motion = xm30Motion(ride.motion);
    if (ride.motion === undefined || motion) pose.ride = { id: ride.id, request: ride.request, motion };
  }
  if (isHost && value.battle) {
    const { seq, x, z, round, bots, score, damage, aid, mortar } = value.battle;
    if ([seq, x, z].every(Number.isSafeInteger) && Array.isArray(bots) && Array.isArray(score)
      && score.length === 4 && score.every(Number.isSafeInteger)) {
      pose.battle = { seq, x, z, score, bots: bots.slice(0, 256).filter(bot => Array.isArray(bot)
        && bot.length === 13 && bot.every(Number.isSafeInteger)) };
      if (Array.isArray(round) && round.length === 6 && ['capture', 'defend', 'retake', 'clear'].includes(round[1])
        && [round[0], ...round.slice(2)].every(Number.isFinite)) pose.battle.round = round;
      if (Array.isArray(mortar) && mortar.length === 5 && Number.isSafeInteger(mortar[0])
        && mortar.every(Number.isFinite) && mortar[4] >= 0) pose.battle.mortar = mortar;
      if (damage && typeof damage === 'object') pose.battle.damage = Object.fromEntries(Object.entries(damage).slice(0, 7)
        .filter(([id, amount]) => token(id) && typeof amount === 'number' && Number.isFinite(amount) && amount >= 0));
      if (aid && typeof aid === 'object') pose.battle.aid = Object.fromEntries(Object.entries(aid).slice(0, 7)
        .filter(([id, count]) => token(id) && Number.isSafeInteger(count) && count >= 0));
    }
  } else if (!isHost && Array.isArray(value.shots)) {
    pose.shots = value.shots.slice(-16).filter(shot => Array.isArray(shot) && (shot.length === 8 || shot.length === 9)
      && Number.isSafeInteger(shot[0]) && token(shot[1]) && shot.slice(2).every(Number.isFinite));
  }
  const { mark } = value;
  if (!isHost && Array.isArray(mark) && mark.length === 7 && Number.isSafeInteger(mark[0])
    && mark.every(Number.isFinite)) pose.mark = mark;
  if (!isHost && Array.isArray(value.aid) && value.aid.length === 2 && Number.isSafeInteger(value.aid[0])
    && (Number.isSafeInteger(value.aid[1]) || token(value.aid[1]))) pose.aid = value.aid;
  return pose;
}

async function relayFrame(db, { body, code, id, isHost, host, now }) {
  const expires = isHost ? lifetime : relayLifetime;
  const participant = isHost ? 'SELECT 0 AS slot FROM match_rooms WHERE code = ? AND host = ? AND expires > ?'
    : 'SELECT slot FROM match_guests WHERE code = ? AND id = ? AND expires > ?';
  const renew = isHost ? 'UPDATE match_rooms SET expires = ? WHERE code = ? AND host = ? AND expires > ?'
    : 'UPDATE match_guests SET expires = ? WHERE code = ? AND id = ? AND expires > ?';
  const jobs = [db.prepare(renew).bind(now + expires, code, id, now)];
  if (body.pose && poseFields.every(field => Number.isFinite(body.pose[field]))) {
    const pose = JSON.stringify(relayPose(body.pose, isHost));
    const latency = Number.isFinite(body.latency) ? Math.max(0, Math.min(30_000, Math.round(body.latency))) : null;
    jobs.push(db.prepare(`INSERT INTO match_relay (code, slot, pose, latency)
      SELECT ?, member.slot, ?, ? FROM (${participant}) member WHERE 1
      ON CONFLICT (code, slot) DO UPDATE SET pose = excluded.pose, latency = excluded.latency`)
      .bind(code, pose, latency, code, id, now));
  }
  jobs.push(db.prepare(`SELECT slots.slot, slots.id, slots.name, slots.location, states.pose, states.latency
    FROM (SELECT 0 AS slot, ? AS id, ? AS name, ? AS location UNION ALL
      SELECT slot, offer AS id, name, location FROM match_guests WHERE code = ? AND expires > ?) slots
    LEFT JOIN match_relay states ON states.code = ? AND states.slot = slots.slot ORDER BY slots.slot`)
    .bind(host.id, host.name, host.location, code, now, code));
  const results = await db.batch(jobs);
  if (!results[0].meta.changes) return reply({ error: '已离开中转房间，请重新加入。' }, 410);
  return reply({ players: results.at(-1).results.map(({ pose, latency, ...player }) =>
    ({ ...player, pose: pose ? JSON.parse(pose) : undefined, latency: latency ?? undefined })) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/match') {
      const asset = packedAssets[url.pathname === '/' ? '/index.html' : url.pathname];
      if (!asset) return new Response('Not found', { status: 404 });
      const [type, encoded] = asset;
      const content = new Blob([Uint8Array.from(atob(encoded), letter => letter.charCodeAt(0))]);
      const body = request.method === 'HEAD' ? null : content.stream().pipeThrough(new DecompressionStream('gzip'));
      return new Response(body, { headers: { 'Content-Type': `${type}; charset=utf-8`,
        'Cache-Control': type === 'text/html' ? 'no-cache' : 'public, max-age=31536000, immutable' } });
    }
    try {
      return await match(request, env);
    } catch (error) {
      console.error('Match API', error);
      return reply({ error: '匹配服务暂时不可用，请稍后重试。' }, 503);
    }
  },
};
