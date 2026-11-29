/**
 * Reader for old-style Excel files (.xls, "BIFF8", Excel 97-2003), which is
 * what QuickBooks often exports. Reads the cell text of the first worksheet so
 * customer lists can be imported without Excel. Runs on the person's device.
 *
 * Two layers:
 *  1. The Compound File container (the file is a small "file system" of streams).
 *  2. The "Workbook" stream: a sequence of records (shared strings, cells).
 */

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

export class XlsError extends Error {}

/** True when the bytes start with the Compound File signature used by .xls files. */
export function isOldExcel(bytes: Uint8Array): boolean {
  const sig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  return sig.every((b, i) => bytes[i] === b);
}

// ---- 1. Compound File ---------------------------------------------------------------

function readStream(bytes: Uint8Array, names: string[]): Uint8Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (o: number) => view.getUint32(o, true);
  const u16 = (o: number) => view.getUint16(o, true);
  if (!isOldExcel(bytes)) throw new XlsError("This is not an Excel 97-2003 file.");

  const sectorSize = 1 << u16(0x1e);
  const miniSectorSize = 1 << u16(0x20);
  const firstDirSector = u32(0x30);
  const miniCutoff = u32(0x38);
  const firstMiniFat = u32(0x3c);
  let difatSector = u32(0x44);
  const numDifat = u32(0x48);
  const sectorOffset = (n: number) => (n + 1) * sectorSize;
  const maxSectors = Math.floor(bytes.length / sectorSize);

  // FAT sector numbers: 109 in the header, the rest in a chain of DIFAT sectors.
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const s = u32(0x4c + i * 4);
    if (s !== FREESECT && s !== ENDOFCHAIN) fatSectors.push(s);
  }
  for (let d = 0; d < numDifat && difatSector < maxSectors; d++) {
    const base = sectorOffset(difatSector);
    const per = sectorSize / 4 - 1;
    for (let i = 0; i < per; i++) {
      const s = u32(base + i * 4);
      if (s !== FREESECT && s !== ENDOFCHAIN) fatSectors.push(s);
    }
    difatSector = u32(base + per * 4);
  }
  const fat: number[] = [];
  for (const s of fatSectors) {
    if (s >= maxSectors) throw new XlsError("This Excel file is damaged.");
    const base = sectorOffset(s);
    for (let i = 0; i < sectorSize / 4; i++) fat.push(u32(base + i * 4));
  }

  const chain = (start: number, table: number[]): number[] => {
    const out: number[] = [];
    for (let s = start; s !== ENDOFCHAIN && s !== FREESECT; s = table[s] ?? ENDOFCHAIN) {
      if (out.length > table.length) throw new XlsError("This Excel file is damaged.");
      out.push(s);
    }
    return out;
  };
  const readChain = (start: number, size: number): Uint8Array => {
    const out = new Uint8Array(size);
    let pos = 0;
    for (const s of chain(start, fat)) {
      if (pos >= size) break;
      const off = sectorOffset(s);
      const n = Math.min(sectorSize, size - pos, bytes.length - off);
      if (n <= 0) break;
      out.set(bytes.subarray(off, off + n), pos);
      pos += n;
    }
    return out;
  };

  // Directory entries (128 bytes each).
  const dirSectors = chain(firstDirSector, fat);
  const entries: Array<{ name: string; type: number; start: number; size: number }> = [];
  for (const s of dirSectors) {
    const base = sectorOffset(s);
    for (let i = 0; i < sectorSize / 128; i++) {
      const e = base + i * 128;
      if (e + 128 > bytes.length) break;
      const nameLen = u16(e + 0x40);
      let name = "";
      for (let c = 0; c + 2 < nameLen && c < 64; c += 2) name += String.fromCharCode(u16(e + c));
      entries.push({ name, type: bytes[e + 0x42]!, start: u32(e + 0x74), size: u32(e + 0x78) });
    }
  }
  const root = entries.find((e) => e.type === 5);
  const entry = names.map((n) => entries.find((e) => e.type === 2 && e.name.toLowerCase() === n.toLowerCase())).find(Boolean);
  if (!entry || !root) return null;
  if (entry.size >= miniCutoff) return readChain(entry.start, entry.size);

  // Small streams live in the "mini stream", in 64-byte pieces.
  const miniFat: number[] = [];
  const miniFatBytes = readChain(firstMiniFat, chain(firstMiniFat, fat).length * sectorSize);
  const mv = new DataView(miniFatBytes.buffer);
  for (let i = 0; i + 4 <= miniFatBytes.length; i += 4) miniFat.push(mv.getUint32(i, true));
  const miniStream = readChain(root.start, root.size);
  const out = new Uint8Array(entry.size);
  let pos = 0;
  for (const s of chain(entry.start, miniFat)) {
    const off = s * miniSectorSize;
    const n = Math.min(miniSectorSize, entry.size - pos);
    out.set(miniStream.subarray(off, off + n), pos);
    pos += n;
    if (pos >= entry.size) break;
  }
  return out;
}

