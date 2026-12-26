import { describe, expect, it } from "vitest";
import { calculate, CalculationError, pre2026UnitResult } from "../src/engine";
import {
  EXEMPTION_PER_PERSON_EUR,
  POLAR_PAYWALL_ENABLED,
  SNAPSHOT_DATE,
  TAX_RATE,
  TAX_START_DATE,
} from "../src/config";
import type { OpeningPosition, Transaction } from "../src/types";

function buy(partial: Partial<Transaction> & Pick<Transaction, "date" | "quantity" | "unitPrice">): Transaction {
  return {
    account: "A",
    isin: "BE0000000001",
    side: "buy",
    currency: "EUR",
    ...partial,
  };
}

function sell(partial: Partial<Transaction> & Pick<Transaction, "date" | "quantity" | "unitPrice">): Transaction {
  return {
    account: "A",
    isin: "BE0000000001",
    side: "sell",
    currency: "EUR",
    ...partial,
  };
}

function opening(partial: Partial<OpeningPosition> & Pick<OpeningPosition, "quantity">): OpeningPosition {
  return {
    account: "A",
    isin: "BE0000000001",
    snapshotUnitValueEur: 100,
    ...partial,
  };
}

describe("config AJ 2027", () => {
  it("heeft 10%, vrijstelling 10000, start 2026-01-01 en fotomoment 2025-12-31", () => {
    expect(TAX_RATE).toBe(0.1);
    expect(EXEMPTION_PER_PERSON_EUR).toBe(10_000);
    expect(TAX_START_DATE).toBe("2026-01-01");
    expect(SNAPSHOT_DATE).toBe("2025-12-31");
    expect(POLAR_PAYWALL_ENABLED).toBe(true);
  });
});

describe("basis 10% en vrijstelling", () => {
  it("belast een verkoop in 2026 van stukken gekocht in 2026 tegen de bruto aankoopprijs", () => {
    const r = calculate({
      transactions: [
        buy({ date: "2026-02-01", quantity: 100, unitPrice: 100 }),
        sell({ date: "2026-06-01", quantity: 100, unitPrice: 250 }),
      ],
    });
    // meerwaarde 15.000; vrijstelling 10.000; belastbaar 5.000; belasting 500
    expect(r.grossGainsEur).toBe(15_000);
    expect(r.netBeforeExemptionEur).toBe(15_000);
    expect(r.exemptionUsedEur).toBe(10_000);
    expect(r.taxableBaseEur).toBe(5_000);
    expect(r.taxDueEur).toBe(500);
    expect(r.sales[0]?.matches[0]?.basisMethod).toBe("purchase");
    expect(r.complete).toBe(true);
  });

  it("geeft 0 belasting als de netto meerwaarde onder de vrijstelling blijft", () => {
    const r = calculate({
      transactions: [
        buy({ date: "2026-03-01", quantity: 10, unitPrice: 100 }),
        sell({ date: "2026-08-01", quantity: 10, unitPrice: 150 }),
      ],
    });
    expect(r.grossGainsEur).toBe(500);
    expect(r.taxableBaseEur).toBe(0);
    expect(r.taxDueEur).toBe(0);
    expect(r.exemptionUsedEur).toBe(500);
    expect(r.exemptionRemainingEur).toBe(9_500);
  });

  it("verdubbelt de vrijstelling bij 2 personen", () => {
    const txs = [
      buy({ date: "2026-03-01", quantity: 100, unitPrice: 100 }),
      sell({ date: "2026-09-01", quantity: 100, unitPrice: 250 }),
    ];
    const one = calculate({ transactions: txs, options: { persons: 1 } });
    const two = calculate({ transactions: txs, options: { persons: 2 } });
    expect(one.exemptionEur).toBe(10_000);
    expect(one.taxDueEur).toBe(500);
    expect(two.exemptionEur).toBe(20_000);
    expect(two.taxableBaseEur).toBe(0);
    expect(two.taxDueEur).toBe(0);
  });

  it("belast een verkoop vóór 2026 niet, maar werkt de FIFO-voorraad wel bij", () => {
    const r = calculate({
      transactions: [
        buy({ date: "2025-01-10", quantity: 10, unitPrice: 50 }),
        sell({ date: "2025-06-01", quantity: 4, unitPrice: 90 }),
        sell({ date: "2026-04-01", quantity: 6, unitPrice: 80 }),
      ],
      openings: [opening({ quantity: 6, snapshotUnitValueEur: 70 })],
    });
    const pre = r.sales.find((s) => s.date === "2025-06-01");
    const post = r.sales.find((s) => s.date === "2026-04-01");
    expect(pre?.taxable).toBe(false);
    expect(pre?.resultEur).toBeNull();
    expect(post?.taxable).toBe(true);
    expect(post?.resultEur).toBe(60); // 6 * (80 - 70)
    expect(r.grossGainsEur).toBe(60);
    expect(r.remainingLots).toHaveLength(0);
  });
});

