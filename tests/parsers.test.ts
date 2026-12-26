import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { calculate } from "../src/engine";
import { detectDelimiter, parseCsv, parseDate, parseNumber } from "../src/parsers/csv";
import { loadFile, parseLoaded, readXlsx } from "../src/parsers/index";
import { parseDegiroCsv } from "../src/parsers/degiro";
import { parseIbkrCsv } from "../src/parsers/ibkr";
import { parseSaxoAction } from "../src/parsers/sheet";
import { guessMapping, parseGeneric } from "../src/parsers/generic";
import type { ImportedTransaction } from "../src/parsers/common";

const dir = resolve(__dirname, "../public/samples");
const bytes = (name: string) => new Uint8Array(readFileSync(resolve(dir, name)));
const text = (name: string) => readFileSync(resolve(dir, name), "utf8");

describe("hulpfuncties", () => {
  it("leest NL- en EN-getallen", () => {
    expect(parseNumber("-1950,60")).toBe(-1950.6);
    expect(parseNumber("1.234,56")).toBe(1234.56);
    expect(parseNumber("1,234.56")).toBe(1234.56);
    expect(parseNumber("€ 12,5")).toBe(12.5);
    expect(parseNumber("(12,5)")).toBe(-12.5);
    expect(parseNumber(42.5)).toBe(42.5);
    expect(parseNumber("")).toBeNull();
    expect(parseNumber("N/A")).toBeNull();
  });

  it("leest datums in brokerformaten", () => {
    expect(parseDate("10-02-2026")).toBe("2026-02-10");
    expect(parseDate("2026-01-12, 09:41:05")).toBe("2026-01-12");
    expect(parseDate("02-Aug-2026")).toBe("2026-08-02");
    expect(parseDate("2026/03/04")).toBe("2026-03-04");
    expect(parseDate("20260304")).toBe("2026-03-04");
    expect(parseDate(46032)).toBe("2026-01-10");
    expect(parseDate("onzin")).toBeNull();
  });

  it("herkent scheidingsteken en aanhalingstekens", () => {
    expect(detectDelimiter("a;b;c\n1;2;3")).toBe(";");
    expect(detectDelimiter("a,b,c\n1,2,3")).toBe(",");
    const rows = parseCsv('a,b\n"x, y","zegt ""hoi"""');
    expect(rows[1]).toEqual(["x, y", 'zegt "hoi"']);
  });
});

describe("DEGIRO", () => {
  it("leest de Nederlandse puntkomma-export met kommadecimalen", () => {
    const r = parseDegiroCsv(text("degiro-transactions-voorbeeld.csv"), "degiro.csv", "DEGIRO");
    expect(r.issues).toEqual([]);
    expect(r.transactions).toHaveLength(4);
    const [a, b, c, d] = r.transactions;
    expect(a.side).toBe("buy");
    expect(a.quantity).toBe(40);
    expect(a.unitPrice).toBe(92.5);
    expect(a.currency).toBe("EUR");
    expect(a.date).toBe("2026-02-10");
    expect(a.fees).toBe(2);
    expect(c.side).toBe("sell");
    expect(c.quantity).toBe(25);
    expect(b.currency).toBe("USD");
    expect(b.fxRateToEur).toBeCloseTo(1656 / 1800, 6);
    expect(d.side).toBe("sell");
    expect(d.fxRateToEur).toBeCloseTo(1806 / 2100, 6);
    expect(b.fxUnchecked).toBe(true);
  });

  it("leest de Engelse komma-export met puntdecimalen", () => {
    const en = readFileSync(resolve(__dirname, "../samples/degiro-transactions-voorbeeld-en.csv"), "utf8");
    const r = parseDegiroCsv(en, "degiro-en.csv", "DEGIRO");
    expect(r.transactions).toHaveLength(4);
    expect(r.transactions[1].currency).toBe("USD");
    expect(r.transactions[2].unitPrice).toBe(101.2);
  });

  it("wordt automatisch herkend", async () => {
    const l = await loadFile("x.csv", bytes("degiro-transactions-voorbeeld.csv"));
    expect(l.detected).toBe("degiro");
  });
});

