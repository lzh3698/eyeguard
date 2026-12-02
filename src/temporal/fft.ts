export interface SpectralPeak {
  frequencyHz: number;
  amplitude: number;
  powerRatio: number;
}

export interface SeriesPoint {
  t: number;
  value: number;
}

export function resampleUniform(points: SeriesPoint[], sampleRateHz: number, maxSamples: number): number[] {
  if (points.length < 2 || sampleRateHz <= 0 || maxSamples < 1) return [];
  const stepMs = 1000 / sampleRateHz;
  const start = points[0]!.t;
  const end = points[points.length - 1]!.t;
  const out: number[] = [];
  let cursor = 0;
  for (let i = 0; i < maxSamples; i += 1) {
    const t = start + i * stepMs;
    if (t > end) break;
    while (cursor + 2 < points.length && points[cursor + 1]!.t <= t) cursor += 1;
    const a = points[cursor]!;
    const b = points[Math.min(cursor + 1, points.length - 1)]!;
    const span = b.t - a.t;
    const ratio = span > 0 ? Math.min(1, Math.max(0, (t - a.t) / span)) : 0;
    out.push(a.value + (b.value - a.value) * ratio);
  }
  return out;
}

function fftInPlace(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wRe = Math.cos(angle);
    const wIm = Math.sin(angle);
    for (let start = 0; start < n; start += len) {
      let curRe = 1;
      let curIm = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k += 1) {
        const evenIndex = start + k;
        const oddIndex = evenIndex + half;
        const oddRe = re[oddIndex]!;
        const oddIm = im[oddIndex]!;
        const vRe = oddRe * curRe - oddIm * curIm;
        const vIm = oddRe * curIm + oddIm * curRe;
        const uRe = re[evenIndex]!;
        const uIm = im[evenIndex]!;
        re[evenIndex] = uRe + vRe;
        im[evenIndex] = uIm + vIm;
        re[oddIndex] = uRe - vRe;
        im[oddIndex] = uIm - vIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}

const FFT_SIZE = 128;

export function spectralPeak(
  samples: number[],
  sampleRateHz: number,
  minHz: number,
  maxHz: number,
): SpectralPeak | null {
  const take = Math.min(samples.length, FFT_SIZE);
  if (take < 16) return null;
  let mean = 0;
  for (let i = 0; i < take; i += 1) mean += samples[i]!;
  mean /= take;
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  for (let i = 0; i < take; i += 1) {
    const hann = take > 1 ? 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (take - 1)) : 1;
    re[i] = (samples[i]! - mean) * hann;
  }
  fftInPlace(re, im);
  const binHz = sampleRateHz / FFT_SIZE;
  // 用 floor 收边：下限用 ceil 会截掉带边缘信号的主瓣，抛物线插值在非局部极大处失真
  const lo = Math.max(1, Math.floor(minHz / binHz));
  const hi = Math.min(FFT_SIZE / 2 - 1, Math.floor(maxHz / binHz));
  if (hi < lo) return null;
  let total = 0;
  for (let k = 1; k < FFT_SIZE / 2; k += 1) total += re[k]! * re[k]! + im[k]! * im[k]!;
  if (total <= 0) return null;
  let bestBin = -1;
  let bestPower = 0;
  for (let k = lo; k <= hi; k += 1) {
    const power = re[k]! * re[k]! + im[k]! * im[k]!;
    if (power > bestPower) {
      bestPower = power;
      bestBin = k;
    }
  }
  if (bestBin < 0 || bestPower <= 0) return null;
  let freqOffset = 0;
  if (bestBin > 1 && bestBin < FFT_SIZE / 2 - 1) {
    const left = Math.abs(re[bestBin - 1]!) ** 2 + Math.abs(im[bestBin - 1]!) ** 2;
    const right = Math.abs(re[bestBin + 1]!) ** 2 + Math.abs(im[bestBin + 1]!) ** 2;
    const denom = left - 2 * bestPower + right;
    if (denom < 0) freqOffset = Math.max(-0.5, Math.min(0.5, (0.5 * (left - right)) / denom));
  }
  const frequencyHz = Math.max(0, (bestBin + freqOffset) * binHz);
  const amplitude = (4 * Math.sqrt(bestPower)) / take;
  // 补零 FFT 的峰值 bin 功率随 take² 增长、离散总能量随 take·FFT_SIZE 增长，
  // 原始占比≈0.65·take/128；不归一化时低帧率录屏（take<128）会把真实周期信号误判为非周期。
  // 乘以 FFT_SIZE/take 后占比与点数无关，take=128 时为恒等变换
  return {
    frequencyHz,
    amplitude,
    powerRatio: (bestPower / total) * (FFT_SIZE / take),
  };
}
