// Number formatting and parsing used by drills, solutions and simulators.
// Estimation convention used throughout the site: decimal units
// (1 KB = 1,000 bytes, 1 day ≈ 86,400 s ≈ 10^5 s when rounding).

export const SECONDS_PER_DAY = 86_400;

/** Whole number with thousands separators: 86400 -> "86,400". */
export function exact(n) {
  if (!Number.isFinite(n)) return '—';
  return Math.round(n).toLocaleString('en-US');
}

/** Rounded to a few significant digits: 1234567 -> "1,230,000"; 0.01234 -> "0.0123". */
export function approx(n, sig = 3) {
  if (!Number.isFinite(n)) return '—';
  if (n === 0) return '0';
  const abs = Math.abs(n);
  if (abs < 1e-4 || abs >= 1e18) return n.toExponential(sig - 1);
  return n.toLocaleString('en-US', { maximumSignificantDigits: sig });
}

const WORDS = [[1e12, 'trillion', 'T'], [1e9, 'billion', 'B'], [1e6, 'million', 'M'], [1e3, 'thousand', 'K']];

/** Compact form: 1234567 -> "1.23 million" (or "1.23M" with { short: true }). */
export function compact(n, { sig = 3, short = false } = {}) {
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  for (const [size, word, letter] of WORDS) {
    if (abs >= size) {
      const scaled = approx(n / size, sig);
      return short ? `${scaled}${letter}` : `${scaled} ${word}`;
    }
  }
  return approx(n, sig);
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];

/** Bytes in decimal units: 1.5e12 -> "1.5 TB". */
export function bytes(n, sig = 3) {
  if (!Number.isFinite(n)) return '—';
  let value = Math.abs(n);
  let unit = 0;
  while (value >= 1000 && unit < BYTE_UNITS.length - 1) { value /= 1000; unit += 1; }
  return `${n < 0 ? '-' : ''}${approx(value, sig)} ${BYTE_UNITS[unit]}`;
}

/** A data rate given in bits per second: 1.2e9 -> "1.2 Gbps". */
export function bitrate(bitsPerSecond, sig = 3) {
  return `${bytes(bitsPerSecond, sig).replace(/B$/, 'b')}ps`;
}

/** The decimal byte unit that keeps a value between 1 and 1000: 2.5e13 -> { unit: 'TB', factor: 1e12, value: 25 }. */
export function byteUnit(n) {
  let unit = 0;
  while (Math.abs(n) / 1000 ** unit >= 1000 && unit < BYTE_UNITS.length - 1) unit += 1;
  return { unit: BYTE_UNITS[unit], factor: 1000 ** unit, value: n / 1000 ** unit };
}

/** A duration given in seconds, in the most readable unit. */
export function duration(seconds, sig = 3) {
  if (!Number.isFinite(seconds)) return '—';
  if (seconds === 0) return '0 s';
  const abs = Math.abs(seconds);
  if (abs < 1e-6) return `${approx(seconds * 1e9, sig)} ns`;
  if (abs < 1e-3) return `${approx(seconds * 1e6, sig)} µs`;
  if (abs < 1) return `${approx(seconds * 1e3, sig)} ms`;
  if (abs < 120) return `${approx(seconds, sig)} s`;
  if (abs < 7200) return `${approx(seconds / 60, sig)} min`;
  if (abs < 172_800) return `${approx(seconds / 3600, sig)} h`;
  if (abs < 86_400 * 730) return `${approx(seconds / 86_400, sig)} days`;
  return `${approx(seconds / (86_400 * 365), sig)} years`;
}

/** Fraction as a percentage: 0.256 -> "25.6%". */
export function pct(fraction, digits = 1) {
  if (!Number.isFinite(fraction)) return '—';
  return `${(fraction * 100).toFixed(digits).replace(/\.0+$/, '')}%`;
}

const SUFFIXES = {
  k: 1e3, thousand: 1e3,
  m: 1e6, mil: 1e6, million: 1e6,
  b: 1e9, bn: 1e9, billion: 1e9,
  t: 1e12, tn: 1e12, trillion: 1e12,
};

/**
 * Parse what a person types into an answer box.
 * Accepts "1200", "1,200", "1.2k", "3.5 million", "2e6", "10^6". Returns NaN if unreadable.
 */
export function parseQuantity(input) {
  if (typeof input === 'number') return Number.isFinite(input) ? input : NaN;
  const text = String(input ?? '').trim().toLowerCase().replace(/[,_]/g, '');
  if (!text) return NaN;
  const power = text.match(/^(\d+(?:\.\d+)?)\s*\^\s*(-?\d+(?:\.\d+)?)$/);
  if (power) return Math.pow(parseFloat(power[1]), parseFloat(power[2]));
  const match = text.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z]*)$/);
  if (!match) return NaN;
  const base = parseFloat(match[1]);
  if (!match[2]) return base;
  const multiplier = SUFFIXES[match[2]];
  return multiplier ? base * multiplier : NaN;
}
