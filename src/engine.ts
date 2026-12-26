import {
  ASSESSMENT_YEAR,
  DEFAULT_PERSONS,
  EXEMPTION_PER_PERSON_EUR,
  HISTORICAL_PRICE_LAST_DATE,
  SNAPSHOT_DATE,
  SUBSTANTIAL_INTEREST_THRESHOLD_PCT,
  TAX_RATE,
  TAX_START_DATE,
  TAX_YEAR,
  TAX_YEAR_END_DATE,
  type PersonCount,
} from "./config";
import type {
  BasisMethod,
  CalculationInput,
  FifoLot,
  LotMatch,
  OpeningPosition,
  SaleResult,
  Summary,
  Transaction,
  Warning,
} from "./types";

export class CalculationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "CalculationError";
    this.code = code;
  }
}

interface InternalLot extends FifoLot {
  seq: number;
}

interface OpeningMeta {
  snapshotUnitValueEur: number | null;
  historicalAverageUnitPriceEur: number | null;
  quantity: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function keyOf(account: string, isin: string): string {
  return account.trim() + "\u0000" + isin.trim().toUpperCase();
}

function assertDate(date: string, label: string): void {
  if (!DATE_RE.test(date)) {
    throw new CalculationError("invalid_date", label + ": ongeldige datum '" + date + "', verwacht YYYY-MM-DD.");
  }
}

function currencyOf(currency: string | undefined): string {
  const c = (currency ?? "EUR").trim().toUpperCase();
  return c === "" ? "EUR" : c;
}

/** Zet een bedrag in transactievaluta om naar EUR. fxRateToEur = EUR per 1 eenheid vreemde valuta. */
export function toEur(amount: number, currency: string | undefined, fxRateToEur: number | undefined, label: string): number {
  const cur = currencyOf(currency);
  if (cur === "EUR") return amount;
  if (fxRateToEur === undefined || fxRateToEur === null || !Number.isFinite(fxRateToEur) || fxRateToEur <= 0) {
    throw new CalculationError(
      "fx_missing",
      label + ": wisselkoers naar EUR ontbreekt of is ongeldig voor valuta " + cur + ".",
    );
  }
  return amount * fxRateToEur;
}

function infoAmountEur(amount: number | undefined, currency: string | undefined, fx: number | undefined, label: string): number {
  if (amount === undefined || amount === null || !Number.isFinite(amount) || amount === 0) return 0;
  return toEur(Math.abs(amount), currency, fx, label);
}

function isSubstantial(flag: boolean | undefined, pct: number | undefined): boolean {
  if (flag === true) return true;
  return typeof pct === "number" && Number.isFinite(pct) && pct >= SUBSTANTIAL_INTEREST_THRESHOLD_PCT;
}

function personsOf(persons: PersonCount | undefined): PersonCount {
  if (persons === undefined) return DEFAULT_PERSONS;
  if (persons === 1 || persons === 2) return persons;
  throw new CalculationError("invalid_persons", "Aantal personen moet 1 of 2 zijn.");
}

/**
 * Resultaat per stuk van een lot van vóór 2026.
 * Basis is de fotowaarde, tenzij een bewezen historische gemiddelde aankoopprijs hoger is
 * én de overdracht uiterlijk op 31-12-2030 valt.
 * Ligt de verkoopprijs dan tussen fotowaarde en historische prijs, dan is het resultaat 0.
 * Een verkoop onder de fotowaarde blijft een minderwaarde tegen de fotowaarde.
 */
export function pre2026UnitResult(
  saleUnitEur: number,
  snapshotUnitEur: number,
  historicalUnitEur: number | null,
  saleDate: string,
): { resultUnitEur: number; basisUnitEur: number; method: BasisMethod } {
  const useHistorical =
    historicalUnitEur !== null &&
    historicalUnitEur > snapshotUnitEur &&
    saleDate <= HISTORICAL_PRICE_LAST_DATE;

  if (!useHistorical) {
    return {
      resultUnitEur: saleUnitEur - snapshotUnitEur,
      basisUnitEur: snapshotUnitEur,
      method: "snapshot",
    };
  }

  const historical = historicalUnitEur as number;
  if (saleUnitEur >= historical) {
    return {
      resultUnitEur: saleUnitEur - historical,
      basisUnitEur: historical,
      method: "historical_average",
    };
  }
  if (saleUnitEur >= snapshotUnitEur) {
    return {
      resultUnitEur: 0,
      basisUnitEur: historical,
      method: "historical_clamped_zero",
    };
  }
  return {
    resultUnitEur: saleUnitEur - snapshotUnitEur,
    basisUnitEur: snapshotUnitEur,
    method: "snapshot",
  };
}

function compareTx(a: Transaction, b: Transaction, ia: number, ib: number): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.side !== b.side) return a.side === "buy" ? -1 : 1;
  return ia - ib;
}

