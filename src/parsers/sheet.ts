import { normHeader, parseDate, parseNumber } from "./csv";
import {
  cellText,
  emptyResult,
  looksLikeIsin,
  nameKey,
  normCurrency,
  sideFromText,
  type BrokerId,
  type ParseResult,
  type Table,
} from "./common";

type Field =
  | "date" | "isin" | "name" | "side" | "action" | "type" | "quantity" | "price"
  | "currency" | "fees" | "tob" | "fx" | "amount" | "gross";

const ALIASES: Record<Field, string[]> = {
  date: ["transactiedatum", "transaction date", "datum transactie", "datum", "date", "trade date", "uitvoeringsdatum", "boekingsdatum"],
  isin: ["instrument isin", "isin", "isin-code", "isin code"],
  name: ["instrument", "naam", "name", "effect", "product", "omschrijving", "description", "fonds", "titel"],
  side: ["richting", "side", "koop/verkoop", "aan- of verkoop", "buy/sell", "b/s"],
  action: ["acties", "actions", "actie", "action"],
  type: ["transactietype", "transaction type", "transactie", "transaction", "type", "verrichting", "soort"],
  quantity: ["aantal", "quantity", "qty", "stuks", "aantal stuks", "hoeveelheid"],
  price: ["koers", "prijs", "price", "koers per stuk", "uitvoeringsprijs", "execution price", "price per share"],
  currency: ["munt", "valuta", "currency", "munt koers", "instrument currency", "instrumentvaluta", "prijsvaluta"],
  fees: ["makelaarsloon", "brokerage fee", "brokerage", "commissie", "commission", "kosten", "transactiekosten", "costs", "fee", "fees", "commission eur"],
  tob: ["beurstaks", "stamp duty", "tob", "beurstaks eur", "tax", "stock exchange tax"],
  fx: ["wisselkoers", "exchange rate", "fx rate", "wisselkoers eur"],
  amount: ["bedrag", "amount", "totaal", "total", "netto", "net amount"],
  gross: ["bruto", "gross"],
};

function mapHeaders(row: string[]): Partial<Record<Field, number>> {
  const h = row.map(normHeader);
  const map: Partial<Record<Field, number>> = {};
  const used = new Set<number>();
  for (const field of Object.keys(ALIASES) as Field[]) {
    for (const alias of ALIASES[field]) {
      const i = h.findIndex((x, idx) => !used.has(idx) && x === alias);
      if (i >= 0) { map[field] = i; used.add(i); break; }
    }
  }
  // tweede ronde: begint-met, voor koppen met eenheid zoals "Koers (EUR)"
  for (const field of Object.keys(ALIASES) as Field[]) {
    if (map[field] !== undefined) continue;
    for (const alias of ALIASES[field]) {
      const i = h.findIndex((x, idx) => !used.has(idx) && x.startsWith(alias + " ") && alias.length >= 4);
      if (i >= 0) { map[field] = i; used.add(i); break; }
    }
  }
  return map;
}

function findHeaderRow(table: Table): { index: number; map: Partial<Record<Field, number>> } | null {
  for (let i = 0; i < Math.min(table.length, 30); i++) {
    const row = table[i].map(cellText);
    const map = mapHeaders(row);
    const hasDate = map.date !== undefined;
    const hasAsset = map.isin !== undefined || map.name !== undefined || map.type !== undefined;
    const hasTrade = map.quantity !== undefined || map.action !== undefined || map.price !== undefined;
    if (hasDate && hasAsset && hasTrade) return { index: i, map };
  }
  return null;
}

export function detectSheetBroker(table: Table): BrokerId | null {
  const hdr = findHeaderRow(table);
  if (!hdr) return null;
  if (hdr.map.action !== undefined) return "saxo";
  const all = table.slice(0, hdr.index + 1).flat().map((c) => normHeader(cellText(c))).join(" | ");
  if (all.includes("saxo")) return "saxo";
  if (all.includes("bolero")) return "bolero";
  if (hdr.map.type !== undefined || hdr.map.fees !== undefined || hdr.map.tob !== undefined) return "bolero";
  return null;
}

/** "Koop 1 @ 124.82 EUR" → richting, aantal, prijs, valuta. */
export function parseSaxoAction(text: string): { side: "buy" | "sell" | null; quantity: number | null; price: number | null; currency?: string } {
  const side = sideFromText(text);
  const m = /([\d.,]+)\s*@\s*([\d.,]+)\s*([A-Za-z]{3})?/.exec(text);
  if (!m) return { side, quantity: null, price: null };
  return { side, quantity: parseNumber(m[1]), price: parseNumber(m[2]), currency: normCurrency(m[3]) };
}

