/**
 * Minimale XLSX-lezer, 100% lokaal: ZIP uitpakken met DecompressionStream (browser en Node >= 18),
 * daarna sharedStrings en werkbladen lezen. Geen externe pakketten, geen netwerk.
 */

export type CellValue = string | number | null;

export interface Sheet {
  name: string;
  rows: CellValue[][];
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream("deflate-raw");
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

function u16(v: DataView, o: number): number { return v.getUint16(o, true); }
function u32(v: DataView, o: number): number { return v.getUint32(o, true); }

/** Leest alle bestanden uit een ZIP-archief. */
export async function unzipEntries(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65536); i--) {
    if (u32(view, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Geen geldig XLSX-bestand (ZIP-einde niet gevonden).");
  const count = u16(view, eocd + 10);
  let p = u32(view, eocd + 16);
  const out = new Map<string, Uint8Array>();
  const dec = new TextDecoder("utf-8");
  for (let n = 0; n < count; n++) {
    if (u32(view, p) !== 0x02014b50) throw new Error("Beschadigde ZIP-inhoudsopgave.");
    const method = u16(view, p + 10);
    const csize = u32(view, p + 20);
    const nameLen = u16(view, p + 28);
    const extraLen = u16(view, p + 30);
    const commentLen = u16(view, p + 32);
    const localOff = u32(view, p + 42);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    const lNameLen = u16(view, localOff + 26);
    const lExtraLen = u16(view, localOff + 28);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const comp = bytes.subarray(start, start + csize);
    if (!name.endsWith("/")) {
      if (method === 0) out.set(name, comp);
      else if (method === 8) out.set(name, await inflateRaw(comp));
      else throw new Error("Niet-ondersteunde ZIP-compressie (" + method + ").");
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function decodeXml(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp("\\s" + name + '="([^"]*)"').exec(tag);
  return m ? decodeXml(m[1]) : null;
}

function textOf(xml: string): string {
  let out = "";
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out += decodeXml(m[1] ?? "");
  return out;
}

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  const out: string[] = [];
  const re = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push(textOf(m[1]));
  return out;
}

/** Datumstijlen: ingebouwde datumformaten en eigen formaten met d/m/y. */
function dateStyles(stylesXml: string | undefined): Set<number> {
  const dates = new Set<number>();
  if (!stylesXml) return dates;
  const custom = new Map<number, string>();
  const fmtRe = /<numFmt\s[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = fmtRe.exec(stylesXml))) {
    const id = attr(m[0], "numFmtId");
    const code = attr(m[0], "formatCode") ?? "";
    if (id) custom.set(Number(id), code);
  }
  const cellXfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] ?? "";
  const xfRe = /<xf\s[^>]*\/?>/g;
  let i = 0;
  const builtin = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
  while ((m = xfRe.exec(cellXfs))) {
    const id = Number(attr(m[0], "numFmtId") ?? "0");
    let isDate = builtin.has(id);
    const code = custom.get(id);
    if (code) {
      const stripped = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "");
      isDate = /[dmy]/i.test(stripped) && !/^[^dmy]*[hHsS]/.test(stripped) ? /[dy]/i.test(stripped) : false;
    }
    if (isDate) dates.add(i);
    i++;
  }
  return dates;
}

function parseSheet(xml: string, shared: string[], dateXf: Set<number>): CellValue[][] {
  const rows: CellValue[][] = [];
  const rowRe = /<row(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(xml))) {
    const body = rm[1] ?? "";
    const row: CellValue[] = [];
    const cellRe = /<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm: RegExpExecArray | null;
    let auto = 0;
    while ((cm = cellRe.exec(body))) {
      const tag = cm[1] ?? "";
      const inner = cm[2] ?? "";
      const ref = attr(tag, "r");
      const idx = ref ? colIndex(ref) : auto;
      auto = idx + 1;
      const t = attr(tag, "t") ?? "n";
      const s = attr(tag, "s");
      let value: CellValue = null;
      if (t === "inlineStr") value = textOf(inner);
      else {
        const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        if (v !== undefined) {
          if (t === "s") value = shared[Number(v)] ?? "";
          else if (t === "str" || t === "e") value = decodeXml(v);
          else if (t === "b") value = v === "1" ? "TRUE" : "FALSE";
          else {
            const num = Number(v);
            value = Number.isFinite(num) ? num : decodeXml(v);
            if (typeof value === "number" && s !== null && dateXf.has(Number(s))) {
              // laat serienummer staan; de datumlezer herkent serienummers
            }
          }
        }
      }
      while (row.length < idx) row.push(null);
      row[idx] = value;
    }
    rows.push(row);
  }
  return rows;
}

export function isXlsx(bytes: Uint8Array): boolean {
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/** Leest alle werkbladen van een XLSX-bestand. */
export async function readXlsx(bytes: Uint8Array): Promise<Sheet[]> {
  const files = await unzipEntries(bytes);
  const dec = new TextDecoder("utf-8");
  const get = (n: string) => { const b = files.get(n); return b ? dec.decode(b) : undefined; };
  const wb = get("xl/workbook.xml");
  if (!wb) throw new Error("Geen geldig XLSX-bestand (xl/workbook.xml ontbreekt).");
  const rels = get("xl/_rels/workbook.xml.rels") ?? "";
  const relMap = new Map<string, string>();
  const relRe = /<Relationship\s[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = relRe.exec(rels))) {
    const id = attr(m[0], "Id");
    let target = attr(m[0], "Target") ?? "";
    if (target.startsWith("/")) target = target.slice(1);
    else if (!target.startsWith("xl/")) target = "xl/" + target;
    if (id) relMap.set(id, target);
  }
  const shared = parseSharedStrings(get("xl/sharedStrings.xml"));
  const dateXf = dateStyles(get("xl/styles.xml"));
  const sheets: Sheet[] = [];
  const sheetRe = /<sheet\s[^>]*>/g;
  let k = 0;
  while ((m = sheetRe.exec(wb))) {
    k++;
    const name = attr(m[0], "name") ?? "Blad" + k;
    const rid = attr(m[0], "r:id") ?? attr(m[0], "id");
    const path = (rid && relMap.get(rid)) || "xl/worksheets/sheet" + k + ".xml";
    const xml = get(path);
    if (xml === undefined) continue;
    sheets.push({ name, rows: parseSheet(xml, shared, dateXf) });
  }
  return sheets;
}