describe("bruto rekenen", () => {
  it("trekt makelaarskosten en TOB niet af, maar toont ze als info", () => {
    const r = calculate({
      transactions: [
        buy({ date: "2026-02-01", quantity: 10, unitPrice: 100, fees: 12, tob: 3.5 }),
        sell({ date: "2026-05-01", quantity: 10, unitPrice: 130, fees: 12, tob: 4.55 }),
      ],
    });
    expect(r.sales.find((s) => s.date === "2026-05-01")?.resultEur).toBe(300);
    expect(r.grossGainsEur).toBe(300);
    expect(r.feesInfoEur).toBe(24);
    expect(r.tobInfoEur).toBe(8.05);
    expect(r.sales.find((s) => s.date === "2026-05-01")?.costsIgnored).toBe(true);
  });
});

describe("FIFO per rekening en ISIN", () => {
  it("verbruikt binnen dezelfde rekening en ISIN het oudste lot eerst", () => {
    const r = calculate({
      transactions: [
        buy({ date: "2026-01-10", quantity: 10, unitPrice: 100 }),
        buy({ date: "2026-02-10", quantity: 10, unitPrice: 120 }),
        sell({ date: "2026-06-10", quantity: 15, unitPrice: 150 }),
      ],
    });
    // 10 * (150-100) + 5 * (150-120) = 500 + 150 = 650
    expect(r.sales[0]?.resultEur).toBe(650);
    expect(r.sales[0]?.matches).toHaveLength(2);
    expect(r.sales[0]?.matches[0]?.basisUnitEur).toBe(100);
    expect(r.sales[0]?.matches[1]?.basisUnitEur).toBe(120);
    expect(r.remainingLots[0]?.quantityRemaining).toBe(5);
  });

  it("houdt FIFO gescheiden per rekening voor dezelfde ISIN", () => {
    const r = calculate({
      transactions: [
        buy({ account: "A", date: "2026-01-10", quantity: 10, unitPrice: 100 }),
        buy({ account: "B", date: "2026-01-05", quantity: 10, unitPrice: 200 }),
        sell({ account: "A", date: "2026-06-10", quantity: 10, unitPrice: 150 }),
      ],
    });
    const sale = r.sales.find((s) => s.account === "A");
    expect(sale?.resultEur).toBe(500);
    expect(sale?.matches[0]?.basisUnitEur).toBe(100);
    expect(r.remainingLots.some((l) => l.account === "B" && l.quantityRemaining === 10)).toBe(true);
  });

  it("houdt FIFO gescheiden per ISIN op dezelfde rekening", () => {
    const r = calculate({
      transactions: [
        buy({ isin: "BE0000000001", date: "2026-01-10", quantity: 10, unitPrice: 100 }),
        buy({ isin: "BE0000000002", date: "2026-01-02", quantity: 10, unitPrice: 10 }),
        sell({ isin: "BE0000000001", date: "2026-06-10", quantity: 10, unitPrice: 140 }),
      ],
    });
    expect(r.sales[0]?.resultEur).toBe(400);
  });
});

