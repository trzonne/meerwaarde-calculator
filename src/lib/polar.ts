/**
 * Polar.sh-betaalhek, live sinds 26-12-2026.
 * Publieke waarden (organisatie-id en checkout-link); er is geen token of secret in de code.
 * Licentiecontrole loopt client-side via het publieke customer-portal endpoint van Polar.
 * Brokerbestanden worden nooit verzonden; alleen de ingevoerde licentiesleutel en het organisatie-id gaan naar Polar.
 */

export const POLAR_ENABLED = true;

export const POLAR_ORG_ID = "1f64caf9-801d-48aa-8a4c-fc579801d8b1";
export const POLAR_CHECKOUT_URL = "https://buy.polar.sh/polar_cl_9m5cFjt40BYEWJfxlzkm3ZbzOtuYNxbt1KOT83lNqdD";
export const POLAR_VALIDATE_URL = "https://api.polar.sh/v1/customer-portal/license-keys/validate";
export const POLAR_LICENSE_PREFIX = "MEERWAARDE-27";
export const LICENSE_STORAGE_KEY = "meerwaarde-calculator-pas";
/** Hervalideer bij reload als de vervaldatum binnen deze termijn valt (of al verstreken is). */
export const REVALIDATE_WINDOW_MS = 24 * 60 * 60 * 1000;

export const SEASON_PASS_PRICE_EUR = 9.99;
export const SEASON_PASS_LABEL = "Seizoenspas AJ 2027";

/** Gratis basis/preview: zoveel verkopen volledig zichtbaar zonder pas. */
export const FREE_SALE_LIMIT = 3;

export interface Plan {
  id: "free" | "season";
  name: string;
  priceLabel: string;
  features: string[];
}

export const PLANS: Plan[] = [
  {
    id: "free",
    name: "Gratis basis",
    priceLabel: "€ 0",
    features: [
      "Eerste " + FREE_SALE_LIMIT + " verkopen volledig zichtbaar",
      "Basisoverzicht met geschatte belasting",
      "Geen account nodig, alles lokaal",
    ],
  },
  {
    id: "season",
    name: SEASON_PASS_LABEL,
    priceLabel: "€ 9,99 eenmalig",
    features: [
      "Onbeperkt aantal verkopen",
      "Volledig overzicht per verkoop",
      "Volledige rapport-export als CSV en print-PDF",
      "Geldig voor aanslagjaar 2027 (inkomstenjaar 2026)",
    ],
  },
];

export interface AccessState {
  fullAccess: boolean;
  paywallActive: boolean;
  label: string;
}

export function accessState(hasSeasonPass: boolean, enabled: boolean = POLAR_ENABLED): AccessState {
  if (!enabled) {
    return { fullAccess: true, paywallActive: false, label: "Preview/demo: betaalhek staat uit, alle functies zijn lokaal te testen." };
  }
  if (hasSeasonPass) {
    return { fullAccess: true, paywallActive: false, label: SEASON_PASS_LABEL + " actief." };
  }
  return { fullAccess: false, paywallActive: true, label: "Gratis basis: eerste " + FREE_SALE_LIMIT + " verkopen." };
}

export function visibleSaleCount(totalSales: number, hasSeasonPass: boolean, enabled: boolean = POLAR_ENABLED): number {
  const a = accessState(hasSeasonPass, enabled);
  if (a.fullAccess) return totalSales;
  return Math.min(totalSales, FREE_SALE_LIMIT);
}

export function canExportFullReport(hasSeasonPass: boolean, enabled: boolean = POLAR_ENABLED): boolean {
  return accessState(hasSeasonPass, enabled).fullAccess;
}

