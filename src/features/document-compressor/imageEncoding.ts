const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc = CRC_TABLE[(crc ^ bytes[index]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const chunk = 5552;
  for (let start = 0; start < bytes.length; start += chunk) {
    const end = Math.min(bytes.length, start + chunk);
    for (let index = start; index < end; index += 1) {
      a = (a + bytes[index]!) % 65521;
      b = (b + a) % 65521;
    }
  }
  return ((b << 16) | a) >>> 0;
}

function writeU32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function writeU32LE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
  target[offset + 3] = (value >>> 24) & 0xff;
}

function writeU16LE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
}

class ByteWriter {
  readonly chunks: Uint8Array[] = [];
  size = 0;

  push(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.size += bytes.length;
  }

  pushU32(value: number): void {
    const bytes = new Uint8Array(4);
    writeU32BE(bytes, 0, value);
    this.push(bytes);
  }

  pushAscii(text: string): void {
    const bytes = new Uint8Array(text.length);
    for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index) & 0xff;
    this.push(bytes);
  }

  finish(): Uint8Array {
    const result = new Uint8Array(this.size);
    let offset = 0;
    for (const chunk of this.chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }
    return result;
  }
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const output = new Uint8Array(12 + data.length);
  writeU32BE(output, 0, data.length);
  for (let index = 0; index < 4; index += 1) output[4 + index] = type.charCodeAt(index) & 0xff;
  output.set(data, 8);
  writeU32BE(output, 8 + data.length, crc32(output.subarray(4, 8 + data.length)));
  return output;
}

function zlibStoredStream(raw: Uint8Array): Uint8Array {
  const writer = new ByteWriter();
  writer.push(new Uint8Array([0x78, 0x01]));
  const blockSize = 65535;
  if (raw.length === 0) {
    writer.push(new Uint8Array([0x01, 0x00, 0x00, 0xff, 0xff]));
  } else {
    for (let start = 0; start < raw.length; start += blockSize) {
      const end = Math.min(raw.length, start + blockSize);
      const length = end - start;
      const final = end === raw.length ? 1 : 0;
      const header = new Uint8Array(5);
      header[0] = final;
      writeU16LE(header, 1, length);
      writeU16LE(header, 3, (~length) & 0xffff);
      writer.push(header);
      writer.push(raw.subarray(start, end));
    }
  }
  const checksum = new Uint8Array(4);
  writeU32BE(checksum, 0, adler32(raw));
  writer.push(checksum);
  return writer.finish();
}

export function encodePngFromSamples(width: number, height: number, components: 1 | 3, samples: Uint8Array): Uint8Array {
  const expected = width * height * components;
  if (width <= 0 || height <= 0 || samples.length < expected) {
    throw new Error("INVALID_IMAGE_SAMPLES");
  }
  const rowBytes = width * components;
  const raw = new Uint8Array((rowBytes + 1) * height);
  for (let row = 0; row < height; row += 1) {
    const targetOffset = row * (rowBytes + 1);
    raw[targetOffset] = 0;
    raw.set(samples.subarray(row * rowBytes, row * rowBytes + rowBytes), targetOffset + 1);
  }
  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8;
  ihdr[9] = components === 1 ? 0 : 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const writer = new ByteWriter();
  writer.push(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  writer.push(pngChunk("IHDR", ihdr));
  writer.push(pngChunk("IDAT", zlibStoredStream(raw)));
  writer.push(pngChunk("IEND", new Uint8Array(0)));
  return writer.finish();
}

export function encodeBmpFromRgba(width: number, height: number, rgba: Uint8Array | Uint8ClampedArray): Uint8Array {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) throw new Error("INVALID_IMAGE_SAMPLES");
  const stride = (width * 3 + 3) & ~3;
  const pixelBytes = stride * height;
  const output = new Uint8Array(54 + pixelBytes);
  output[0] = 0x42;
  output[1] = 0x4d;
  writeU32LE(output, 2, output.length);
  writeU32LE(output, 10, 54);
  writeU32LE(output, 14, 40);
  writeU32LE(output, 18, width);
  writeU32LE(output, 22, height);
  writeU16LE(output, 26, 1);
  writeU16LE(output, 28, 24);
  writeU32LE(output, 30, 0);
  writeU32LE(output, 34, pixelBytes);
  writeU32LE(output, 38, 2835);
  writeU32LE(output, 42, 2835);
  for (let y = 0; y < height; y += 1) {
    const sourceRow = y * width * 4;
    const targetRow = 54 + (height - 1 - y) * stride;
    for (let x = 0; x < width; x += 1) {
      const source = sourceRow + x * 4;
      const target = targetRow + x * 3;
      output[target] = rgba[source + 2] ?? 0;
      output[target + 1] = rgba[source + 1] ?? 0;
      output[target + 2] = rgba[source] ?? 0;
    }
  }
  return output;
}
