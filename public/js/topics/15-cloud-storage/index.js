// Topic 15: Design Google Drive (cloud file storage and sync).

import { approx, bitrate, bytes, compact, pct } from '../../core/format.js';
import { deltaSync } from './logic.js';
import { mountBlockSync, mountConflict } from './simulator.js';

const concepts = [
  {
    title: 'What the product has to do',
    html: `
      <p>A file storage service lets people upload and download files from any device, keeps those devices in sync, remembers earlier versions, supports sharing, and tells you when something changes. The qualities that matter most are <strong>reliability</strong> (losing a file is unforgivable), fast sync, modest bandwidth use (especially on mobile), scalability and high availability.</p>
      <p>A first sketch on one server needs three things: a web server for upload and download, a database for metadata (users, files, versions) and a directory for the files. It runs out of disk quickly, which is the cue for the real design.</p>`,
  },
  {
    title: 'From one server to the real design',
    html: `
      <ul>
        <li><strong>Files move to object storage</strong> that replicates within and across regions, so neither a disk nor a region failure loses data.</li>
        <li><strong>Web servers</strong> sit behind a load balancer; the <strong>metadata database</strong> is replicated and sharded and moves off the web server.</li>
        <li><strong>Block servers</strong> take over file handling: they split each file into blocks, compress and encrypt them, and upload them to storage. A file is then a list of block identifiers in the metadata.</li>
        <li><strong>Cold storage</strong> holds data nobody has touched for months, at lower cost.</li>
        <li>A <strong>notification service</strong> tells clients that a file changed elsewhere, and an <strong>offline backup queue</strong> holds those changes for clients that are not connected.</li>
      </ul>`,
  },
  {
    title: 'Blocks: delta sync and deduplication',
    html: `
      <p>Splitting files into blocks, each identified by a hash of its content, pays off three ways.</p>
      <ul>
        <li><strong>Delta sync.</strong> When a file is edited, only the blocks that changed are uploaded and only those are downloaded by other devices. Editing one paragraph of a large document moves a few megabytes instead of the whole file.</li>
        <li><strong>Deduplication.</strong> Two blocks with the same hash are stored once, whether they are in two versions of one file or in different files.</li>
        <li><strong>Resumable, parallel transfer.</strong> Blocks upload independently, so a dropped connection costs one block.</li>
      </ul>
      <p>Could clients upload straight to object storage and skip block servers? It would be faster, but the chunking, compression and encryption logic would have to be implemented and kept correct on every platform, and running encryption on devices you do not control is weaker. Centralising that work in block servers is the safer default.</p>`,
  },
  {
    title: 'Consistency and conflicts',
    html: `
      <p>This system needs <strong>strong consistency</strong>: two devices must never be shown different contents for the same file version. That shapes the metadata tier. The metadata cache must agree with the database (invalidate on every write), and the database should provide transactional guarantees, which relational databases do natively.</p>
      <p>When two people change the same file at the same time, the usual rule is that the <strong>first change the server processes wins</strong>. The later one is reported as a conflict, and the user is given both copies: their own and the server's, to merge or to choose between.</p>`,
  },
  {
    title: 'The flows',
    html: `
      <p><strong>Upload.</strong> Two requests go in parallel. One adds the file's metadata with status "pending". The other sends the file to the block servers, which chunk, compress, encrypt and store it. When storage confirms, the status becomes "uploaded" and the notification service tells the user's other devices.</p>
      <p><strong>Download.</strong> A client learns of a change through the notification service if it is online, or from the offline backup queue when it next connects. It fetches the new metadata, works out which blocks it lacks, downloads those from the block servers and rebuilds the file.</p>
      <p><strong>Notifications</strong> use long polling. Communication is one-directional (server to client) and infrequent, so the two-way, low-latency strengths of WebSocket are not needed.</p>
      <p><strong>Saving space.</strong> Deduplicate blocks, limit the number of versions kept (and give more weight to recent ones), and move rarely used data to cold storage.</p>
      <p><strong>Failures.</strong> Every tier has a spare: another load balancer, another block server to pick up unfinished jobs, replicated storage, a promoted database replica. If a notification server dies its many long-poll clients must reconnect to others, which takes a while because a server can hold far more connections than it can accept at once.</p>`,
  },
];