// ---- 2. Workbook records ------------------------------------------------------------------

interface Rec {
  type: number;
  data: Uint8Array;
  offset: number;
}

function records(stream: Uint8Array): Rec[] {
  const out: Rec[] = [];
  const v = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  for (let p = 0; p + 4 <= stream.length; ) {
    const type = v.getUint16(p, true);
    const len = v.getUint16(p + 2, true);
    out.push({ type, data: stream.subarray(p + 4, p + 4 + len), offset: p });
    p += 4 + len;
  }
  return out;
}

const dv = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);

function decodeRk(rk: number): number {
  let value: number;
  if (rk & 0x02) value = rk >> 2;
  else {
    const buf = new DataView(new ArrayBuffer(8));
    buf.setUint32(0, rk & 0xfffffffc, false);
    buf.setUint32(4, 0, false);
    value = buf.getFloat64(0, false);
  }
  return rk & 0x01 ? value / 100 : value;
}

function formatNumber(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return String(Math.round(n * 1e10) / 1e10);
}

/** Reads the shared string table, whose strings can be split across CONTINUE records. */
function readSst(parts: Uint8Array[]): string[] {
  let part = 0;
  let pos = 8; // skip total and unique counts
  const strings: string[] = [];
  const total = dv(parts[0]!).getUint32(4, true);
  const ensure = () => {
    while (part < parts.length && pos >= parts[part]!.length) {
      part++;
      pos = 0;
    }
    if (part >= parts.length) throw new XlsError("This Excel file's text could not be read.");
  };
  const byte = () => {
    ensure();
    return parts[part]![pos++]!;
  };
  const u16 = () => byte() | (byte() << 8);
  const u32 = () => (u16() | (u16() << 16)) >>> 0;
  const skip = (n: number) => {
    for (let i = 0; i < n; i++) byte();
  };
  for (let i = 0; i < total; i++) {
    let cch = u16();
    const flags = byte();
    let wide = (flags & 0x01) !== 0;
    const runs = flags & 0x08 ? u16() : 0;
    const ext = flags & 0x04 ? u32() : 0;
    let s = "";
    let charPart = part;
    while (cch > 0) {
      ensure();
      // When the characters carry on in a CONTINUE record, it starts with one byte saying whether the rest is wide.
      if (part !== charPart) {
        wide = (byte() & 0x01) !== 0;
        charPart = part;
        ensure();
      }
      const available = parts[part]!.length - pos;
      const take = Math.min(cch, wide ? Math.floor(available / 2) : available);
      if (take === 0) {
        pos = parts[part]!.length;
        continue;
      }
      for (let c = 0; c < take; c++) s += String.fromCharCode(wide ? u16() : byte());
      cch -= take;
    }
    skip(runs * 4 + ext);
    strings.push(s);
  }
  return strings;
}

