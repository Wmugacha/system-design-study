import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createRng } from '../../public/js/core/rng.js';
import {
  SocialGraph, FeedService, MODELS, mergeNewest, fanoutCost, fanoutSeconds, demoGraph, simulateDay,
} from '../../public/js/topics/11-news-feed/logic.js';

describe('SocialGraph', () => {
  test('follow is directional and idempotent', () => {
    const graph = new SocialGraph().follow('a', 'b').follow('a', 'b').follow('c', 'b');
    assert.deepEqual(graph.followers('b').sort(), ['a', 'c']);
    assert.deepEqual(graph.following('a'), ['b']);
    assert.deepEqual(graph.following('b'), []);
    assert.deepEqual(graph.users.sort(), ['a', 'b', 'c']);
  });
  test('nobody follows themselves; unknown users have no edges', () => {
    const graph = new SocialGraph().follow('a', 'a');
    assert.deepEqual(graph.followers('a'), []);
    assert.deepEqual(graph.followers('ghost'), []);
  });
});

describe('mergeNewest', () => {
  const list = (...ids) => ids.map((id) => ({ id }));
  test('merges newest-first lists and respects the limit', () => {
    const merged = mergeNewest([list(9, 5, 1), list(8, 7, 2), list(), list(6)], 5);
    assert.deepEqual(merged.map((p) => p.id), [9, 8, 7, 6, 5]);
  });
  test('returns everything when there are fewer than the limit', () => {
    assert.deepEqual(mergeNewest([list(3), list(2, 1)], 10).map((p) => p.id), [3, 2, 1]);
    assert.deepEqual(mergeNewest([], 10), []);
  });
  test('the same post reached through two lists appears once', () => {
    assert.deepEqual(mergeNewest([list(5, 3), list(5, 4)], 10).map((p) => p.id), [5, 4, 3]);
  });
});

describe('FeedService', () => {
  test('push: a post costs one write per follower and a read costs one source', () => {
    const service = new FeedService(demoGraph(), { model: 'push' });
    assert.equal(service.post('Star').writes, 7);
    assert.equal(service.post('Ana').writes, 4);
    const feed = service.read('Ben');
    assert.equal(feed.sources, 1);
    assert.deepEqual(feed.items.map((p) => p.author), ['Ana', 'Star']);
  });

  test('pull: a post costs nothing and a read costs one source per followed account', () => {
    const service = new FeedService(demoGraph(), { model: 'pull' });
    assert.equal(service.post('Star').writes, 0);
    service.post('Ana');
    const feed = service.read('Ben');
    assert.equal(feed.sources, 3); // Ben follows Star, Ana and Dev
    assert.deepEqual(feed.items.map((p) => p.author), ['Ana', 'Star']);
  });

  test('hybrid: celebrities are pulled, everyone else is pushed', () => {
    const service = new FeedService(demoGraph(), { model: 'hybrid', celebrityThreshold: 5 });
    assert.equal(service.isCelebrity('Star'), true);
    assert.equal(service.isCelebrity('Ana'), false);
    assert.equal(service.post('Star').writes, 0);
    assert.equal(service.post('Ana').writes, 4);
    const feed = service.read('Ben');
    assert.equal(feed.sources, 2); // cached feed + Star
    assert.deepEqual(feed.items.map((p) => p.author), ['Ana', 'Star']);
  });

  test('all three models show every user the same feed', () => {
    const rng = createRng(21);
    const services = Object.keys(MODELS).map((model) => new FeedService(demoGraph(), { model, celebrityThreshold: 5 }));
    const users = demoGraph().users;
    for (let step = 0; step < 300; step += 1) {
      const user = rng.pick(users);
      if (rng.chance(0.5)) {
        services.forEach((service) => service.post(user, `p${step}`));
      } else {
        const feeds = services.map((service) => service.read(user, 8).items.map((p) => p.id));
        assert.deepEqual(feeds[1], feeds[0], `pull vs push at step ${step}`);
        assert.deepEqual(feeds[2], feeds[0], `hybrid vs push at step ${step}`);
      }
    }
  });

  test('a feed never contains the reader\'s own posts or posts from accounts they do not follow', () => {
    const graph = demoGraph();
    const service = new FeedService(graph, { model: 'push' });
    graph.users.forEach((user) => service.post(user));
    for (const user of graph.users) {
      const authors = service.read(user, 50).items.map((p) => p.author);
      assert.ok(authors.every((author) => graph.following(user).includes(author)), user);
    }
  });

  test('cached feeds are capped', () => {
    const service = new FeedService(demoGraph(), { model: 'push', feedSize: 5 });
    for (let i = 0; i < 12; i += 1) service.post('Star');
    assert.equal(service.feedCache.get('Ana').length, 5);
    assert.deepEqual(service.read('Gus', 3).items.map((p) => p.id), [12, 11, 10]);
  });

  test('totals accumulate', () => {
    const service = new FeedService(demoGraph(), { model: 'push' });
    service.post('Star'); service.post('Ana'); service.read('Ben'); service.read('Ana');
    assert.deepEqual(service.totals, { posts: 2, fanoutWrites: 11, feedReads: 2, sourcesRead: 2 });
  });

  test('unknown models are rejected', () => {
    assert.throws(() => new FeedService(demoGraph(), { model: 'teleport' }));
  });
});

describe('cost arithmetic', () => {
  test('fanoutCost', () => {
    assert.deepEqual(fanoutCost({ followers: 1000, postsPerDay: 3, following: 200, feedViewsPerDay: 10 }), {
      push: { writes: 3000, reads: 10 },
      pull: { writes: 3, reads: 2000 },
    });
  });
  test('fanoutSeconds', () => {
    assert.equal(fanoutSeconds(50e6, 5000, 100), 100);
  });
  test('over a day, push does its work on write, pull on read, hybrid in between', () => {
    const push = simulateDay('push');
    const pull = simulateDay('pull');
    const hybrid = simulateDay('hybrid');
    assert.equal(pull.fanoutWrites, 0);
    assert.ok(push.fanoutWrites > hybrid.fanoutWrites && hybrid.fanoutWrites > 0);
    assert.ok(pull.sourcesRead > hybrid.sourcesRead && hybrid.sourcesRead > push.sourcesRead);
    assert.equal(push.sourcesRead, push.feedReads);
    assert.equal(push.posts, 16);
  });
});