describe("fotomoment en historische aankoopprijs", () => {
  it("gebruikt de waarde op 31-12-2025 als basis voor stukken van vóór 2026", () => {
    const r = calculate({
      transactions: [sell({ date: "2026-03-15", quantity: 10, unitPrice: 100 })],
      openings: [opening({ quantity: 10, snapshotUnitValueEur: 80 })],
    });
    expect(r.sales[0]?.resultEur).toBe(200);
    expect(r.sales[0]?.matches[0]?.basisMethod).toBe("snapshot");
    expect(r.sales[0]?.matches[0]?.basisUnitEur).toBe(80);
  });

  it("gebruikt de hogere bewezen historische gemiddelde aankoopprijs als die hoger is dan de foto", () => {
    const r = calculate({
      transactions: [sell({ date: "2026-03-15", quantity: 1, unitPrice: 100 })],
      openings: [opening({ quantity: 1, snapshotUnitValueEur: 80, historicalAverageUnitPriceEur: 90 })],
    });
    expect(r.sales[0]?.resultEur).toBe(10);
    expect(r.sales[0]?.matches[0]?.basisMethod).toBe("historical_average");
  });

  it("negeert een historische prijs die niet hoger is dan de foto", () => {
    const r = calculate({
      transactions: [sell({ date: "2026-03-15", quantity: 1, unitPrice: 100 })],
      openings: [opening({ quantity: 1, snapshotUnitValueEur: 80, historicalAverageUnitPriceEur: 70 })],
    });
    expect(r.sales[0]?.resultEur).toBe(20);
    expect(r.sales[0]?.matches[0]?.basisMethod).toBe("snapshot");
  });

  it("zet het resultaat op 0 als de verkoop tussen foto en hogere historische prijs ligt (FOD-voorbeeld)", () => {
    const r = calculate({
      transactions: [sell({ date: "2026-07-01", quantity: 1, unitPrice: 12_000 })],
      openings: [
        opening({ quantity: 1, snapshotUnitValueEur: 9_000, historicalAverageUnitPriceEur: 15_000 }),
      ],
    });
    expect(r.sales[0]?.resultEur).toBe(0);
    expect(r.sales[0]?.matches[0]?.basisMethod).toBe("historical_clamped_zero");
    expect(r.grossLossesEur).toBe(0);
  });

  it("maakt geen aftrekbaar historisch verlies: verkoop onder de foto geeft minderwaarde tegen de foto", () => {
    const r = calculate({
      transactions: [sell({ date: "2026-07-01", quantity: 1, unitPrice: 8_000 })],
      openings: [
        opening({ quantity: 1, snapshotUnitValueEur: 9_000, historicalAverageUnitPriceEur: 15_000 }),
      ],
    });
    expect(r.sales[0]?.resultEur).toBe(-1_000);
    expect(r.grossLossesEur).toBe(1_000);
  });

  it("rekent winst tegen de historische prijs als de verkoop daarboven ligt", () => {
    const unit = pre2026UnitResult(16_000, 9_000, 15_000, "2026-07-01");
    expect(unit.resultUnitEur).toBe(1_000);
    expect(unit.method).toBe("historical_average");
  });

  it("gebruikt voor lots vanaf 2026 de bruto aankoopprijs, niet de foto", () => {
    const r = calculate({
      transactions: [
        buy({ date: "2026-02-01", quantity: 5, unitPrice: 50 }),
        sell({ date: "2026-08-01", quantity: 5, unitPrice: 70 }),
      ],
      openings: [opening({ quantity: 0, snapshotUnitValueEur: 10 })],
    });
    expect(r.sales[0]?.resultEur).toBe(100);
    expect(r.sales[0]?.matches[0]?.basisMethod).toBe("purchase");
  });
});

