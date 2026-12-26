import { normHeader, parseCsv, parseDate, parseNumber } from "./csv";
import { cellText, emptyResult, nameKey, normCurrency, type ParseResult, type Table } from "./common";

function findCol(headers: string[], names: string[]): number {
  for (const n of names) {
    const i = headers.indexOf(n);
    if (i >= 0) return i;
  }
  return -1;
}

function findColStarts(headers: string[], prefixes: string[]): number {
  for (let i = 0; i < headers.length; i++) {
    for (const p of prefixes) if (headers[i].startsWith(p)) return i;
  }
  return -1;
}

export function isDegiroHeader(row: string[]): boolean {
  const h = row.map(normHeader);
  const hasDate = h.includes("datum") || h.includes("date");
  const hasIsin = h.includes("isin");
  const hasProduct = h.includes("product") || h.includes("produit");
  const hasQty = h.includes("aantal") || h.includes("quantity") || h.includes("quantite") || h.includes("anzahl");
  const hasOrder = h.some((x) => x.startsWith("order id") || x.startsWith("order-id") || x === "orderid");
  return hasDate && hasIsin && hasProduct && hasQty && (hasOrder || h.some((x) => x.includes("wisselkoers") || x.includes("exchange rate")));
}

/**
 * DEGIRO Transactions.csv.
 * - komma of puntkomma, kommadecimalen in NL
 * - NL/EN/FR-koppen
 * - naamloze kolom direct na Koers/Price en na Lokale waarde bevat de valutacode
 * - Aantal positief = koop, negatief = verkoop
 * - Bruto = aantal × koers (kolom Totaal wordt niet gebruikt)
 * - Wisselkoers: afgeleid uit Waarde EUR / Lokale waarde als beide er zijn, anders uit de kolom Wisselkoers
 */
export function parseDegiroTable(table: Table, fileName: string, account: string): ParseResult {
  const res = emptyResult("degiro", fileName, account);
  const rows = table.map((r) => r.map(cellText));
  const hi = rows.findIndex((r) => isDegiroHeader(r));
  if (hi < 0) {
    res.issues.push({ message: "Geen DEGIRO-kopregel gevonden (Datum, Product, ISIN, Aantal)." });
    return res;
  }
  const h = rows[hi].map(normHeader);
  const cDate = findCol(h, ["datum", "date"]);
  const cProduct = findCol(h, ["product", "produit"]);
  const cIsin = findCol(h, ["isin"]);
  const cQty = findCol(h, ["aantal", "quantity", "quantite", "anzahl"]);
  const cPrice = findCol(h, ["koers", "price", "cours", "kurs"]);
  const cLocal = findColStarts(h, ["lokale waarde", "local value", "valeur locale"]);
  const cEur = findColStarts(h, ["waarde eur", "value eur", "valeur eur", "wert eur"]);
  const cFx = findColStarts(h, ["wisselkoers", "exchange rate", "taux de change"]);
  const cFee = findColStarts(h, ["transactiekosten", "transaction and/or", "transaction costs", "transaction fee", "frais"]);
  const cOrder = findColStarts(h, ["order id", "order-id", "orderid"]);

  for (let r = hi + 1; r < rows.length; r++) {
    const row = rows[r];
    const rowNo = r + 1;
    const date = parseDate(row[cDate]);
    if (!date) { res.skipped++; continue; }
    const qtyRaw = parseNumber(row[cQty]);
    const price = parseNumber(row[cPrice]);
    const name = row[cProduct] ?? "";
    let isin = (row[cIsin] ?? "").trim().toUpperCase();
    if (qtyRaw === null || qtyRaw === 0 || price === null) {
      res.issues.push({ row: rowNo, message: "Rij " + rowNo + " (" + name + "): aantal of koers ontbreekt; overgeslagen." });
      continue;
    }
    let isinFromName = false;
    if (!isin) { isin = nameKey(name || "onbekend"); isinFromName = true; }

    // Valuta: naamloze kolom na de koers, anders valutacode in de kop van Lokale waarde, anders uit de koerskolom zelf.
    let currency: string | undefined;
    if (cPrice >= 0 && (h[cPrice + 1] ?? "") === "") currency = normCurrency(row[cPrice + 1]);
    if (!currency && cLocal >= 0 && (h[cLocal + 1] ?? "") === "") currency = normCurrency(row[cLocal + 1]);
    if (!currency && cLocal >= 0) {
      const m = /\b([a-z]{3})$/.exec(h[cLocal]);
      if (m && m[1] !== "eur") currency = m[1].toUpperCase();
    }
    if (!currency) currency = "EUR";

    let fx: number | undefined;
    if (currency !== "EUR") {
      const local = cLocal >= 0 ? parseNumber(row[cLocal]) : null;
      const eur = cEur >= 0 ? parseNumber(row[cEur]) : null;
      if (local !== null && eur !== null && local !== 0) {
        fx = Math.abs(eur) / Math.abs(local);
      } else if (cFx >= 0) {
        const rate = parseNumber(row[cFx]);
        if (rate !== null && rate > 0) {
          // DEGIRO noteert de wisselkoers als vreemde valuta per 1 EUR.
          fx = 1 / rate;
          res.notes.push("Rij " + rowNo + ": wisselkoers uit kolom Wisselkoers omgekeerd (vreemde valuta per EUR aangenomen).");
        }
      }
    }
    const fee = cFee >= 0 ? parseNumber(row[cFee]) : null;
    const orderId = cOrder >= 0 ? row[cOrder] : "";
    res.transactions.push({
      id: fileName + "#" + rowNo + (orderId ? " " + orderId : ""),
      date,
      account,
      isin,
      side: qtyRaw > 0 ? "buy" : "sell",
      quantity: Math.abs(qtyRaw),
      unitPrice: Math.abs(price),
      currency,
      fxRateToEur: fx,
      fees: fee === null ? undefined : Math.abs(fee),
      name,
      isinFromName,
      broker: "degiro",
      fileName,
      fxUnchecked: currency !== "EUR",
      rowNumber: rowNo,
    });
  }
  return res;
}

export function parseDegiroCsv(text: string, fileName: string, account: string): ParseResult {
  return parseDegiroTable(parseCsv(text), fileName, account);
}
