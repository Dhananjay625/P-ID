export function tileBoxToPageBox(box, tile) {
  const safe = normalizeBoxShape(box);
  return {
    x: safe.x + Number(tile.tileX || 0),
    y: safe.y + Number(tile.tileY || 0),
    width: safe.width,
    height: safe.height
  };
}

export function pageBoxToTileBox(box, tile) {
  const safe = normalizeBoxShape(box);
  return {
    x: safe.x - Number(tile.tileX || 0),
    y: safe.y - Number(tile.tileY || 0),
    width: safe.width,
    height: safe.height
  };
}

export function pageBoxToViewerBox(box, page, viewer) {
  const safe = normalizeBoxShape(box);
  const scaleX = Number(viewer.width || 0) / Number(page.imageWidth || 1);
  const scaleY = Number(viewer.height || 0) / Number(page.imageHeight || 1);
  return {
    x: safe.x * scaleX + Number(viewer.offsetX || 0),
    y: safe.y * scaleY + Number(viewer.offsetY || 0),
    width: safe.width * scaleX,
    height: safe.height * scaleY
  };
}

export function viewerBoxToPageBox(box, page, viewer) {
  const safe = normalizeBoxShape(box);
  const scaleX = Number(page.imageWidth || 0) / Number(viewer.width || 1);
  const scaleY = Number(page.imageHeight || 0) / Number(viewer.height || 1);
  return {
    x: (safe.x - Number(viewer.offsetX || 0)) * scaleX,
    y: (safe.y - Number(viewer.offsetY || 0)) * scaleY,
    width: safe.width * scaleX,
    height: safe.height * scaleY
  };
}

export function normalizeBox(box, page) {
  const safe = normalizeBoxShape(box);
  return {
    x: (safe.x / Number(page.imageWidth || 1)) * 100,
    y: (safe.y / Number(page.imageHeight || 1)) * 100,
    width: (safe.width / Number(page.imageWidth || 1)) * 100,
    height: (safe.height / Number(page.imageHeight || 1)) * 100
  };
}

export function denormalizeBox(box, page) {
  const safe = normalizeBoxShape(box);
  return {
    x: (safe.x / 100) * Number(page.imageWidth || 0),
    y: (safe.y / 100) * Number(page.imageHeight || 0),
    width: (safe.width / 100) * Number(page.imageWidth || 0),
    height: (safe.height / 100) * Number(page.imageHeight || 0)
  };
}

export function clampBoxToPage(box, page) {
  const safe = normalizeBoxShape(box);
  const pageWidth = Number(page.imageWidth || 0);
  const pageHeight = Number(page.imageHeight || 0);
  const x = clamp(safe.x, 0, pageWidth);
  const y = clamp(safe.y, 0, pageHeight);
  const right = clamp(safe.x + safe.width, 0, pageWidth);
  const bottom = clamp(safe.y + safe.height, 0, pageHeight);
  return {
    x,
    y,
    width: Math.max(0, right - x),
    height: Math.max(0, bottom - y)
  };
}

export function calculateBoxArea(box) {
  const safe = normalizeBoxShape(box);
  return Math.max(0, safe.width) * Math.max(0, safe.height);
}

export function calculateIoU(boxA, boxB) {
  const a = normalizeBoxShape(boxA);
  const b = normalizeBoxShape(boxB);
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top);
  if (intersection <= 0) return 0;
  const union = calculateBoxArea(a) + calculateBoxArea(b) - intersection;
  return union > 0 ? intersection / union : 0;
}

export function normalizeBoxShape(box) {
  const source = box && typeof box === "object" ? box : {};
  const x = Number(source.x);
  const y = Number(source.y);
  const width = Number(source.width);
  const height = Number(source.height);
  return {
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
    width: Number.isFinite(width) ? width : 0,
    height: Number.isFinite(height) ? height : 0
  };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
