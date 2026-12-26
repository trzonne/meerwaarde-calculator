import { parseCsv } from "./csv";
import { cellText, type BrokerId, type ParseResult, type Table } from "./common";
import { isDegiroHeader, parseDegiroTable } from "./degiro";
import { isIbkrText, parseIbkrCsv } from "./ibkr";
import { detectSheetBroker, parseBrokerSheet } from "./sheet";
import { isXlsx, readXlsx } from "./xlsx";

export * from "./common";
export { parseCsv, parseDate, parseNumber, detectDelimiter } from "./csv";
export { readXlsx, isXlsx } from "./xlsx";
export { parseDegiroCsv } from "./degiro";
export { parseIbkrCsv } from "./ibkr";
export { parseBrokerSheet, parseSaxoAction } from "./sheet";
export { parseGeneric, guessMapping, GENERIC_FIELDS } from "./generic";
export type { GenericMapping, GenericField } from "./generic";

export interface LoadedFile {
  fileName: string;
  kind: "csv" | "xlsx";
  /** Tekst bij CSV. */
  text?: string;
  /** Tabel van het gekozen werkblad. */
  table: Table;
  sheets?: { name: string; table: Table }[];
  detected: BrokerId | "unknown";
}

function decodeText(bytes: Uint8Array): string {
  // UTF-16 LE BOM
  if (bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export function detectCsvBroker(text: string): BrokerId | "unknown" {
  if (isIbkrText(text)) return "ibkr";
  const rows = parseCsv(text).slice(0, 30);
  if (rows.some((r) => isDegiroHeader(r))) return "degiro";
  const sheet = detectSheetBroker(rows);
  if (sheet) return sheet;
  return "unknown";
}

export function detectTableBroker(table: Table): BrokerId | "unknown" {
  const rows = table.map((r) => r.map(cellText));
  if (rows.some((r) => isDegiroHeader(r))) return "degiro";
  const joined = rows.slice(0, 5).map((r) => r.join(",")).join("\n");
  if (isIbkrText(joined)) return "ibkr";
  return detectSheetBroker(table) ?? "unknown";
}

/** Leest een bestand (CSV of XLSX) en herkent de broker. */
export async function loadFile(fileName: string, bytes: Uint8Array): Promise<LoadedFile> {
  if (isXlsx(bytes)) {
    const sheets = await readXlsx(bytes);
    // kies het blad met de meeste herkende transacties: voorkeur voor blad met bekende broker
    let best = sheets[0];
    let detected: BrokerId | "unknown" = "unknown";
    for (const s of sheets) {
      const d = detectTableBroker(s.rows);
      if (d !== "unknown") { best = s; detected = d; break; }
    }
    if (detected === "unknown" && best) detected = detectTableBroker(best.rows);
    return {
      fileName,
      kind: "xlsx",
      table: best?.rows ?? [],
      sheets: sheets.map((s) => ({ name: s.name, table: s.rows })),
      detected,
    };
  }
  const text = decodeText(bytes);
  return { fileName, kind: "csv", text, table: parseCsv(text), detected: detectCsvBroker(text) };
}

/** Parst een geladen bestand met een gekozen broker. */
export function parseLoaded(loaded: LoadedFile, broker: BrokerId, account: string): ParseResult {
  if (broker === "ibkr") {
    const text = loaded.text ?? loaded.table.map((r) => r.map((c) => {
      const s = cellText(c);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(",")).join("\n");
    return parseIbkrCsv(text, loaded.fileName, account);
  }
  if (broker === "degiro") return parseDegiroTable(loaded.table, loaded.fileName, account);
  if (broker === "bolero" || broker === "saxo") return parseBrokerSheet(loaded.table, broker, loaded.fileName, account);
  throw new Error("Voor een eigen bestand is een kolomkoppeling nodig.");
}
