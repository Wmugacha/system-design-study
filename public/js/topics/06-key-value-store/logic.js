// Topic 6 logic: quorum replication, vector clocks and gossip arithmetic.

/* ---------- Quorum configuration ---------- */

/** What an (N, W, R) choice gives you. */
export function quorumProfile(n, w, r) {
  if (![n, w, r].every(Number.isInteger) || n < 1 || w < 1 || r < 1 || w > n || r > n) {
    throw new Error('Need integers with 1 <= W <= N and 1 <= R <= N');
  }
  const strong = w + r > n;
  let style = strong ? 'Strong consistency' : 'Eventual consistency';
  if (strong && r === 1 && w === n) style = 'Strong consistency, tuned for fast reads';
  else if (strong && w === 1 && r === n) style = 'Strong consistency, tuned for fast writes';
  return {
    strong,
    style,
    overlap: Math.max(0, w + r - n), // replicas guaranteed to be in both the write set and the read set
    writeTolerance: n - w,           // replicas that can be down while writes still succeed
    readTolerance: n - r,
  };
}

/** Latency of a quorum operation: the time of the k-th fastest replica to answer. */
export function quorumLatency(replicaLatencies, k) {
  if (k < 1 || k > replicaLatencies.length) throw new Error('k must be between 1 and the number of replicas');
  return [...replicaLatencies].sort((a, b) => a - b)[k - 1];
}

/* ---------- A replicated register with asynchronous replication ---------- */

export class QuorumCluster {
  /** `rng` chooses which replicas answer first, so runs are repeatable in tests. */
  constructor({ n, rng }) {
    this.rng = rng;
    this.replicas = Array.from({ length: n }, (_, i) => ({ id: `R${i + 1}`, up: true, version: 0, value: null }));
    this.pending = [];   // replication messages not yet applied: { to, version, value }
    this.committed = 0;  // version of the last successful write
  }

  setUp(id, up) {
    const replica = this.replicas.find((r) => r.id === id);
    if (replica) replica.up = up;
  }

  upReplicas() { return this.replicas.filter((r) => r.up); }

  /**
   * Write through a coordinator that waits for W acknowledgements.
   * The W fastest live replicas apply the write now; the rest receive it later
   * (see deliver). Messages for down replicas wait as hints.
   */
  put(value, w) {
    const live = this.upReplicas();
    if (live.length < w) return { ok: false, reason: `only ${live.length} of the ${w} replicas needed are reachable`, acks: [] };
    const version = this.committed + 1;
    const ackers = this.rng.shuffle(live).slice(0, w);
    for (const replica of ackers) { replica.version = version; replica.value = value; }
    for (const replica of this.replicas) {
      if (!ackers.includes(replica)) this.pending.push({ to: replica.id, version, value });
    }
    this.committed = version;
    return { ok: true, version, acks: ackers.map((r) => r.id) };
  }

  /** Apply queued replication to every replica that is up. Returns how many messages were applied. */
  deliver() {
    let applied = 0;
    this.pending = this.pending.filter((message) => {
      const replica = this.replicas.find((r) => r.id === message.to);
      if (!replica.up) return true; // keep as a hint until the replica returns
      if (message.version > replica.version) { replica.version = message.version; replica.value = message.value; }
      applied += 1;
      return false;
    });
    return applied;
  }

  /**
   * Read from R live replicas and return the newest version among them.
   * With `repair`, contacted replicas that were behind are brought up to date.
   */
  get(r, { repair = false } = {}) {
    const live = this.upReplicas();
    if (live.length < r) return { ok: false, reason: `only ${live.length} of the ${r} replicas needed are reachable`, contacted: [] };
    const contacted = this.rng.shuffle(live).slice(0, r);
    const newest = contacted.reduce((best, replica) => (replica.version > best.version ? replica : best));
    const result = {
      ok: true,
      contacted: contacted.map((replica) => replica.id),
      version: newest.version,
      value: newest.value,
      latest: this.committed,
      stale: newest.version < this.committed,
      repaired: 0,
    };
    if (repair) {
      for (const replica of contacted) {
        if (replica.version < newest.version) { replica.version = newest.version; replica.value = newest.value; result.repaired += 1; }
      }
    }
    return result;
  }
}

