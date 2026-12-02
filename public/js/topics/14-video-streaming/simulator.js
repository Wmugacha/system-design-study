// Topic 14 simulators: a transcoding pipeline on a worker pool, and the cost of streaming.

import { h, s, add, setChildren } from '../../core/dom.js';
import { approx, bytes, compact, pct } from '../../core/format.js';
import { slider, toggle, stats, note, table, plot, simLayout, seriesColor, legend, chip } from '../../ui/widgets.js';
import { buildTranscodeDag, scheduleDag, criticalPath, totalWork, ENCODE_COST, LADDER, pickRendition, videoBytes, deliveryCostPerDay } from './logic.js';

const WIDTH = 600;
const KIND = {
  video: { label: 'video encoding', color: seriesColor(0) },
  audio: { label: 'audio encoding', color: seriesColor(1) },
  prepare: { label: 'inspect, split, package', color: seriesColor(2) },
  other: { label: 'thumbnails, publish', color: seriesColor(3) },
};

/* ---------- Transcoding pipeline ---------- */

export function mountPipeline(root) {
  const state = { workers: 3, segments: 1, resolutions: { '360p': true, '720p': true, '1080p': true, '4K': false } };
  const out = h('div', { class: 'sim-out' });

  function render() {
    const resolutions = Object.keys(ENCODE_COST).filter((name) => state.resolutions[name]);
    if (resolutions.length === 0) { setChildren(out, note('Choose at least one output resolution.', 'warn')); return; }
    const tasks = buildTranscodeDag({ resolutions, segments: state.segments });
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const { schedule, makespan } = scheduleDag(tasks, state.workers);
    const critical = criticalPath(tasks);
    const work = totalWork(tasks);
    const atFloor = makespan - critical.length < 0.01;

    const left = 62;
    const rowHeight = 30;
    const height = state.workers * rowHeight + 26;
    const x = (t) => left + (t / makespan) * (WIDTH - left - 10);
    const svg = s('svg', { viewBox: `0 0 ${WIDTH} ${height}`, width: WIDTH, role: 'img', 'aria-label': `Schedule of ${tasks.length} tasks on ${state.workers} workers, finishing at time ${approx(makespan, 3)}` },
      Array.from({ length: state.workers }, (_, worker) => [
        s('text', { x: 4, y: worker * rowHeight + 19 }, `Worker ${worker + 1}`),
        s('line', { x1: left, x2: WIDTH - 10, y1: worker * rowHeight + rowHeight - 2, y2: worker * rowHeight + rowHeight - 2, stroke: 'var(--rule)' }),
      ]),
      schedule.map((entry) => {
        const task = byId.get(entry.id);
        const width = Math.max(2, x(entry.end) - x(entry.start) - 2);
        return s('g', null,
          s('rect', { x: x(entry.start) + 1, y: entry.worker * rowHeight + 4, width, height: rowHeight - 10, rx: 3, fill: KIND[task.kind].color },
            s('title', null, `${task.label}: starts at ${approx(entry.start, 3)}, takes ${approx(task.duration, 3)}`)),
          width > task.label.length * 6.2 + 8 && s('text', { x: x(entry.start) + 6, y: entry.worker * rowHeight + 20, style: { fill: '#10201a', fontWeight: '600', pointerEvents: 'none' } }, task.label));
      }),
      s('text', { x: left, y: height - 4 }, '0'),
      s('text', { x: WIDTH - 10, y: height - 4, 'text-anchor': 'end' }, `${approx(makespan, 3)} time units`));

    setChildren(out,
      stats([
        { label: 'Video ready after', value: `${approx(makespan, 3)} units`, tone: atFloor ? 'good' : '' },
        { label: 'Longest dependent chain', value: `${approx(critical.length, 3)} units`, note: 'no worker count can beat this' },
        { label: 'Speed-up over one worker', value: `${approx(work / makespan, 3)}×`, note: `${approx(work, 3)} units of work in total` },
        { label: 'Workers busy', value: pct(work / (makespan * state.workers), 0), note: 'average utilisation' },
      ]),
      plot(null, svg, h('div', { style: { marginTop: '.5rem' } }, legend(Object.values(KIND).map((kind) => ({ label: kind.label, color: kind.color }))))),
      note(atFloor
        ? `More workers will not help now. The chain ${critical.path.map((id) => byId.get(id).label).join(', then ')} takes ${approx(critical.length, 3)} units however many machines you have. To go faster, shorten the chain: split the video into segments so that one resolution is encoded by several workers at once.`
        : `The schedule is limited by the number of workers: tasks that are ready have to wait for a free machine. Add workers until the finish time meets the longest chain (${approx(critical.length, 3)} units).`, atFloor ? '' : 'warn'),
    );
  }

  const set = (key) => (value) => { state[key] = value; render(); };
  add(root, simLayout([
    slider({ label: 'Workers', min: 1, max: 12, value: state.workers, onInput: set('workers') }),
    slider({ label: 'Segments the video is split into', min: 1, max: 6, value: state.segments, format: (v) => (v === 1 ? 'not split' : `${v} segments`), onInput: set('segments'), hint: 'Each resolution is encoded segment by segment, in parallel where workers allow.' }),
    h('fieldset', { class: 'field' }, h('legend', null, 'Output resolutions'),
      Object.keys(ENCODE_COST).map((name) => toggle({ label: `${name} (${ENCODE_COST[name]} units to encode)`, checked: state.resolutions[name], onChange: (v) => { state.resolutions[name] = v; render(); } }))),
  ], out));
  render();
}

