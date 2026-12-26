import "./style.css";
import { calculate, CalculationError } from "./engine";
import type { PersonCount } from "./config";
import type { OpeningPosition, Summary } from "./types";
import {
  BROKER_LABELS,
  GENERIC_FIELDS,
  guessMapping,
  loadFile,
  parseGeneric,
  parseLoaded,
  type BrokerId,
  type GenericField,
  type GenericMapping,
  type ImportedOpening,
  type ImportedTransaction,
  type LoadedFile,
  type ParseResult,
} from "./parsers/index";
import { basisOrigin, buildReportCsv, DISCLAIMER, FX_LABEL } from "./export";
import {
  accessState,
  bewaarPas,
  canExportFullReport,
  CHECKOUT_SUCCESS_MESSAGE,
  checkoutUrl,
  controleerOpgeslagenPas,
  isCheckoutSuccess,
  MELDINGEN,
  pasLabel,
  PLANS,
  POLAR_ENABLED,
  valideerSleutel,
  visibleSaleCount,
  wisPas,
  type OpgeslagenPas,
} from "./lib/polar";

interface LoadedEntry {
  id: number;
  result: ParseResult;
}

interface SnapshotEdit {
  snapshot?: number;
  historical?: number;
}

const state = {
  entries: [] as LoadedEntry[],
  nextId: 1,
  persons: 1 as PersonCount,
  substantial: false,
  snapshots: new Map<string, SnapshotEdit>(),
  fx: new Map<string, number>(),
  reynders: new Map<string, boolean>(),
  substantialIsin: new Map<string, boolean>(),
  pendingGeneric: null as { loaded: LoadedFile; account: string } | null,
  summary: null as Summary | null,
  hasPass: false,
  pas: null as OpgeslagenPas | null,
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const SAMPLES = [
  { label: "DEGIRO (CSV)", file: "degiro-transactions-voorbeeld.csv", broker: "degiro" as BrokerId, account: "DEGIRO" },
  { label: "Interactive Brokers (CSV)", file: "ibkr-activity-statement-voorbeeld.csv", broker: "ibkr" as BrokerId, account: "IBKR" },
  { label: "Bolero (XLSX)", file: "bolero-transacties-voorbeeld.xlsx", broker: "bolero" as BrokerId, account: "Bolero" },
  { label: "Saxo (XLSX)", file: "saxo-transacties-voorbeeld.xlsx", broker: "saxo" as BrokerId, account: "Saxo" },
  { label: "Gecombineerd scenario (CSV)", file: "gecombineerd-scenario-voorbeeld.csv", broker: "generic" as BrokerId, account: "Mijn rekening" },
];

function eur(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return new Intl.NumberFormat("nl-BE", { style: "currency", currency: "EUR" }).format(n);
}

function num(n: number, digits = 4): string {
  return new Intl.NumberFormat("nl-BE", { maximumFractionDigits: digits }).format(n);
}

function dmy(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? m[3] + "-" + m[2] + "-" + m[1] : iso;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

function keyOf(account: string, isin: string): string {
  return account.trim() + "\u0000" + isin.trim().toUpperCase();
}

function setStatus(msg: string, fout = false): void {
  const el = $("status");
  el.textContent = msg;
  el.classList.toggle("fout", fout);
}

function allTransactions(): ImportedTransaction[] {
  return state.entries.flatMap((e) => e.result.transactions);
}

function displayName(isin: string, txs: ImportedTransaction[]): string {
  const t = txs.find((x) => x.isin === isin && x.name && x.name.toUpperCase() !== isin.toUpperCase()) ?? txs.find((x) => x.isin === isin && x.name);
  if (t?.name) return t.name;
  const op = state.entries.flatMap((e) => e.result.openings).find((o) => o.isin === isin && o.name);
  if (op?.name) return op.name;
  return isin.startsWith("NAAM:") ? isin.slice(5) : isin;
}

function accountDefault(broker: BrokerId | "unknown"): string {
  const input = $<HTMLInputElement>("accountInput").value.trim();
  if (input && input !== "Rekening 1") return input;
  if (broker === "degiro") return "DEGIRO";
  if (broker === "ibkr") return "IBKR";
  if (broker === "bolero") return "Bolero";
  if (broker === "saxo") return "Saxo";
  return input || "Rekening 1";
}

function addResult(result: ParseResult): void {
  state.entries.push({ id: state.nextId++, result });
  for (const op of result.openings) {
    const k = keyOf(op.account, op.isin);
    const cur = state.snapshots.get(k) ?? {};
    if (op.snapshotUnitValueEur !== undefined) cur.snapshot = op.snapshotUnitValueEur;
    if (op.historicalAverageUnitPriceEur !== undefined) cur.historical = op.historicalAverageUnitPriceEur;
    state.snapshots.set(k, cur);
  }
  const n = result.transactions.length;
  const issues = result.issues.length ? " " + result.issues.length + " melding(en)." : "";
  setStatus(result.fileName + ": " + n + " aan- en verkopen gelezen (" + BROKER_LABELS[result.broker] + ")." + issues, n === 0);
  render();
}

async function handleBytes(fileName: string, bytes: Uint8Array, forced?: BrokerId, accountOverride?: string): Promise<void> {
  try {
    const loaded = await loadFile(fileName, bytes);
    const choice = forced ?? ($<HTMLSelectElement>("brokerSelect").value as BrokerId | "auto");
    const broker: BrokerId | "unknown" = choice === "auto" ? loaded.detected : choice;
    const account = accountOverride ?? accountDefault(broker);
    if (broker === "generic" || broker === "unknown") {
      openMapping(loaded, account);
      if (broker === "unknown") setStatus(fileName + ": formaat niet herkend. Koppel de kolommen zelf.");
      return;
    }
    addResult(parseLoaded(loaded, broker, account));
  } catch (err) {
    setStatus(fileName + ": kon niet worden gelezen. " + (err instanceof Error ? err.message : String(err)), true);
  }
}

async function handleFiles(files: FileList | File[]): Promise<void> {
  for (const f of Array.from(files)) {
    const buf = new Uint8Array(await f.arrayBuffer());
    await handleBytes(f.name, buf);
  }
}

async function loadSample(s: (typeof SAMPLES)[number]): Promise<void> {
  try {
    const res = await fetch(import.meta.env.BASE_URL + "samples/" + s.file);
    if (!res.ok) throw new Error("voorbeeldbestand niet gevonden");
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (s.broker === "generic") {
      const loaded = await loadFile(s.file, bytes);
      const mapping = guessMapping(loaded.table);
      addResult(parseGeneric(loaded.table, mapping, s.file, s.account));
      return;
    }
    await handleBytes(s.file, bytes, s.broker, s.account);
  } catch (err) {
    setStatus("Voorbeeld laden mislukt: " + (err instanceof Error ? err.message : String(err)), true);
  }
}

/* ---------- kolomkoppeling ---------- */

function openMapping(loaded: LoadedFile, account: string): void {
  state.pendingGeneric = { loaded, account };
  const panel = $("mappingPanel");
  panel.hidden = false;
  $("mappingFile").textContent = loaded.fileName + " · rekening " + account;
  const guess = guessMapping(loaded.table);
  const header = (loaded.table[guess.headerRow] ?? []).map((c) => (c === null ? "" : String(c)));
  const wrap = $("mappingFields");
  wrap.innerHTML = "";
  const rowLabel = document.createElement("label");
  rowLabel.className = "veld";
  rowLabel.textContent = "Kopregel (rijnummer)";
  const rowInput = document.createElement("input");
  rowInput.type = "number";
  rowInput.min = "1";
  rowInput.id = "mapHeaderRow";
  rowInput.value = String(guess.headerRow + 1);
  rowLabel.appendChild(rowInput);
  wrap.appendChild(rowLabel);
  for (const f of GENERIC_FIELDS) {
    const lab = document.createElement("label");
    lab.className = "veld";
    lab.textContent = f.label + (f.required ? " *" : "");
    const sel = document.createElement("select");
    sel.dataset.field = f.field;
    sel.innerHTML = '<option value="">— niet gebruiken —</option>' +
      header.map((h, i) => '<option value="' + i + '">' + esc((h || "(kolom " + (i + 1) + ")") + " [" + (i + 1) + "]") + "</option>").join("");
    const g = guess.columns[f.field];
    if (g !== undefined) sel.value = String(g);
    sel.addEventListener("change", renderMappingPreview);
    lab.appendChild(sel);
    wrap.appendChild(lab);
  }
  rowInput.addEventListener("change", renderMappingPreview);
  renderMappingPreview();
  panel.scrollIntoView({ behavior: "smooth", block: "start" });
}

function currentMapping(): GenericMapping {
  const headerRow = Math.max(0, Number(($("mapHeaderRow") as HTMLInputElement | null)?.value ?? "1") - 1);
  const columns: Partial<Record<GenericField, number>> = {};
  document.querySelectorAll<HTMLSelectElement>("#mappingFields select[data-field]").forEach((sel) => {
    if (sel.value !== "") columns[sel.dataset.field as GenericField] = Number(sel.value);
  });
  return {
    headerRow,
    columns,
    negativeQuantityIsSell: $<HTMLInputElement>("negSell").checked,
    fxDirection: $<HTMLSelectElement>("fxDir").value as "eurPerUnit" | "unitPerEur",
  };
}

function renderMappingPreview(): void {
  const p = state.pendingGeneric;
  if (!p) return;
  const m = currentMapping();
  const table = $("mappingPreview");
  const rows = p.loaded.table.slice(0, m.headerRow + 6);
  const chosen = new Map<number, string>();
  for (const [f, idx] of Object.entries(m.columns)) chosen.set(idx as number, f);
  table.innerHTML = rows
    .map((r, i) => {
      const tag = i === m.headerRow ? "th" : "td";
      return "<tr>" + r.map((c, j) => "<" + tag + (chosen.has(j) ? ' style="background:#e3f0dc"' : "") + ">" + esc(c === null ? "" : String(c)) + "</" + tag + ">").join("") + "</tr>";
    })
    .join("");
}

function applyMapping(): void {
  const p = state.pendingGeneric;
  if (!p) return;
  const m = currentMapping();
  const r = parseGeneric(p.loaded.table, m, p.loaded.fileName, p.account);
  if (r.issues.length && r.transactions.length === 0) {
    setStatus(r.issues.map((i) => i.message).join(" "), true);
    return;
  }
  $("mappingPanel").hidden = true;
  state.pendingGeneric = null;
  addResult(r);
}

/* ---------- berekening ---------- */

interface Prepared {
  txs: ImportedTransaction[];
  openings: OpeningPosition[];
  positions: { key: string; account: string; isin: string; needsSnapshot: boolean }[];
  missingFx: ImportedTransaction[];
  instruments: { isin: string; name: string }[];
}

function prepare(): Prepared {
  const raw = allTransactions();
  const txs = raw.map((t) => {
    const copy: ImportedTransaction = { ...t };
    const cur = (t.currency ?? "EUR").toUpperCase();
    if (cur !== "EUR" && (t.fxRateToEur === undefined || !(t.fxRateToEur > 0))) {
      const manual = state.fx.get(t.id ?? "");
      if (manual !== undefined && manual > 0) copy.fxRateToEur = manual;
    }
    if (state.substantial || state.substantialIsin.get(t.isin)) copy.substantialInterest = true;
    const ry = state.reynders.get(t.isin);
    if (ry !== undefined) copy.reynders = ry;
    else if (t.reynders === undefined && /obligatie|bond|treasury|staatsoblig/i.test(t.name ?? "")) copy.reynders = true;
    return copy;
  });

  // posities die mogelijk van vóór 2026 zijn
  const positions = new Map<string, { key: string; account: string; isin: string; needsSnapshot: boolean }>();
  const firstBuy = new Map<string, string>();
  for (const t of txs) {
    const k = keyOf(t.account, t.isin);
    if (t.date <= "2025-12-31") positions.set(k, { key: k, account: t.account, isin: t.isin, needsSnapshot: true });
  }
  for (const e of state.entries) for (const op of e.result.openings) {
    const k = keyOf(op.account, op.isin);
    positions.set(k, { key: k, account: op.account, isin: op.isin, needsSnapshot: true });
  }
  for (const k of state.snapshots.keys()) {
    if (!positions.has(k)) {
      const [account, isin] = k.split("\u0000");
      positions.set(k, { key: k, account, isin, needsSnapshot: true });
    }
  }
  void firstBuy;

  const openings: OpeningPosition[] = [];
  for (const p of positions.values()) {
    const edit = state.snapshots.get(p.key);
    const imported = state.entries.flatMap((e) => e.result.openings).find((o: ImportedOpening) => keyOf(o.account, o.isin) === p.key);
    let net = 0;
    for (const t of txs) {
      if (keyOf(t.account, t.isin) !== p.key || t.date > "2025-12-31") continue;
      net += t.side === "buy" ? t.quantity : -t.quantity;
    }
    openings.push({
      account: p.account,
      isin: p.isin,
      quantity: imported?.quantity ? imported.quantity : Math.max(0, net),
      snapshotUnitValueEur: edit?.snapshot,
      historicalAverageUnitPriceEur: edit?.historical,
    });
  }

  const missingFx = txs.filter((t) => (t.currency ?? "EUR").toUpperCase() !== "EUR" && !(t.fxRateToEur !== undefined && t.fxRateToEur > 0));
  const instruments = [...new Map(txs.map((t) => [t.isin, { isin: t.isin, name: displayName(t.isin, txs) }])).values()];
  return { txs, openings, positions: [...positions.values()], missingFx, instruments };
}

function compute(p: Prepared): { summary: Summary | null; error: string | null } {
  const usable = p.txs.filter((t) => !p.missingFx.includes(t));
  try {
    return { summary: calculate({ transactions: usable, openings: p.openings, options: { persons: state.persons } }), error: null };
  } catch (err) {
    if (err instanceof CalculationError) return { summary: null, error: err.message };
    throw err;
  }
}

/* ---------- weergave ---------- */

function renderFiles(): void {
  const el = $("fileList");
  el.innerHTML = state.entries
    .map((e) => {
      const r = e.result;
      const issues = [...r.issues.map((i) => i.message), ...r.notes].slice(0, 6);
      return '<div class="file-item"><div><strong>' + esc(r.fileName) + "</strong> · " + esc(BROKER_LABELS[r.broker]) +
        " · rekening " + esc(r.account) + " · " + r.transactions.length + " aan- en verkopen" +
        (r.skipped ? " · " + r.skipped + " rijen overgeslagen" : "") +
        (issues.length ? '<ul class="issues">' + issues.map((i) => "<li>" + esc(i) + "</li>").join("") + "</ul>" : "") +
        '</div><button class="btn btn-ghost btn-small" type="button" data-remove="' + e.id + '">Verwijderen uit lijst</button></div>';
    })
    .join("");
  $("resetBtn").hidden = state.entries.length === 0;
}

function renderSupplements(p: Prepared): void {
  const sec = $("aanvulSectie");
  sec.hidden = state.entries.length === 0;
  const snap = $("snapshotTable");
  if (p.positions.length === 0) {
    snap.innerHTML = '<tbody><tr><td class="muted">Geen posities van vóór 2026 gevonden in de ingelezen bestanden. Je kunt hieronder een positie toevoegen als je stukken van vóór 2026 verkocht zonder eerdere aankopen in het bestand.</td></tr></tbody>' +
      manualPositionRow();
  } else {
    snap.innerHTML = "<thead><tr><th>Rekening</th><th>Effect</th><th>Fotowaarde per stuk (EUR)</th><th>Historische gem. aankoopprijs (EUR, optioneel)</th></tr></thead><tbody>" +
      p.positions.map((pos) => {
        const e = state.snapshots.get(pos.key) ?? {};
        return "<tr><td>" + esc(pos.account) + "</td><td>" + esc(displayName(pos.isin, p.txs)) + "</td>" +
          '<td><input type="number" step="0.0001" min="0" data-snap="' + encodeURIComponent(pos.key) + '" value="' + (e.snapshot ?? "") + '" aria-label="Fotowaarde" /></td>' +
          '<td><input type="number" step="0.0001" min="0" data-hist="' + encodeURIComponent(pos.key) + '" value="' + (e.historical ?? "") + '" aria-label="Historische prijs" /></td></tr>';
      }).join("") + "</tbody>" + manualPositionRow();
  }

  const fxBlock = $("fxBlock");
  fxBlock.hidden = p.missingFx.length === 0;
  $("fxTable").innerHTML = "<thead><tr><th>Datum</th><th>Effect</th><th>Valuta</th><th>EUR per 1 eenheid</th></tr></thead><tbody>" +
    p.missingFx.map((t) => '<tr><td>' + dmy(t.date) + "</td><td>" + esc(t.name ?? t.isin) + "</td><td>" + esc(t.currency ?? "") +
      '</td><td><input type="number" step="0.000001" min="0" data-fx="' + esc(t.id ?? "") + '" value="' + (state.fx.get(t.id ?? "") ?? "") + '" aria-label="Wisselkoers" /></td></tr>').join("") +
    "</tbody>";

  $("fondsTable").innerHTML = "<thead><tr><th>Effect</th><th>ISIN</th><th>Reynderstaks mogelijk</th><th>Aanmerkelijk belang</th></tr></thead><tbody>" +
    p.instruments.map((ins) => {
      const tx = p.txs.find((t) => t.isin === ins.isin);
      const ry = state.reynders.get(ins.isin) ?? tx?.reynders ?? false;
      const sb = state.substantialIsin.get(ins.isin) ?? false;
      return "<tr><td>" + esc(ins.name) + "</td><td>" + esc(ins.isin.startsWith("NAAM:") ? "—" : ins.isin) + "</td>" +
        '<td><input type="checkbox" data-rey="' + esc(ins.isin) + '"' + (ry ? " checked" : "") + ' aria-label="Reynderstaks" /></td>' +
        '<td><input type="checkbox" data-sub="' + esc(ins.isin) + '"' + (sb ? " checked" : "") + ' aria-label="Aanmerkelijk belang" /></td></tr>';
    }).join("") + "</tbody>";
}

function manualPositionRow(): string {
  return '<tbody><tr><td colspan="4"><div class="row no-print"><input type="text" id="manualAccount" placeholder="Rekening" style="width:140px" />' +
    '<input type="text" id="manualIsin" placeholder="ISIN" style="width:160px" />' +
    '<button type="button" class="btn btn-secondary btn-small" id="manualAdd">Positie van vóór 2026 toevoegen</button></div></td></tr></tbody>';
}

function renderResults(p: Prepared, summary: Summary | null, error: string | null): void {
  const sec = $("resultaat");
  sec.hidden = state.entries.length === 0;
  state.summary = summary;
  if (!summary) {
    $("summaryCards").innerHTML = "";
    $("salesTable").innerHTML = "";
    $("banners").innerHTML = '<div class="banner banner-warn">' + esc(error ?? "Nog geen berekening.") + "</div>";
    return;
  }
  const personsLabel = state.persons === 2 ? "Gehuwd / wettelijk samenwonend (€ 20.000)" : "Individueel (€ 10.000)";
  $("summaryCards").innerHTML = [
    ["Bruto meerwaarden", summary.grossGainsEur, ""],
    ["Aftrekbare minwaarden", summary.grossLossesEur, ""],
    ["Netto belastbare meerwaarde", summary.netBeforeExemptionEur, ""],
    ["Toegepaste vrijstelling", summary.exemptionUsedEur, ""],
    ["Geschatte belasting (10%)", summary.taxDueEur, "hoofd"],
  ].map(([k, v, c]) => '<div class="kpi ' + c + '"><span class="k">' + k + '</span><span class="v">' + eur(v as number) + "</span></div>").join("") ;

  const banners: string[] = [];
  banners.push('<p class="print-only"><strong>Situatie:</strong> ' + personsLabel + " · aanslagjaar 2027</p>");
  if (state.substantial || summary.warnings.some((w) => w.code === "substantial_interest")) {
    banners.push('<div class="banner banner-warn"><strong>Aanmerkelijk belang (≥ 20%).</strong> Hiervoor geldt een ander regime met eigen vrijstelling en tariefstaffel. Deze verkopen vallen buiten de standaardberekening van 10%; de bedragen hieronder houden daar geen rekening mee.</div>');
  }
  const rey = summary.warnings.filter((w) => w.code === "reynders");
  const reyIsins = p.txs.filter((t) => t.reynders).map((t) => t.isin);
  if (rey.length || reyIsins.length) {
    const names = [...new Set([...rey.map((w) => w.isin ?? ""), ...reyIsins])].map((i) => displayName(i, p.txs));
    banners.push('<div class="banner banner-warn"><strong>Reynderstaks mogelijk.</strong> Voor ' + esc(names.join(", ")) +
      " kan 30% Reynderstaks gelden op het deel van de meerwaarde dat uit rente komt (obligatiefondsen/ETF's met meer dan 10% vastrentende beleggingen). Dat deel moet apart worden getoetst en is hier niet berekend.</div>");
  }
  const other = summary.warnings.filter((w) => w.code !== "reynders" && w.code !== "substantial_interest");
  if (other.length) {
    banners.push('<div class="banner banner-info"><strong>Aandachtspunten</strong><ul>' + other.map((w) => "<li>" + esc(w.message) + "</li>").join("") + "</ul></div>");
  }
  if (p.missingFx.length) {
    banners.push('<div class="banner banner-warn"><strong>Wisselkoers ontbreekt</strong> voor ' + p.missingFx.length + " transactie(s) in vreemde valuta. Die tellen pas mee als je de koers invult bij stap 3.</div>");
  }
  $("banners").innerHTML = banners.join("");

  const inc = $("incompleteNote");
  inc.hidden = summary.complete;
  inc.textContent = summary.complete ? "" : "De berekening is nog niet volledig: sommige verkopen konden niet worden berekend (zie aandachtspunten).";

  const sales = summary.sales.filter((s) => s.date >= "2026-01-01");
  const visible = visibleSaleCount(sales.length, state.hasPass);
  const txById = new Map(p.txs.map((t) => [t.id ?? "", t]));
  const head = "<thead><tr><th>Datum</th><th>Effect / ISIN</th><th class=\"num\">Aantal</th><th class=\"num\">Basis per stuk</th><th>Herkomst basis</th><th class=\"num\">Verkoop per stuk</th><th class=\"num\">Kosten (info)</th><th>Wisselkoers</th><th class=\"num\">Meer-/minwaarde</th></tr></thead>";
  const body = sales.slice(0, visible).map((s) => {
    const tx = s.transactionId ? txById.get(s.transactionId) : undefined;
    const cur = (tx?.currency ?? "EUR").toUpperCase();
    const qty = s.quantity || 1;
    const basisUnit = s.basisEur !== null ? s.basisEur / qty : null;
    const sellUnit = s.proceedsEur / qty;
    let fxCell = "EUR";
    if (cur !== "EUR") {
      fxCell = cur + (tx?.fxRateToEur ? " · " + num(tx.fxRateToEur, 4) : " · ontbreekt") + ' <span class="fxlabel">' + FX_LABEL + "</span>";
    }
    const res = s.resultEur;
    const cls = res === null ? "" : res > 0 ? "pos" : res < 0 ? "neg" : "";
    const isinTxt = s.isin.startsWith("NAAM:") ? "geen ISIN" : s.isin;
    return "<tr><td>" + dmy(s.date) + "</td><td>" + esc(displayName(s.isin, p.txs)) + '<br><span class="muted small">' + esc(isinTxt) + " · " + esc(s.account) + "</span></td>" +
      '<td class="num">' + num(s.quantity) + "</td>" +
      '<td class="num">' + eur(basisUnit) + "</td>" +
      "<td>" + esc(basisOrigin(s.matches.map((m) => m.basisMethod))) + "</td>" +
      '<td class="num">' + eur(sellUnit) + (cur !== "EUR" && tx ? '<br><span class="muted small">' + num(tx.unitPrice) + " " + esc(cur) + "</span>" : "") + "</td>" +
      '<td class="num">' + eur(s.feesInfoEur + s.tobInfoEur) + "</td>" +
      "<td>" + fxCell + "</td>" +
      '<td class="num ' + cls + '">' + (res === null ? "niet berekend" : eur(res)) + "</td></tr>";
  }).join("");
  $("salesTable").innerHTML = head + "<tbody>" + (body || '<tr><td colspan="9" class="muted">Geen verkopen in 2026 gevonden.</td></tr>') + "</tbody>";
  const lim = $("limitNotice");
  lim.hidden = visible >= sales.length;
  lim.textContent = visible >= sales.length ? "" : "Gratis basis: " + visible + " van " + sales.length + " verkopen zichtbaar. De seizoenspas toont alles.";
}

function renderPolar(): void {
  const a = accessState(state.hasPass);
  const label = state.pas ? pasLabel(state.pas) : a.label;
  $("accessBadge").textContent = POLAR_ENABLED ? label : "Preview/demo — betaalhek uit";
  $("polarStatus").textContent = POLAR_ENABLED
    ? (state.hasPass ? label : "Gratis basis: de eerste 3 verkopen zijn zichtbaar. Met de seizoenspas AJ 2027 (€ 9,99 eenmalig) zie je alle verkopen en kun je het volledige rapport exporteren.")
    : "Preview/demo-status: het betaalhek is nog niet actief. Alle functies, inclusief de volledige export, zijn nu lokaal te testen. Er is geen verbinding met Polar.sh.";
  const koop = document.getElementById("koopRij");
  const form = document.getElementById("licentieForm");
  const wis = document.getElementById("pasActiefRij");
  if (koop) koop.hidden = state.hasPass;
  if (form) form.hidden = state.hasPass;
  if (wis) wis.hidden = !state.hasPass;
  $("plans").innerHTML = PLANS.map((pl) => '<div class="plan"><h3>' + esc(pl.name) + '</h3><div class="prijs">' + esc(pl.priceLabel) + "</div><ul>" +
    pl.features.map((f) => "<li>" + esc(f) + "</li>").join("") + "</ul></div>").join("");
}

function render(): void {
  renderFiles();
  const p = prepare();
  renderSupplements(p);
  const { summary, error } = state.entries.length ? compute(p) : { summary: null, error: null };
  renderResults(p, summary, error);
  renderPolar();
  $("aanmerkelijkBanner").hidden = !state.substantial;
}

/* ---------- export ---------- */

function download(name: string, content: string, type: string): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportCsv(): void {
  if (!state.summary) return;
  if (!canExportFullReport(state.hasPass)) {
    setStatus("De volledige export hoort bij de seizoenspas.", true);
    return;
  }
  const p = prepare();
  const csv = buildReportCsv(state.summary, {
    names: new Map(p.txs.map((t) => [t.isin, t.name ?? ""])),
    txById: new Map(p.txs.map((t) => [t.id ?? "", t])),
    personsLabel: state.persons === 2 ? "Gehuwd / wettelijk samenwonend (€ 20.000)" : "Individueel (€ 10.000)",
  });
  download("meerwaardebelasting-AJ2027-rapport.csv", csv, "text/csv;charset=utf-8");
}

/* ---------- events ---------- */


function toonLicentieMelding(tekst: string, soort: "ok" | "fout"): void {
  const el = $("licentieMelding");
  el.hidden = false;
  el.textContent = tekst;
  el.className = "licentie-melding " + (soort === "ok" ? "melding-ok" : "melding-fout");
}

async function activeerSleutel(): Promise<void> {
  const input = $<HTMLInputElement>("licentieInput");
  toonLicentieMelding("Sleutel controleren…", "ok");
  const r = await valideerSleutel(input.value);
  if (r.ok) {
    bewaarPas(r.pas);
    state.pas = r.pas;
    state.hasPass = true;
    input.value = "";
    toonLicentieMelding(MELDINGEN.ok, "ok");
    render();
  } else {
    toonLicentieMelding(r.melding, "fout");
  }
}

function initLicentie(): void {
  $("activeerBtn").addEventListener("click", () => { void activeerSleutel(); });
  $("licentieInput").addEventListener("keydown", (ev) => {
    if ((ev as KeyboardEvent).key === "Enter") {
      ev.preventDefault();
      void activeerSleutel();
    }
  });
  $("wisSleutelBtn").addEventListener("click", () => {
    wisPas();
    state.pas = null;
    state.hasPass = false;
    $("licentieMelding").hidden = true;
    setStatus("Licentiesleutel gewist.");
    render();
  });
  const link = document.getElementById("checkoutLink") as HTMLAnchorElement | null;
  const url = checkoutUrl();
  if (link && url) link.href = url;
  if (isCheckoutSuccess(window.location.search)) {
    const m = $("checkoutMelding");
    m.hidden = false;
    m.textContent = CHECKOUT_SUCCESS_MESSAGE;
    $("polarSectie").scrollIntoView({ block: "start" });
    if (!state.hasPass) $<HTMLInputElement>("licentieInput").focus();
  }
  void controleerOpgeslagenPas().then((pas) => {
    if (!pas) return;
    state.pas = pas;
    state.hasPass = true;
    render();
  });
}

function init(): void {
  const samples = $("sampleButtons");
  samples.innerHTML = SAMPLES.map((s, i) => '<span class="sample"><button type="button" data-sample="' + i + '">Laad ' + esc(s.label) + '</button><a href="' +
    import.meta.env.BASE_URL + "samples/" + s.file + '" download title="Download ' + esc(s.file) + '">download</a></span>').join("");
  samples.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("button[data-sample]");
    if (b) void loadSample(SAMPLES[Number(b.dataset.sample)]);
  });

  const input = $<HTMLInputElement>("fileInput");
  input.addEventListener("change", () => { if (input.files) void handleFiles(input.files); input.value = ""; });
  const dz = $("dropzone");
  dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("over"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("over"));
  dz.addEventListener("drop", (e) => { e.preventDefault(); dz.classList.remove("over"); if (e.dataTransfer?.files) void handleFiles(e.dataTransfer.files); });

  document.querySelectorAll<HTMLInputElement>('input[name="persons"]').forEach((r) => r.addEventListener("change", () => {
    if (r.checked) state.persons = r.value === "2" ? 2 : 1;
    render();
  }));
  $<HTMLInputElement>("aanmerkelijk").addEventListener("change", (e) => {
    state.substantial = (e.target as HTMLInputElement).checked;
    render();
  });

  $("mappingApply").addEventListener("click", applyMapping);
  $("mappingCancel").addEventListener("click", () => { $("mappingPanel").hidden = true; state.pendingGeneric = null; });

  $("fileList").addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("button[data-remove]");
    if (!b) return;
    // alleen uit de werklijst in het geheugen halen; er wordt geen bestand op schijf verwijderd
    state.entries = state.entries.filter((e) => e.id !== Number(b.dataset.remove));
    setStatus("");
    render();
  });
  $("resetBtn").addEventListener("click", () => {
    state.entries = [];
    state.snapshots.clear();
    state.fx.clear();
    setStatus("");
    render();
  });

  const sup = $("aanvulSectie");
  sup.addEventListener("change", (ev) => {
    const t = ev.target as HTMLInputElement;
    if (t.dataset.snap !== undefined) {
      const k = decodeURIComponent(t.dataset.snap);
      const cur = state.snapshots.get(k) ?? {};
      cur.snapshot = t.value === "" ? undefined : Number(t.value);
      state.snapshots.set(k, cur);
      render();
    } else if (t.dataset.hist !== undefined) {
      const k = decodeURIComponent(t.dataset.hist);
      const cur = state.snapshots.get(k) ?? {};
      cur.historical = t.value === "" ? undefined : Number(t.value);
      state.snapshots.set(k, cur);
      render();
    } else if (t.dataset.fx !== undefined) {
      if (t.value === "") state.fx.delete(t.dataset.fx);
      else state.fx.set(t.dataset.fx, Number(t.value));
      render();
    } else if (t.dataset.rey !== undefined) {
      state.reynders.set(t.dataset.rey, t.checked);
      render();
    } else if (t.dataset.sub !== undefined) {
      state.substantialIsin.set(t.dataset.sub, t.checked);
      render();
    }
  });
  sup.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("#manualAdd");
    if (!b) return;
    const account = ($("manualAccount") as HTMLInputElement).value.trim() || "Rekening 1";
    const isin = ($("manualIsin") as HTMLInputElement).value.trim().toUpperCase();
    if (!isin) return;
    const k = keyOf(account, isin);
    if (!state.snapshots.has(k)) state.snapshots.set(k, {});
    render();
  });

  $("csvBtn").addEventListener("click", exportCsv);
  $("printBtn").addEventListener("click", () => {
    if (!canExportFullReport(state.hasPass)) {
      setStatus("De volledige export (print-PDF) hoort bij de seizoenspas.", true);
      $("polarSectie").scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    window.print();
  });
  initLicentie();

  void DISCLAIMER;
  render();
}

init();
