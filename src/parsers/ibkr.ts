import { normHeader, parseCsv, parseDate, parseNumber } from "./csv";
import { emptyResult, nameKey, normCurrency, type ParseResult } from "./common";

const TRADE_SECTIONS = new Set(["trades", "transacties", "transaktionen", "transactions", "operaciones"]);
const INFO_SECTIONS = new Set([
  "financial instrument information",
  "informatie over financiele instrumenten",
  "informatie financiele instrumenten",
  "informations sur les instruments financiers",
]);
const HEADER_KINDS = new Set(["header", "kop", "koptekst", "en-tete"]);
const DATA_KINDS = new Set(["data", "gegevens", "donnees"]);
const ORDER_KINDS = new Set(["order", "trade", "execution", "uitvoering"]);
const SKIP_KINDS = new Set(["subtotal", "total", "subtotaal", "totaal", "sous-total"]);

function col(headers: string[], names: string[]): number {
  for (const n of names) {
    const i = headers.indexOf(n);
    if (i >= 0) return i;
  }
  for (let i = 0; i < headers.length; i++) {
    for (const n of names) if (headers[i].startsWith(n)) return i;
  }
  return -1;
}

export function isIbkrText(text: string): boolean {
  const head = text.replace(/^\uFEFF/, "").slice(0, 4000);
  return /^(trades|transacties|statement|overzicht|account information|rekeninggegevens|financial instrument information)\s*,\s*(header|data|kop|gegevens)/im.test(head);
}

/**
 * IBKR Activity Statement CSV.
 * Elke rij: sectie, rijtype (Header/Data), ...
 * Trades: alleen rijen met DataDiscriminator "Order"; SubTotal/Total overslaan.
 * Aantal negatief = verkoop. ISIN komt uit "Financial Instrument Information" via symbool.
 * Basis, Realized P/L en Comm/Fee worden niet gebruikt voor de meerwaarde (Comm/Fee alleen informatief).
 */
export function parseIbkrCsv(text: string, fileName: string, account: string): ParseResult {
  const res = emptyResult("ibkr", fileName, account);
  const rows = parseCsv(text, ",");
  if (!rows.length) {
    res.issues.push({ message: "Leeg bestand." });
    return res;
  }

  // 1. Instrumentinformatie: symbool -> ISIN, omschrijving
  const isinBySymbol = new Map<string, string>();
  const descBySymbol = new Map<string, string>();
  let infoHeader: string[] | null = null;
  for (const row of rows) {
    const section = normHeader(row[0] ?? "");
    if (!INFO_SECTIONS.has(section)) continue;
    const kind = normHeader(row[1] ?? "");
    if (HEADER_KINDS.has(kind)) { infoHeader = row.map(normHeader); continue; }
    if (!DATA_KINDS.has(kind) || !infoHeader) continue;
    const cSym = col(infoHeader, ["symbol", "symbool"]);
    const cIsin = col(infoHeader, ["isin", "security id"]);
    const cDesc = col(infoHeader, ["description", "beschrijving", "omschrijving"]);
    if (cSym < 0) continue;
    const sym = (row[cSym] ?? "").trim().toUpperCase();
    const isin = cIsin >= 0 ? (row[cIsin] ?? "").trim().toUpperCase() : "";
    if (sym && /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin)) isinBySymbol.set(sym, isin);
    if (sym && cDesc >= 0) descBySymbol.set(sym, (row[cDesc] ?? "").trim());
  }

  // 2. Trades
  let header: string[] | null = null;
  let sawTrades = false;
  rows.forEach((row, idx) => {
    const section = normHeader(row[0] ?? "");
    if (!TRADE_SECTIONS.has(section)) return;
    sawTrades = true;
    const kind = normHeader(row[1] ?? "");
    if (HEADER_KINDS.has(kind)) { header = row.map(normHeader); return; }
    if (!DATA_KINDS.has(kind) || !header) return;
    const rowNo = idx + 1;
    const h = header;
    const cDisc = col(h, ["datadiscriminator", "gegevensdiscriminator", "discriminator"]);
    const disc = cDisc >= 0 ? normHeader(row[cDisc] ?? "") : "order";
    if (SKIP_KINDS.has(disc) || (disc !== "" && !ORDER_KINDS.has(disc))) { res.skipped++; return; }
    const cCat = col(h, ["asset category", "activacategorie", "categorie activa", "asset class"]);
    const cat = cCat >= 0 ? normHeader(row[cCat] ?? "") : "";
    if (/forex|fx|valuta/.test(cat) && !/stock|aandeel/.test(cat)) { res.skipped++; return; }
    const cCur = col(h, ["currency", "valuta", "munt"]);
    const cSym = col(h, ["symbol", "symbool"]);
    const cDate = col(h, ["date/time", "datum/tijd", "trade date", "datum", "date"]);
    const cQty = col(h, ["quantity", "aantal", "hoeveelheid"]);
    const cPrice = col(h, ["t. price", "t. koers", "trade price", "tradeprice", "prijs", "koers"]);
    const cComm = col(h, ["comm/fee", "comm.", "commissie", "commission", "comm/kosten"]);
    const cIsin = col(h, ["isin"]);
    const cFx = col(h, ["fxratetobase", "fx rate to base", "wisselkoers naar basis"]);

    const date = parseDate(row[cDate]);
    const qty = parseNumber(row[cQty]);
    const price = parseNumber(row[cPrice]);
    const symbol = cSym >= 0 ? (row[cSym] ?? "").trim() : "";
    if (!date || qty === null || qty === 0 || price === null) {
      res.issues.push({ row: rowNo, message: "Rij " + rowNo + " (" + symbol + "): datum, aantal of koers ontbreekt; overgeslagen." });
      return;
    }
    let isin = cIsin >= 0 ? (row[cIsin] ?? "").trim().toUpperCase() : "";
    let isinFromName = false;
    if (!isin) isin = isinBySymbol.get(symbol.toUpperCase()) ?? "";
    if (!isin) {
      isin = nameKey(symbol || "onbekend");
      isinFromName = true;
      res.notes.push("Rij " + rowNo + ": geen ISIN gevonden voor " + symbol + "; symbool gebruikt als sleutel.");
    }
    const currency = normCurrency(cCur >= 0 ? row[cCur] : "") ?? "EUR";
    let fx: number | undefined;
    if (currency !== "EUR" && cFx >= 0) {
      const r = parseNumber(row[cFx]);
      if (r !== null && r > 0) fx = r;
    }
    const comm = cComm >= 0 ? parseNumber(row[cComm]) : null;
    res.transactions.push({
      id: fileName + "#" + rowNo,
      date,
      account,
      isin,
      side: qty > 0 ? "buy" : "sell",
      quantity: Math.abs(qty),
      unitPrice: Math.abs(price),
      currency,
      fxRateToEur: fx,
      fees: comm === null ? undefined : Math.abs(comm),
      name: descBySymbol.get(symbol.toUpperCase()) ?? symbol,
      isinFromName,
      broker: "ibkr",
      fileName,
      fxUnchecked: currency !== "EUR",
      rowNumber: rowNo,
    });
  });
  if (!sawTrades) res.issues.push({ message: "Geen sectie Trades/Transacties gevonden in dit IBKR-bestand." });
  return res;
}