/* ---------- Streaming cost ---------- */

const ORIGIN_PER_GB = 0.004;

export function mountStreaming(root) {
  const state = { mbps: 5, dauExp: 6.7, videos: 5, minutes: 8, price: 0.02, cdnShare: 1 };
  const out = h('div', { class: 'sim-out' });

  function render() {
    const rung = pickRendition(state.mbps * 1000);
    const dau = Number((10 ** state.dauExp).toPrecision(2));
    const perVideo = videoBytes(rung.kbps, state.minutes * 60);
    const cost = deliveryCostPerDay({ dau, videosPerUser: state.videos, avgVideoBytes: perVideo, cdnPerGb: state.price, cdnShare: state.cdnShare, originPerGb: ORIGIN_PER_GB });
    const allCdn = deliveryCostPerDay({ dau, videosPerUser: state.videos, avgVideoBytes: perVideo, cdnPerGb: state.price, cdnShare: 1 });
    setChildren(out,
      stats([
        { label: 'Player chooses', value: rung.name, note: `${approx(rung.kbps / 1000, 2)} Mbps stream on a ${state.mbps} Mbps connection` },
        { label: 'One video', value: bytes(perVideo), note: `${state.minutes} minutes at that quality` },
        { label: 'Delivered per day', value: bytes(cost.gigabytes * 1e9), note: `${compact(dau)} viewers × ${state.videos} videos` },
        { label: 'Delivery cost', value: `$${compact(cost.total, { short: true })} /day`, tone: 'warn', note: `$${compact(cost.total * 365, { short: true })} a year` },
      ]),
      table(['Quality', 'Bitrate', 'Size of this video', ''],
        LADDER.map((step) => [step.name, `${approx(step.kbps / 1000, 2)} Mbps`, bytes(videoBytes(step.kbps, state.minutes * 60)), step.name === rung.name ? chip('selected', 'accent') : '']),
        { numeric: [1, 2] }),
      note(state.cdnShare < 1
        ? `Serving ${pct(1 - state.cdnShare, 0)} of bytes (the rarely watched long tail) from your own servers instead of the CDN saves $${compact(allCdn.total - cost.total, { short: true })} a day at these prices. Those viewers get a slower start; the popular videos that most people watch stay on the CDN.`
        : 'Everything is served from the CDN. A small set of videos accounts for most views, so one common saving is to keep only those on the CDN: lower the CDN share to see the effect.'),
    );
  }

  const set = (key) => (value) => { state[key] = value; render(); };
  add(root, simLayout([
    slider({ label: 'Viewer\'s connection speed', min: 0.3, max: 30, step: 0.1, value: state.mbps, format: (v) => `${v} Mbps`, onInput: set('mbps'), hint: 'The player picks the best quality that fits in 80% of this.' }),
    slider({ label: 'Daily viewers', min: 4, max: 9, step: 0.1, value: state.dauExp, format: (v) => compact(Number((10 ** v).toPrecision(2))), onInput: set('dauExp') }),
    slider({ label: 'Videos watched per viewer per day', min: 1, max: 20, value: state.videos, onInput: set('videos') }),
    slider({ label: 'Average video length', min: 1, max: 30, value: state.minutes, format: (v) => `${v} min`, onInput: set('minutes') }),
    slider({ label: 'CDN price', min: 0.005, max: 0.1, step: 0.005, value: state.price, format: (v) => `$${v.toFixed(3)} per GB`, onInput: set('price') }),
    slider({ label: 'Share of bytes served by the CDN', min: 0, max: 1, step: 0.05, value: state.cdnShare, format: (v) => pct(v, 0), onInput: set('cdnShare'), hint: `The rest comes from your own servers at about $${ORIGIN_PER_GB} per GB.` }),
  ], out));
  render();
}
