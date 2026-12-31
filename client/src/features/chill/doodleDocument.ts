// Persist pixels and editable text as one atomic localStorage value.
// Older drafts contain only a PNG data URL.
export function readDrawing<T>(raw: string | null) {
  if (!raw) return null;
  if (raw.startsWith('data:image/png')) return { image: raw, text: [] as T[], width: 0, height: 0 };
  try {
    const doc = JSON.parse(raw);
    if (
      doc.image.startsWith('data:image/png') &&
      Array.isArray(doc.text) &&
      Number.isInteger(doc.width) &&
      Number.isInteger(doc.height)
    ) {
      return doc as { image: string; text: T[]; width: number; height: number };
    }
  } catch {
    /* Try the previous manual save. */
  }
  return null;
}

export function writeDrawing(key: string, canvas: HTMLCanvasElement, text: unknown[]) {
  const image = canvas.toDataURL('image/png');
  if (!image.startsWith('data:image/png')) throw Error('Invalid canvas');
  localStorage.setItem(key, JSON.stringify({ image, text, width: canvas.width, height: canvas.height }));
}

// Entries describe the state immediately BEFORE an action.
export function stepHistory<T>(from: T[], to: T[], current: T) {
  if (!from.length) return null;
  return { target: from[from.length - 1], from: from.slice(0, -1), to: [...to.slice(-29), current] };
}
