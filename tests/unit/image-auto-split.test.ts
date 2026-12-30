import assert from "node:assert/strict";
import test from "node:test";
import { readImageOrientation } from "../../src/features/image-privacy/metadataStripper.ts";
import {
  DEFAULT_VERTICAL_OVERLAP_PX,
  MAX_SPLIT_PIECES,
  a4PortraitHeight,
  autoDetectSlices,
  createGridSlices,
  createVerticalSlices,
  estimateVerticalSliceCount,
  validateSplitSliceSize,
} from "../../src/features/image-studio/split/autoDetectSlices.ts";
import {
  createUnorientedSourceBlob,
  orientationCanvasTransform,
  rawDimensionsFromVisual,
  visualSliceToRawRect,
} from "../../src/features/image-studio/split/exifOrientation.ts";

type Rgb = [number, number, number];

function makeBuffer(width: number, height: number, background: Rgb) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    rgba[index * 4] = background[0];
    rgba[index * 4 + 1] = background[1];
    rgba[index * 4 + 2] = background[2];
    rgba[index * 4 + 3] = 255;
  }
  const fillRect = (x: number, y: number, rectWidth: number, rectHeight: number, color: Rgb) => {
    for (let py = y; py < y + rectHeight; py += 1) {
      for (let px = x; px < x + rectWidth; px += 1) {
        const index = (py * width + px) * 4;
        rgba[index] = color[0];
        rgba[index + 1] = color[1];
        rgba[index + 2] = color[2];
        rgba[index + 3] = 255;
      }
    }
  };
  return { rgba, fillRect };
}

function buildTiffBytes(orientation: number, bigEndian = false): Uint8Array {
  const buf = Buffer.alloc(26);
  if (bigEndian) {
    buf.write("MM", 0, "latin1");
    buf.writeUInt16BE(42, 2);
    buf.writeUInt32BE(8, 4);
    buf.writeUInt16BE(1, 8);
    buf.writeUInt16BE(0x0112, 10);
    buf.writeUInt16BE(3, 12);
    buf.writeUInt32BE(1, 14);
    buf.writeUInt16BE(orientation, 18);
    buf.writeUInt32BE(0, 22);
  } else {
    buf.write("II", 0, "latin1");
    buf.writeUInt16LE(42, 2);
    buf.writeUInt32LE(8, 4);
    buf.writeUInt16LE(1, 8);
    buf.writeUInt16LE(0x0112, 10);
    buf.writeUInt16LE(3, 12);
    buf.writeUInt32LE(1, 14);
    buf.writeUInt16LE(orientation, 18);
    buf.writeUInt32LE(0, 22);
  }
  return new Uint8Array(buf);
}

function buildMinimalJpegWithOrientation(orientation?: number, bigEndian = false): Uint8Array {
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])];
  if (orientation !== undefined) {
    const exifPayload = Buffer.concat([
      Buffer.from("Exif\0\0", "latin1"),
      Buffer.from(buildTiffBytes(orientation, bigEndian)),
    ]);
    const len = Buffer.alloc(2);
    len.writeUInt16BE(exifPayload.length + 2, 0);
    parts.push(Buffer.from([0xff, 0xe1]), len, exifPayload);
  }
  parts.push(
    Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x02, 0x00, 0x02, 0x01, 0x01, 0x11, 0x00]),
    Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00]),
    Buffer.from([0xff, 0xd9]),
  );
  return new Uint8Array(Buffer.concat(parts));
}

