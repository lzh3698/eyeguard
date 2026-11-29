export function normalizeLabel(value) {
  return String(value ?? '').trim().slice(0, 80);
}

export function renderLabel(value) {
  const element = document.createElement('span');
  element.textContent = normalizeLabel(value);
  return element;
}