const takeaways = [
  'Files are split into hashed blocks: upload only changed blocks, store identical blocks once, resume cheaply.',
  'Block servers centralise chunking, compression and encryption; metadata lives in a strongly consistent database.',
  'Upload runs two requests in parallel: metadata (pending, then uploaded) and blocks.',
  'First writer wins on conflict; the later writer gets both copies.',
  'Notify clients by long polling, queue changes for offline clients, and save space with deduplication, version limits and cold storage.',
];

const drills = [
  {
    id: 'capacity',
    title: 'Allocated storage and upload traffic',
    generate(rng) {
      const users = rng.pick([10e6, 50e6, 200e6]);
      const dauShare = rng.pick([0.1, 0.2, 0.3]);
      const quotaGb = rng.pick([5, 10, 15]);
      const used = rng.pick([0.1, 0.2, 0.4]);
      const uploads = rng.pick([1, 2, 5]);
      const fileKb = rng.pick([200, 500, 1000]);
      const allocated = users * quotaGb * 1e9;
      const qps = (users * dauShare * uploads) / 86_400;
      return {
        scenario: `A storage service has <strong>${compact(users)}</strong> registered users, each with <strong>${quotaGb} GB</strong> of free space, of which the average user fills <strong>${Math.round(used * 100)}%</strong>. <strong>${Math.round(dauShare * 100)}%</strong> of users are active each day and upload <strong>${uploads}</strong> file${uploads === 1 ? '' : 's'} averaging <strong>${fileKb} KB</strong>.`,
        parts: [
          { id: 'allocated', label: 'Space promised to users', unit: 'PB', answer: allocated / 1e15 },
          { id: 'used', label: 'Space actually used', unit: 'PB', answer: (allocated * used) / 1e15 },
          { id: 'qps', label: 'Average upload rate', unit: 'files/s', answer: qps },
          { id: 'ingress', label: 'Average inbound data rate', unit: 'Mbps', answer: (qps * fileKb * 1000 * 8) / 1e6 },
        ],
        solution: [
          `Promised = ${compact(users)} × ${quotaGb} GB = <strong>${bytes(allocated)}</strong>.`,
          `Used = ${bytes(allocated)} × ${Math.round(used * 100)}% = <strong>${bytes(allocated * used)}</strong>. Providers plan for use, not for the promise, and watch the ratio closely.`,
          `Uploads = ${compact(users)} × ${Math.round(dauShare * 100)}% × ${uploads} = ${compact(users * dauShare * uploads)} a day ≈ <strong>${approx(qps)} per second</strong>.`,
          `Inbound = ${approx(qps)} × ${fileKb} KB × 8 = <strong>${bitrate(qps * fileKb * 1000 * 8)}</strong> on average; plan for a peak of at least double.`,
        ],
      };
    },
  },
  {
    id: 'delta',
    title: 'What delta sync saves',
    generate(rng) {
      const fileMb = rng.pick([100, 400, 1000]);
      const blockMb = rng.pick([1, 4, 8]);
      const changed = rng.pick([1, 2, 3]);
      const ratio = rng.pick([1, 2, 4]);
      const result = deltaSync({ fileBytes: fileMb * 1e6, blockBytes: blockMb * 1e6, changedBlocks: changed, compressionRatio: ratio });
      return {
        scenario: `A <strong>${fileMb} MB</strong> file is stored in <strong>${blockMb} MB</strong> blocks. An edit changes data inside <strong>${changed}</strong> block${changed === 1 ? '' : 's'}. Blocks compress <strong>${ratio}:1</strong> before upload.`,
        parts: [
          { id: 'blocks', label: 'Blocks in the file', unit: 'blocks', answer: result.blocks, tolerance: 0.05 },
          { id: 'delta', label: 'Uploaded with delta sync', unit: 'MB', answer: result.deltaBytes / 1e6 },
          { id: 'full', label: 'Uploaded if the whole file were re-sent', unit: 'MB', answer: result.fullBytes / 1e6 },
        ],
        solution: [
          `Blocks = ${fileMb} MB ÷ ${blockMb} MB, rounded up = <strong>${result.blocks}</strong>.`,
          `Delta sync sends the ${changed} changed block${changed === 1 ? '' : 's'}: ${changed} × ${blockMb} MB ÷ ${ratio} = <strong>${bytes(result.deltaBytes)}</strong>.`,
          `Re-sending everything costs ${fileMb} MB ÷ ${ratio} = <strong>${bytes(result.fullBytes)}</strong>. Delta sync saves ${pct(result.saving, 0)} here, and every other device saves the same on download.`,
        ],
      };
    },
  },
  {
    id: 'versions',
    title: 'Version history with and without shared blocks',
    generate(rng) {
      const files = rng.pick([1e6, 10e6, 100e6]);
      const fileMb = rng.pick([1, 5, 20]);
      const versions = rng.pick([5, 10, 30]);
      const changeShare = rng.pick([0.05, 0.1, 0.2]);
      const naive = files * fileMb * 1e6 * versions;
      const shared = files * fileMb * 1e6 * (1 + (versions - 1) * changeShare);
      return {
        scenario: `A service keeps <strong>${versions}</strong> versions of each of <strong>${compact(files)}</strong> files averaging <strong>${fileMb} MB</strong>. Between one version and the next, about <strong>${Math.round(changeShare * 100)}%</strong> of a file's blocks change.`,
        parts: [
          { id: 'naive', label: 'Storage if every version is a full copy', unit: 'TB', answer: naive / 1e12 },
          { id: 'shared', label: 'Storage if unchanged blocks are shared', unit: 'TB', answer: shared / 1e12 },
        ],
        solution: [
          `Full copies = ${compact(files)} × ${fileMb} MB × ${versions} = <strong>${bytes(naive)}</strong>.`,
          `Shared blocks: the first version is stored whole and each of the other ${versions - 1} adds only ${Math.round(changeShare * 100)}%. Per file that is ${fileMb} MB × (1 + ${versions - 1} × ${changeShare}) = ${approx(fileMb * (1 + (versions - 1) * changeShare), 3)} MB.`,
          `Total = ${compact(files)} × ${approx(fileMb * (1 + (versions - 1) * changeShare), 3)} MB = <strong>${bytes(shared)}</strong>, which is ${approx(naive / shared, 2)} times less. This is why long version histories are affordable.`,
        ],
      };
    },
  },
];