/**
 * Monte Carlo estimate of how often a read that immediately follows a write
 * returns old data, for a given configuration. No replication is delivered
 * between the write and the read: the worst case for staleness.
 */
export function staleReadRate({ n, w, r, trials, rng }) {
  let stale = 0;
  for (let i = 0; i < trials; i += 1) {
    const cluster = new QuorumCluster({ n, rng });
    cluster.put('old', n);       // everyone agrees on the old value
    cluster.put('new', w);       // new value reaches only W replicas so far
    if (cluster.get(r).stale) stale += 1;
  }
  return stale / trials;
}

function choose(n, k) {
  if (k < 0 || k > n) return 0;
  let result = 1;
  for (let i = 1; i <= k; i += 1) result = (result * (n - k + i)) / i;
  return result;
}

/** Exact probability of the stale read that staleReadRate measures: all R replicas read are among the N - W that missed the write. */
export function staleProbability(n, w, r) {
  return choose(n - w, r) / choose(n, r);
}

/* ---------- Vector clocks ---------- */

/** New clock with `node`'s counter raised by one. Clocks are plain objects: { Sx: 2, Sy: 1 }. */
export function vcIncrement(clock, node) {
  return { ...clock, [node]: (clock[node] ?? 0) + 1 };
}

/** How clock a relates to clock b: 'equal', 'before' (a is an ancestor of b), 'after', or 'concurrent'. */
export function vcCompare(a, b) {
  let aBehind = false;
  let bBehind = false;
  for (const node of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[node] ?? 0;
    const y = b[node] ?? 0;
    if (x < y) aBehind = true;
    if (y < x) bBehind = true;
  }
  if (aBehind && bBehind) return 'concurrent';
  if (aBehind) return 'before';
  if (bBehind) return 'after';
  return 'equal';
}

/** Element-wise maximum: the smallest clock that descends from both. */
export function vcMerge(a, b) {
  const merged = { ...a };
  for (const [node, counter] of Object.entries(b)) merged[node] = Math.max(merged[node] ?? 0, counter);
  return merged;
}

export function vcToString(clock) {
  const entries = Object.entries(clock).sort(([a], [b]) => (a < b ? -1 : 1));
  return entries.length ? `[${entries.map(([node, counter]) => `${node}:${counter}`).join(', ')}]` : '[ ]';
}

/** One key in a Dynamo-style store: keeps every version that no other version supersedes. */
export class VersionedValue {
  constructor() { this.versions = []; }

  /**
   * A client that last saw `context` writes `value` through `server`.
   * Versions the new clock descends from are replaced; concurrent ones stay as siblings.
   */
  write(context, server, value) {
    const highest = Math.max(context[server] ?? 0, ...this.versions.map((v) => v.clock[server] ?? 0));
    const clock = { ...context, [server]: highest + 1 };
    this.versions = this.versions.filter((existing) => vcCompare(existing.clock, clock) !== 'before');
    this.versions.push({ value, clock });
    return { clock, siblings: this.versions.length };
  }

  /** Everything a reader gets back, plus the context to send with its next write. */
  read() {
    return {
      versions: this.versions.map((v) => ({ value: v.value, clock: { ...v.clock } })),
      context: this.versions.reduce((merged, v) => vcMerge(merged, v.clock), {}),
    };
  }
}

/* ---------- Gossip ---------- */

/**
 * Rounds for news to reach every node when each informed node tells `fanout`
 * others per round: the informed population multiplies by (1 + fanout).
 */
export function gossipRounds(nodes, fanout) {
  if (nodes <= 1) return 0;
  return Math.ceil(Math.log(nodes) / Math.log(1 + fanout));
}