/** Reads the first worksheet of an .xls file as rows of text. */
export function readXls(bytes: Uint8Array): string[][] {
  const stream = readStream(bytes, ["Workbook", "Book"]);
  if (!stream) throw new XlsError("No worksheet was found in this Excel file.");
  const recs = records(stream);
  const bof = recs[0];
  if (!bof || (bof.type & 0xff) !== 0x09) throw new XlsError("This Excel file could not be read.");
  const biff8 = dv(bof.data).getUint16(0, true) === 0x0600;
  if (recs.some((r) => r.type === 0x002f)) throw new XlsError("This Excel file is password-protected. Remove the password, then try again.");

  // Shared strings (BIFF8) and the first worksheet's position.
  let sst: string[] = [];
  let sheetOffset: number | null = null;
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i]!;
    if (r.type === 0x00fc) {
      const parts = [r.data];
      for (let j = i + 1; j < recs.length && recs[j]!.type === 0x003c; j++) parts.push(recs[j]!.data);
      sst = readSst(parts);
    } else if (r.type === 0x0085 && sheetOffset === null) {
      const v = dv(r.data);
      const sheetType = r.data[5];
      if (sheetType === 0) sheetOffset = v.getUint32(0, true);
    } else if (r.type === 0x000a) break; // end of the workbook globals
  }
  if (sheetOffset === null) throw new XlsError("No worksheet was found in this Excel file.");

  const rows: string[][] = [];
  const put = (row: number, col: number, value: string) => {
    if (row > 65535 || col > 255) return;
    while (rows.length <= row) rows.push([]);
    const r = rows[row]!;
    while (r.length < col) r.push("");
    r[col] = value;
  };
  const shortString = (d: Uint8Array, at: number): string => {
    const v = dv(d);
    const cch = v.getUint16(at, true);
    if (!biff8) return String.fromCharCode(...d.subarray(at + 2, at + 2 + cch));
    const wide = (d[at + 2]! & 0x01) !== 0;
    let s = "";
    for (let c = 0; c < cch; c++) s += String.fromCharCode(wide ? v.getUint16(at + 3 + c * 2, true) : d[at + 3 + c]!);
    return s;
  };

  let pendingFormula: { row: number; col: number } | null = null;
  const start = recs.findIndex((r) => r.offset === sheetOffset);
  for (let i = start + 1; i < recs.length; i++) {
    const { type, data } = recs[i]!;
    if (type === 0x000a) break; // end of the sheet
    if (data.length < 4 && type !== 0x0207) continue;
    const v = dv(data);
    const row = data.length >= 2 ? v.getUint16(0, true) : 0;
    const col = data.length >= 4 ? v.getUint16(2, true) : 0;
    switch (type) {
      case 0x00fd: // LABELSST
        put(row, col, sst[v.getUint32(6, true)] ?? "");
        break;
      case 0x0204: // LABEL
      case 0x00d6: // RSTRING
        put(row, col, shortString(data, 6));
        break;
      case 0x0203: // NUMBER
        put(row, col, formatNumber(v.getFloat64(6, true)));
        break;
      case 0x027e: // RK
        put(row, col, formatNumber(decodeRk(v.getUint32(6, true))));
        break;
      case 0x00bd: {
        // MULRK: several numbers in a row
        const last = v.getUint16(data.length - 2, true);
        for (let c = col, at = 4; c <= last && at + 6 <= data.length - 2; c++, at += 6) put(row, c, formatNumber(decodeRk(v.getUint32(at + 2, true))));
        break;
      }
      case 0x0205: // BOOLERR
        put(row, col, data[7] === 0 ? (data[6] ? "TRUE" : "FALSE") : "");
        break;
      case 0x0006: {
        // FORMULA: use the saved result
        if (v.getUint16(12, true) === 0xffff) {
          if (data[6] === 0) pendingFormula = { row, col };
          else if (data[6] === 1) put(row, col, data[8] ? "TRUE" : "FALSE");
        } else put(row, col, formatNumber(v.getFloat64(6, true)));
        break;
      }
      case 0x0207: // STRING: the text result of the formula just before
        if (pendingFormula) put(pendingFormula.row, pendingFormula.col, shortString(data, 0));
        pendingFormula = null;
        break;
    }
  }
  return rows;
}
