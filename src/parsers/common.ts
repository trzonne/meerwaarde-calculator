import type { OpeningPosition, Side, Transaction } from "../types";
import type { CellValue } from "./xlsx";

export type BrokerId = "degiro" | "ibkr" | "bolero" | "saxo" | "generic";

export const BROKER_LABELS: Record<BrokerId, string> = {
  degiro: "DEGIRO (Transactions.csv)",
  ibkr: "Interactive Brokers (Activity Statement CSV)",
  bolero: "Bolero (XLSX)",
  saxo: "Saxo (XLSX)",
  generic: "Eigen bestand (kolomkoppeling)",
};

/** Transactie uit een brokerbestand, met extra weergave-informatie. */
export interface ImportedTransaction extends Transaction {
  /** Naam van het effect zoals in het bestand. */
  name?: string;
  /** True als ISIN ontbrak en de naam als sleutel dient. */
  isinFromName?: boolean;
  broker?: BrokerId;
  fileName?: string;
  /** True als een wisselkoers is gebruikt: die is niet fiscaal gecheckt. */
  fxUnchecked?: boolean;
  rowNumber?: number;
}

export interface ImportedOpening extends OpeningPosition {
  name?: string;
}

export interface ParseIssue {
  row?: number;
  message: string;
}

export interface ParseResult {
  broker: BrokerId;
  fileName: string;
  account: string;
  transactions: ImportedTransaction[];
  openings: ImportedOpening[];
  issues: ParseIssue[];
  notes: string[];
  /** Aantal overgeslagen rijen (totalen, niet-transacties). */
  skipped: number;
}

export type Table = CellValue[][];

export function cellText(v: CellValue | undefined): string {
  if (v === null || v === undefined) return "";
  return typeof v === "number" ? String(v) : v.trim();
}

export function emptyResult(broker: BrokerId, fileName: string, account: string): ParseResult {
  return { broker, fileName, account, transactions: [], openings: [], issues: [], notes: [], skipped: 0 };
}

export function sideFromText(text: string): Side | null {
  const s = text.toLowerCase();
  if (/\b(koop|kopen|aankoop|aankopen|buy|bought|purchase|purchased|gekocht|achat)\b/.test(s)) return "buy";
  if (/\b(verkoop|verkopen|verkocht|sell|sold|sale|vente|vendu)\b/.test(s)) return "sell";
  return null;
}

const CURRENCY_RE = /^[A-Z]{3}$/;

export function normCurrency(v: string | undefined | null): string | undefined {
  if (!v) return undefined;
  const c = v.trim().toUpperCase();
  if (!CURRENCY_RE.test(c)) return undefined;
  return c;
}

/** Sleutel als ISIN ontbreekt: naam, hoofdletters, spaties samengevoegd. */
export function nameKey(name: string): string {
  return "NAAM:" + name.trim().toUpperCase().replace(/\s+/g, " ");
}

export function looksLikeIsin(v: string): boolean {
  return /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(v.trim().toUpperCase());
}