function buildMinimalPngWithOrientation(orientation?: number): Uint8Array {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    return Buffer.concat([len, Buffer.from(type, "latin1"), data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(4, 0);
  ihdr.writeUInt32BE(4, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const parts: Buffer[] = [
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
  ];
  if (orientation !== undefined) {
    parts.push(chunk("eXIf", Buffer.from(buildTiffBytes(orientation))));
  }
  parts.push(chunk("IDAT", Buffer.from([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01])), chunk("IEND", Buffer.alloc(0)));
  return new Uint8Array(Buffer.concat(parts));
}

function buildMinimalWebpWithOrientation(orientation?: number, withExifHeader = true): Uint8Array {
  const riffChunk = (id: string, data: Buffer) => {
    const padded = data.length % 2 ? Buffer.concat([data, Buffer.from([0])]) : data;
    const header = Buffer.alloc(8);
    header.write(id, 0, "latin1");
    header.writeUInt32LE(data.length, 4);
    return Buffer.concat([header, padded]);
  };
  const bodyParts: Buffer[] = [riffChunk("VP8 ", Buffer.from([0x10, 0x20, 0x30, 0x40]))];
  if (orientation !== undefined) {
    const tiff = Buffer.from(buildTiffBytes(orientation));
    const payload = withExifHeader ? Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]) : tiff;
    bodyParts.push(riffChunk("EXIF", payload));
  }
  const body = Buffer.concat(bodyParts);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(4 + body.length, 4);
  header.write("WEBP", 8, "latin1");
  return new Uint8Array(Buffer.concat([header, body]));
}

test("auto detect splits a white-background 2x2 grid into four pieces", () => {
  const { rgba, fillRect } = makeBuffer(400, 400, [255, 255, 255]);
  fillRect(40, 40, 120, 120, [220, 38, 38]);
  fillRect(240, 40, 120, 120, [22, 163, 74]);
  fillRect(40, 240, 120, 120, [37, 99, 235]);
  fillRect(240, 240, 120, 120, [202, 138, 4]);
  const result = autoDetectSlices(rgba, 400, 400);
  assert.equal(result.detected, true);
  assert.equal(result.slices.length, 4);
  assert.deepEqual(result.xCuts, [200]);
  assert.deepEqual(result.yCuts, [200]);
  for (const slice of result.slices) {
    assert.equal(slice.width, 120);
    assert.equal(slice.height, 120);
  }
  assert.equal(autoDetectSlices(rgba, 400, 400, { minWidth: 200, minHeight: 200 }).detected, false);
});

test("auto detect estimates a dark border median background and splits one row of three", () => {
  const { rgba, fillRect } = makeBuffer(600, 200, [30, 41, 59]);
  fillRect(40, 40, 120, 120, [248, 113, 113]);
  fillRect(240, 40, 120, 120, [74, 222, 128]);
  fillRect(440, 40, 120, 120, [147, 197, 253]);
  const result = autoDetectSlices(rgba, 600, 200);
  assert.equal(result.detected, true);
  assert.deepEqual(result.background, [30, 41, 59]);
  assert.equal(result.slices.length, 3);
  assert.equal(result.slices.every((slice) => slice.width === 120 && slice.height === 120), true);
  assert.equal(result.xCuts.length, 2);
  assert.equal(result.yCuts.length, 0);
});

test("auto detect refuses to split when no orthogonal margins exist", () => {
  const solid = makeBuffer(200, 200, [255, 255, 255]);
  assert.equal(autoDetectSlices(solid.rgba, 200, 200).detected, false);

  const { rgba, fillRect } = makeBuffer(300, 300, [255, 255, 255]);
  fillRect(100, 20, 100, 260, [51, 65, 85]);
  fillRect(20, 100, 260, 100, [51, 65, 85]);
  const overlapping = autoDetectSlices(rgba, 300, 300);
  assert.equal(overlapping.detected, false);
  assert.deepEqual(overlapping.slices, []);
  assert.deepEqual(overlapping.xCuts, []);
  assert.deepEqual(overlapping.yCuts, []);
});

test("auto detect preserves irregular layouts: top full-width banner plus two bottom cards", () => {
  const { rgba, fillRect } = makeBuffer(600, 520, [255, 255, 255]);
  fillRect(40, 40, 520, 200, [30, 64, 175]);
  fillRect(250, 40, 2, 200, [255, 255, 255]);
  fillRect(40, 280, 240, 200, [22, 163, 74]);
  fillRect(320, 280, 240, 200, [220, 38, 38]);

  const result = autoDetectSlices(rgba, 600, 520);
  assert.equal(result.detected, true);
  assert.equal(result.slices.length, 3);
  assert.deepEqual(result.slices[0], { x: 40, y: 40, width: 520, height: 200 });
  assert.deepEqual(result.slices[1], { x: 40, y: 280, width: 240, height: 200 });
  assert.deepEqual(result.slices[2], { x: 320, y: 280, width: 240, height: 200 });
});

test("auto detect preserves irregular layouts: two top cards plus three bottom cards", () => {
  const { rgba, fillRect } = makeBuffer(640, 500, [255, 255, 255]);
  fillRect(40, 40, 260, 180, [220, 38, 38]);
  fillRect(340, 40, 260, 180, [22, 163, 74]);
  fillRect(40, 260, 160, 180, [37, 99, 235]);
  fillRect(240, 260, 160, 180, [202, 138, 4]);
  fillRect(440, 260, 160, 180, [147, 51, 234]);

  const result = autoDetectSlices(rgba, 640, 500);
  assert.equal(result.detected, true);
  assert.equal(result.slices.length, 5);
  assert.deepEqual(result.slices, [
    { x: 40, y: 40, width: 260, height: 180 },
    { x: 340, y: 40, width: 260, height: 180 },
    { x: 40, y: 260, width: 160, height: 180 },
    { x: 240, y: 260, width: 160, height: 180 },
    { x: 440, y: 260, width: 160, height: 180 },
  ]);
});

test("auto detect preserves irregular layouts: one left vertical card plus two right stacked cards", () => {
  const { rgba, fillRect } = makeBuffer(600, 500, [255, 255, 255]);
  fillRect(40, 40, 220, 420, [15, 118, 110]);
  fillRect(300, 40, 260, 190, [234, 88, 12]);
  fillRect(300, 270, 260, 190, [79, 70, 229]);

  const result = autoDetectSlices(rgba, 600, 500);
  assert.equal(result.detected, true);
  assert.equal(result.slices.length, 3);
  assert.deepEqual(result.slices, [
    { x: 40, y: 40, width: 220, height: 420 },
    { x: 300, y: 40, width: 260, height: 190 },
    { x: 300, y: 270, width: 260, height: 190 },
  ]);
});

test("auto detect ignores small dust speckles in both slices and derived xCuts/yCuts", () => {
  const { rgba, fillRect } = makeBuffer(540, 320, [255, 255, 255]);
  fillRect(40, 40, 180, 180, [220, 38, 38]);
  fillRect(280, 40, 180, 180, [37, 99, 235]);
  fillRect(248, 110, 4, 4, [20, 20, 20]);
  fillRect(495, 80, 6, 6, [20, 20, 20]);
  fillRect(140, 260, 5, 5, [20, 20, 20]);

  const result = autoDetectSlices(rgba, 540, 320);
  assert.equal(result.detected, true);
  assert.equal(result.slices.length, 2);
  assert.deepEqual(result.slices, [
    { x: 40, y: 40, width: 180, height: 180 },
    { x: 280, y: 40, width: 180, height: 180 },
  ]);
  assert.deepEqual(result.xCuts, [250]);
  assert.deepEqual(result.yCuts, []);
});

test("auto detect rejects marginless continuous gradients and natural noisy photo patterns", () => {
  const gw = 400;
  const gh = 300;
  const gradient = new Uint8ClampedArray(gw * gh * 4);
  for (let y = 0; y < gh; y += 1) {
    for (let x = 0; x < gw; x += 1) {
      const idx = (y * gw + x) * 4;
      gradient[idx] = Math.round((x / (gw - 1)) * 240);
      gradient[idx + 1] = Math.round((y / (gh - 1)) * 220);
      gradient[idx + 2] = Math.round(240 - (x / (gw - 1)) * 180);
      gradient[idx + 3] = 255;
    }
  }
  assert.equal(autoDetectSlices(gradient, gw, gh).detected, false);

  const photo = new Uint8ClampedArray(gw * gh * 4);
  let seed = 0x12345678;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed >>> 16) & 0xff;
  };
  for (let y = 0; y < gh; y += 1) {
    for (let x = 0; x < gw; x += 1) {
      const idx = (y * gw + x) * 4;
      const jitter = (nextRand() % 21) - 10;
      if (y < 180) {
        const t = y / 180;
        photo[idx] = Math.max(0, Math.min(255, Math.round(90 + t * 80 + jitter)));
        photo[idx + 1] = Math.max(0, Math.min(255, Math.round(145 + t * 65 + jitter)));
        photo[idx + 2] = Math.max(0, Math.min(255, Math.round(210 + t * 35 + jitter)));
      } else {
        photo[idx] = Math.max(0, Math.min(255, 55 + (nextRand() % 50)));
        photo[idx + 1] = Math.max(0, Math.min(255, 85 + (nextRand() % 60)));
        photo[idx + 2] = Math.max(0, Math.min(255, 40 + (nextRand() % 45)));
      }
      photo[idx + 3] = 255;
    }
  }
  assert.equal(autoDetectSlices(photo, gw, gh).detected, false);
});

