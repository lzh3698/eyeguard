export function add(a, b) {
  return a + b;
}

export function normalize(values) {
  const seen = new Set();
  const result = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

export function clamp(value, min, max) {
  if (min > max) throw new Error('min > max');
  return Math.min(max, Math.max(min, value));
}

export function referenceUnique(values) {
  return [...new Set(values)];
}