export function calculate(input: CalculationInput): Summary {
  const persons = personsOf(input.options?.persons);
  const transactions = input.transactions ?? [];
  const openings = input.openings ?? [];
  const warnings: Warning[] = [];

  const openingMeta = new Map<string, OpeningMeta>();
  const openingLots: OpeningPosition[] = [];

  for (const op of openings) {
    assertDate(op.acquiredDate ?? SNAPSHOT_DATE, "Openingspositie " + op.account + " " + op.isin);
    if ((op.acquiredDate ?? SNAPSHOT_DATE) > SNAPSHOT_DATE) {
      throw new CalculationError(
        "invalid_opening_date",
        "Openingspositie " + op.account + " " + op.isin + ": verwervingsdatum ligt na het fotomoment.",
      );
    }
    if (!Number.isFinite(op.quantity) || op.quantity < 0) {
      throw new CalculationError("invalid_quantity", "Openingspositie " + op.account + " " + op.isin + ": ongeldig aantal.");
    }
    const k = keyOf(op.account, op.isin);
    if (openingMeta.has(k)) {
      throw new CalculationError(
        "duplicate_opening",
        "Meer dan één openingspositie voor rekening " + op.account + " en ISIN " + op.isin + ".",
      );
    }
    openingMeta.set(k, {
      snapshotUnitValueEur:
        op.snapshotUnitValueEur === undefined || op.snapshotUnitValueEur === null || !Number.isFinite(op.snapshotUnitValueEur)
          ? null
          : op.snapshotUnitValueEur,
      historicalAverageUnitPriceEur:
        op.historicalAverageUnitPriceEur === undefined ||
        op.historicalAverageUnitPriceEur === null ||
        !Number.isFinite(op.historicalAverageUnitPriceEur)
          ? null
          : op.historicalAverageUnitPriceEur,
      quantity: op.quantity,
    });
    openingLots.push(op);
    if (isSubstantial(op.substantialInterest, op.participationPct)) {
      warnings.push({
        code: "substantial_interest",
        message:
          "Aanmerkelijk belang (minstens 20%) gesignaleerd voor " +
          op.isin +
          " op rekening " +
          op.account +
          ". Deze categorie wordt niet berekend.",
        account: op.account,
        isin: op.isin,
      });
    }
    if (op.reynders === true) {
      warnings.push({
        code: "reynders",
        message:
          "Reynderstaks mogelijk van toepassing op " +
          op.isin +
          " op rekening " +
          op.account +
          " (obligatie- of gemengd fonds). Niet berekend.",
        account: op.account,
        isin: op.isin,
      });
    }
  }

  const indexed = transactions.map((tx, i) => ({ tx, i }));
  for (const { tx } of indexed) {
    assertDate(tx.date, "Transactie " + (tx.id ?? tx.isin));
    if (!Number.isFinite(tx.quantity) || tx.quantity <= 0) {
      throw new CalculationError("invalid_quantity", "Transactie " + (tx.id ?? tx.isin) + ": aantal moet groter dan 0 zijn.");
    }
    if (!Number.isFinite(tx.unitPrice) || tx.unitPrice < 0) {
      throw new CalculationError("invalid_price", "Transactie " + (tx.id ?? tx.isin) + ": ongeldige koers.");
    }
    if (tx.side !== "buy" && tx.side !== "sell") {
      throw new CalculationError("invalid_side", "Transactie " + (tx.id ?? tx.isin) + ": side moet buy of sell zijn.");
    }
  }

  indexed.sort((a, b) => compareTx(a.tx, b.tx, a.i, b.i));

  const pre2026BuyKeys = new Set<string>();
  for (const { tx } of indexed) {
    if (tx.side === "buy" && tx.date < TAX_START_DATE) pre2026BuyKeys.add(keyOf(tx.account, tx.isin));
  }

  const lotsByKey = new Map<string, InternalLot[]>();
  let lotSeq = 0;

  function lotsOf(k: string): InternalLot[] {
    let list = lotsByKey.get(k);
    if (!list) {
      list = [];
      lotsByKey.set(k, list);
    }
    return list;
  }

  function addLot(lot: Omit<InternalLot, "lotId" | "seq">): InternalLot {
    lotSeq += 1;
    const full: InternalLot = { ...lot, seq: lotSeq, lotId: "L" + lotSeq };
    lotsOf(keyOf(lot.account, lot.isin)).push(full);
    return full;
  }

  for (const op of openingLots) {
    const k = keyOf(op.account, op.isin);
    if (pre2026BuyKeys.has(k)) continue;
    if (op.quantity === 0) continue;
    addLot({
      account: op.account,
      isin: op.isin,
      acquiredDate: op.acquiredDate ?? SNAPSHOT_DATE,
      quantityOriginal: op.quantity,
      quantityRemaining: op.quantity,
      pre2026: true,
      source: "opening",
    });
  }

  const sales: SaleResult[] = [];
  let feesInfo = 0;
  let tobInfo = 0;
  let incomplete = false;
  const ignoredPre = new Set<string>();

  for (const { tx } of indexed) {
    const k = keyOf(tx.account, tx.isin);
    const label = "Transactie " + (tx.id ?? tx.date + " " + tx.isin);
    const unitEur = toEur(tx.unitPrice, tx.currency, tx.fxRateToEur, label);
    const feeEur = infoAmountEur(tx.fees, tx.currency, tx.fxRateToEur, label + " kosten");
    const tobEur = infoAmountEur(tx.tob, tx.currency, tx.fxRateToEur, label + " TOB");
    feesInfo += feeEur;
    tobInfo += tobEur;

    if (isSubstantial(tx.substantialInterest, tx.participationPct)) {
      warnings.push({
        code: "substantial_interest",
        message:
          "Aanmerkelijk belang (minstens 20%) gesignaleerd voor " +
          tx.isin +
          " op rekening " +
          tx.account +
          ". Deze categorie wordt niet berekend.",
        account: tx.account,
        isin: tx.isin,
        transactionId: tx.id,
      });
    }
    if (tx.reynders === true) {
      warnings.push({
        code: "reynders",
        message:
          "Reynderstaks mogelijk van toepassing op " +
          tx.isin +
          " op rekening " +
          tx.account +
          " (obligatie- of gemengd fonds). Niet berekend.",
        account: tx.account,
        isin: tx.isin,
        transactionId: tx.id,
      });
    }

    const hasOpening = openingMeta.has(k);
    if (tx.date < TAX_START_DATE && hasOpening && !pre2026BuyKeys.has(k)) {
      // Openingspositie is de stand op 31-12-2025; eerdere verkopen zijn daarin al verwerkt.
      if (!ignoredPre.has(k)) {
        ignoredPre.add(k);
        warnings.push({
          code: "pre2026_transactions_ignored",
          message:
            "Transacties van vóór 2026 voor " +
            tx.isin +
            " op rekening " +
            tx.account +
            " zijn niet opnieuw in de FIFO gezet, omdat de openingspositie op 31-12-2025 de voorraad al vastlegt.",
          account: tx.account,
          isin: tx.isin,
        });
      }
      continue;
    }
    if (tx.date < TAX_START_DATE && hasOpening && pre2026BuyKeys.has(k) && tx.side === "sell") {
      // Reconstructie uit aankopen vóór 2026: verkopen vóór 2026 werken de FIFO wel bij.
    }

    if (tx.side === "buy") {
      const pre = tx.date < TAX_START_DATE;
      addLot({
        account: tx.account,
        isin: tx.isin,
        acquiredDate: tx.date,
        quantityOriginal: tx.quantity,
        quantityRemaining: tx.quantity,
        purchaseUnitPriceEur: pre ? undefined : unitEur,
        pre2026: pre,
        source: "transaction",
      });
      continue;
    }

    // sell
    const queue = lotsOf(k)
      .filter((lot) => lot.quantityRemaining > 1e-12)
      .sort((a, b) => {
        if (a.acquiredDate !== b.acquiredDate) return a.acquiredDate < b.acquiredDate ? -1 : 1;
        return a.seq - b.seq;
      });

    let remaining = tx.quantity;
    const matches: LotMatch[] = [];
    const inTaxYear = tx.date >= TAX_START_DATE && tx.date <= TAX_YEAR_END_DATE;
    const meta = openingMeta.get(k);

    for (const lot of queue) {
      if (remaining <= 1e-12) break;
      const take = Math.min(lot.quantityRemaining, remaining);
      lot.quantityRemaining -= take;
      remaining -= take;

      if (!inTaxYear) {
        matches.push({
          lotId: lot.lotId,
          quantity: take,
          acquiredDate: lot.acquiredDate,
          pre2026: lot.pre2026,
          basisMethod: "outside_tax_year",
          basisUnitEur: null,
          proceedsUnitEur: unitEur,
          resultEur: null,
          snapshotUnitEur: null,
          historicalAverageUnitEur: null,
        });
        continue;
      }

      if (lot.pre2026) {
        const snapshot = meta?.snapshotUnitValueEur ?? null;
        const historical = meta?.historicalAverageUnitPriceEur ?? null;
        if (snapshot === null) {
          incomplete = true;
          warnings.push({
            code: "missing_snapshot",
            message:
              "Fotokoers op 31-12-2025 ontbreekt voor " +
              tx.isin +
              " op rekening " +
              tx.account +
              ". Het resultaat van deze verkoop is niet berekend.",
            account: tx.account,
            isin: tx.isin,
            transactionId: tx.id,
          });
          matches.push({
            lotId: lot.lotId,
            quantity: take,
            acquiredDate: lot.acquiredDate,
            pre2026: true,
            basisMethod: "missing_snapshot",
            basisUnitEur: null,
            proceedsUnitEur: unitEur,
            resultEur: null,
            snapshotUnitEur: null,
            historicalAverageUnitEur: historical,
          });
          continue;
        }
        const computed = pre2026UnitResult(unitEur, snapshot, historical, tx.date);
        matches.push({
          lotId: lot.lotId,
          quantity: take,
          acquiredDate: lot.acquiredDate,
          pre2026: true,
          basisMethod: computed.method,
          basisUnitEur: computed.basisUnitEur,
          proceedsUnitEur: unitEur,
          resultEur: computed.resultUnitEur * take,
          snapshotUnitEur: snapshot,
          historicalAverageUnitEur: historical,
        });
        continue;
      }

      const purchase = lot.purchaseUnitPriceEur ?? 0;
      matches.push({
        lotId: lot.lotId,
        quantity: take,
        acquiredDate: lot.acquiredDate,
        pre2026: false,
        basisMethod: "purchase",
        basisUnitEur: purchase,
        proceedsUnitEur: unitEur,
        resultEur: (unitEur - purchase) * take,
        snapshotUnitEur: null,
        historicalAverageUnitEur: null,
      });
    }

    if (remaining > 1e-9) {
      incomplete = inTaxYear ? true : incomplete;
      warnings.push({
        code: "insufficient_inventory",
        message:
          "Verkoop van " +
          tx.quantity +
          " " +
          tx.isin +
          " op rekening " +
          tx.account +
          " op " +
          tx.date +
          " is groter dan de FIFO-voorraad. Ontbrekend aantal: " +
          round2(remaining) +
          ".",
        account: tx.account,
        isin: tx.isin,
        transactionId: tx.id,
      });
    }

    if (tx.date > TAX_YEAR_END_DATE) {
      warnings.push({
        code: "outside_tax_year",
        message: "Verkoop op " + tx.date + " valt na inkomstenjaar 2026 en telt niet mee voor AJ 2027.",
        account: tx.account,
        isin: tx.isin,
        transactionId: tx.id,
      });
    }

    const anyNull = matches.some((m) => m.resultEur === null);
    const matchedQty = matches.reduce((s, m) => s + m.quantity, 0);
    const proceedsEur = unitEur * tx.quantity;
    let basisEur: number | null = null;
    let resultEur: number | null = null;
    let taxable = false;

    if (inTaxYear && !anyNull && remaining <= 1e-9 && matchedQty > 0) {
      resultEur = matches.reduce((s, m) => s + (m.resultEur ?? 0), 0);
      basisEur = proceedsEur - resultEur;
      taxable = true;
    } else if (inTaxYear) {
      incomplete = true;
      if (!anyNull && remaining > 1e-9) {
        warnings.push({
          code: "incomplete_sale",
          message: "Verkoop " + (tx.id ?? tx.date) + " is onvolledig en telt niet mee in het belastbare resultaat.",
          account: tx.account,
          isin: tx.isin,
          transactionId: tx.id,
        });
      }
    }

    sales.push({
      transactionId: tx.id,
      date: tx.date,
      account: tx.account,
      isin: tx.isin,
      quantity: tx.quantity,
      proceedsEur: round2(proceedsEur),
      basisEur: basisEur === null ? null : round2(basisEur),
      resultEur: resultEur === null ? null : round2(resultEur),
      taxable,
      matches: matches.map((m) => ({
        ...m,
        resultEur: m.resultEur === null ? null : round2(m.resultEur),
        proceedsUnitEur: round2(m.proceedsUnitEur),
        basisUnitEur: m.basisUnitEur === null ? null : round2(m.basisUnitEur),
      })),
      feesInfoEur: round2(feeEur),
      tobInfoEur: round2(tobEur),
      costsIgnored: true,
    });
  }

  // Controleer openingsaantal tegen gereconstrueerde voorraad op 31-12-2025 alleen als we aankopen vóór 2026 gebruikten.
  // De voorraad op het fotomoment is na verwerking van transacties vóór 2026 en vóór verkopen in 2026 niet apart bewaard.
  // Daarom vergelijken we alleen als er geen enkele verkoop is: dan is remaining de huidige voorraad, wat niet gelijk hoeft te zijn.
  // Een mismatch-waarschuwing volgt uit een aparte reconstructie hieronder.

  const reconstructed = reconstructSnapshotQty(indexed.map((x) => x.tx), openingLots, pre2026BuyKeys);
  for (const op of openingLots) {
    const k = keyOf(op.account, op.isin);
    if (!pre2026BuyKeys.has(k)) continue;
    const qty = reconstructed.get(k) ?? 0;
    if (Math.abs(qty - op.quantity) > 1e-8) {
      warnings.push({
        code: "quantity_mismatch",
        message:
          "Openingspositie " +
          op.isin +
          " op rekening " +
          op.account +
          " noemt " +
          op.quantity +
          " stuks, maar de aankopen en verkopen van vóór 2026 geven " +
          round2(qty) +
          " stuks.",
        account: op.account,
        isin: op.isin,
      });
    }
  }

  let gains = 0;
  let losses = 0;
  for (const sale of sales) {
    if (!sale.taxable || sale.resultEur === null) continue;
    if (sale.resultEur > 0) gains += sale.resultEur;
    else if (sale.resultEur < 0) losses += -sale.resultEur;
  }

  const netRaw = gains - losses;
  const netBefore = Math.max(0, netRaw);
  const exemption = EXEMPTION_PER_PERSON_EUR * persons;
  const exemptionUsed = Math.min(exemption, netBefore);
  const taxableBase = Math.max(0, netBefore - exemption);
  const taxDue = taxableBase * TAX_RATE;

  const remainingLots: FifoLot[] = [];
  for (const list of lotsByKey.values()) {
    for (const lot of list) {
      if (lot.quantityRemaining <= 1e-12) continue;
      remainingLots.push({
        lotId: lot.lotId,
        account: lot.account,
        isin: lot.isin,
        acquiredDate: lot.acquiredDate,
        quantityOriginal: lot.quantityOriginal,
        quantityRemaining: lot.quantityRemaining,
        purchaseUnitPriceEur: lot.purchaseUnitPriceEur,
        pre2026: lot.pre2026,
        source: lot.source,
      });
    }
  }

  return {
    taxYear: TAX_YEAR,
    assessmentYear: ASSESSMENT_YEAR,
    rate: TAX_RATE,
    persons,
    exemptionEur: exemption,
    grossGainsEur: round2(gains),
    grossLossesEur: round2(losses),
    netBeforeExemptionEur: round2(netBefore),
    exemptionUsedEur: round2(exemptionUsed),
    exemptionRemainingEur: round2(exemption - exemptionUsed),
    taxableBaseEur: round2(taxableBase),
    taxDueEur: round2(taxDue),
    feesInfoEur: round2(feesInfo),
    tobInfoEur: round2(tobInfo),
    complete: !incomplete,
    sales,
    remainingLots,
    warnings: dedupeWarnings(warnings),
  };
}

function dedupeWarnings(warnings: Warning[]): Warning[] {
  const seen = new Set<string>();
  const out: Warning[] = [];
  for (const w of warnings) {
    const k = [w.code, w.account ?? "", w.isin ?? "", w.transactionId ?? "", w.message].join("|");
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(w);
  }
  return out;
}

function reconstructSnapshotQty(
  transactions: Transaction[],
  openings: OpeningPosition[],
  pre2026BuyKeys: Set<string>,
): Map<string, number> {
  const qty = new Map<string, number>();
  for (const tx of transactions) {
    if (tx.date >= TAX_START_DATE) continue;
    const k = keyOf(tx.account, tx.isin);
    if (!pre2026BuyKeys.has(k)) continue;
    const cur = qty.get(k) ?? 0;
    qty.set(k, tx.side === "buy" ? cur + tx.quantity : cur - tx.quantity);
  }
  for (const op of openings) {
    const k = keyOf(op.account, op.isin);
    if (!pre2026BuyKeys.has(k) && !qty.has(k)) qty.set(k, op.quantity);
  }
  return qty;
}