test("EXIF orientation 1..8 visualSliceToRawRect and canvas transform round-trip exact pixels", () => {
  const visW = 120;
  const visH = 400;
  const bands = [
    { y: 0, color: 1 },
    { y: 100, color: 2 },
    { y: 200, color: 3 },
    { y: 300, color: 4 },
  ];

  const raw3 = rawDimensionsFromVisual({ width: visW, height: visH }, 3);
  assert.deepEqual(raw3, { width: 120, height: 400 });
  assert.deepEqual(
    bands.map((b) => visualSliceToRawRect({ x: 0, y: b.y, width: 120, height: 100 }, raw3, 3)),
    [
      { x: 0, y: 300, width: 120, height: 100 },
      { x: 0, y: 200, width: 120, height: 100 },
      { x: 0, y: 100, width: 120, height: 100 },
      { x: 0, y: 0, width: 120, height: 100 },
    ],
  );

  const raw6 = rawDimensionsFromVisual({ width: visW, height: visH }, 6);
  assert.deepEqual(raw6, { width: 400, height: 120 });
  assert.deepEqual(
    bands.map((b) => visualSliceToRawRect({ x: 0, y: b.y, width: 120, height: 100 }, raw6, 6)),
    [
      { x: 0, y: 0, width: 100, height: 120 },
      { x: 100, y: 0, width: 100, height: 120 },
      { x: 200, y: 0, width: 100, height: 120 },
      { x: 300, y: 0, width: 100, height: 120 },
    ],
  );

  const raw8 = rawDimensionsFromVisual({ width: visW, height: visH }, 8);
  assert.deepEqual(raw8, { width: 400, height: 120 });
  assert.deepEqual(
    bands.map((b) => visualSliceToRawRect({ x: 0, y: b.y, width: 120, height: 100 }, raw8, 8)),
    [
      { x: 300, y: 0, width: 100, height: 120 },
      { x: 200, y: 0, width: 100, height: 120 },
      { x: 100, y: 0, width: 100, height: 120 },
      { x: 0, y: 0, width: 100, height: 120 },
    ],
  );

  const smallVisW = 12;
  const smallVisH = 20;
  const visualGrid = new Int32Array(smallVisW * smallVisH);
  for (let vy = 0; vy < smallVisH; vy += 1) {
    for (let vx = 0; vx < smallVisW; vx += 1) {
      visualGrid[vy * smallVisW + vx] = vy * 100 + vx + 1;
    }
  }

  const visualToRawPixel = (vx: number, vy: number, rw: number, rh: number, o: number): [number, number] => {
    switch (o) {
      case 1: return [vx, vy];
      case 2: return [rw - 1 - vx, vy];
      case 3: return [rw - 1 - vx, rh - 1 - vy];
      case 4: return [vx, rh - 1 - vy];
      case 5: return [vy, vx];
      case 6: return [vy, rh - 1 - vx];
      case 7: return [rw - 1 - vy, rh - 1 - vx];
      case 8: return [rw - 1 - vy, vx];
      default: return [vx, vy];
    }
  };

  for (let orientation = 1; orientation <= 8; orientation += 1) {
    const rawSize = rawDimensionsFromVisual({ width: smallVisW, height: smallVisH }, orientation);
    const rawGrid = new Int32Array(rawSize.width * rawSize.height);
    for (let vy = 0; vy < smallVisH; vy += 1) {
      for (let vx = 0; vx < smallVisW; vx += 1) {
        const [rx, ry] = visualToRawPixel(vx, vy, rawSize.width, rawSize.height, orientation);
        rawGrid[ry * rawSize.width + rx] = visualGrid[vy * smallVisW + vx];
      }
    }

    const slice = { x: 2, y: 5, width: 7, height: 9 };
    const rawRect = visualSliceToRawRect(slice, rawSize, orientation);
    const [a, b, c, d, e, f] = orientationCanvasTransform(slice.width, slice.height, orientation);
    const rendered = new Int32Array(slice.width * slice.height);

    for (let by = 0; by < rawRect.height; by += 1) {
      for (let bx = 0; bx < rawRect.width; bx += 1) {
        const sx = bx + 0.5;
        const sy = by + 0.5;
        const cx = Math.floor(a * sx + c * sy + e);
        const cy = Math.floor(b * sx + d * sy + f);
        assert.ok(cx >= 0 && cx < slice.width && cy >= 0 && cy < slice.height);
        rendered[cy * slice.width + cx] = rawGrid[(rawRect.y + by) * rawSize.width + (rawRect.x + bx)];
      }
    }

    for (let cy = 0; cy < slice.height; cy += 1) {
      for (let cx = 0; cx < slice.width; cx += 1) {
        assert.equal(
          rendered[cy * slice.width + cx],
          visualGrid[(slice.y + cy) * smallVisW + (slice.x + cx)],
          `orientation ${orientation} mismatch at (${cx}, ${cy})`,
        );
      }
    }
  }
});

