// Topic 7 logic: Snowflake-style 64-bit IDs.
// Layout, most significant bit first: 1 unused sign bit, then timestamp,
// datacenter, machine and sequence fields whose widths add up to 63.
// IDs are BigInt because JavaScript numbers lose integer precision above 2^53.

export const DEFAULT_LAYOUT = Object.freeze({ timestamp: 41, datacenter: 5, machine: 5, sequence: 12 });
export const DEFAULT_EPOCH = Date.UTC(2024, 0, 1); // custom epoch: 2024-01-01T00:00:00Z
export const FIELDS = ['timestamp', 'datacenter', 'machine', 'sequence'];
const MS_PER_YEAR = 365.25 * 86_400_000;

/** Throws unless the layout is four non-negative integer widths adding up to 63, with room for time and sequence. */
export function validateLayout(layout) {
  for (const field of FIELDS) {
    if (!Number.isInteger(layout[field]) || layout[field] < 0) throw new Error(`${field} bits must be a non-negative integer`);
  }
  if (layout.timestamp < 1 || layout.sequence < 1) throw new Error('timestamp and sequence each need at least one bit');
  const total = FIELDS.reduce((sum, field) => sum + layout[field], 0);
  if (total !== 63) throw new Error(`Field widths must add up to 63 bits, got ${total}`);
  return layout;
}

/** Largest value each field can hold. */
export function fieldMax(layout) {
  return Object.fromEntries(FIELDS.map((field) => [field, 2 ** layout[field] - 1]));
}

/** What a layout can represent. `tickMs` is the length of one timestamp unit. */
export function layoutCapacity(layout, tickMs = 1) {
  validateLayout(layout);
  return {
    years: (2 ** layout.timestamp * tickMs) / MS_PER_YEAR,
    datacenters: 2 ** layout.datacenter,
    machinesPerDatacenter: 2 ** layout.machine,
    totalMachines: 2 ** (layout.datacenter + layout.machine),
    idsPerTick: 2 ** layout.sequence,
    idsPerSecondPerMachine: (2 ** layout.sequence * 1000) / tickMs,
  };
}

/** Pack field values into one ID. */
export function compose({ timestamp, datacenter, machine, sequence }, layout = DEFAULT_LAYOUT) {
  const max = fieldMax(layout);
  const values = { timestamp, datacenter, machine, sequence };
  for (const field of FIELDS) {
    if (!Number.isInteger(values[field]) || values[field] < 0 || values[field] > max[field]) {
      throw new Error(`${field} value ${values[field]} does not fit in ${layout[field]} bits`);
    }
  }
  return (BigInt(timestamp) << BigInt(layout.datacenter + layout.machine + layout.sequence))
    | (BigInt(datacenter) << BigInt(layout.machine + layout.sequence))
    | (BigInt(machine) << BigInt(layout.sequence))
    | BigInt(sequence);
}

/** Unpack an ID into its fields. */
export function decode(id, layout = DEFAULT_LAYOUT) {
  const value = BigInt(id);
  if (value < 0n || value >= 1n << 63n) throw new Error('ID must be a non-negative 63-bit integer');
  const mask = (bits) => (1n << BigInt(bits)) - 1n;
  return {
    sequence: Number(value & mask(layout.sequence)),
    machine: Number((value >> BigInt(layout.sequence)) & mask(layout.machine)),
    datacenter: Number((value >> BigInt(layout.sequence + layout.machine)) & mask(layout.datacenter)),
    timestamp: Number(value >> BigInt(layout.sequence + layout.machine + layout.datacenter)),
  };
}

/** The 64 bits of an ID as a string of 0s and 1s, sign bit first. */
export function toBinary(id) {
  return BigInt(id).toString(2).padStart(64, '0');
}

/** Which field each of the 64 bit positions belongs to, sign bit first. */
export function bitOwners(layout = DEFAULT_LAYOUT) {
  return ['sign', ...FIELDS.flatMap((field) => new Array(layout[field]).fill(field))];
}

export class SnowflakeGenerator {
  constructor({ datacenter, machine, epoch = DEFAULT_EPOCH, layout = DEFAULT_LAYOUT }) {
    this.layout = validateLayout(layout);
    this.max = fieldMax(layout);
    if (!Number.isInteger(datacenter) || datacenter < 0 || datacenter > this.max.datacenter) throw new Error(`datacenter id must be 0..${this.max.datacenter}`);
    if (!Number.isInteger(machine) || machine < 0 || machine > this.max.machine) throw new Error(`machine id must be 0..${this.max.machine}`);
    this.datacenter = datacenter;
    this.machine = machine;
    this.epoch = epoch;
    this.lastTimestamp = -1;
    this.sequence = 0;
  }

  /**
   * Generate the next ID for wall-clock time `nowMs`.
   * Returns { ok: true, id, fields } or { ok: false, reason } where reason is
   * 'sequence-exhausted' (wait for the next millisecond), 'clock-moved-backwards'
   * (wait until the clock catches up), 'before-epoch' or 'timestamp-overflow'.
   */
  next(nowMs) {
    const timestamp = Math.floor(nowMs - this.epoch);
    if (timestamp < 0) return { ok: false, reason: 'before-epoch' };
    if (timestamp > this.max.timestamp) return { ok: false, reason: 'timestamp-overflow' };
    if (timestamp < this.lastTimestamp) return { ok: false, reason: 'clock-moved-backwards', behindMs: this.lastTimestamp - timestamp };
    if (timestamp === this.lastTimestamp) {
      if (this.sequence >= this.max.sequence) return { ok: false, reason: 'sequence-exhausted' };
      this.sequence += 1;
    } else {
      this.sequence = 0;
      this.lastTimestamp = timestamp;
    }
    const fields = { timestamp, datacenter: this.datacenter, machine: this.machine, sequence: this.sequence };
    return { ok: true, id: compose(fields, this.layout), fields };
  }
}

/**
 * The multi-master alternative: server i of k hands out i, i + k, i + 2k, ...
 * (1-based server index). Returns the first `count` IDs for one server.
 */
export function multiMasterIds(server, servers, count) {
  if (server < 1 || server > servers) throw new Error('server index must be between 1 and the number of servers');
  return Array.from({ length: count }, (_, i) => server + i * servers);
}

/** Birthday-bound probability of at least one collision among n random values of `bits` bits. */
export function collisionProbability(n, bits) {
  return -Math.expm1(-(n * (n - 1)) / (2 * 2 ** bits));
}
