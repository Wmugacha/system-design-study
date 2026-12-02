// Topic 14 logic: scheduling a transcoding pipeline (a DAG of tasks) on a
// pool of workers, picking a bitrate, and the cost arithmetic of streaming.

/* ---------- Transcoding pipeline ---------- */

// Relative encoding cost per resolution, in arbitrary time units.
export const ENCODE_COST = { '360p': 4, '720p': 9, '1080p': 14, '4K': 30 };

/**
 * Build the task graph for one uploaded video.
 * Each task is { id, label, kind, duration, deps: [ids] }.
 * With segments > 1 the video is cut into that many pieces and each
 * resolution is encoded piece by piece, so the pieces can run in parallel.
 */
export function buildTranscodeDag({ resolutions = ['360p', '720p', '1080p'], segments = 1 } = {}) {
  const tasks = [
    { id: 'inspect', label: 'Inspect', kind: 'prepare', duration: 2, deps: [] },
    { id: 'split', label: segments > 1 ? `Split into ${segments}` : 'Separate streams', kind: 'prepare', duration: 1, deps: ['inspect'] },
    { id: 'audio', label: 'Audio', kind: 'audio', duration: 3, deps: ['split'] },
    { id: 'thumbnail', label: 'Thumbnails', kind: 'other', duration: 2, deps: ['split'] },
  ];
  const encodeIds = [];
  for (const resolution of resolutions) {
    if (!(resolution in ENCODE_COST)) throw new Error(`Unknown resolution: ${resolution}`);
    for (let part = 1; part <= segments; part += 1) {
      const id = segments > 1 ? `${resolution}-${part}` : resolution;
      encodeIds.push(id);
      tasks.push({ id, label: segments > 1 ? `${resolution} ${part}/${segments}` : resolution, kind: 'video', duration: ENCODE_COST[resolution] / segments, deps: ['split'] });
    }
  }
  tasks.push({ id: 'package', label: 'Package', kind: 'prepare', duration: 2, deps: [...encodeIds, 'audio'] });
  tasks.push({ id: 'publish', label: 'Publish', kind: 'other', duration: 1, deps: ['package', 'thumbnail'] });
  return tasks;
}

/** Tasks in an order where every task comes after its dependencies. Throws on a cycle or unknown dependency. */
export function topoOrder(tasks) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const state = new Map();
  const order = [];
  const visit = (id) => {
    if (!byId.has(id)) throw new Error(`Unknown task: ${id}`);
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') throw new Error(`Dependency cycle through ${id}`);
    state.set(id, 'visiting');
    for (const dep of byId.get(id).deps) visit(dep);
    state.set(id, 'done');
    order.push(byId.get(id));
  };
  tasks.forEach((task) => visit(task.id));
  return order;
}

/** Sum of all task durations: the time one worker would need. */
export function totalWork(tasks) {
  return tasks.reduce((sum, task) => sum + task.duration, 0);
}

/** The longest chain of dependent tasks: no number of workers can finish faster than this. */
export function criticalPath(tasks) {
  const finish = new Map();
  const previous = new Map();
  for (const task of topoOrder(tasks)) {
    let start = 0;
    let via = null;
    for (const dep of task.deps) if (finish.get(dep) > start) { start = finish.get(dep); via = dep; }
    finish.set(task.id, start + task.duration);
    previous.set(task.id, via);
  }
  let end = null;
  for (const [id, time] of finish) if (end === null || time > finish.get(end)) end = id;
  const path = [];
  for (let id = end; id !== null && id !== undefined; id = previous.get(id)) path.unshift(id);
  return { length: end === null ? 0 : finish.get(end), path };
}

/**
 * Run the task graph on `workers` identical workers. Whenever a worker is free
 * it takes the ready task with the longest chain of work still depending on it.
 * Returns { schedule: [{ id, worker, start, end }], makespan }.
 */