describe("IBKR", () => {
  it("leest alleen Order-rijen, slaat subtotalen en forex over, koppelt ISIN", () => {
    const r = parseIbkrCsv(text("ibkr-activity-statement-voorbeeld.csv"), "ibkr.csv", "IBKR");
    expect(r.transactions).toHaveLength(4);
    expect(r.skipped).toBeGreaterThanOrEqual(3);
    const iwdaSell = r.transactions.find((t) => t.isin === "IE00B4L5Y983" && t.side === "sell");
    expect(iwdaSell?.quantity).toBe(30);
    expect(iwdaSell?.unitPrice).toBe(97.25);
    expect(iwdaSell?.date).toBe("2026-07-09");
    const msft = r.transactions.filter((t) => t.isin === "US5949181045");
    expect(msft).toHaveLength(2);
    expect(msft[0].currency).toBe("USD");
    expect(msft[0].fxRateToEur).toBeUndefined();
  });

  it("wordt automatisch herkend", async () => {
    const l = await loadFile("x.csv", bytes("ibkr-activity-statement-voorbeeld.csv"));
    expect(l.detected).toBe("ibkr");
  });
});

describe("XLSX Bolero en Saxo", () => {
  it("leest een XLSX-bestand met datums als Excel-serienummer", async () => {
    const sheets = await readXlsx(bytes("bolero-transacties-voorbeeld.xlsx"));
    expect(sheets.length).toBe(1);
    expect(sheets[0].rows.length).toBeGreaterThan(5);
  });

  it("leest Bolero: richting uit tekst, ISIN of naam, kosten informatief", async () => {
    const l = await loadFile("bolero.xlsx", bytes("bolero-transacties-voorbeeld.xlsx"));
    expect(l.kind).toBe("xlsx");
    expect(l.detected).toBe("bolero");
    const r = parseLoaded(l, "bolero", "Bolero");
    expect(r.transactions).toHaveLength(4);
    expect(r.skipped).toBe(1);
    const kbc = r.transactions.filter((t) => t.isin === "BE0003565737");
    expect(kbc.map((t) => t.side)).toEqual(["buy", "sell"]);
    expect(kbc[0].date).toBe("2026-01-20");
    expect(kbc[0].unitPrice).toBe(75.5);
    expect(kbc[0].tob).toBe(7.93);
    const nvda = r.transactions.filter((t) => t.name?.includes("NVIDIA"));
    expect(nvda).toHaveLength(2);
    expect(nvda[0].currency).toBe("USD");
    expect(nvda[0].fxRateToEur).toBeCloseTo(1 / 1.08, 6);
    expect(nvda[0].isinFromName).toBe(true);
  });

  it("leest Saxo: Acties-tekst en datum met Engelse maand", async () => {
    const l = await loadFile("saxo.xlsx", bytes("saxo-transacties-voorbeeld.xlsx"));
    expect(l.detected).toBe("saxo");
    const r = parseLoaded(l, "saxo", "Saxo");
    expect(r.transactions).toHaveLength(4);
    expect(r.transactions[0].date).toBe("2026-01-05");
    expect(r.transactions[0].side).toBe("buy");
    expect(r.transactions[0].quantity).toBe(100);
    expect(r.transactions[0].unitPrice).toBe(9.85);
    expect(r.transactions[2].side).toBe("sell");
    expect(r.transactions[1].currency).toBe("USD");
    expect(r.transactions[1].isin).toBe("US02079K3059");
  });

  it("ontleedt Saxo-actietekst", () => {
    expect(parseSaxoAction("Koop 1 @ 124.82 EUR")).toEqual({ side: "buy", quantity: 1, price: 124.82, currency: "EUR" });
    expect(parseSaxoAction("Verkoop 15 @ 172.10 USD").side).toBe("sell");
  });
});

describe("generieke kolomkoppeling", () => {
  it("raadt kolommen en leest het gecombineerde scenario", async () => {
    const l = await loadFile("combi.csv", bytes("gecombineerd-scenario-voorbeeld.csv"));
    const mapping = guessMapping(l.table);
    expect(mapping.columns.date).toBe(1);
    expect(mapping.columns.asset).toBe(2);
    expect(mapping.columns.snapshot).toBe(10);
    const r = parseGeneric(l.table, mapping, "combi.csv", "Mijn rekening");
    expect(r.issues).toEqual([]);
    expect(r.transactions).toHaveLength(8);
    expect(r.openings).toHaveLength(1);
    expect(r.openings[0].snapshotUnitValueEur).toBe(650);
    expect(r.openings[0].historicalAverageUnitPriceEur).toBe(700);
    expect(r.transactions.filter((t) => t.reynders)).toHaveLength(2);
    const usd = r.transactions.find((t) => t.currency === "USD");
    expect(usd?.fxRateToEur).toBe(0.92);
  });

  it("werkt met handmatig gekozen kolommen en negatief aantal als verkoop", () => {
    const table = [
      ["Wanneer", "Wat", "Stuks", "Prijs"],
      ["2026-01-05", "Fonds A", "10", "50"],
      ["2026-06-05", "Fonds A", "-4", "60"],
    ];
    const r = parseGeneric(table, { headerRow: 0, columns: { date: 0, asset: 1, quantity: 2, price: 3 }, negativeQuantityIsSell: true }, "g.csv", "R");
    expect(r.transactions.map((t) => t.side)).toEqual(["buy", "sell"]);
    expect(r.transactions[1].quantity).toBe(4);
  });

  it("meldt ontbrekende verplichte kolommen", () => {
    const r = parseGeneric([["a"]], { headerRow: 0, columns: {} }, "g.csv", "R");
    expect(r.issues[0].message).toMatch(/Kies eerst/);
  });
});

