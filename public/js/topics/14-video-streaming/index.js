// Topic 14: Design YouTube (video upload and streaming).

import { bytes, compact, exact } from '../../core/format.js';
import { storagePerDay, deliveryCostPerDay, transcodeCores } from './logic.js';
import { mountPipeline, mountStreaming } from './simulator.js';

const concepts = [
  {
    title: 'Two paths that barely touch',
    html: `
      <p>A video platform looks like one product and is really two pipelines. <strong>Upload</strong> takes one large file from a creator and turns it into many files ready to play anywhere. <strong>Streaming</strong> gets those files to millions of viewers smoothly. They share storage and metadata and almost nothing else.</p>
      <p>Three groups of components serve them. The <strong>client</strong>: web, mobile, TV. The <strong>CDN</strong>, from which video is actually streamed. And the <strong>API servers</strong>, which handle everything that is not video bytes: feeds, upload URLs, metadata, sign-up. Blob storage and a CDN are bought, not built; even the largest companies do not build everything themselves, and in an interview there is no time to.</p>`,
  },
  {
    title: 'The upload path',
    html: `
      <ol>
        <li>The client asks the API servers for permission and receives a <strong>pre-signed URL</strong>: a temporary, limited right to write to one location in blob storage.</li>
        <li>The client uploads the original file <strong>directly to storage</strong> using that URL, in parallel chunks so that an interrupted upload resumes instead of restarting.</li>
        <li>In parallel, the client sends the <strong>metadata</strong> (title, description, format) to the API servers, which store it.</li>
        <li>The stored original triggers <strong>transcoding</strong>. The outputs go to transcoded storage and are distributed to the CDN.</li>
        <li>A completion event passes through a queue to handlers that update the metadata database and cache, and the creator is told the video is ready.</li>
      </ol>`,
  },
  {
    title: 'Transcoding',
    html: `
      <p>Raw video is huge and comes in whatever format the creator's device produced. Transcoding converts it into a set of standard formats at several resolutions and bitrates. That solves compatibility across devices and browsers, and it lets a player switch quality as a viewer's connection changes instead of stalling.</p>
      <p>The work is naturally a <strong>directed acyclic graph</strong> of tasks: inspect the file, separate video, audio and metadata, encode each resolution, generate thumbnails, perhaps add a watermark, then package the results. Modelling it as a graph gives flexibility (creators and product teams can define different pipelines) and parallelism (tasks with no dependency between them run at the same time).</p>
      <table>
        <thead><tr><th>Component</th><th>Role</th></tr></thead>
        <tbody>
          <tr><td>Preprocessor</td><td>Splits the video into small independent segments, builds the task graph from configuration, caches segments so a failed step can be retried</td></tr>
          <tr><td>Scheduler</td><td>Breaks the graph into stages of tasks and puts them on the task queue</td></tr>
          <tr><td>Resource manager</td><td>Matches the highest-priority waiting task to the best free worker</td></tr>
          <tr><td>Task workers</td><td>Run the tasks: encode, thumbnail, watermark</td></tr>
          <tr><td>Temporary storage</td><td>Holds intermediate data; metadata in memory, video and audio in blob storage, cleaned up afterwards</td></tr>
        </tbody>
      </table>
      <p>Message queues between the stages keep them loosely coupled: the encoder does not wait for the downloader, it takes work whenever there is some.</p>`,
  },
  {
    title: 'The streaming path',
    html: `
      <p>Viewers do not download a whole file and then play it. The player requests the video in short segments over a <strong>streaming protocol</strong> such as HLS or MPEG-DASH, starting playback almost at once. The protocol lets the player measure its throughput and ask for the next segment at a higher or lower bitrate: adaptive streaming. Segments are served from the CDN edge closest to the viewer, so most traffic never reaches your servers.</p>`,
  },
  {
    title: 'Speed, safety and cost',
    html: `
      <ul>
        <li><strong>Faster uploads:</strong> split the file into segments on the client and upload them in parallel; place upload entry points near users.</li>
        <li><strong>Safety:</strong> pre-signed URLs ensure only authorised clients write to storage; protect content with digital rights management, encryption or visible watermarks.</li>
        <li><strong>Cost:</strong> CDN delivery is the largest bill. Viewing follows a long-tail pattern in which a small share of videos gets most views, so serve the popular ones from the CDN and the rest from your own storage; encode fewer versions of unpopular videos, or encode short ones on demand; keep regional content in its region; negotiate with network providers.</li>
        <li><strong>Errors:</strong> retry recoverable failures (a segment that failed to encode); for unrecoverable ones (a malformed file) stop and return a clear error. Each component needs its own fallback: another worker, another replica, another database node.</li>
      </ul>`,
  },
];

