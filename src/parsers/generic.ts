import { parseDate, parseNumber } from "./csv";
import {
  cellText,
  emptyResult,
  looksLikeIsin,
  nameKey,
  normCurrency,
  sideFromText,
  type ImportedOpening,
  type ParseResult,
  type Table,
} from "./common";

export type GenericField =
  | "date" | "asset" | "side" | "quantity" | "price" | "currency" | "fees" | "fx" | "snapshot" | "historical" | "account" | "reynders" | "name";

export const GENERIC_FIELDS: { field: GenericField; label: string; required: boolean }[] = [
  { field: "date", label: "Datum", required: true },
  { field: "asset", label: "Effect / ISIN", required: true },
  { field: "side", label: "Koop / verkoop", required: false },
  { field: "quantity", label: "Aantal", required: true },
  { field: "price", label: "Koers per stuk", required: true },
  { field: "currency", label: "Valuta", required: false },
  { field: "fees", label: "Kosten (informatief)", required: false },
  { field: "fx", label: "Wisselkoers (EUR per 1 vreemde munt)", required: false },
  { field: "snapshot", label: "Fotowaarde 31-12-2025 per stuk (EUR)", required: false },
  { field: "historical", label: "Historische gemiddelde aankoopprijs (EUR)", required: false },
  { field: "account", label: "Rekening", required: false },
  { field: "reynders", label: "Reynderstaks mogelijk (ja/nee)", required: false },
  { field: "name", label: "Naam effect (als ISIN apart staat)", required: false },
];

export interface GenericMapping {
  /** Index van de kopregel (0-gebaseerd). */
  headerRow: number;
  columns: Partial<Record<GenericField, number>>;
  /** Als er geen koop/verkoop-kolom is: negatief aantal = verkoop. */
  negativeQuantityIsSell?: boolean;
  /** Richting van de wisselkoerskolom. */
  fxDirection?: "eurPerUnit" | "unitPerEur";
}

/** Zoekt de kopregel en raadt kolommen op basis van bekende namen. */
export function guessMapping(table: Table): GenericMapping {
  const words: Record<GenericField, RegExp> = {
    date: /^(datum|date|transactiedatum|transaction date|trade date)/,
    asset: /^(isin|effect|instrument|product|naam|name|symbool|symbol|ticker)/,
    side: /^(koop|side|richting|type|transactie|transaction|buy|aan-)/,
    quantity: /^(aantal|quantity|qty|stuks)/,
    price: /^(koers|prijs|price|koers per stuk)/,
    currency: /^(valuta|munt|currency)/,
    fees: /^(kosten|fees|fee|commissie|commission|makelaarsloon)/,
    fx: /^(wisselkoers|exchange rate|fx)/,
    snapshot: /(31-12-2025|31\/12\/2025|foto)/,
    historical: /(historisch|historical)/,
    account: /^(rekening|account)/,
    reynders: /reynder/,
    name: /^(effect|naam|name|instrument|product|omschrijving|description)$/,
  };
  let headerRow = 0;
  let best = -1;
  for (let i = 0; i < Math.min(table.length, 20); i++) {
    const texts = table[i].map((c) => cellText(c).toLowerCase());
    const score = texts.filter((t) => t && Object.values(words).some((re) => re.test(t))).length;
    if (score > best) { best = score; headerRow = i; }
  }
  const headers = (table[headerRow] ?? []).map((c) => cellText(c).toLowerCase());
  const isinCol = headers.findIndex((h) => /^isin/.test(h));
  const columns: Partial<Record<GenericField, number>> = {};
  const used = new Set<number>();
  if (isinCol >= 0) { columns.asset = isinCol; used.add(isinCol); }
  for (const f of Object.keys(words) as GenericField[]) {
    if (columns[f] !== undefined) continue;
    const i = headers.findIndex((h, idx) => !used.has(idx) && h !== "" && words[f].test(h));
    if (i >= 0) { columns[f] = i; used.add(i); }
  }
  if (columns.name === columns.asset) delete columns.name;
  return { headerRow, columns, negativeQuantityIsSell: columns.side === undefined, fxDirection: "eurPerUnit" };
}

