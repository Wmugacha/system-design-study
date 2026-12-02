// Topic 13 logic: a trie that caches the top-k queries at every node, plus
// the log aggregation that feeds it.

function compareEntries(a, b) {
  return b.frequency - a.frequency || (a.query < b.query ? -1 : a.query > b.query ? 1 : 0);
}

function makeNode() {
  return { children: new Map(), frequency: 0, top: [] };
}

/** Lower-case, trim, collapse spaces and drop characters outside a-z, 0-9 and space. */
export function normalizeQuery(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

export class Trie {
  /** k is how many suggestions each node caches and each lookup returns. */
  constructor({ k = 5 } = {}) {
    this.k = k;
    this.root = makeNode();
    this.nodeCount = 1;
    this.queryCount = 0;
  }

  /** Walk to the node for `prefix`, or return null. `path` receives every node visited, root first. */
  walk(prefix, path = []) {
    let node = this.root;
    path.push(node);
    for (const char of prefix) {
      node = node.children.get(char);
      if (!node) return null;
      path.push(node);
    }
    return node;
  }

  /**
   * Record `count` more searches for `query` and refresh the cached top-k on
   * every node along its path. Frequencies only grow, so this keeps caches exact.
   */
  add(query, count = 1) {
    if (!query || count <= 0) return;
    const path = [this.root];
    let node = this.root;
    for (const char of query) {
      if (!node.children.has(char)) { node.children.set(char, makeNode()); this.nodeCount += 1; }
      node = node.children.get(char);
      path.push(node);
    }
    if (node.frequency === 0) this.queryCount += 1;
    node.frequency += count;
    const entry = { query, frequency: node.frequency };
    for (const visited of path) {
      visited.top = [...visited.top.filter((item) => item.query !== query), entry].sort(compareEntries).slice(0, this.k);
    }
  }

  frequencyOf(query) {
    return this.walk(query)?.frequency ?? 0;
  }

  /**
   * Top suggestions for a prefix.
   * useCache = true: read the list stored on the prefix node.
   * useCache = false: visit the whole subtree and sort what is found.
   * `nodesVisited` is the work done, for comparing the two.
   */
  topK(prefix, { useCache = true } = {}) {
    const path = [];
    const node = this.walk(prefix, path);
    if (!node) return { results: [], nodesVisited: path.length };
    if (useCache) return { results: node.top.map((item) => ({ ...item })), nodesVisited: path.length };
    const found = [];
    let visited = path.length - 1;
    const stack = [[node, prefix]];
    while (stack.length > 0) {
      const [current, text] = stack.pop();
      visited += 1;
      if (current.frequency > 0) found.push({ query: text, frequency: current.frequency });
      for (const [char, child] of current.children) stack.push([child, text + char]);
    }
    return { results: found.sort(compareEntries).slice(0, this.k), nodesVisited: visited };
  }

  /** For display: each character of the prefix with the top list cached at that depth. */
  describePath(prefix) {
    const path = [];
    this.walk(prefix, path);
    return path.slice(1).map((node, i) => ({ prefix: prefix.slice(0, i + 1), top: node.top.map((item) => ({ ...item })) }));
  }
}

/** Build a trie from [query, frequency] pairs. */
export function buildTrie(entries, options) {
  const trie = new Trie(options);
  for (const [query, frequency] of entries) trie.add(query, frequency);
  return trie;
}

/**
 * Turn raw search-log lines into query counts, the way an offline aggregation
 * job would. With sampleEvery = n only every n-th line is read and counts are
 * scaled back up, trading accuracy for a job n times cheaper.
 */
export function aggregateLogs(lines, { sampleEvery = 1 } = {}) {
  const counts = new Map();
  for (let i = 0; i < lines.length; i += sampleEvery) {
    const query = normalizeQuery(lines[i]);
    if (query) counts.set(query, (counts.get(query) ?? 0) + sampleEvery);
  }
  return counts;
}

/** Which shard holds a prefix, given shards defined by the last first-letter each one covers, e.g. ['f', 'm', 's', 'z']. */
export function shardFor(prefix, upperBounds) {
  const first = prefix[0] ?? '';
  const index = upperBounds.findIndex((bound) => first <= bound);
  return index === -1 ? upperBounds.length - 1 : index;
}

/** Sample data: plausible searches on a technical site, with made-up weekly counts. */
export const SAMPLE_QUERIES = [
  ['cache', 9200], ['cache invalidation', 4100], ['cache eviction policy', 2600], ['cache stampede', 1300], ['caching strategies', 3100],
  ['cap theorem', 6100], ['capacity planning', 2200], ['cdn', 5400], ['cdn vs cache', 900], ['consistent hashing', 7400],
  ['consistency models', 2500], ['consensus algorithm', 1900], ['circuit breaker', 2800], ['database sharding', 6900], ['database replication', 5200],
  ['database index', 4800], ['dead letter queue', 1500], ['distributed lock', 3300], ['distributed tracing', 2100], ['dns lookup', 1700],
  ['load balancer', 8800], ['load balancing algorithms', 3600], ['load testing', 1400], ['latency numbers', 2300], ['leader election', 2700],
  ['long polling', 1600], ['message queue', 7100], ['message broker', 2400], ['merkle tree', 1800], ['microservices', 6400],
  ['rate limiter', 6600], ['rate limiting algorithms', 2900], ['raft consensus', 2000], ['read replica', 2600], ['redis cluster', 3900],
  ['reverse proxy', 4300], ['round robin', 1500], ['sharding', 5600], ['sharding key', 1900], ['snowflake id', 2100],
  ['sql vs nosql', 5800], ['sticky session', 1300], ['strong consistency', 2200], ['system design interview', 9800], ['system design primer', 4600],
  ['token bucket', 3200], ['trie', 2700], ['trie autocomplete', 1600], ['two phase commit', 2300], ['ttl', 1200],
  ['url shortener', 5100], ['unique id generator', 1800], ['vector clock', 1700], ['virtual nodes', 1100], ['websocket', 6200],
  ['websocket vs long polling', 1900], ['web crawler', 3400], ['write ahead log', 2500], ['bloom filter', 4400], ['back of the envelope', 2000],
  ['backpressure', 1500], ['base62', 800], ['eventual consistency', 4900], ['event sourcing', 2600], ['exponential backoff', 2100],
  ['fan out on write', 1400], ['failover', 2300], ['gossip protocol', 2400], ['heartbeat', 1900], ['hinted handoff', 700],
  ['idempotency', 3700], ['inverted index', 2200], ['key value store', 4200], ['kafka', 7800], ['quorum', 2800],
];
