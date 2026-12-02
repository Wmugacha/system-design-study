// Topic 11 simulators: a small network to post and read in, and a fan-out cost calculator.

import { h, add, setChildren } from '../../core/dom.js';
import { compact, duration, exact } from '../../core/format.js';
import { slider, segmented, button, stats, bars, note, table, plot, simLayout, seriesColor } from '../../ui/widgets.js';
import { FeedService, MODELS, demoGraph, simulateDay, fanoutCost, fanoutSeconds } from './logic.js';

/* ---------- Small network ---------- */

export function mountNetwork(root) {
  const state = { model: 'push' };
  const graph = demoGraph();
  let service;
  let last;
  let shownFeed;
  const out = h('div', { class: 'sim-out' });

  function reset() {
    service = new FeedService(graph, { model: state.model, celebrityThreshold: 5 });
    last = null;
    shownFeed = null;
  }

  function post(user) {
    const { post: created, writes } = service.post(user, `post ${service.nextId}`);
    last = { tone: writes > 3 ? 'warn' : '', text: writes > 0
      ? `${user} published post #${created.id}. It was copied into ${writes} follower feed${writes === 1 ? '' : 's'} immediately: ${writes} cache write${writes === 1 ? '' : 's'}.`
      : `${user} published post #${created.id}. Nothing was copied anywhere: followers will fetch it when they next open their feed.` };
  }

  function read(user) {
    const { items, sources } = service.read(user, 6);
    shownFeed = { user, items };
    last = { tone: sources > 2 ? 'warn' : '', text: `${user} opened the feed. Building it took ${sources} read${sources === 1 ? '' : 's'}${state.model === 'push' ? ' (the precomputed feed)' : state.model === 'pull' ? ` (one per account ${user} follows)` : ' (the precomputed feed, plus one per celebrity followed)'}.` };
  }

  function render() {
    const day = Object.fromEntries(Object.keys(MODELS).map((model) => [model, simulateDay(model)]));
    setChildren(out,
      stats([
        { label: 'Feed-cache writes so far', value: exact(service.totals.fanoutWrites), note: 'work done when posting' },
        { label: 'Source reads so far', value: exact(service.totals.sourcesRead), note: `over ${service.totals.feedReads} feed view${service.totals.feedReads === 1 ? '' : 's'}` },
      ]),
      plot('The network. Star is followed by everyone.',
        h('div', { class: 'nodes' }, graph.users.map((user) => h('div', { class: `node ${service.isCelebrity(user) ? 'accent' : ''}`.trim() },
          h('span', { class: 'node-name' }, user),
          h('span', { class: 'node-meta' }, `${graph.followers(user).length} followers, follows ${graph.following(user).length}`),
          h('span', { style: { display: 'flex', gap: '.3rem', marginTop: '.35rem' } },
            button('Post', () => { post(user); render(); }, 'small'),
            button('Read feed', () => { read(user); render(); }, 'small quiet')))))),
      last ? note(last.text, last.tone) : note('Press Post or Read feed on anyone. Try Star posting under each model.'),
      shownFeed && h('div', null,
        h('p', { class: 'plot-title' }, `${shownFeed.user}'s feed, newest first`),
        shownFeed.items.length === 0
          ? h('p', { class: 'hint' }, 'Empty: nobody they follow has posted yet.')
          : h('ol', { class: 'plain-list' }, shownFeed.items.map((item) => h('li', null, `${item.author}: post #${item.id}`)))),
      h('div', null,
        h('p', { class: 'plot-title' }, 'A typical day on this network (everyone posts twice and reads six times)'),
        table(['Model', 'Feed-cache writes', 'Source reads', 'Total operations'],
          Object.keys(MODELS).map((model) => [MODELS[model], exact(day[model].fanoutWrites), exact(day[model].sourcesRead), exact(day[model].fanoutWrites + day[model].sourcesRead)]),
          { numeric: [1, 2, 3] })),
    );
  }

  reset();
  add(root, simLayout([
    segmented({ label: 'Feed model', value: state.model, options: [['push', 'Push'], ['pull', 'Pull'], ['hybrid', 'Hybrid']], onChange: (v) => { state.model = v; reset(); render(); } }),
    h('p', { class: 'hint' }, 'Push copies each new post into every follower\'s cached feed. Pull does nothing at post time and gathers posts when a feed is opened. Hybrid pushes for ordinary accounts and pulls for accounts with five or more followers.'),
    h('div', { class: 'btn-row' }, button('Start again', () => { reset(); render(); }, 'quiet')),
  ], out));
  render();
}

/* ---------- Fan-out cost at scale ---------- */

export function mountFanout(root) {
  const state = { followersExp: 6, posts: 3, following: 300, views: 10, workers: 50, rate: 5000 };
  const out = h('div', { class: 'sim-out' });
  const followers = () => Number((10 ** state.followersExp).toPrecision(2));

  function render() {
    const cost = fanoutCost({ followers: followers(), postsPerDay: state.posts, following: state.following, feedViewsPerDay: state.views });
    const seconds = fanoutSeconds(followers(), state.rate, state.workers);
    setChildren(out,
      stats([
        { label: 'Push: writes per post', value: compact(followers()), note: `${compact(cost.push.writes)} a day for this author` },
        { label: 'Push: last follower sees it after', value: duration(seconds), tone: seconds > 60 ? 'bad' : seconds > 5 ? 'warn' : 'good', note: `${state.workers} workers at ${compact(state.rate)} writes/s each` },
        { label: 'Pull: reads per feed view', value: exact(state.following), note: `${compact(cost.pull.reads)} a day for one reader` },
      ]),
      h('div', null,
        h('p', { class: 'plot-title' }, 'Operations per day'),
        bars([
          { label: 'Push, author\'s writes', value: cost.push.writes, color: seriesColor(0), display: compact(cost.push.writes) },
          { label: 'Push, reader\'s reads', value: cost.push.reads, color: seriesColor(0), display: compact(cost.push.reads) },
          { label: 'Pull, author\'s writes', value: cost.pull.writes, color: seriesColor(1), display: compact(cost.pull.writes) },
          { label: 'Pull, reader\'s reads', value: cost.pull.reads, color: seriesColor(1), display: compact(cost.pull.reads) },
        ], { wide: true })),
      note(seconds > 5
        ? `With ${compact(followers())} followers, pushing a single post keeps the whole worker fleet busy for ${duration(seconds)}, and much of that work is for followers who will not open the app today. This is the account a hybrid design stops fanning out.`
        : 'At this follower count push is cheap and gives every reader a ready-made feed. Raise the follower count to find where it stops being reasonable.', seconds > 5 ? 'warn' : ''),
    );
  }

  const set = (key) => (value) => { state[key] = value; render(); };
  add(root, simLayout([
    slider({ label: 'Author\'s followers', min: 1, max: 8.3, step: 0.1, value: state.followersExp, format: (v) => compact(Number((10 ** v).toPrecision(2))), onInput: set('followersExp') }),
    slider({ label: 'Author\'s posts per day', min: 1, max: 30, value: state.posts, onInput: set('posts') }),
    slider({ label: 'Accounts a reader follows', min: 10, max: 5000, step: 10, value: state.following, onInput: set('following') }),
    slider({ label: 'Reader\'s feed views per day', min: 1, max: 50, value: state.views, onInput: set('views') }),
    slider({ label: 'Fan-out workers', min: 1, max: 500, value: state.workers, onInput: set('workers') }),
  ], out));
  render();
}