const quiz = {
  mcq: [
    {
      id: 'why-blocks',
      q: 'What is the main benefit of splitting files into blocks identified by their hashes?',
      options: [
        'Only changed blocks need to be transferred, and identical blocks are stored once',
        'Files become impossible to delete by accident',
        'Metadata is no longer needed',
        'Downloads no longer need authentication',
      ],
      answer: 0,
      why: 'Blocks enable delta sync and deduplication, and they make transfers parallel and resumable.',
    },
    {
      id: 'consistency',
      q: 'Why does a file sync service need strong consistency for file metadata?',
      options: [
        'Two devices must never see different contents for the same file at the same time',
        'Because object storage requires it',
        'Because eventual consistency cannot be implemented with a cache',
        'To make uploads faster',
      ],
      answer: 0,
      why: 'Divergent views of a file lead to lost edits. So the cache must be invalidated on write and the database must give transactional guarantees.',
    },
    {
      id: 'conflict',
      q: 'Two users edit the same file while offline and then both sync. What does the usual design do?',
      options: [
        'The first change processed becomes the new version; the second user is given both versions to resolve',
        'The second change silently overwrites the first',
        'Both changes are merged automatically, line by line',
        'Both changes are rejected',
      ],
      answer: 0,
      why: 'First writer wins, and nothing is thrown away: the later writer keeps a conflicted copy alongside the server\'s version.',
    },
    {
      id: 'long-poll',
      q: 'Why is long polling a reasonable choice for the notification service here, when chat uses WebSocket?',
      options: [
        'Notifications flow one way, server to client, and are infrequent',
        'Long polling is faster than WebSocket',
        'WebSocket cannot carry file names',
        'Long polling uses no server resources',
      ],
      answer: 0,
      why: 'There is no need for a low-latency two-way channel: the client just needs to be told, occasionally, that something changed.',
    },
    {
      id: 'offline',
      q: 'A laptop is switched off for a week while files change on other devices. How does it learn what to fetch?',
      options: [
        'Changes were held in an offline backup queue and are delivered when it reconnects',
        'It downloads every file again from scratch',
        'It cannot; offline devices lose sync permanently',
        'Other devices push the files to it directly',
      ],
      answer: 0,
      why: 'The queue stores change information for clients that are not connected, so they can catch up by fetching only what changed.',
    },
    {
      id: 'upload-flow',
      q: 'In the upload flow, which two things happen in parallel?',
      options: [
        'Adding the file\'s metadata with status "pending", and sending the file\'s content to the block servers',
        'Deleting the old version and notifying other users',
        'Encrypting the metadata and compressing the notification',
        'Writing to cold storage and to the CDN',
      ],
      answer: 0,
      why: 'Metadata and content travel separately. When the blocks are safely stored, the status is changed to "uploaded" and other devices are notified.',
    },
    {
      id: 'save-space',
      q: 'Which set of techniques reduces storage cost without losing user data?',
      options: [
        'Deduplicating blocks, limiting the number of versions kept, and moving rarely used data to cold storage',
        'Deleting files not opened in a week',
        'Storing every version as a full copy for safety',
        'Disabling replication',
      ],
      answer: 0,
      why: 'All three keep the data recoverable while cutting bytes stored or the price per byte.',
    },
  ],
  short: [
    {
      id: 'block-server',
      q: 'What does a block server do with a file, and what does that make possible?',
      model: 'It splits the file into blocks, compresses each block, encrypts it, and uploads it to object storage, recording the ordered list of block hashes as the file\'s content in the metadata. Because blocks are addressed by hash, an edited file only needs its changed blocks uploaded (delta sync), identical blocks are stored once (deduplication), and transfers can be parallel and resumed.',
      points: ['Split, compress, encrypt, store', 'File is a list of block hashes in metadata', 'Delta sync: only changed blocks', 'Deduplication by hash', 'Parallel, resumable transfer'],
    },
    {
      id: 'download',
      q: 'A file is changed on one device. Describe how the change reaches another device that is online, and one that is offline.',
      model: 'After the upload completes, the notification service informs the user\'s other clients. An online client, connected by long polling, is told that the file changed; it requests the new metadata, compares block lists, downloads only the blocks it does not have from the block servers and reconstructs the file. For an offline client the change is placed in an offline backup queue; when the client reconnects it pulls the queued changes and follows the same steps.',
      points: ['Notification service after upload', 'Online client notified by long poll', 'Fetch metadata, then only missing blocks', 'Offline backup queue for disconnected clients', 'Same catch-up steps on reconnect'],
    },
    {
      id: 'metadata-consistency',
      q: 'How is strong consistency maintained for metadata when there is a cache in front of the database?',
      model: 'Use a database with transactional guarantees for the metadata, so that a file\'s version, block list and status change atomically. Keep cache replicas consistent with the primary and invalidate the cache on every database write, so that a read never returns older metadata than the database holds. Reads that must be current can go to the primary.',
      points: ['Transactional database for metadata', 'Cache invalidated on every write', 'Cache replicas kept consistent with the primary', 'Critical reads from the primary'],
    },
  ],
};

