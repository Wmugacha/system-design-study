import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildTranscodeDag, topoOrder, totalWork, criticalPath, scheduleDag, ENCODE_COST,
  LADDER, pickRendition, videoBytes, storagePerDay, deliveryCostPerDay, transcodeCores,
} from '../../public/js/topics/14-video-streaming/logic.js';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);

describe('buildTranscodeDag', () => {
  test('default pipeline has the expected tasks and dependencies', () => {
    const tasks = buildTranscodeDag();
    assert.deepEqual(tasks.map((t) => t.id), ['inspect', 'split', 'audio', 'thumbnail', '360p', '720p', '1080p', 'package', 'publish']);
    const byId = Object.fromEntries(tasks.map((t) => [t.id, t]));
    assert.deepEqual(byId.package.deps, ['360p', '720p', '1080p', 'audio']);
    assert.deepEqual(byId.publish.deps, ['package', 'thumbnail']);
  });
  test('splitting into segments keeps the total encoding work the same', () => {
    const whole = buildTranscodeDag({ resolutions: ['1080p', '4K'] });
    const split = buildTranscodeDag({ resolutions: ['1080p', '4K'], segments: 5 });
    close(totalWork(split), totalWork(whole));
    assert.equal(split.filter((t) => t.kind === 'video').length, 10);
  });
  test('unknown resolutions are rejected', () => {
    assert.throws(() => buildTranscodeDag({ resolutions: ['8K'] }));
  });
});

describe('topoOrder', () => {
  test('every task comes after its dependencies', () => {
    const order = topoOrder(buildTranscodeDag({ segments: 3 })).map((t) => t.id);
    const position = new Map(order.map((id, i) => [id, i]));
    for (const task of buildTranscodeDag({ segments: 3 })) for (const dep of task.deps) assert.ok(position.get(dep) < position.get(task.id));
  });
  test('cycles and unknown dependencies throw', () => {
    assert.throws(() => topoOrder([{ id: 'a', duration: 1, deps: ['b'] }, { id: 'b', duration: 1, deps: ['a'] }]), /cycle/);
    assert.throws(() => topoOrder([{ id: 'a', duration: 1, deps: ['ghost'] }]), /Unknown task/);
  });
});

describe('criticalPath', () => {
  test('follows the slowest encode', () => {
    const critical = criticalPath(buildTranscodeDag());
    assert.deepEqual(critical.path, ['inspect', 'split', '1080p', 'package', 'publish']);
    assert.equal(critical.length, 2 + 1 + ENCODE_COST['1080p'] + 2 + 1);
  });
  test('segmenting the video shortens it', () => {
    const whole = criticalPath(buildTranscodeDag({ resolutions: ['4K'] })).length;
    const split = criticalPath(buildTranscodeDag({ resolutions: ['4K'], segments: 6 })).length;
    assert.equal(whole, 36);
    assert.equal(split, 2 + 1 + 5 + 2 + 1);
  });
  test('an empty graph has length zero', () => {
    assert.deepEqual(criticalPath([]), { length: 0, path: [] });
  });
});

