interface Mp4Box {
  type: string;
  start: number;
  size: number;
  headerSize: number;
  end: number;
}

function readAscii(bytes: Uint8Array, start: number, end: number) {
  let text = "";
  for (let index = start; index < end; index += 1) text += String.fromCharCode(bytes[index]);
  return text;
}

function parseBoxes(bytes: Uint8Array, view: DataView, start: number, end: number): Mp4Box[] | null {
  const boxes: Mp4Box[] = [];
  let offset = start;
  while (offset < end) {
    if (end - offset < 8) return null;
    let size = view.getUint32(offset, false);
    const type = readAscii(bytes, offset + 4, offset + 8);
    let headerSize = 8;
    if (size === 1) {
      if (end - offset < 16) return null;
      const high = view.getUint32(offset + 8, false);
      const low = view.getUint32(offset + 12, false);
      if (high > 0x1fffff) return null;
      size = high * 4294967296 + low;
      headerSize = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerSize || offset + size > end) return null;
    boxes.push({ type, start: offset, size, headerSize, end: offset + size });
    offset += size;
  }
  return boxes;
}

function writeBoxSize(bytes: Uint8Array, boxStart: number, headerSize: number, size: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (headerSize === 16) {
    view.setUint32(boxStart, 1, false);
    view.setUint32(boxStart + 8, Math.floor(size / 4294967296), false);
    view.setUint32(boxStart + 12, size >>> 0, false);
  } else {
    view.setUint32(boxStart, size, false);
  }
}

function readU64(view: DataView, offset: number) {
  return view.getUint32(offset, false) * 4294967296 + view.getUint32(offset + 4, false);
}

export function insertVideoEditListInMoov(moovBytes: Uint8Array, mediaTimeSeconds: number): Uint8Array {
  if (!Number.isFinite(mediaTimeSeconds) || mediaTimeSeconds <= 0) return moovBytes;
  const bytes = moovBytes;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const topLevel = parseBoxes(bytes, view, 0, bytes.length);
  if (!topLevel || topLevel.length !== 1 || topLevel[0].type !== "moov" || topLevel[0].size !== bytes.length) return bytes;
  const moov = topLevel[0];
  const moovChildren = parseBoxes(bytes, view, moov.start + moov.headerSize, moov.end);
  if (!moovChildren) return bytes;
  const mvhd = moovChildren.find((box) => box.type === "mvhd");
  if (!mvhd) return bytes;
  const mvhdPayload = mvhd.start + mvhd.headerSize;
  const mvhdVersion = bytes[mvhdPayload];
  let movieTimescale = 0;
  let movieDuration = 0;
  if (mvhdVersion === 0) {
    if (mvhd.end - mvhdPayload < 20) return bytes;
    movieTimescale = view.getUint32(mvhdPayload + 12, false);
    movieDuration = view.getUint32(mvhdPayload + 16, false);
  } else if (mvhdVersion === 1) {
    if (mvhd.end - mvhdPayload < 32) return bytes;
    movieTimescale = view.getUint32(mvhdPayload + 20, false);
    movieDuration = readU64(view, mvhdPayload + 24);
  } else {
    return bytes;
  }
  if (!(movieTimescale > 0)) return bytes;

  let videoTrak: Mp4Box | undefined;
  let mediaTimescale = 0;
  let insertOffset = 0;
  for (const trak of moovChildren) {
    if (trak.type !== "trak") continue;
    const trakChildren = parseBoxes(bytes, view, trak.start + trak.headerSize, trak.end);
    if (!trakChildren) return bytes;
    const mdia = trakChildren.find((box) => box.type === "mdia");
    if (!mdia) continue;
    const mdiaChildren = parseBoxes(bytes, view, mdia.start + mdia.headerSize, mdia.end);
    if (!mdiaChildren) return bytes;
    const hdlr = mdiaChildren.find((box) => box.type === "hdlr");
    if (!hdlr || hdlr.end - (hdlr.start + hdlr.headerSize) < 12) continue;
    if (readAscii(bytes, hdlr.start + hdlr.headerSize + 8, hdlr.start + hdlr.headerSize + 12) !== "vide") continue;
    const mdhd = mdiaChildren.find((box) => box.type === "mdhd");
    if (!mdhd) return bytes;
    const mdhdPayload = mdhd.start + mdhd.headerSize;
    const mdhdVersion = bytes[mdhdPayload];
    if (mdhdVersion === 0) {
      if (mdhd.end - mdhdPayload < 16) return bytes;
      mediaTimescale = view.getUint32(mdhdPayload + 12, false);
    } else if (mdhdVersion === 1) {
      if (mdhd.end - mdhdPayload < 24) return bytes;
      mediaTimescale = view.getUint32(mdhdPayload + 20, false);
    } else {
      return bytes;
    }
    if (!(mediaTimescale > 0)) return bytes;
    const tkhd = trakChildren.find((box) => box.type === "tkhd");
    if (!tkhd) return bytes;
    if (trakChildren.some((box) => box.type === "edts")) return bytes;
    videoTrak = trak;
    insertOffset = tkhd.end;
    break;
  }
  if (!videoTrak) return bytes;

  const mediaTime = Math.round(mediaTimeSeconds * mediaTimescale);
  const version = movieDuration > 0xffffffff || mediaTime > 0x7fffffff || mediaTime < -0x80000000 ? 1 : 0;
  const elstSize = version === 1 ? 36 : 28;
  const edtsSize = 8 + elstSize;
  const newSize = bytes.length + edtsSize;
  if (newSize > 0xffffffff || videoTrak.size + edtsSize > 0xffffffff) return bytes;

  const edts = new Uint8Array(edtsSize);
  const edtsView = new DataView(edts.buffer);
  edtsView.setUint32(0, edtsSize, false);
  for (let index = 0; index < 4; index += 1) edts[4 + index] = "edts".charCodeAt(index);
  edtsView.setUint32(8, elstSize, false);
  for (let index = 0; index < 4; index += 1) edts[12 + index] = "elst".charCodeAt(index);
  edtsView.setUint8(16, version);
  edtsView.setUint32(20, 1, false);
  if (version === 1) {
    edtsView.setUint32(24, Math.floor(movieDuration / 4294967296), false);
    edtsView.setUint32(28, movieDuration >>> 0, false);
    const mediaHigh = Math.floor(mediaTime / 4294967296);
    edtsView.setUint32(32, mediaHigh >>> 0, false);
    edtsView.setUint32(36, mediaTime >>> 0, false);
    edtsView.setInt16(40, 1, false);
    edtsView.setInt16(42, 0, false);
  } else {
    edtsView.setUint32(24, movieDuration, false);
    edtsView.setInt32(28, mediaTime, false);
    edtsView.setInt16(32, 1, false);
    edtsView.setInt16(34, 0, false);
  }

  const output = new Uint8Array(newSize);
  output.set(bytes.subarray(0, insertOffset), 0);
  output.set(edts, insertOffset);
  output.set(bytes.subarray(insertOffset), insertOffset + edtsSize);
  writeBoxSize(output, 0, moov.headerSize, newSize);
  writeBoxSize(output, videoTrak.start, videoTrak.headerSize, videoTrak.size + edtsSize);
  return output;
}
