import { createServer } from 'vite';

const seeds = process.argv.slice(2);
if (!seeds.length) seeds.push('050d236e3e40fce6', '679f828c4a739253', 'b4ae81798797a259');
const vite = await createServer({ optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false } });
const position = ({ x, y, z }) => ({ x, y, z });
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const rounded = n => Number(n.toFixed(1));

try {
  const { BattlefieldAuthority } = await vite.ssrLoadModule('/src/battlefield-authority.ts');
  const { loadSettings } = await vite.ssrLoadModule('/src/settings.ts');
  for (const seed of seeds) {
    const world = await BattlefieldAuthority.create('random', seed, loadSettings(), 120, () => {}, () => {});
    try {
      const { combat } = world;
      const history = new Map();
      const jobs = new WeakMap();
      const stops = [];
      const duration = 240;
      function flush(row) {
        const stop = row.stop;
        if (stop?.samples >= 20) {
          const { samples, ...details } = stop;
          stops.push({ ...details, jobs: Object.fromEntries(Object.entries(details.jobs)
            .map(([group, stats]) => [group, { requestsSeen: stats.requestsSeen, cpuMs: rounded(stats.cpuMs) }])),
          seconds: rounded(samples / 10) });
        }
        row.stop = undefined;
      }
      for (let tick = 1; tick <= duration * 60; tick++) {
        world.beginBatch();
        world.advance();
        if (tick % 6 !== 0 && tick !== 1) continue;
        const now = combat.time;
        for (const squad of combat.squadFirst.squads.values()) {
          const { team, id, leader, phase } = squad;
          const key = team + ':' + id;
          if (!history.has(key)) {
            history.set(key, { key, start: position(leader), opened: now, leader, stillAt: position(leader), maximum: 0, seenAt: now });
          }
          const row = history.get(key);
          row.seenAt = now;
          const fromStart = distance(row.start, leader);
          row.maximum = Math.max(row.maximum, fromStart);
          if (fromStart >= 12) row.departed ??= rounded(now - row.opened);
          if (row.leader !== leader || distance(row.stillAt, leader) >= .25 || phase !== 'march' || leader.health.hp <= 0) {
            flush(row);
            row.leader = leader;
            row.stillAt = position(leader);
            continue;
          }
          const bot = leader.cqb;
          const target = bot.escapePoint ?? bot.path[0] ?? squad.path[squad.cursor];
          const doorRange = target?.doorway ? Math.hypot(distance(target, leader), target.y - leader.y) : undefined;
          const job = combat.cqbNavigation?.objectiveJobs.get(leader);
          const previousCpu = job ? jobs.get(job) ?? 0 : 0;
          if (job) jobs.set(job, job.cpuMs);
          const reason = bot.seekingEmergencyCover ? 'emergency cover'
            : bot.cover || bot.squadDeployment || squad.contactDeployment ? 'cover/contact'
            : bot.blocked >= .15 ? 'movement blocked'
            : !target && job && job.result === undefined ? 'awaiting route'
            : !target ? 'no movement target' : 'has movement target';
          const stop = row.stop ??= { key, from: rounded(now), nearSpawn: fromStart < 12, samples: 0, states: {},
            doorSamples: 0, recoveries: 0, startRecoveries: bot.recoveries, jobs: {} };
          stop.samples++;
          stop.states[reason] = (stop.states[reason] ?? 0) + 1;
          stop.recoveries = bot.recoveries - stop.startRecoveries;
          if (job) {
            const stats = stop.jobs[job.group] ??= { requestsSeen: 0, cpuMs: 0, last: undefined };
            if (stats.last !== job) stats.requestsSeen++;
            stats.last = job;
            stats.cpuMs += job.cpuMs - previousCpu;
          }
          if (doorRange !== undefined && doorRange <= 2) {
            stop.doorSamples++;
            stop.nearestDoor = Math.min(stop.nearestDoor ?? Infinity, Number(doorRange.toFixed(3)));
          }
        }
        for (const row of history.values()) if (row.seenAt !== now) flush(row);
      }
      for (const row of history.values()) flush(row);
      const opening = [...history.values()].filter(row => row.opened <= .2).map(row => ({
        squad: row.key, secondsTo12m: row.departed ?? null, maximum: rounded(row.maximum), lastSeen: rounded(row.seenAt),
      }));
      const longest = rows => rows.sort((a, b) => b.seconds - a.seconds).slice(0, 8);
      console.log(JSON.stringify({
        seed, seconds: rounded(combat.time), opening, stops: stops.length,
        nearSpawn: longest(stops.filter(stop => stop.nearSpawn)),
        nearDoor: longest(stops.filter(stop => stop.doorSamples >= 10)),
        longest: longest(stops),
      }));
    } finally { world.dispose(); }
  }
} finally { await vite.close(); }