/** Checkout-link. Geeft null als het hek uit staat of de URL geen https-link is. */
export function checkoutUrl(enabled: boolean = POLAR_ENABLED, url: string = POLAR_CHECKOUT_URL): string | null {
  if (!enabled) return null;
  if (!/^https:\/\//.test(url)) return null;
  return url;
}

/** True als de pagina terugkomt van een geslaagde Polar-checkout (?checkout=success). */
export function isCheckoutSuccess(search: string): boolean {
  const q = search.startsWith("?") ? search.slice(1) : search;
  return new URLSearchParams(q).get("checkout") === "success";
}

export const CHECKOUT_SUCCESS_MESSAGE =
  "Bedankt voor je aankoop. Vul hieronder de licentiesleutel in die je per e-mail hebt ontvangen (begint met " + POLAR_LICENSE_PREFIX + ").";

export interface OpgeslagenPas {
  key: string;
  expires_at: string | null;
  checked_at: number;
}

export type ValidatieResultaat =
  | { ok: true; pas: OpgeslagenPas }
  | { ok: false; reden: "ongeldig" | "verlopen" | "netwerk" | "leeg" | "prefix"; melding: string };

export const MELDINGEN = {
  leeg: "Vul eerst je licentiesleutel in.",
  prefix: "Deze sleutel hoort niet bij de seizoenspas. Een sleutel voor de " + SEASON_PASS_LABEL + " begint met " + POLAR_LICENSE_PREFIX + ".",
  ongeldig: "Deze licentiesleutel is niet geldig. Controleer of je de sleutel volledig hebt overgenomen (begint met " + POLAR_LICENSE_PREFIX + ").",
  verlopen: "Deze seizoenspas is verlopen.",
  netwerk: "De licentiesleutel kon niet worden gecontroleerd. Controleer je internetverbinding en probeer het opnieuw.",
  ok: "Sleutel geactiveerd. Alle verkopen en de volledige export zijn nu beschikbaar.",
} as const;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function isVerlopen(expires_at: string | null | undefined, now: number = Date.now()): boolean {
  if (!expires_at) return false;
  const t = new Date(expires_at).getTime();
  if (Number.isNaN(t)) return false;
  return t <= now;
}

export function isGeldigeRespons(data: unknown, now: number = Date.now()): boolean {
  if (!data || typeof data !== "object") return false;
  const d = data as { status?: unknown; expires_at?: unknown };
  if (d.status !== "granted") return false;
  const exp = typeof d.expires_at === "string" ? d.expires_at : null;
  return !isVerlopen(exp, now);
}

/** Sleutels van andere producten in dezelfde Polar-organisatie (andere prefix) geven hier geen toegang. */
export function heeftJuistePrefix(key: string): boolean {
  return key.trim().toUpperCase().startsWith(POLAR_LICENSE_PREFIX);
}

export async function valideerSleutel(key: string, fetchFn: FetchLike = fetch, now: number = Date.now()): Promise<ValidatieResultaat> {
  const sleutel = (key ?? "").trim();
  if (!sleutel) return { ok: false, reden: "leeg", melding: MELDINGEN.leeg };
  if (!heeftJuistePrefix(sleutel)) return { ok: false, reden: "prefix", melding: MELDINGEN.prefix };
  let res: Response;
  try {
    res = await fetchFn(POLAR_VALIDATE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ key: sleutel, organization_id: POLAR_ORG_ID }),
    });
  } catch {
    return { ok: false, reden: "netwerk", melding: MELDINGEN.netwerk };
  }
  if (res.status === 404 || res.status === 403 || res.status === 422 || res.status === 400) {
    return { ok: false, reden: "ongeldig", melding: MELDINGEN.ongeldig };
  }
  if (!res.ok) return { ok: false, reden: "netwerk", melding: MELDINGEN.netwerk };
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return { ok: false, reden: "netwerk", melding: MELDINGEN.netwerk };
  }
  const d = (data ?? {}) as { status?: unknown; expires_at?: unknown };
  const exp = typeof d.expires_at === "string" ? d.expires_at : null;
  if (d.status === "granted" && isVerlopen(exp, now)) {
    return { ok: false, reden: "verlopen", melding: MELDINGEN.verlopen };
  }
  if (!isGeldigeRespons(data, now)) {
    return { ok: false, reden: "ongeldig", melding: MELDINGEN.ongeldig };
  }
  return { ok: true, pas: { key: sleutel, expires_at: exp, checked_at: now } };
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function veiligeStorage(s?: StorageLike): StorageLike | null {
  if (s) return s;
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function leesPas(storage?: StorageLike): OpgeslagenPas | null {
  const s = veiligeStorage(storage);
  if (!s) return null;
  try {
    const raw = s.getItem(LICENSE_STORAGE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<OpgeslagenPas>;
    if (!p || typeof p.key !== "string" || !p.key) return null;
    if (!heeftJuistePrefix(p.key)) return null;
    return { key: p.key, expires_at: typeof p.expires_at === "string" ? p.expires_at : null, checked_at: typeof p.checked_at === "number" ? p.checked_at : 0 };
  } catch {
    return null;
  }
}

export function bewaarPas(pas: OpgeslagenPas, storage?: StorageLike): void {
  const s = veiligeStorage(storage);
  try {
    s?.setItem(LICENSE_STORAGE_KEY, JSON.stringify(pas));
  } catch {
    /* opslag niet beschikbaar: pas geldt dan alleen voor deze sessie */
  }
}

export function wisPas(storage?: StorageLike): void {
  const s = veiligeStorage(storage);
  try {
    s?.removeItem(LICENSE_STORAGE_KEY);
  } catch {
    /* negeren */
  }
}

export function moetHervalideren(pas: OpgeslagenPas | null, now: number = Date.now()): boolean {
  if (!pas) return false;
  if (!pas.expires_at) return false;
  const t = new Date(pas.expires_at).getTime();
  if (Number.isNaN(t)) return false;
  return t - now <= REVALIDATE_WINDOW_MS;
}

export async function controleerOpgeslagenPas(
  storage?: StorageLike,
  fetchFn: FetchLike = fetch,
  now: number = Date.now(),
): Promise<OpgeslagenPas | null> {
  const pas = leesPas(storage);
  if (!pas) return null;
  if (!moetHervalideren(pas, now)) {
    if (isVerlopen(pas.expires_at, now)) {
      wisPas(storage);
      return null;
    }
    return pas;
  }
  const r = await valideerSleutel(pas.key, fetchFn, now);
  if (r.ok) {
    bewaarPas(r.pas, storage);
    return r.pas;
  }
  if (r.reden === "netwerk" && !isVerlopen(pas.expires_at, now)) return pas;
  wisPas(storage);
  return null;
}

export function pasLabel(pas: OpgeslagenPas): string {
  if (!pas.expires_at) return SEASON_PASS_LABEL + " actief";
  const d = new Date(pas.expires_at);
  if (Number.isNaN(d.getTime())) return SEASON_PASS_LABEL + " actief";
  const p = (n: number) => String(n).padStart(2, "0");
  return SEASON_PASS_LABEL + " actief t/m " + p(d.getDate()) + "-" + p(d.getMonth() + 1) + "-" + d.getFullYear();
}
