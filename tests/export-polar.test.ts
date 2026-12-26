import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { calculate } from "../src/engine";
import { loadFile, guessMapping, parseGeneric } from "../src/parsers/index";
import { buildReportCsv, FX_LABEL } from "../src/export";
import {
  accessState,
  bewaarPas,
  canExportFullReport,
  CHECKOUT_SUCCESS_MESSAGE,
  checkoutUrl,
  controleerOpgeslagenPas,
  isCheckoutSuccess,
  leesPas,
  LICENSE_STORAGE_KEY,
  MELDINGEN,
  POLAR_CHECKOUT_URL,
  POLAR_ENABLED,
  POLAR_LICENSE_PREFIX,
  POLAR_ORG_ID,
  POLAR_VALIDATE_URL,
  valideerSleutel,
  visibleSaleCount,
  wisPas,
  type OpgeslagenPas,
} from "../src/lib/polar";

const NU = Date.parse("2026-12-26T08:00:00Z");
const DAG = 24 * 60 * 60 * 1000;

function geheugenOpslag() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

function mockFetch(status: number, body: unknown, spy?: { calls: { url: string; init?: RequestInit }[] }) {
  return async (url: string, init?: RequestInit) => {
    spy?.calls.push({ url, init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
}

describe("CSV-rapport", () => {
  it("heeft BOM, puntkomma's, samenvatting, disclaimer en koerslabel", async () => {
    const bytes = new Uint8Array(readFileSync(resolve(__dirname, "../public/samples/gecombineerd-scenario-voorbeeld.csv")));
    const l = await loadFile("c.csv", bytes);
    const r = parseGeneric(l.table, guessMapping(l.table), "c.csv", "Mijn rekening");
    const s = calculate({ transactions: r.transactions, openings: r.openings });
    const csv = buildReportCsv(s, {
      names: new Map(r.transactions.map((t) => [t.isin, t.name ?? ""])),
      txById: new Map(r.transactions.map((t) => [t.id ?? "", t])),
      personsLabel: "Individueel (€ 10.000)",
    });
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain("Geschatte belasting (10%);516,50");
    expect(csv).toContain(FX_LABEL);
    expect(csv).toContain("Disclaimer");
    expect(csv).toContain("historische gemiddelde aankoopprijs");
    expect(csv.split("\r\n").length).toBeGreaterThan(12);
  });
});

describe("Polar live betaalhek", () => {
  it("staat aan met de publieke organisatie, checkout en prefix", () => {
    expect(POLAR_ENABLED).toBe(true);
    expect(POLAR_ORG_ID).toBe("1f64caf9-801d-48aa-8a4c-fc579801d8b1");
    expect(POLAR_CHECKOUT_URL).toBe("https://buy.polar.sh/polar_cl_9m5cFjt40BYEWJfxlzkm3ZbzOtuYNxbt1KOT83lNqdD");
    expect(POLAR_VALIDATE_URL).toBe("https://api.polar.sh/v1/customer-portal/license-keys/validate");
    expect(POLAR_LICENSE_PREFIX).toBe("MEERWAARDE-27");
    expect(checkoutUrl()).toBe(POLAR_CHECKOUT_URL);
    expect(checkoutUrl(false)).toBeNull();
  });

  it("gratis basis toont t/m 3 verkopen en blokkeert de volledige export zonder pas", () => {
    expect(visibleSaleCount(2, false)).toBe(2);
    expect(visibleSaleCount(3, false)).toBe(3);
    expect(visibleSaleCount(10, false)).toBe(3);
    expect(visibleSaleCount(10, true)).toBe(10);
    expect(canExportFullReport(false)).toBe(false);
    expect(canExportFullReport(true)).toBe(true);
    expect(accessState(false).paywallActive).toBe(true);
    expect(accessState(true).fullAccess).toBe(true);
  });

  it("herkent ?checkout=success", () => {
    expect(isCheckoutSuccess("?checkout=success")).toBe(true);
    expect(isCheckoutSuccess("checkout=success")).toBe(true);
    expect(isCheckoutSuccess("?checkout=cancel")).toBe(false);
    expect(isCheckoutSuccess("")).toBe(false);
    expect(CHECKOUT_SUCCESS_MESSAGE).toMatch(/licentiesleutel/);
    expect(CHECKOUT_SUCCESS_MESSAGE).toContain("MEERWAARDE-27");
  });
});

describe("Polar-validatie (mock)", () => {
  it("stuurt POST met key en organization_id", async () => {
    const spy = { calls: [] as { url: string; init?: RequestInit }[] };
    const r = await valideerSleutel("  MEERWAARDE-27-TEST  ", mockFetch(200, { status: "granted", expires_at: null }, spy), NU);
    expect(r.ok).toBe(true);
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0].url).toBe(POLAR_VALIDATE_URL);
    expect(spy.calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(spy.calls[0].init?.body))).toEqual({ key: "MEERWAARDE-27-TEST", organization_id: POLAR_ORG_ID });
  });

  it("weigert een sleutel met een andere prefix zonder Polar aan te roepen", async () => {
    const spy = { calls: [] as { url: string; init?: RequestInit }[] };
    const r = await valideerSleutel("PEPPOL-1Y-ABC", mockFetch(200, { status: "granted" }, spy), NU);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reden).toBe("prefix");
    expect(spy.calls).toHaveLength(0);
  });

  it("lege sleutel wordt niet verstuurd", async () => {
    const spy = { calls: [] as { url: string; init?: RequestInit }[] };
    const r = await valideerSleutel("   ", mockFetch(200, { status: "granted" }, spy), NU);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reden).toBe("leeg");
    expect(spy.calls).toHaveLength(0);
  });

  it("HTTP 404 is ongeldig", async () => {
    const r = await valideerSleutel("MEERWAARDE-27-NEE", mockFetch(404, { detail: "Not found" }), NU);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reden).toBe("ongeldig");
      expect(r.melding).toBe(MELDINGEN.ongeldig);
    }
  });

  it("verlopen pas is ongeldig", async () => {
    const exp = new Date(NU - DAG).toISOString();
    const r = await valideerSleutel("MEERWAARDE-27-OUD", mockFetch(200, { status: "granted", expires_at: exp }), NU);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reden).toBe("verlopen");
  });

  it("netwerkfout geeft een Nederlandse melding", async () => {
    const r = await valideerSleutel("MEERWAARDE-27-X", async () => { throw new TypeError("Failed to fetch"); }, NU);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.melding).toMatch(/internetverbinding/);
  });
});