const takeaways = [
  'Upload and streaming are separate pipelines sharing storage and metadata.',
  'Clients upload straight to blob storage with a pre-signed URL; API servers handle only metadata.',
  'Transcoding is a DAG of tasks run by a scheduler, resource manager and workers, with queues between stages.',
  'Players fetch short segments over an adaptive streaming protocol from the nearest CDN edge.',
  'CDN delivery dominates cost; exploit the long tail by serving only popular videos from the CDN.',
];

const drills = [
  {
    id: 'storage',
    title: 'Daily upload storage',
    generate(rng) {
      const dau = rng.pick([1e6, 5e6, 20e6, 100e6]);
      const uploaderShare = rng.pick([0.05, 0.1, 0.2]);
      const avgMb = rng.pick([100, 300, 500]);
      const encodedFactor = rng.pick([1, 1.5, 2]);
      const result = storagePerDay({ dau, uploaderShare, avgVideoBytes: avgMb * 1e6, encodedFactor });
      return {
        scenario: `A video platform has <strong>${compact(dau)}</strong> daily active users. <strong>${Math.round(uploaderShare * 100)}%</strong> of them upload one video a day, averaging <strong>${avgMb} MB</strong>. Transcoding produces renditions that together take <strong>${encodedFactor}×</strong> the size of the original, and the original is kept as well.`,
        parts: [
          { id: 'uploads', label: 'Videos uploaded per day', unit: 'thousand', answer: result.uploads / 1e3 },
          { id: 'original', label: 'Original video uploaded per day', unit: 'TB', answer: result.originalBytes / 1e12 },
          { id: 'stored', label: 'Total stored per day, with renditions', unit: 'TB', answer: result.storedBytes / 1e12 },
        ],
        solution: [
          `Uploads = ${compact(dau)} × ${Math.round(uploaderShare * 100)}% = <strong>${compact(result.uploads)}</strong> videos.`,
          `Originals = ${compact(result.uploads)} × ${avgMb} MB = <strong>${bytes(result.originalBytes)}</strong>.`,
          `Stored = originals × (1 + ${encodedFactor}) = <strong>${bytes(result.storedBytes)}</strong> a day, or about ${bytes(result.storedBytes * 365)} a year before replication.`,
        ],
      };
    },
  },
  {
    id: 'cdn-cost',
    title: 'The CDN bill',
    generate(rng) {
      const dau = rng.pick([1e6, 5e6, 20e6, 100e6]);
      const videos = rng.pick([3, 5, 10]);
      const avgGb = rng.pick([0.1, 0.3, 0.5]);
      const price = rng.pick([0.01, 0.02, 0.05]);
      const cdnShare = rng.pick([0.2, 0.3, 0.5]);
      const full = deliveryCostPerDay({ dau, videosPerUser: videos, avgVideoBytes: avgGb * 1e9, cdnPerGb: price });
      const partial = deliveryCostPerDay({ dau, videosPerUser: videos, avgVideoBytes: avgGb * 1e9, cdnPerGb: price, cdnShare });
      return {
        scenario: `<strong>${compact(dau)}</strong> daily viewers each watch <strong>${videos}</strong> videos averaging <strong>${avgGb} GB</strong> delivered. The CDN charges <strong>$${price}</strong> per GB. Then consider serving only the most popular videos from the CDN, which is <strong>${Math.round(cdnShare * 100)}%</strong> of the bytes, and ignore the cost of serving the rest yourself.`,
        parts: [
          { id: 'gb', label: 'Data delivered per day', unit: 'TB', answer: full.gigabytes / 1e3 },
          { id: 'cost', label: 'Daily cost with everything on the CDN', unit: 'thousand $', answer: full.total / 1e3 },
          { id: 'partial', label: 'Daily CDN cost with only popular videos on it', unit: 'thousand $', answer: partial.cdnCost / 1e3 },
        ],
        solution: [
          `Delivered = ${compact(dau)} × ${videos} × ${avgGb} GB = ${compact(full.gigabytes)} GB = <strong>${bytes(full.gigabytes * 1e9)}</strong>.`,
          `Cost = ${compact(full.gigabytes)} GB × $${price} = <strong>$${exact(full.total)}</strong> a day, about $${compact(full.total * 365)} a year.`,
          `With ${Math.round(cdnShare * 100)}% of bytes on the CDN: $${exact(full.total)} × ${Math.round(cdnShare * 100)}% = <strong>$${exact(partial.cdnCost)}</strong> a day. The long tail is where the savings are, at the price of a slower start for rarely watched videos.`,
        ],
      };
    },
  },
  {
    id: 'transcode-fleet',
    title: 'Size the transcoding fleet',
    generate(rng) {
      const uploads = rng.pick([50e3, 200e3, 500e3, 2e6]);
      const minutes = rng.pick([5, 10, 15]);
      const costFactor = rng.pick([3, 5, 8]);
      const peak = rng.pick([2, 3]);
      const cores = transcodeCores({ uploadsPerDay: uploads, avgMinutes: minutes, costFactor });
      return {
        scenario: `Creators upload <strong>${compact(uploads)}</strong> videos a day, averaging <strong>${minutes} minutes</strong>. Producing all renditions takes <strong>${costFactor}</strong> CPU core-minutes for every minute of video. Uploads at the busiest time run at <strong>${peak}×</strong> the daily average.`,
        parts: [
          { id: 'minutes', label: 'Video minutes uploaded per day', unit: 'million', answer: (uploads * minutes) / 1e6 },
          { id: 'cores', label: 'Cores needed to keep up on average', unit: 'cores', answer: cores },
          { id: 'peak', label: 'Cores needed to keep up at peak without a backlog', unit: 'cores', answer: cores * peak },
        ],
        solution: [
          `Video minutes = ${compact(uploads)} × ${minutes} = <strong>${compact(uploads * minutes)}</strong> a day.`,
          `Core-minutes of work = ${compact(uploads * minutes)} × ${costFactor} = ${compact(uploads * minutes * costFactor)}. A core supplies 1,440 minutes a day, so cores = ${compact(uploads * minutes * costFactor)} ÷ 1,440 ≈ <strong>${exact(cores)}</strong>.`,
          `At peak: × ${peak} = <strong>${exact(cores * peak)}</strong>. Because transcoding sits behind a queue you can run fewer and let videos wait a little at busy times: the queue converts a capacity shortfall into delay.`,
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'why-transcode',
      q: 'Why are uploaded videos transcoded into several formats and bitrates?',
      options: [
        'For compatibility across devices and so that quality can adapt to each viewer\'s bandwidth',
        'To make uploads faster for the creator',
        'Because blob storage only accepts one codec',
        'To remove the need for a CDN',
      ],
      answer: 0,
      why: 'Devices support different formats, raw video is far too large to stream, and several bitrates let the player switch quality instead of stalling.',
    },
    {
      id: 'presigned',
      q: 'What is the purpose of a pre-signed URL in the upload flow?',
      options: [
        'It lets the client upload directly to blob storage with temporary, limited permission',
        'It makes the video public as soon as it is uploaded',
        'It compresses the video during upload',
        'It replaces the need for metadata',
      ],
      answer: 0,
      why: 'The API server authorises the upload and hands back a URL that grants a narrow, short-lived write. The large file never passes through the API servers.',
    },
    {
      id: 'dag',
      q: 'Why is the transcoding pipeline modelled as a directed acyclic graph of tasks?',
      options: [
        'Different videos need different processing steps, and independent tasks can run in parallel',
        'Because videos are stored as graphs',
        'To guarantee that tasks run strictly one after another',
        'So that every video is processed identically',
      ],
      answer: 0,
      why: 'A graph of tasks with explicit dependencies gives flexibility in what is done and parallelism in how it is executed.',
    },
    {
      id: 'streaming',
      q: 'What does an adaptive streaming protocol such as HLS or MPEG-DASH let the player do?',
      options: [
        'Fetch the video in short segments and switch bitrate between segments as bandwidth changes',
        'Download the complete file before playback starts',
        'Upload video while watching',
        'Bypass the CDN',
      ],
      answer: 0,
      why: 'Playback starts after the first segments arrive, and each subsequent segment can be requested at whatever quality the connection currently supports.',
    },
    {
      id: 'long-tail',
      q: 'Which approach reduces CDN cost the most while keeping the experience good for most viewers?',
      options: [
        'Serve the popular videos from the CDN and the rarely watched ones from your own storage servers',
        'Serve every video at the highest resolution only',
        'Stop transcoding and serve the original files',
        'Move the metadata database to the CDN',
      ],
      answer: 0,
      why: 'Views are concentrated in a small share of videos. Paying CDN rates for content that is almost never watched buys little.',
    },
    {
      id: 'queue',
      q: 'What do message queues between the upload, transcoding and completion stages achieve?',
      options: [
        'Each stage works at its own pace and can scale or fail independently',
        'They make each individual encode faster',
        'They guarantee the video is never larger than the original',
        'They remove the need for retries',
      ],
      answer: 0,
      why: 'Loose coupling: a burst of uploads becomes a longer queue for the encoders instead of failed uploads.',
    },
    {
      id: 'segments',
      q: 'Why split a video into small segments before uploading and encoding?',
      options: [
        'Segments upload and encode in parallel, and a failure only repeats one segment',
        'Segments use less total storage than a single file',
        'Because a video cannot be longer than one segment',
        'To avoid needing metadata',
      ],
      answer: 0,
      why: 'Independent segments allow parallel, resumable uploads and parallel encoding, and they limit the cost of any retry.',
    },
  ],
  short: [
    {
      id: 'upload',
      q: 'Describe what happens from a creator choosing a file to the video being ready to watch.',
      model: 'The client requests an upload from the API servers and gets a pre-signed URL. It uploads the file directly to original storage, in parallel segments, while sending the metadata to the API servers, which write it to the metadata database. The stored file triggers transcoding: the pipeline produces the renditions, thumbnails and so on, writes them to transcoded storage and they are distributed to the CDN. A completion message goes onto a queue; a handler updates the metadata database and cache and the creator is notified.',
      points: ['Pre-signed URL from the API servers', 'Direct, segmented upload to blob storage', 'Metadata updated in parallel', 'Transcoding into renditions, stored and pushed to the CDN', 'Completion queue updates metadata and notifies the creator'],
    },
    {
      id: 'transcoding',
      q: 'Name the components of the transcoding system and what each one does.',
      model: 'The preprocessor splits the video into segments, generates the task graph from configuration and caches data for retries. The DAG scheduler divides the graph into stages of tasks and places them on the task queue. The resource manager pairs waiting tasks with available workers, using queues of tasks, workers and running jobs. Task workers execute the tasks such as encoding, thumbnailing and watermarking. Temporary storage holds intermediate results, and the encoded output is the final product.',
      points: ['Preprocessor: split, build the DAG, cache', 'Scheduler: stages onto a task queue', 'Resource manager: tasks to workers by priority', 'Task workers: encode, thumbnail, watermark', 'Temporary storage and encoded output'],
    },
    {
      id: 'cost',
      q: 'CDN delivery is the largest cost. Give four ways to reduce it and say what each gives up.',
      model: 'Serve only popular videos from the CDN and the long tail from your own servers, at the cost of slower starts for rare videos. Encode fewer renditions for unpopular videos, or encode short videos on demand, at the cost of quality choice or a delay on first view. Keep regionally popular videos only in their region, at the cost of poorer performance elsewhere. Build your own CDN or negotiate with network providers, at the cost of a very large engineering and commercial effort.',
      points: ['Popular videos on the CDN, long tail from origin', 'Fewer renditions or on-demand encoding for unpopular videos', 'Regional distribution', 'Own CDN or provider partnerships', 'Each trades cost against start-up time, quality or effort'],
    },
  ],
};

const prompts = [
  {
    id: 'classic',
    title: 'A video sharing platform',
    brief: `<p>Design the core of a video platform: uploading videos up to 1 GB and watching them on web, mobile and smart TVs. There are 5 million daily active users. Uploads should be fast, playback smooth, quality adjustable, and infrastructure cost kept low. You may use existing cloud storage and CDN services.</p>`,
    checklist: [
      'Estimates daily upload storage and CDN delivery cost',
      'Separates the upload path from the streaming path',
      'Uses pre-signed URLs for direct upload to blob storage',
      'Uploads in parallel segments so that uploads can resume',
      'Updates metadata in parallel with the file upload',
      'Describes transcoding as a DAG with scheduler, resource manager and workers',
      'Decouples stages with message queues',
      'Streams segments over an adaptive protocol from the CDN',
      'Includes cost reductions based on the long tail of popularity',
      'Covers failure handling: retries for recoverable errors, clear errors otherwise',
    ],
  },
  {
    id: 'live',
    title: 'Live streaming',
    brief: `<p>Extend the platform so that a creator can broadcast live to 500,000 concurrent viewers with no more than ten seconds between camera and screen. Viewers have connections ranging from poor mobile to fibre.</p>
      <p>Identify what in the on-demand design no longer works, and design the live path.</p>`,
    checklist: [
      'States what changes: no time to transcode after the fact, and the file never "finishes"',
      'Designs ingest: a protocol and entry point for the creator\'s stream, with redundancy',
      'Transcodes in real time into several bitrates',
      'Chooses segment length and explains its effect on latency',
      'Distributes segments through CDN edges and handles the manifest updating continuously',
      'Keeps adaptive bitrate for viewers on weak connections',
      'Handles a creator\'s connection dropping and resuming',
      'Sizes real-time transcoding capacity, which cannot be queued',
      'Records the stream for later on-demand viewing',
    ],
  },
  {
    id: 'resumable',
    title: 'Large uploads over bad connections',
    brief: `<p>Creators in regions with unreliable mobile data want to upload 4 GB files. Today an interrupted upload starts again from zero, and most large uploads never finish.</p>
      <p>Design the upload protocol between the app and your storage.</p>`,
    checklist: [
      'Splits the file into parts of a stated size and uploads each independently',
      'Tracks which parts have been received so the client can ask and resume',
      'Verifies each part with a checksum and the whole file on completion',
      'Issues pre-signed URLs per part, with expiry and renewal',
      'Uploads several parts in parallel and adapts to the connection',
      'Makes part uploads idempotent so that retries are safe',
      'Has an explicit completion step that assembles the file and triggers processing',
      'Cleans up abandoned partial uploads after a time limit',
      'Shows honest progress and survives the app being closed and reopened',
    ],
  },
];

export default {
  id: 'video-streaming',
  number: 14,
  title: 'Design YouTube',
  short: 'Video streaming (YouTube)',
  tagline: 'One large file in, many small files out, delivered from as close to the viewer as possible.',
  concepts,
  takeaways,
  simulators: [
    { id: 'pipeline', title: 'Transcoding pipeline', blurb: 'One uploaded video becomes a graph of tasks. Change the number of workers and see when adding more stops helping, then split the video into segments.', mount: mountPipeline },
    { id: 'streaming', title: 'Bitrate and delivery cost', blurb: 'Pick a viewer\'s connection speed to see which quality the player selects, then scale up the audience and watch the CDN bill.', mount: mountStreaming },
  ],
  drills,
  quiz,
  prompts,
};