function withFx(txs: ImportedTransaction[], fx: number): ImportedTransaction[] {
  return txs.map((t) => (t.currency && t.currency !== "EUR" && !t.fxRateToEur ? { ...t, fxRateToEur: fx } : t));
}

describe("end-to-end met voorbeeldbestanden", () => {
  it("DEGIRO: bruto meerwaarde zonder kosten", async () => {
    const l = await loadFile("d.csv", bytes("degiro-transactions-voorbeeld.csv"));
    const r = parseLoaded(l, "degiro", "DEGIRO");
    const s = calculate({ transactions: r.transactions });
    // VUSA: 25 × (101,20 − 92,50) = 217,50
    // AAPL: 10 × (210 × 1806/2100 − 180 × 1656/1800) = 10 × (180,60 − 165,60) = 150
    expect(s.grossGainsEur).toBeCloseTo(367.5, 2);
    expect(s.grossLossesEur).toBe(0);
    expect(s.taxDueEur).toBe(0);
    expect(s.feesInfoEur).toBeGreaterThan(0);
    expect(s.sales).toHaveLength(2);
  });

  it("gecombineerd scenario: fotomoment, meer- en minwaarde, USD, Reynderstaks", async () => {
    const l = await loadFile("c.csv", bytes("gecombineerd-scenario-voorbeeld.csv"));
    const m = guessMapping(l.table);
    const r = parseGeneric(l.table, m, "c.csv", "Mijn rekening");
    const s = calculate({ transactions: r.transactions, openings: r.openings });
    // ASML: foto 650, historisch 700, verkoop 720 → 10 × 20 = 200
    // IWDA: 1000 × 15 = 15000
    // obligatie-ETF: 30 × 4 = 120
    // AAPL: 5 × (180 × 0,85 − 200 × 0,92) = 5 × (153 − 184) = −155
    expect(s.grossGainsEur).toBeCloseTo(15320, 2);
    expect(s.grossLossesEur).toBeCloseTo(155, 2);
    expect(s.netBeforeExemptionEur).toBeCloseTo(15165, 2);
    expect(s.exemptionUsedEur).toBe(10000);
    expect(s.taxableBaseEur).toBeCloseTo(5165, 2);
    expect(s.taxDueEur).toBeCloseTo(516.5, 2);
    expect(s.warnings.some((w) => w.code === "reynders")).toBe(true);
    const asml = s.sales.find((x) => x.isin === "NL0010273215");
    expect(asml?.matches[0].basisMethod).toBe("historical_average");
    const two = calculate({ transactions: r.transactions, openings: r.openings, options: { persons: 2 } });
    expect(two.exemptionEur).toBe(20000);
    expect(two.taxDueEur).toBe(0);
  });

  it("Bolero, Saxo en IBKR rekenen door zodra USD-koersen zijn ingevuld", async () => {
    const b = parseLoaded(await loadFile("b.xlsx", bytes("bolero-transacties-voorbeeld.xlsx")), "bolero", "Bolero");
    const sx = parseLoaded(await loadFile("s.xlsx", bytes("saxo-transacties-voorbeeld.xlsx")), "saxo", "Saxo");
    const ib = parseLoaded(await loadFile("i.csv", bytes("ibkr-activity-statement-voorbeeld.csv")), "ibkr", "IBKR");
    const sb = calculate({ transactions: b.transactions });
    // KBC 30 × 12,50 = 375; NVIDIA 8 × (150/1,12 − 130/1,08)
    expect(sb.sales).toHaveLength(2);
    expect(sb.complete).toBe(true);
    const ss = calculate({ transactions: withFx(sx.transactions, 0.9) });
    expect(ss.sales).toHaveLength(2);
    expect(ss.complete).toBe(true);
    const si = calculate({ transactions: withFx(ib.transactions, 0.9) });
    expect(si.sales).toHaveLength(2);
    // IWDA 30 × (97,25 − 88,40) = 265,50
    expect(si.grossGainsEur).toBeGreaterThan(265);
  });
});
