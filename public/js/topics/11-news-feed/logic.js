// Topic 11 logic: a social graph and a feed service that can fan out on
// write (push), on read (pull), or use a hybrid of the two.

export class SocialGraph {
  constructor() {
    this.followingOf = new Map(); // user -> Set of users they follow
    this.followersOf = new Map(); // user -> Set of users who follow them
  }
  addUser(user) {
    if (!this.followingOf.has(user)) { this.followingOf.set(user, new Set()); this.followersOf.set(user, new Set()); }
    return this;
  }
  /** `follower` starts following `followee`. */
  follow(follower, followee) {
    if (follower === followee) return this;
    this.addUser(follower).addUser(followee);
    this.followingOf.get(follower).add(followee);
    this.followersOf.get(followee).add(follower);
    return this;
  }
  get users() { return [...this.followingOf.keys()]; }
  followers(user) { return [...(this.followersOf.get(user) ?? [])]; }
  following(user) { return [...(this.followingOf.get(user) ?? [])]; }
}

/** Merge lists that are each sorted newest-first (by post id) into one newest-first list of at most `limit`. */
export function mergeNewest(lists, limit) {
  const cursors = lists.map(() => 0);
  const out = [];
  while (out.length < limit) {
    let best = -1;
    for (let i = 0; i < lists.length; i += 1) {
      const candidate = lists[i][cursors[i]];
      if (candidate && (best === -1 || candidate.id > lists[best][cursors[best]].id)) best = i;
    }
    if (best === -1) break;
    const item = lists[best][cursors[best]];
    cursors[best] += 1;
    if (out.length === 0 || out[out.length - 1].id !== item.id) out.push(item);
  }
  return out;
}

export const MODELS = {
  push: 'Fan-out on write (push)',
  pull: 'Fan-out on read (pull)',
  hybrid: 'Hybrid',
};

export class FeedService {
  /**
   * model: 'push' | 'pull' | 'hybrid'.
   * celebrityThreshold: in hybrid mode, authors with at least this many followers are not fanned out.
   * feedSize: how many post references each cached feed keeps.
   */
  constructor(graph, { model = 'push', celebrityThreshold = 5, feedSize = 50 } = {}) {
    if (!MODELS[model]) throw new Error(`Unknown feed model: ${model}`);
    this.graph = graph;
    this.model = model;
    this.celebrityThreshold = celebrityThreshold;
    this.feedSize = feedSize;
    this.nextId = 1;
    this.postsBy = new Map();  // author -> posts, newest first
    this.feedCache = new Map(); // user -> post references, newest first
    this.totals = { posts: 0, fanoutWrites: 0, feedReads: 0, sourcesRead: 0 };
  }

  isCelebrity(user) {
    return this.graph.followers(user).length >= this.celebrityThreshold;
  }

  /** True if this author's posts are copied into followers' cached feeds at write time. */
  pushes(author) {
    if (this.model === 'push') return true;
    if (this.model === 'pull') return false;
    return !this.isCelebrity(author);
  }

  /** Publish a post. Returns the post and how many feed caches were written. */
  post(author, text = '') {
    const post = { id: this.nextId, author, text };
    this.nextId += 1;
    if (!this.postsBy.has(author)) this.postsBy.set(author, []);
    this.postsBy.get(author).unshift(post);
    this.totals.posts += 1;
    let writes = 0;
    if (this.pushes(author)) {
      for (const follower of this.graph.followers(author)) {
        if (!this.feedCache.has(follower)) this.feedCache.set(follower, []);
        const feed = this.feedCache.get(follower);
        feed.unshift(post);
        if (feed.length > this.feedSize) feed.length = this.feedSize;
        writes += 1;
      }
    }
    this.totals.fanoutWrites += writes;
    return { post, writes };
  }

  /**
   * Build a user's feed. `sources` counts the separate reads needed:
   * one for a precomputed feed, one per followed author whose posts must be pulled.
   */
  read(user, limit = 10) {
    const lists = [];
    let sources = 0;
    const pulled = this.graph.following(user).filter((author) => !this.pushes(author));
    if (this.model !== 'pull') {
      lists.push(this.feedCache.get(user) ?? []);
      sources += 1;
    }
    for (const author of pulled) {
      lists.push(this.postsBy.get(author) ?? []);
      sources += 1;
    }
    this.totals.feedReads += 1;
    this.totals.sourcesRead += sources;
    return { items: mergeNewest(lists, limit), sources };
  }
}

/**
 * Daily cost, for one author and one reader, of the two pure models.
 * Push pays per follower at write time; pull pays per followed account at read time.
 */
export function fanoutCost({ followers, postsPerDay, following, feedViewsPerDay }) {
  return {
    push: { writes: postsPerDay * followers, reads: feedViewsPerDay },
    pull: { writes: postsPerDay, reads: feedViewsPerDay * following },
  };
}

/** Seconds for one post to reach every follower's feed cache. */
export function fanoutSeconds(followers, writesPerSecondPerWorker, workers) {
  return followers / (writesPerSecondPerWorker * workers);
}

/** A small demonstration network: seven ordinary users and one account everybody follows. */
export function demoGraph() {
  const graph = new SocialGraph();
  const people = ['Ana', 'Ben', 'Chi', 'Dev', 'Eli', 'Fay', 'Gus'];
  const star = 'Star';
  for (const person of people) graph.follow(person, star);
  graph.follow('Ana', 'Ben').follow('Ben', 'Ana').follow('Ana', 'Chi').follow('Chi', 'Ana')
    .follow('Ben', 'Dev').follow('Dev', 'Eli').follow('Eli', 'Dev').follow('Fay', 'Ana')
    .follow('Gus', 'Fay').follow('Fay', 'Gus').follow('Chi', 'Eli').follow('Dev', 'Ana');
  return graph;
}

/** Everyone posts and reads a typical day's worth; returns the service's totals. */
export function simulateDay(model, { postsEach = 2, readsEach = 6, celebrityThreshold = 5 } = {}) {
  const graph = demoGraph();
  const service = new FeedService(graph, { model, celebrityThreshold });
  for (let round = 0; round < Math.max(postsEach, readsEach); round += 1) {
    for (const user of graph.users) {
      if (round < postsEach) service.post(user, `post ${round + 1}`);
      if (round < readsEach) service.read(user);
    }
  }
  return service.totals;
}
