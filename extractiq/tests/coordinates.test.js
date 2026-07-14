import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateBoxArea,
  calculateIoU,
  clampBoxToPage,
  denormalizeBox,
  normalizeBox,
  pageBoxToTileBox,
  pageBoxToViewerBox,
  tileBoxToPageBox,
  viewerBoxToPageBox
} from "../server/lib/coordinates.js";

test("tileBoxToPageBox converts tile-local pixels into page pixels", () => {
  assert.deepEqual(tileBoxToPageBox({ x: 10, y: 20, width: 30, height: 40 }, { tileX: 100, tileY: 200 }), {
    x: 110,
    y: 220,
    width: 30,
    height: 40
  });
});

test("pageBoxToTileBox converts page pixels into tile-local pixels", () => {
  assert.deepEqual(pageBoxToTileBox({ x: 110, y: 220, width: 30, height: 40 }, { tileX: 100, tileY: 200 }), {
    x: 10,
    y: 20,
    width: 30,
    height: 40
  });
});

test("normalizeBox and denormalizeBox round trip against page dimensions", () => {
  const page = { imageWidth: 2000, imageHeight: 1000 };
  const normalized = normalizeBox({ x: 200, y: 100, width: 400, height: 50 }, page);
  assert.deepEqual(normalized, { x: 10, y: 10, width: 20, height: 5 });
  assert.deepEqual(denormalizeBox(normalized, page), { x: 200, y: 100, width: 400, height: 50 });
});

test("viewer conversion accounts for offset and scale", () => {
  const page = { imageWidth: 2000, imageHeight: 1000 };
  const viewer = { width: 1000, height: 500, offsetX: 12, offsetY: 20 };
  const viewerBox = pageBoxToViewerBox({ x: 200, y: 100, width: 400, height: 50 }, page, viewer);
  assert.deepEqual(viewerBox, { x: 112, y: 70, width: 200, height: 25 });
  assert.deepEqual(viewerBoxToPageBox(viewerBox, page, viewer), { x: 200, y: 100, width: 400, height: 50 });
});

test("clampBoxToPage prevents boxes from escaping page bounds", () => {
  assert.deepEqual(clampBoxToPage({ x: -10, y: 90, width: 80, height: 30 }, { imageWidth: 100, imageHeight: 100 }), {
    x: 0,
    y: 90,
    width: 70,
    height: 10
  });
});

test("calculateBoxArea and calculateIoU work for overlapping boxes", () => {
  assert.equal(calculateBoxArea({ x: 0, y: 0, width: 10, height: 8 }), 80);
  assert.equal(calculateIoU({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 }), 25 / 175);
});
