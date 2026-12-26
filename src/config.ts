/**
 * Configuratie BE Meerwaardebelasting, aanslagjaar 2027 (inkomstenjaar 2026).
 * Bron: RL-BE-MEERWAARDE-REGELS-20261225.md (wet 6 april 2026, FOD, circulaire 2026/C/74).
 * Polar-betaalhek: alleen placeholders voor fase 2. Geen checkout-URL en geen sleutel in fase 1.
 */

export const TAX_YEAR = 2026;
export const ASSESSMENT_YEAR = 2027;

/** Tarief restcategorie (art. 90, 9°, c), zonder gemeentelijke opcentiemen. */
export const TAX_RATE = 0.1;

/** Geïndexeerde basisvrijstelling AJ 2027, per persoon. */
export const EXEMPTION_PER_PERSON_EUR = 10_000;

/** Meerwaarden gerealiseerd vanaf deze datum vallen onder de belasting. */
export const TAX_START_DATE = "2026-01-01";

/** Fotomoment: waarde op 31-12-2025 is de aanschaffingswaarde van stukken van vóór 2026. */
export const SNAPSHOT_DATE = "2025-12-31";

/** Laatste dag van het inkomstenjaar 2026. */
export const TAX_YEAR_END_DATE = "2026-12-31";

/** Hogere historische aankoopprijs alleen voor overdrachten tot en met 31-12-2030. */
export const HISTORICAL_PRICE_LAST_DATE = "2030-12-31";

/** Drempel aanmerkelijk belang (art. 90, 9°, b). Alleen waarschuwing, niet berekend. */
export const SUBSTANTIAL_INTEREST_THRESHOLD_PCT = 20;

export type PersonCount = 1 | 2;

export const DEFAULT_PERSONS: PersonCount = 1;

/**
 * Fase 2: Polar-betaalhek, zelfde opzet als PeppolBundelaar.
 * Live sinds 26-12-2026. Publieke waarden, geen geheimen.
 */
export const POLAR_PAYWALL_ENABLED = true;
export const POLAR_ORG_ID = "1f64caf9-801d-48aa-8a4c-fc579801d8b1";
export const POLAR_CHECKOUT_SEASON_URL = "https://buy.polar.sh/polar_cl_9m5cFjt40BYEWJfxlzkm3ZbzOtuYNxbt1KOT83lNqdD";
export const FREE_BROKER_LIMIT = 1;
