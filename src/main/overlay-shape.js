// Chromium enlarges transparent windows on Windows to at least 64x64 px, so the native
// overlay window is bigger than the pill it draws. The extra area swallows clicks meant
// for whatever is behind it, and shows up as a black box whenever the compositor loses
// the window's transparency (e.g. after sleep). Clipping the native window to the pill
// silhouette avoids both.

// Returns the rects (window coordinates, DIP) covering a centered pill drawn at `scale`.
// Rows are rounded outwards so the pill's antialiased edge is never cut off.
function getOverlayShapeRects(width, height, scale = 1) {
  const pillWidth = width * scale;
  const pillHeight = height * scale;
  const radius = Math.min(pillWidth, pillHeight) / 2;
  const centerX = width / 2;
  const centerY = height / 2;
  const top = Math.floor(centerY - pillHeight / 2);
  const bottom = Math.ceil(centerY + pillHeight / 2);
  const rects = [];

  for (let y = top; y < bottom; y += 1) {
    // Distance from the pill's horizontal axis to the closest point of this row.
    const distance = Math.max(0, y - centerY, centerY - (y + 1));
    const halfWidth =
      pillWidth / 2 - radius + Math.sqrt(Math.max(0, radius * radius - distance * distance));
    const left = Math.max(0, Math.floor(centerX - halfWidth));
    const right = Math.min(width, Math.ceil(centerX + halfWidth));
    const previous = rects[rects.length - 1];

    if (previous && previous.x === left && previous.width === right - left) {
      previous.height += 1;
    } else {
      rects.push({ x: left, y, width: right - left, height: 1 });
    }
  }

  return rects;
}

module.exports = { getOverlayShapeRects };