describe("localStorage", () => {
  it("bewaart en wist de pas", () => {
    const opslag = geheugenOpslag();
    const p: OpgeslagenPas = { key: "MEERWAARDE-27-ABC", expires_at: null, checked_at: NU };
    bewaarPas(p, opslag);
    expect(opslag.getItem(LICENSE_STORAGE_KEY)).toBeTruthy();
    expect(leesPas(opslag)).toEqual(p);
    wisPas(opslag);
    expect(leesPas(opslag)).toBeNull();
  });

  it("negeert een opgeslagen sleutel met andere prefix", () => {
    const opslag = geheugenOpslag();
    opslag.setItem(LICENSE_STORAGE_KEY, JSON.stringify({ key: "PEPPOL-1Y-X", expires_at: null, checked_at: NU }));
    expect(leesPas(opslag)).toBeNull();
  });

  it("geldige opgeslagen pas zonder einddatum blijft geldig zonder netwerk", async () => {
    const opslag = geheugenOpslag();
    bewaarPas({ key: "MEERWAARDE-27-ABC", expires_at: null, checked_at: NU }, opslag);
    const spy = { calls: [] as { url: string; init?: RequestInit }[] };
    const p = await controleerOpgeslagenPas(opslag, mockFetch(200, {}, spy), NU);
    expect(p?.key).toBe("MEERWAARDE-27-ABC");
    expect(spy.calls).toHaveLength(0);
  });
});