test("readImageOrientation reads JPEG APP1, PNG eXIf, and WebP EXIF orientations and defaults to 1", () => {
  assert.equal(readImageOrientation(buildMinimalJpegWithOrientation()), 1);
  for (let o = 1; o <= 8; o += 1) {
    assert.equal(readImageOrientation(buildMinimalJpegWithOrientation(o, false)), o);
    assert.equal(readImageOrientation(buildMinimalJpegWithOrientation(o, true)), o);
  }
  assert.equal(readImageOrientation(buildMinimalPngWithOrientation()), 1);
  assert.equal(readImageOrientation(buildMinimalPngWithOrientation(6)), 6);
  assert.equal(readImageOrientation(buildMinimalPngWithOrientation(8)), 8);

  assert.equal(readImageOrientation(buildMinimalWebpWithOrientation()), 1);
  assert.equal(readImageOrientation(buildMinimalWebpWithOrientation(6, true)), 6);
  assert.equal(readImageOrientation(buildMinimalWebpWithOrientation(8, false)), 8);
  assert.equal(readImageOrientation(new Uint8Array([1, 2, 3])), 1);
});

test("createUnorientedSourceBlob neutralizes container EXIF orientation to 1 without decoding pixels", async () => {
  const jpeg6 = buildMinimalJpegWithOrientation(6, true);
  const cleanJpeg = createUnorientedSourceBlob(jpeg6.buffer.slice(jpeg6.byteOffset, jpeg6.byteOffset + jpeg6.byteLength), "image/jpeg");
  assert.equal(readImageOrientation(await cleanJpeg.arrayBuffer()), 1);

  const truncatedJpeg8 = jpeg6.subarray(0, jpeg6.length - 2);
  const fallbackJpeg = createUnorientedSourceBlob(
    truncatedJpeg8.buffer.slice(truncatedJpeg8.byteOffset, truncatedJpeg8.byteOffset + truncatedJpeg8.byteLength),
    "image/jpeg",
  );
  assert.equal(readImageOrientation(await fallbackJpeg.arrayBuffer()), 1);
});