export function scheduleDag(tasks, workers) {
  if (!Number.isInteger(workers) || workers < 1) throw new Error('Need at least one worker');
  const order = topoOrder(tasks);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  // Priority: length of the longest path from this task to the end, including itself.
  const tail = new Map();
  for (const task of [...order].reverse()) {
    let longest = 0;
    for (const other of tasks) if (other.deps.includes(task.id)) longest = Math.max(longest, tail.get(other.id));
    tail.set(task.id, task.duration + longest);
  }

  const finishedAt = new Map();
  const schedule = [];
  const freeAt = new Array(workers).fill(0);
  const pending = new Set(tasks.map((task) => task.id));
  let time = 0;
  while (pending.size > 0) {
    const ready = [...pending]
      .filter((id) => byId.get(id).deps.every((dep) => finishedAt.has(dep) && finishedAt.get(dep) <= time))
      .sort((a, b) => tail.get(b) - tail.get(a) || (a < b ? -1 : 1));
    for (let worker = 0; worker < workers && ready.length > 0; worker += 1) {
      if (freeAt[worker] > time) continue;
      const id = ready.shift();
      const end = time + byId.get(id).duration;
      schedule.push({ id, worker, start: time, end });
      finishedAt.set(id, end);
      freeAt[worker] = end;
      pending.delete(id);
    }
    // Jump to the next moment something changes: a worker frees up or a task finishes.
    const upcoming = [...freeAt, ...finishedAt.values()].filter((t) => t > time);
    if (pending.size > 0 && upcoming.length === 0) throw new Error('Scheduler is stuck');
    if (upcoming.length > 0) time = Math.min(...upcoming);
  }
  return { schedule, makespan: Math.max(0, ...schedule.map((entry) => entry.end)) };
}

/* ---------- Adaptive bitrate ---------- */

export const LADDER = [
  { name: '240p', kbps: 400 },
  { name: '360p', kbps: 800 },
  { name: '480p', kbps: 1500 },
  { name: '720p', kbps: 3000 },
  { name: '1080p', kbps: 6000 },
  { name: '4K', kbps: 16000 },
];

/** The best rendition whose bitrate fits within a safety margin of the measured bandwidth. */
export function pickRendition(bandwidthKbps, ladder = LADDER, safety = 0.8) {
  const budget = bandwidthKbps * safety;
  let choice = ladder[0];
  for (const rung of ladder) if (rung.kbps <= budget) choice = rung;
  return choice;
}

/** Size in bytes of a video of `seconds` at a constant bitrate. */
export function videoBytes(kbps, seconds) {
  return (kbps * 1000 * seconds) / 8;
}

/* ---------- Cost arithmetic ---------- */

/** Bytes uploaded per day and stored after encoding. `encodedFactor` covers all renditions relative to the original. */
export function storagePerDay({ dau, uploaderShare, videosPerUploader = 1, avgVideoBytes, encodedFactor = 1 }) {
  const uploads = dau * uploaderShare * videosPerUploader;
  return { uploads, originalBytes: uploads * avgVideoBytes, storedBytes: uploads * avgVideoBytes * (1 + encodedFactor) };
}

/**
 * Daily delivery cost. `cdnShare` of bytes go through the CDN at `cdnPerGb`;
 * the rest are served from your own servers at `originPerGb`.
 */
export function deliveryCostPerDay({ dau, videosPerUser, avgVideoBytes, cdnPerGb, cdnShare = 1, originPerGb = 0 }) {
  const gigabytes = (dau * videosPerUser * avgVideoBytes) / 1e9;
  const cdnCost = gigabytes * cdnShare * cdnPerGb;
  const originCost = gigabytes * (1 - cdnShare) * originPerGb;
  return { gigabytes, cdnCost, originCost, total: cdnCost + originCost };
}

/** CPU cores needed to keep up with uploads, if one core-minute encodes 1 / costFactor minutes of video. */
export function transcodeCores({ uploadsPerDay, avgMinutes, costFactor }) {
  return (uploadsPerDay * avgMinutes * costFactor) / (24 * 60);
}