/** Naam uit Bolero-tekst "Aankoop Online BPOST NV (BR)". */
function boleroName(text: string): string {
  return text
    .replace(/^\s*(aankoop|verkoop|purchase|sale|buy|sell|achat|vente)\b/i, "")
    .replace(/^\s*(online|offline|telefonisch|phone)\b/i, "")
    .trim();
}

function fxFromRate(rate: number | null, currency: string): number | undefined {
  if (rate === null || !(rate > 0)) return undefined;
  if (currency === "EUR") return undefined;
  // Koers rond 1 kan beide richtingen zijn; > 1,2 bij sterke munten is meestal vreemde valuta per EUR.
  // Bolero-extensie: "Exchange Rate" = vreemde valuta per EUR (bv. 1,08 USD).
  return rate > 1 ? 1 / rate : rate;
}

/**
 * Bolero- en Saxo-transactieoverzicht (XLSX, of CSV-variant).
 * Bolero: richting uit tekst "Aankoop ..."/"Verkoop ..."; officiële export heeft vaak geen ISIN → naam als sleutel.
 * Saxo: richting, aantal, prijs en munt uit kolom Acties ("Koop 1 @ 124.82 EUR").
 */
export function parseBrokerSheet(table: Table, broker: "bolero" | "saxo", fileName: string, account: string): ParseResult {
  const res = emptyResult(broker, fileName, account);
  const hdr = findHeaderRow(table);
  if (!hdr) {
    res.issues.push({ message: "Geen kopregel met datum en effect gevonden in " + fileName + "." });
    return res;
  }
  const m = hdr.map;
  const get = (row: Table[number], f: Field): string => (m[f] === undefined ? "" : cellText(row[m[f] as number]));
  const getRaw = (row: Table[number], f: Field) => (m[f] === undefined ? null : row[m[f] as number] ?? null);

  for (let r = hdr.index + 1; r < table.length; r++) {
    const row = table[r];
    const rowNo = r + 1;
    if (row.every((c) => cellText(c) === "")) continue;
    const dateRaw = getRaw(row, "date");
    const date = parseDate(typeof dateRaw === "number" ? dateRaw : cellText(dateRaw));
    if (!date) { res.skipped++; continue; }

    const typeText = get(row, "type");
    const actionText = get(row, "action");
    const sideText = get(row, "side");
    let side = sideFromText(sideText) ?? sideFromText(actionText) ?? sideFromText(typeText);
    let quantity = parseNumber(getRaw(row, "quantity"));
    let price = parseNumber(getRaw(row, "price"));
    let currency = normCurrency(get(row, "currency"));

    if (broker === "saxo" || actionText) {
      const a = parseSaxoAction(actionText);
      if (a.side) side = a.side;
      if ((quantity === null || quantity === 0) && a.quantity !== null) quantity = a.quantity;
      if (price === null && a.price !== null) price = a.price;
      if (!currency && a.currency) currency = a.currency;
      const tt = normHeader(typeText);
      if (tt && !/transactie|trade|transaction/.test(tt) && !a.side) { res.skipped++; continue; }
    }

    const nameRaw = get(row, "name");
    const name = nameRaw || boleroName(typeText);
    if (!side) {
      // dividend, storting, kosten: geen aan- of verkoop
      res.skipped++;
      continue;
    }
    if (quantity !== null && quantity < 0 && !sideText) {
      // negatief aantal zonder richting: behandel als verkoop
      side = "sell";
    }
    if (quantity === null || quantity === 0 || price === null) {
      res.issues.push({ row: rowNo, message: "Rij " + rowNo + " (" + name + "): aantal of koers ontbreekt; overgeslagen." });
      continue;
    }
    let isin = get(row, "isin").toUpperCase();
    let isinFromName = false;
    if (!looksLikeIsin(isin)) {
      isin = nameKey(name || "onbekend");
      isinFromName = true;
    }
    if (!currency) currency = "EUR";
    const fx = currency === "EUR" ? undefined : fxFromRate(parseNumber(getRaw(row, "fx")), currency);
    const fees = parseNumber(getRaw(row, "fees"));
    const tob = parseNumber(getRaw(row, "tob"));
    res.transactions.push({
      id: fileName + "#" + rowNo,
      date,
      account,
      isin,
      side,
      quantity: Math.abs(quantity),
      unitPrice: Math.abs(price),
      currency,
      fxRateToEur: fx,
      fees: fees === null ? undefined : Math.abs(fees),
      tob: tob === null ? undefined : Math.abs(tob),
      name,
      isinFromName,
      broker,
      fileName,
      fxUnchecked: currency !== "EUR",
      rowNumber: rowNo,
    });
  }
  if (res.transactions.some((t) => t.isinFromName)) {
    res.notes.push("Sommige rijen hebben geen ISIN; de naam van het effect is als sleutel gebruikt. Controleer of dezelfde effecten dezelfde naam hebben.");
  }
  return res;
}