test("even grid split creates rows times columns pieces", () => {
  const grid = createGridSlices(800, 600, 2, 3);
  assert.equal(grid.slices.length, 6);
  assert.deepEqual(grid.xCuts, [267, 533]);
  assert.deepEqual(grid.yCuts, [300]);
  assert.equal(grid.slices.reduce((sum, slice) => sum + slice.width * slice.height, 0), 800 * 600);
  assert.deepEqual(grid.slices.map((slice) => [slice.x, slice.y, slice.width, slice.height]), [
    [0, 0, 267, 300],
    [267, 0, 266, 300],
    [533, 0, 267, 300],
    [0, 300, 267, 300],
    [267, 300, 266, 300],
    [533, 300, 267, 300],
  ]);
  assert.equal(createGridSlices(400, 400, 1, 1).slices.length, 1);
});

test("vertical height split defaults to no overlap, enforces MAX_SPLIT_PIECES, and supports A4 height", () => {
  assert.equal(DEFAULT_VERTICAL_OVERLAP_PX, 0);
  assert.equal(MAX_SPLIT_PIECES, 500);
  const plain = createVerticalSlices(100, 3000, 1200);
  assert.deepEqual(plain.slices.map((slice) => [slice.y, slice.height]), [[0, 1200], [1200, 1200], [2400, 600]]);
  assert.equal(plain.lastHeight, 600);

  const overlapped = createVerticalSlices(100, 3000, 1200, 100);
  assert.deepEqual(overlapped.slices.map((slice) => [slice.y, slice.height]), [[0, 1200], [1100, 1200], [2200, 800]]);
  assert.equal(overlapped.lastHeight, 800);
  assert.equal(overlapped.slices[1].y + overlapped.slices[1].height - overlapped.slices[2].y, 100);

  assert.equal(a4PortraitHeight(600), Math.round(600 * 297 / 210));
  assert.equal(a4PortraitHeight(600), 849);
  assert.equal(createVerticalSlices(600, 1200, a4PortraitHeight(600), 0).lastHeight, 351);

  assert.equal(estimateVerticalSliceCount(20000, 1, 0), 20000);
  assert.throws(() => createVerticalSlices(600, 20000, 1, 0), /SPLIT_TOO_MANY_PIECES/);
});

test("D6 slice validation rejects pieces above the desktop and mobile caps", () => {
  assert.equal(validateSplitSliceSize(8192, 8192, "B"), null);
  assert.deepEqual(validateSplitSliceSize(8193, 100, "B"), {
    code: "SPLIT_SLICE_TOO_LARGE",
    maxEdge: 8192,
    width: 8193,
    height: 100,
  });
  assert.equal(validateSplitSliceSize(4096, 4096, "A"), null);
  assert.deepEqual(validateSplitSliceSize(4097, 100, "A"), {
    code: "SPLIT_SLICE_TOO_LARGE",
    maxEdge: 4096,
    width: 4097,
    height: 100,
  });
  assert.equal(validateSplitSliceSize(8192, 4097, "A")?.code, "SPLIT_SLICE_TOO_LARGE");
});
