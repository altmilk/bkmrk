// Punycode decoding (RFC 3492, section 6.2), which turns the ASCII labels of
// an internationalized host back into Unicode. `URL` encodes hosts to ASCII
// but doesn't decode them.

const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 128;
const MAX_INT = 0x7fffffff;
// 63 octets, the most a DNS label holds, less the four of `xn--`.
const MAX_LENGTH = 59;

function adapt(delta: number, points: number, first: boolean): number {
  let scaled = first ? Math.floor(delta / DAMP) : delta >> 1;
  scaled += Math.floor(scaled / points);
  let k = 0;
  while (scaled > ((BASE - T_MIN) * T_MAX) >> 1) {
    scaled = Math.floor(scaled / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * scaled) / (scaled + SKEW));
}

function digit(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30 + 26;
  if (code >= 0x41 && code <= 0x5a) return code - 0x41;
  if (code >= 0x61 && code <= 0x7a) return code - 0x61;
  return BASE;
}

export function decodePunycode(input: string): string | undefined {
  if (input.length > MAX_LENGTH) return undefined;
  const delimiter = input.lastIndexOf("-");
  const output: number[] = [];
  for (let j = 0; j < delimiter; j++) {
    const code = input.charCodeAt(j);
    if (code >= 0x80) return undefined;
    output.push(code);
  }
  let n = INITIAL_N;
  let bias = INITIAL_BIAS;
  let i = 0;
  for (let index = delimiter > 0 ? delimiter + 1 : 0; index < input.length; ) {
    const before = i;
    let weight = 1;
    for (let k = BASE; ; k += BASE) {
      if (index >= input.length) return undefined;
      const value = digit(input.charCodeAt(index++));
      if (value >= BASE || value > Math.floor((MAX_INT - i) / weight)) return undefined;
      i += value * weight;
      const threshold = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
      if (value < threshold) break;
      if (weight > Math.floor(MAX_INT / (BASE - threshold))) return undefined;
      weight *= BASE - threshold;
    }
    const length = output.length + 1;
    bias = adapt(i - before, length, before === 0);
    if (Math.floor(i / length) > MAX_INT - n) return undefined;
    n += Math.floor(i / length);
    i %= length;
    if (n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return undefined;
    output.splice(i, 0, n);
    i++;
  }
  let decoded = "";
  for (const code of output) decoded += String.fromCodePoint(code);
  return decoded;
}

export function unicodeHost(host: string): string | undefined {
  let decoded = false;
  const labels = host.split(".").map((label) => {
    if (!label.toLowerCase().startsWith("xn--")) return label;
    const unicode = decodePunycode(label.slice(4));
    if (unicode === undefined) return label;
    decoded = true;
    return unicode;
  });
  return decoded ? labels.join(".") : undefined;
}
