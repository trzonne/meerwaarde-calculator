import type { Summary } from "./types";
import type { ImportedTransaction } from "./parsers/common";

export const DISCLAIMER =
  "Disclaimer: dit rapport is een hulpmiddel en geen fiscaal advies. Kosten en beurstaks zijn niet afgetrokken (bruto berekening). " +
  "Wisselkoersen uit brokerexports zijn niet fiscaal gecheckt. Aanmerkelijk belang en Reynderstaks worden niet berekend. " +
  "Controleer de uitkomst met je aanslagbiljet of een adviseur.";

export const FX_LABEL = "koers niet fiscaal gecheckt";

const METHOD_LABEL: Record<string, string> = {
  purchase: "aankoopprijs",
  snapshot: "fotowaarde 31-12-2025",
  historical_average: "historische gemiddelde aankoopprijs",
  historical_clamped_zero: "tussen fotowaarde en historische prijs: 0",
  missing_snapshot: "fotowaarde ontbreekt",
  outside_tax_year: "buiten inkomstenjaar 2026",
};

export function basisOrigin(methods: string[]): string {
  const uniq = [...new Set(methods.map((m) => METHOD_LABEL[m] ?? m))];
  return uniq.join(" + ");
}

function nl(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "";
  return n.toFixed(digits).replace(".", ",");
}

function csvVeld(v: string | number): string {
  let s = typeof v === "number" ? nl(v) : String(v);
  if (/^[=+@]/.test(s)) s = "'" + s;
  if (/[;"\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export interface ReportContext {
  names: Map<string, string>;
  txById: Map<string, ImportedTransaction>;
  personsLabel: string;
}

function dmy(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? m[3] + "-" + m[2] + "-" + m[1] : iso;
}

/** CSV-rapport: UTF-8 met BOM, puntkomma, komma als decimaalteken. */
export function buildReportCsv(summary: Summary, ctx: ReportContext): string {
  const lines: string[][] = [];
  lines.push(["BE Meerwaardebelasting-calculator", "Aanslagjaar " + summary.assessmentYear, "Inkomstenjaar " + summary.taxYear]);
  lines.push(["Situatie", ctx.personsLabel]);
  lines.push([]);
  lines.push(["Samenvatting", "Bedrag (EUR)"]);
  lines.push(["Bruto meerwaarden", nl(summary.grossGainsEur)]);
  lines.push(["Aftrekbare minwaarden", nl(summary.grossLossesEur)]);
  lines.push(["Netto belastbare meerwaarde vóór vrijstelling", nl(summary.netBeforeExemptionEur)]);
  lines.push(["Toegepaste vrijstelling", nl(summary.exemptionUsedEur)]);
  lines.push(["Belastbare basis", nl(summary.taxableBaseEur)]);
  lines.push(["Geschatte belasting (10%)", nl(summary.taxDueEur)]);
  lines.push(["Kosten (informatief, niet afgetrokken)", nl(summary.feesInfoEur)]);
  lines.push(["Beurstaks (informatief, niet afgetrokken)", nl(summary.tobInfoEur)]);
  lines.push(["Berekening volledig", summary.complete ? "ja" : "nee"]);
  lines.push([]);
  lines.push([
    "Datum", "Rekening", "Effect", "ISIN", "Aantal", "Basis per stuk (EUR)", "Herkomst basis",
    "Opbrengst (EUR)", "Basis totaal (EUR)", "Kosten (info, EUR)", "Valuta", "Wisselkoers",
    "Meer-/minwaarde (EUR)", "Telt mee",
  ]);
  for (const s of summary.sales) {
    const tx = s.transactionId ? ctx.txById.get(s.transactionId) : undefined;
    const cur = (tx?.currency ?? "EUR").toUpperCase();
    const fx = cur !== "EUR" ? (tx?.fxRateToEur !== undefined ? nl(tx.fxRateToEur, 4) + " (" + FX_LABEL + ")" : "ontbreekt") : "";
    const basisUnit = s.quantity > 0 && s.basisEur !== null ? s.basisEur / s.quantity : null;
    lines.push([
      dmy(s.date),
      s.account,
      ctx.names.get(s.isin) ?? "",
      s.isin.startsWith("NAAM:") ? "" : s.isin,
      nl(s.quantity, 4).replace(/,?0+$/, ""),
      nl(basisUnit),
      basisOrigin(s.matches.map((m) => m.basisMethod)),
      nl(s.proceedsEur),
      nl(s.basisEur),
      nl(s.feesInfoEur + s.tobInfoEur),
      cur,
      fx,
      nl(s.resultEur),
      s.taxable ? "ja" : "nee",
    ]);
  }
  if (summary.warnings.length) {
    lines.push([]);
    lines.push(["Waarschuwingen"]);
    for (const m of [...new Set(summary.warnings.map((w) => w.message))]) lines.push([m]);
  }
  lines.push([]);
  lines.push([DISCLAIMER]);
  return "\uFEFF" + lines.map((r) => r.map(csvVeld).join(";")).join("\r\n") + "\r\n";
}