export function parseGeneric(table: Table, mapping: GenericMapping, fileName: string, account: string): ParseResult {
  const res = emptyResult("generic", fileName, account);
  const c = mapping.columns;
  const missing = GENERIC_FIELDS.filter((f) => f.required && c[f.field] === undefined);
  if (missing.length) {
    res.issues.push({ message: "Kies eerst een kolom voor: " + missing.map((f) => f.label).join(", ") + "." });
    return res;
  }
  const openings = new Map<string, ImportedOpening>();
  const val = (row: Table[number], f: GenericField) => (c[f] === undefined ? null : row[c[f] as number] ?? null);

  for (let r = mapping.headerRow + 1; r < table.length; r++) {
    const row = table[r];
    const rowNo = r + 1;
    if (row.every((x) => cellText(x) === "")) continue;
    const dRaw = val(row, "date");
    const date = parseDate(typeof dRaw === "number" ? dRaw : cellText(dRaw));
    const asset = cellText(val(row, "asset"));
    let qty = parseNumber(val(row, "quantity"));
    const price = parseNumber(val(row, "price"));
    if (!date || !asset) {
      res.skipped++;
      continue;
    }
    let side = c.side !== undefined ? sideFromText(cellText(val(row, "side"))) : null;
    if (!side && qty !== null && qty < 0 && (mapping.negativeQuantityIsSell ?? true)) side = "sell";
    if (!side && c.side === undefined && qty !== null && qty > 0) side = "buy";
    if (!side) {
      res.skipped++;
      res.notes.push("Rij " + rowNo + ": koop of verkoop niet herkend; overgeslagen.");
      continue;
    }
    if (qty === null || qty === 0 || price === null) {
      res.issues.push({ row: rowNo, message: "Rij " + rowNo + " (" + asset + "): aantal of koers ontbreekt; overgeslagen." });
      continue;
    }
    qty = Math.abs(qty);
    const acct = cellText(val(row, "account")) || account;
    const isin = looksLikeIsin(asset) ? asset.toUpperCase() : nameKey(asset);
    const currency = normCurrency(cellText(val(row, "currency"))) ?? "EUR";
    let fx: number | undefined;
    const fxRaw = parseNumber(val(row, "fx"));
    if (currency !== "EUR" && fxRaw !== null && fxRaw > 0) {
      fx = mapping.fxDirection === "unitPerEur" ? 1 / fxRaw : fxRaw;
    }
    const fees = parseNumber(val(row, "fees"));
    const rey = cellText(val(row, "reynders")).toLowerCase();
    const reynders = /^(ja|yes|j|y|true|1|x)$/.test(rey);
    res.transactions.push({
      id: fileName + "#" + rowNo,
      date,
      account: acct,
      isin,
      side,
      quantity: qty,
      unitPrice: Math.abs(price),
      currency,
      fxRateToEur: fx,
      fees: fees === null ? undefined : Math.abs(fees),
      reynders: reynders || undefined,
      name: cellText(val(row, "name")) || asset,
      isinFromName: !looksLikeIsin(asset),
      broker: "generic",
      fileName,
      fxUnchecked: currency !== "EUR",
      rowNumber: rowNo,
    });
    const snap = parseNumber(val(row, "snapshot"));
    const hist = parseNumber(val(row, "historical"));
    if (snap !== null || hist !== null) {
      const k = acct + "|" + isin;
      const prev = openings.get(k) ?? { account: acct, isin, quantity: 0, name: asset };
      if (snap !== null) prev.snapshotUnitValueEur = snap;
      prev.name = cellText(val(row, "name")) || asset;
      if (hist !== null) prev.historicalAverageUnitPriceEur = hist;
      openings.set(k, prev);
    }
  }
  res.openings = [...openings.values()];
  return res;
}