const prompts = [
  {
    id: 'classic',
    title: 'A file storage and sync service',
    brief: `<p>Design a service where users upload and download files up to 10 GB from web and mobile, files sync across a user's devices, earlier versions can be restored, files can be shared, and users are notified of edits, deletions and shares. There are 10 million daily active users, each with 10 GB of free space. Files must be encrypted in storage and must never be lost.</p>`,
    checklist: [
      'Estimates allocated storage and upload request rate',
      'Stores file content in replicated object storage, separate from metadata',
      'Uses block servers to split, compress and encrypt files',
      'Explains delta sync and block-level deduplication',
      'Chooses strong consistency for metadata and says how the cache respects it',
      'Sketches the metadata schema: users, devices, files, versions, blocks',
      'Describes the upload flow with its two parallel requests and status change',
      'Describes the download flow for online and offline clients',
      'Uses long polling for notifications and an offline queue',
      'Resolves sync conflicts with first writer wins and a conflicted copy',
      'Covers storage savings and failure handling per component',
    ],
  },
  {
    id: 'shared-folders',
    title: 'Shared folders for teams',
    brief: `<p>Add team folders: a folder can be shared with hundreds of people with view or edit rights, permissions are inherited by everything inside it, and every member sees changes on their devices within seconds.</p>
      <p>Design the permission model, the sync fan-out and the storage accounting.</p>`,
    checklist: [
      'Models permissions on folders with inheritance, and says how a check is evaluated',
      'Keeps permission checks fast for deep folder trees (caching or materialised access lists)',
      'Handles revocation promptly, including on devices that already hold the files',
      'Fans change notifications out to all members without one write per member per change',
      'Handles conflicts between two editors of the same file',
      'Handles moves in and out of a shared folder, which change who can see a file',
      'Decides whose quota shared files count against',
      'Records an audit trail of who changed what',
    ],
  },
  {
    id: 'cut-cost',
    title: 'Cut the storage bill by forty per cent',
    brief: `<p>Storage is the largest cost of a file service holding 500 PB. Finance wants a 40% reduction within a year, with no user-visible data loss and no noticeable slowdown for files in regular use.</p>
      <p>Propose a plan, estimate what each measure saves, and identify its risks.</p>`,
    checklist: [
      'Measures first: how much data is cold, duplicated, or old versions',
      'Tiers data by access recency and moves cold data to cheaper storage, with a stated retrieval delay',
      'Extends deduplication (across users or files) and discusses its privacy implications',
      'Sets a version retention policy that thins out older versions',
      'Considers erasure coding instead of full replicas for cold data, with the durability and rebuild trade-off',
      'Compresses compressible content and skips what is already compressed',
      'Garbage-collects blocks no longer referenced, safely',
      'Estimates the saving from each measure and checks that they add up to the target',
      'Plans a gradual rollout with verification so that no data is lost',
    ],
  },
];

export default {
  id: 'cloud-storage',
  number: 15,
  title: 'Design Google Drive',
  short: 'Cloud file storage (Google Drive)',
  tagline: 'Never lose a file, never send the same bytes twice, and keep every device telling the same story.',
  concepts,
  takeaways,
  simulators: [
    { id: 'block-sync', title: 'Block-level sync', blurb: 'Edit the file and save versions. See which blocks are uploaded and which are reused, then compare fixed-size blocks with content-defined ones.', mount: mountBlockSync },
    { id: 'conflict', title: 'Sync conflicts', blurb: 'A laptop and a phone edit the same file while offline. Sync them in either order and see what the server keeps.', mount: mountConflict },
  ],
  drills,
  quiz,
  prompts,
};
