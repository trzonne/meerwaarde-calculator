import type { PersonCount } from "./config";

export type Side = "buy" | "sell";

/** Eén aan- of verkoop. Bedragen zijn bruto, per stuk, in de transactievaluta. */
export interface Transaction {
  id?: string;
  /** ISO-datum YYYY-MM-DD. */
  date: string;
  /** Effectenrekening. FIFO loopt per rekening, niet per broker. */
  account: string;
  isin: string;
  side: Side;
  quantity: number;
  /** Brutokoers per stuk in `currency`. Geen kosten, geen TOB. */
  unitPrice: number;
  /** ISO-valuta. Ontbreekt of "EUR": euro. */
  currency?: string;
  /**
   * EUR per 1 eenheid vreemde valuta, op de dag van deze transactie.
   * Voorbeeld: 1 USD = 0,80 EUR → 0.8. Verplicht als currency niet EUR is.
   */
  fxRateToEur?: number;
  /** Makelaarskosten, alleen informatief. Wordt niet afgetrokken. */
  fees?: number;
  /** Beurstaks (TOB), alleen informatief. Wordt niet afgetrokken. */
  tob?: number;
  /** Zet op true als de overdrager minstens 20% van de rechten bezit. */
  substantialInterest?: boolean;
  participationPct?: number;
  /** Obligatie- of gemengd fonds met minstens 10% schuldvorderingen (Reynderstaks). */
  reynders?: boolean;
}

/**
 * Positie aangehouden op het fotomoment 31-12-2025, per rekening en ISIN.
 * Als er geen aankopen vóór 2026 voor dezelfde rekening+ISIN zijn, is `quantity` de FIFO-voorraad.
 * Als die aankopen er wel zijn, is deze positie alleen de bron van de fotokoers en de historische prijs.
 */
export interface OpeningPosition {
  account: string;
  isin: string;
  quantity: number;
  /** Waarde per stuk op 31-12-2025, in EUR (slotkoers × wisselkoers van 31-12-2025). */
  snapshotUnitValueEur?: number;
  /** Bewezen historische gemiddelde aankoopprijs per stuk, in EUR. Optioneel. */
  historicalAverageUnitPriceEur?: number;
  /** Verwervingsdatum vóór 2026, voor de FIFO-volgorde. Standaard 2025-12-31. */
  acquiredDate?: string;
  substantialInterest?: boolean;
  participationPct?: number;
  reynders?: boolean;
}

export interface CalculationOptions {
  /** 1 = €10.000, 2 = €20.000 (gehuwden/wettelijk samenwonenden). Standaard 1. */
  persons?: PersonCount;
}

export type BasisMethod =
  | "purchase"
  | "snapshot"
  | "historical_average"
  | "historical_clamped_zero"
  | "missing_snapshot"
  | "outside_tax_year";

export interface FifoLot {
  lotId: string;
  account: string;
  isin: string;
  acquiredDate: string;
  quantityOriginal: number;
  quantityRemaining: number;
  /** Bruto aankoop per stuk in EUR. Alleen voor lots vanaf 2026-01-01. */
  purchaseUnitPriceEur?: number;
  pre2026: boolean;
  source: "opening" | "transaction";
}

export interface LotMatch {
  lotId: string;
  quantity: number;
  acquiredDate: string;
  pre2026: boolean;
  basisMethod: BasisMethod;
  /** Gebruikte basis per stuk in EUR. Null als de fotokoers ontbreekt of de verkoop buiten 2026 valt. */
  basisUnitEur: number | null;
  proceedsUnitEur: number;
  /** Resultaat van dit deel, in EUR. Null als niet berekend. */
  resultEur: number | null;
  snapshotUnitEur: number | null;
  historicalAverageUnitEur: number | null;
}

export interface SaleResult {
  transactionId?: string;
  date: string;
  account: string;
  isin: string;
  quantity: number;
  proceedsEur: number;
  basisEur: number | null;
  resultEur: number | null;
  /** True als de verkoop in inkomstenjaar 2026 valt en volledig berekend is. */
  taxable: boolean;
  matches: LotMatch[];
  feesInfoEur: number;
  tobInfoEur: number;
  /** Altijd true: kosten en TOB zijn niet afgetrokken. */
  costsIgnored: true;
}

export type WarningCode =
  | "substantial_interest"
  | "reynders"
  | "missing_snapshot"
  | "insufficient_inventory"
  | "quantity_mismatch"
  | "pre2026_transactions_ignored"
  | "outside_tax_year"
  | "incomplete_sale";

export interface Warning {
  code: WarningCode;
  message: string;
  account?: string;
  isin?: string;
  transactionId?: string;
}

export interface Summary {
  taxYear: 2026;
  assessmentYear: 2027;
  rate: number;
  persons: PersonCount;
  exemptionEur: number;
  /** Som van positieve resultaten van belaste verkopen in 2026. */
  grossGainsEur: number;
  /** Som van minderwaarden in 2026, als positief bedrag. */
  grossLossesEur: number;
  /** max(0, meerwaarden − minderwaarden), vóór vrijstelling. */
  netBeforeExemptionEur: number;
  exemptionUsedEur: number;
  exemptionRemainingEur: number;
  taxableBaseEur: number;
  taxDueEur: number;
  feesInfoEur: number;
  tobInfoEur: number;
  /** False als een belaste verkoop niet berekend kon worden (ontbrekende foto of voorraad). */
  complete: boolean;
  sales: SaleResult[];
  remainingLots: FifoLot[];
  warnings: Warning[];
}

export interface CalculationInput {
  transactions: Transaction[];
  openings?: OpeningPosition[];
  options?: CalculationOptions;
}