describe("minderwaarden binnen 2026", () => {
  it("verrekent minderwaarden met meerwaarden van hetzelfde jaar, vóór de vrijstelling", () => {
    const r = calculate({
      transactions: [
        buy({ isin: "AAA", date: "2026-01-05", quantity: 10, unitPrice: 100 }),
        sell({ isin: "AAA", date: "2026-04-05", quantity: 10, unitPrice: 400 }),
        buy({ isin: "BBB", date: "2026-01-06", quantity: 10, unitPrice: 100 }),
        sell({ isin: "BBB", date: "2026-05-06", quantity: 10, unitPrice: 0 }),
      ],
    });
    // AAA: +3000, BBB: -1000, netto 2000
    expect(r.grossGainsEur).toBe(3_000);
    expect(r.grossLossesEur).toBe(1_000);
    expect(r.netBeforeExemptionEur).toBe(2_000);
    expect(r.taxDueEur).toBe(0);
  });

  it("zet de belastbare basis op 0 als de minderwaarden groter zijn dan de meerwaarden", () => {
    const r = calculate({
      transactions: [
        buy({ isin: "AAA", date: "2026-01-05", quantity: 1, unitPrice: 100 }),
        sell({ isin: "AAA", date: "2026-04-05", quantity: 1, unitPrice: 150 }),
        buy({ isin: "BBB", date: "2026-01-06", quantity: 1, unitPrice: 100 }),
        sell({ isin: "BBB", date: "2026-05-06", quantity: 1, unitPrice: 20 }),
      ],
    });
    expect(r.grossGainsEur).toBe(50);
    expect(r.grossLossesEur).toBe(80);
    expect(r.netBeforeExemptionEur).toBe(0);
    expect(r.taxableBaseEur).toBe(0);
    expect(r.taxDueEur).toBe(0);
  });
});

describe("vreemde valuta", () => {
  it("rekent aankoop en verkoop om met de koers van elk moment (circulairevoorbeeld)", () => {
    const r = calculate({
      transactions: [
        buy({ date: "2026-02-01", quantity: 10, unitPrice: 100, currency: "USD", fxRateToEur: 0.8 }),
        sell({ date: "2026-06-01", quantity: 10, unitPrice: 110, currency: "USD", fxRateToEur: 0.7 }),
      ],
    });
    // aankoop 800, verkoop 770, minderwaarde 30
    expect(r.sales.find((s) => s.date === "2026-06-01")?.proceedsEur).toBe(770);
    expect(r.sales.find((s) => s.date === "2026-06-01")?.resultEur).toBe(-30);
    expect(r.grossLossesEur).toBe(30);
  });

  it("geeft een fout als de wisselkoers ontbreekt bij een andere valuta dan EUR", () => {
    expect(() =>
      calculate({
        transactions: [buy({ date: "2026-02-01", quantity: 1, unitPrice: 100, currency: "USD" })],
      }),
    ).toThrow(CalculationError);
    try {
      calculate({
        transactions: [buy({ date: "2026-02-01", quantity: 1, unitPrice: 100, currency: "USD" })],
      });
    } catch (err) {
      expect(err).toBeInstanceOf(CalculationError);
      expect((err as CalculationError).code).toBe("fx_missing");
      expect((err as Error).message).toMatch(/wisselkoers/i);
    }
  });
});

describe("waarschuwingen", () => {
  it("waarschuwt bij aanmerkelijk belang vanaf 20%", () => {
    const r = calculate({
      transactions: [
        buy({ date: "2026-02-01", quantity: 1, unitPrice: 100, participationPct: 20 }),
        sell({ date: "2026-03-01", quantity: 1, unitPrice: 110 }),
      ],
    });
    expect(r.warnings.some((w) => w.code === "substantial_interest")).toBe(true);
  });

  it("waarschuwt bij Reynderstaks", () => {
    const r = calculate({
      transactions: [
        buy({ date: "2026-02-01", quantity: 1, unitPrice: 100, reynders: true }),
        sell({ date: "2026-03-01", quantity: 1, unitPrice: 110 }),
      ],
    });
    expect(r.warnings.some((w) => w.code === "reynders")).toBe(true);
  });

  it("waarschuwt als de fotokoers op 31-12-2025 ontbreekt en rekent die verkoop niet mee", () => {
    const r = calculate({
      transactions: [sell({ date: "2026-03-15", quantity: 10, unitPrice: 100 })],
      openings: [opening({ quantity: 10, snapshotUnitValueEur: undefined })],
    });
    expect(r.warnings.some((w) => w.code === "missing_snapshot")).toBe(true);
    expect(r.sales[0]?.taxable).toBe(false);
    expect(r.sales[0]?.resultEur).toBeNull();
    expect(r.complete).toBe(false);
    expect(r.taxDueEur).toBe(0);
  });
});