describe('scheduleDag', () => {
  const configs = [
    { resolutions: ['360p', '720p', '1080p'], segments: 1 },
    { resolutions: ['360p', '720p', '1080p', '4K'], segments: 1 },
    { resolutions: ['1080p', '4K'], segments: 4 },
    { resolutions: ['360p'], segments: 6 },
  ];

  test('one worker takes exactly the total work', () => {
    for (const config of configs) {
      const tasks = buildTranscodeDag(config);
      close(scheduleDag(tasks, 1).makespan, totalWork(tasks));
    }
  });

  test('schedules are valid: dependencies respected, no worker does two things at once', () => {
    for (const config of configs) {
      for (const workers of [1, 2, 3, 5, 8]) {
        const tasks = buildTranscodeDag(config);
        const { schedule } = scheduleDag(tasks, workers);
        assert.equal(schedule.length, tasks.length);
        const byId = new Map(schedule.map((entry) => [entry.id, entry]));
        for (const task of tasks) {
          const entry = byId.get(task.id);
          close(entry.end - entry.start, task.duration);
          for (const dep of task.deps) assert.ok(byId.get(dep).end <= entry.start + 1e-9, `${task.id} before ${dep}`);
        }
        for (let worker = 0; worker < workers; worker += 1) {
          const mine = schedule.filter((entry) => entry.worker === worker).sort((a, b) => a.start - b.start);
          for (let i = 1; i < mine.length; i += 1) assert.ok(mine[i].start >= mine[i - 1].end - 1e-9);
        }
      }
    }
  });

  test('finish time is bounded below by the critical path and by work ÷ workers, and never gets worse with more workers', () => {
    for (const config of configs) {
      const tasks = buildTranscodeDag(config);
      const critical = criticalPath(tasks).length;
      let previous = Infinity;
      for (let workers = 1; workers <= 10; workers += 1) {
        const { makespan } = scheduleDag(tasks, workers);
        assert.ok(makespan >= critical - 1e-9);
        assert.ok(makespan >= totalWork(tasks) / workers - 1e-9);
        assert.ok(makespan <= critical + totalWork(tasks) / workers + 1e-9, 'within the list-scheduling bound');
        assert.ok(makespan <= previous + 1e-9, `${workers} workers`);
        previous = makespan;
      }
    }
  });

  test('with enough workers the finish time equals the critical path', () => {
    for (const config of configs) {
      const tasks = buildTranscodeDag(config);
      close(scheduleDag(tasks, tasks.length).makespan, criticalPath(tasks).length);
    }
  });

  test('a known case by hand', () => {
    // Two workers. Inspect 0-2, split 2-3. Worker A: 1080p 3-17, thumbnails 17-19.
    // Worker B: 720p 3-12, 360p 12-16, audio 16-19. Package 19-21, publish 21-22.
    const two = scheduleDag(buildTranscodeDag(), 2);
    assert.equal(two.makespan, 22);
    const startOf = Object.fromEntries(two.schedule.map((entry) => [entry.id, entry.start]));
    assert.deepEqual(startOf, { inspect: 0, split: 2, '1080p': 3, '720p': 3, '360p': 12, audio: 16, thumbnail: 17, package: 19, publish: 21 });
    // Three workers: every encode starts at 3, so the 1080p chain (20 units) is the limit.
    assert.equal(scheduleDag(buildTranscodeDag(), 3).makespan, 20);
  });

  test('invalid worker counts throw', () => {
    assert.throws(() => scheduleDag(buildTranscodeDag(), 0));
    assert.throws(() => scheduleDag(buildTranscodeDag(), 1.5));
  });
});

describe('adaptive bitrate', () => {
  test('picks the best rendition within 80% of bandwidth', () => {
    assert.equal(pickRendition(10_000).name, '1080p');
    assert.equal(pickRendition(7400).name, '720p');
    assert.equal(pickRendition(7500).name, '1080p');
    assert.equal(pickRendition(25_000).name, '4K');
  });
  test('never returns less than the lowest rung', () => {
    assert.equal(pickRendition(100).name, LADDER[0].name);
  });
  test('the ladder is in increasing bitrate order', () => {
    for (let i = 1; i < LADDER.length; i += 1) assert.ok(LADDER[i].kbps > LADDER[i - 1].kbps);
  });
  test('videoBytes converts kilobits per second to bytes', () => {
    assert.equal(videoBytes(5000, 600), 375_000_000);
  });
});

describe('cost arithmetic', () => {
  test('storagePerDay', () => {
    const result = storagePerDay({ dau: 5e6, uploaderShare: 0.1, avgVideoBytes: 300e6, encodedFactor: 1 });
    assert.equal(result.uploads, 500_000);
    assert.equal(result.originalBytes, 150e12);
    assert.equal(result.storedBytes, 300e12);
  });
  test('deliveryCostPerDay', () => {
    const all = deliveryCostPerDay({ dau: 5e6, videosPerUser: 5, avgVideoBytes: 0.3e9, cdnPerGb: 0.02 });
    close(all.gigabytes, 7.5e6);
    close(all.total, 150_000);
    const partial = deliveryCostPerDay({ dau: 5e6, videosPerUser: 5, avgVideoBytes: 0.3e9, cdnPerGb: 0.02, cdnShare: 0.2, originPerGb: 0.005 });
    close(partial.cdnCost, 30_000);
    close(partial.originCost, 30_000);
    close(partial.total, 60_000);
  });
  test('transcodeCores', () => {
    assert.equal(transcodeCores({ uploadsPerDay: 144_000, avgMinutes: 10, costFactor: 5 }), 5000);
  });
});
