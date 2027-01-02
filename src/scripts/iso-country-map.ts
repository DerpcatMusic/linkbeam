// Complete ISO-3166-1 numeric <-> alpha-2 map for all 177 Natural Earth 110m features
// plus small territories & micro-states for real-world Cloudflare geo telemetry.

export interface CountryMeta {
  alpha2: string;
  name: string;
}

/** All 174 ISO-3166-1 numeric codes present in world-atlas/countries-110m.json */
export const ISO_NUMERIC_TO_COUNTRY: Record<string, CountryMeta> = {
  "004": { alpha2: "AF", name: "Afghanistan" },
  "008": { alpha2: "AL", name: "Albania" },
  "010": { alpha2: "AQ", name: "Antarctica" },
  "012": { alpha2: "DZ", name: "Algeria" },
  "024": { alpha2: "AO", name: "Angola" },
  "031": { alpha2: "AZ", name: "Azerbaijan" },
  "032": { alpha2: "AR", name: "Argentina" },
  "036": { alpha2: "AU", name: "Australia" },
  "040": { alpha2: "AT", name: "Austria" },
  "044": { alpha2: "BS", name: "Bahamas" },
  "050": { alpha2: "BD", name: "Bangladesh" },
  "051": { alpha2: "AM", name: "Armenia" },
  "056": { alpha2: "BE", name: "Belgium" },
  "064": { alpha2: "BT", name: "Bhutan" },
  "068": { alpha2: "BO", name: "Bolivia" },
  "070": { alpha2: "BA", name: "Bosnia and Herzegovina" },
  "072": { alpha2: "BW", name: "Botswana" },
  "076": { alpha2: "BR", name: "Brazil" },
  "084": { alpha2: "BZ", name: "Belize" },
  "090": { alpha2: "SB", name: "Solomon Islands" },
  "096": { alpha2: "BN", name: "Brunei" },
  "100": { alpha2: "BG", name: "Bulgaria" },
  "104": { alpha2: "MM", name: "Myanmar" },
  "108": { alpha2: "BI", name: "Burundi" },
  "112": { alpha2: "BY", name: "Belarus" },
  "116": { alpha2: "KH", name: "Cambodia" },
  "120": { alpha2: "CM", name: "Cameroon" },
  "124": { alpha2: "CA", name: "Canada" },
  "140": { alpha2: "CF", name: "Central African Republic" },
  "144": { alpha2: "LK", name: "Sri Lanka" },
  "148": { alpha2: "TD", name: "Chad" },
  "152": { alpha2: "CL", name: "Chile" },
  "156": { alpha2: "CN", name: "China" },
  "158": { alpha2: "TW", name: "Taiwan" },
  "170": { alpha2: "CO", name: "Colombia" },
  "178": { alpha2: "CG", name: "Republic of the Congo" },
  "180": { alpha2: "CD", name: "DR Congo" },
  "188": { alpha2: "CR", name: "Costa Rica" },
  "191": { alpha2: "HR", name: "Croatia" },
  "192": { alpha2: "CU", name: "Cuba" },
  "196": { alpha2: "CY", name: "Cyprus" },
  "203": { alpha2: "CZ", name: "Czechia" },
  "204": { alpha2: "BJ", name: "Benin" },
  "208": { alpha2: "DK", name: "Denmark" },
  "214": { alpha2: "DO", name: "Dominican Republic" },
  "218": { alpha2: "EC", name: "Ecuador" },
  "222": { alpha2: "SV", name: "El Salvador" },
  "226": { alpha2: "GQ", name: "Equatorial Guinea" },
  "231": { alpha2: "ET", name: "Ethiopia" },
  "232": { alpha2: "ER", name: "Eritrea" },
  "233": { alpha2: "EE", name: "Estonia" },
  "238": { alpha2: "FK", name: "Falkland Islands" },
  "242": { alpha2: "FJ", name: "Fiji" },
  "246": { alpha2: "FI", name: "Finland" },
  "250": { alpha2: "FR", name: "France" },
  "260": { alpha2: "TF", name: "French Southern Territories" },
  "262": { alpha2: "DJ", name: "Djibouti" },
  "266": { alpha2: "GA", name: "Gabon" },
  "268": { alpha2: "GE", name: "Georgia" },
  "270": { alpha2: "GM", name: "Gambia" },
  "275": { alpha2: "PS", name: "Palestine" },
  "276": { alpha2: "DE", name: "Germany" },
  "288": { alpha2: "GH", name: "Ghana" },
  "300": { alpha2: "GR", name: "Greece" },
  "304": { alpha2: "GL", name: "Greenland" },
  "320": { alpha2: "GT", name: "Guatemala" },
  "324": { alpha2: "GN", name: "Guinea" },
  "328": { alpha2: "GY", name: "Guyana" },
  "332": { alpha2: "HT", name: "Haiti" },
  "340": { alpha2: "HN", name: "Honduras" },
  "348": { alpha2: "HU", name: "Hungary" },
  "352": { alpha2: "IS", name: "Iceland" },
  "356": { alpha2: "IN", name: "India" },
  "360": { alpha2: "ID", name: "Indonesia" },
  "364": { alpha2: "IR", name: "Iran" },
  "368": { alpha2: "IQ", name: "Iraq" },
  "372": { alpha2: "IE", name: "Ireland" },
  "376": { alpha2: "IL", name: "Israel" },
  "380": { alpha2: "IT", name: "Italy" },
  "384": { alpha2: "CI", name: "Côte d'Ivoire" },
  "388": { alpha2: "JM", name: "Jamaica" },
  "392": { alpha2: "JP", name: "Japan" },
  "398": { alpha2: "KZ", name: "Kazakhstan" },
  "400": { alpha2: "JO", name: "Jordan" },
  "404": { alpha2: "KE", name: "Kenya" },
  "408": { alpha2: "KP", name: "North Korea" },
  "410": { alpha2: "KR", name: "South Korea" },
  "414": { alpha2: "KW", name: "Kuwait" },
  "417": { alpha2: "KG", name: "Kyrgyzstan" },
  "418": { alpha2: "LA", name: "Laos" },
  "422": { alpha2: "LB", name: "Lebanon" },
  "426": { alpha2: "LS", name: "Lesotho" },
  "428": { alpha2: "LV", name: "Latvia" },
  "430": { alpha2: "LR", name: "Liberia" },
  "434": { alpha2: "LY", name: "Libya" },
  "440": { alpha2: "LT", name: "Lithuania" },
  "442": { alpha2: "LU", name: "Luxembourg" },
  "450": { alpha2: "MG", name: "Madagascar" },
  "454": { alpha2: "MW", name: "Malawi" },
  "458": { alpha2: "MY", name: "Malaysia" },
  "466": { alpha2: "ML", name: "Mali" },
  "478": { alpha2: "MR", name: "Mauritania" },
  "484": { alpha2: "MX", name: "Mexico" },
  "496": { alpha2: "MN", name: "Mongolia" },
  "498": { alpha2: "MD", name: "Moldova" },
  "499": { alpha2: "ME", name: "Montenegro" },
  "504": { alpha2: "MA", name: "Morocco" },
  "508": { alpha2: "MZ", name: "Mozambique" },
  "512": { alpha2: "OM", name: "Oman" },
  "516": { alpha2: "NA", name: "Namibia" },
  "524": { alpha2: "NP", name: "Nepal" },
  "528": { alpha2: "NL", name: "Netherlands" },
  "540": { alpha2: "NC", name: "New Caledonia" },
  "548": { alpha2: "VU", name: "Vanuatu" },
  "554": { alpha2: "NZ", name: "New Zealand" },
  "558": { alpha2: "NI", name: "Nicaragua" },
  "562": { alpha2: "NE", name: "Niger" },
  "566": { alpha2: "NG", name: "Nigeria" },
  "578": { alpha2: "NO", name: "Norway" },
  "586": { alpha2: "PK", name: "Pakistan" },
  "591": { alpha2: "PA", name: "Panama" },
  "598": { alpha2: "PG", name: "Papua New Guinea" },
  "600": { alpha2: "PY", name: "Paraguay" },
  "604": { alpha2: "PE", name: "Peru" },
  "608": { alpha2: "PH", name: "Philippines" },
  "616": { alpha2: "PL", name: "Poland" },
  "620": { alpha2: "PT", name: "Portugal" },
  "624": { alpha2: "GW", name: "Guinea-Bissau" },
  "626": { alpha2: "TL", name: "Timor-Leste" },
  "630": { alpha2: "PR", name: "Puerto Rico" },
  "634": { alpha2: "QA", name: "Qatar" },
  "642": { alpha2: "RO", name: "Romania" },
  "643": { alpha2: "RU", name: "Russia" },
  "646": { alpha2: "RW", name: "Rwanda" },
  "682": { alpha2: "SA", name: "Saudi Arabia" },
  "686": { alpha2: "SN", name: "Senegal" },
  "688": { alpha2: "RS", name: "Serbia" },
  "694": { alpha2: "SL", name: "Sierra Leone" },
  "703": { alpha2: "SK", name: "Slovakia" },
  "704": { alpha2: "VN", name: "Vietnam" },
  "705": { alpha2: "SI", name: "Slovenia" },
  "706": { alpha2: "SO", name: "Somalia" },
  "710": { alpha2: "ZA", name: "South Africa" },
  "716": { alpha2: "ZW", name: "Zimbabwe" },
  "724": { alpha2: "ES", name: "Spain" },
  "728": { alpha2: "SS", name: "South Sudan" },
  "729": { alpha2: "SD", name: "Sudan" },
  "732": { alpha2: "EH", name: "Western Sahara" },
  "740": { alpha2: "SR", name: "Suriname" },
  "748": { alpha2: "SZ", name: "Eswatini" },
  "752": { alpha2: "SE", name: "Sweden" },
  "756": { alpha2: "CH", name: "Switzerland" },
  "760": { alpha2: "SY", name: "Syria" },
  "762": { alpha2: "TJ", name: "Tajikistan" },
  "764": { alpha2: "TH", name: "Thailand" },
  "768": { alpha2: "TG", name: "Togo" },
  "780": { alpha2: "TT", name: "Trinidad and Tobago" },
  "784": { alpha2: "AE", name: "United Arab Emirates" },
  "788": { alpha2: "TN", name: "Tunisia" },
  "792": { alpha2: "TR", name: "Turkey" },
  "795": { alpha2: "TM", name: "Turkmenistan" },
  "800": { alpha2: "UG", name: "Uganda" },
  "804": { alpha2: "UA", name: "Ukraine" },
  "807": { alpha2: "MK", name: "North Macedonia" },
  "818": { alpha2: "EG", name: "Egypt" },
  "826": { alpha2: "GB", name: "United Kingdom" },
  "834": { alpha2: "TZ", name: "Tanzania" },
  "840": { alpha2: "US", name: "United States" },
  "854": { alpha2: "BF", name: "Burkina Faso" },
  "858": { alpha2: "UY", name: "Uruguay" },
  "860": { alpha2: "UZ", name: "Uzbekistan" },
  "862": { alpha2: "VE", name: "Venezuela" },
  "887": { alpha2: "YE", name: "Yemen" },
  "894": { alpha2: "ZM", name: "Zambia" }
};

/** Fallback resolution for the 3 Natural Earth 110m geometries without numeric ISO IDs */
const UNNUMBERED_FEATURE_BY_NAME: Record<string, CountryMeta> = {
  "kosovo": { alpha2: "XK", name: "Kosovo" },
  "n. cyprus": { alpha2: "CY", name: "Cyprus" },
  "somaliland": { alpha2: "SO", name: "Somalia" }
};

/** Micro-states & territories omitted from 110m scale polygons, with [lon, lat] for real map plotting */
export const MICROSTATE_COORDS: Record<string, { name: string; lon: number; lat: number }> = {
  SG: { name: "Singapore", lon: 103.8198, lat: 1.3521 },
  HK: { name: "Hong Kong", lon: 114.1694, lat: 22.3193 },
  MO: { name: "Macao", lon: 113.5439, lat: 22.1987 },
  MT: { name: "Malta", lon: 14.3754, lat: 35.9375 },
  BH: { name: "Bahrain", lon: 50.5577, lat: 26.0667 },
  MV: { name: "Maldives", lon: 73.2207, lat: 3.2028 },
  MU: { name: "Mauritius", lon: 57.5522, lat: -20.3484 },
  BB: { name: "Barbados", lon: -59.5432, lat: 13.1939 },
  BM: { name: "Bermuda", lon: -64.7505, lat: 32.3078 },
  CW: { name: "Curaçao", lon: -68.99, lat: 12.1696 },
  AW: { name: "Aruba", lon: -69.9683, lat: 12.5211 },
  KY: { name: "Cayman Islands", lon: -81.2546, lat: 19.3133 },
  GU: { name: "Guam", lon: 144.7937, lat: 13.4443 },
  VI: { name: "U.S. Virgin Islands", lon: -64.8963, lat: 18.3358 },
  AD: { name: "Andorra", lon: 1.5218, lat: 42.5063 },
  LI: { name: "Liechtenstein", lon: 9.5554, lat: 47.166 },
  MC: { name: "Monaco", lon: 7.4128, lat: 43.7384 },
  SM: { name: "San Marino", lon: 12.4578, lat: 43.9424 },
  RE: { name: "Réunion", lon: 55.5364, lat: -21.1151 },
  MQ: { name: "Martinique", lon: -61.0242, lat: 14.6415 },
  GP: { name: "Guadeloupe", lon: -61.551, lat: 16.265 },
  GF: { name: "French Guiana", lon: -53.1258, lat: 3.9339 },
  SC: { name: "Seychelles", lon: 55.492, lat: -4.6796 },
  LC: { name: "Saint Lucia", lon: -60.9789, lat: 13.9094 },
  GD: { name: "Grenada", lon: -61.679, lat: 12.1165 },
  AG: { name: "Antigua and Barbuda", lon: -61.7964, lat: 17.0608 },
  FO: { name: "Faroe Islands", lon: -6.9118, lat: 61.8926 },
  GI: { name: "Gibraltar", lon: -5.3536, lat: 36.1408 },
  PF: { name: "French Polynesia", lon: -149.4068, lat: -17.6797 },
  CV: { name: "Cabo Verde", lon: -23.6052, lat: 15.1201 }
};

/** Reverse lookup: ISO alpha-2 -> human-readable country name */
export const ALPHA2_TO_COUNTRY_NAME: Record<string, string> = (() => {
  const map: Record<string, string> = { XK: "Kosovo" };
  for (const meta of Object.values(ISO_NUMERIC_TO_COUNTRY)) {
    map[meta.alpha2] = meta.name;
  }
  for (const [code, info] of Object.entries(MICROSTATE_COORDS)) {
    if (!map[code]) map[code] = info.name;
  }
  return map;
})();

/** Reverse lookup: ISO alpha-2 -> ISO numeric string (for countries present in 110m) */
export const ALPHA2_TO_ISO_NUMERIC: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const [num, meta] of Object.entries(ISO_NUMERIC_TO_COUNTRY)) {
    map[meta.alpha2] = num;
  }
  return map;
})();

/** Resolve a Natural Earth feature's numeric ID + properties.name into { alpha2, name } */
export function resolveWorldFeatureCountry(
  rawId: string | number | undefined | null,
  propName?: string
): CountryMeta {
  if (rawId !== undefined && rawId !== null && String(rawId).trim() !== "") {
    const padded = String(rawId).trim().padStart(3, "0");
    const found = ISO_NUMERIC_TO_COUNTRY[padded];
    if (found) return found;
  }
  if (propName) {
    const byName = UNNUMBERED_FEATURE_BY_NAME[propName.trim().toLowerCase()];
    if (byName) return byName;
  }
  return { alpha2: "", name: propName || "Unknown" };
}

/** Convert ISO 3166-1 alpha-2 country code to its regional indicator flag emoji */
export function countryFlag(alpha2: string): string {
  const code = (alpha2 || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return "🌐";
  const base = 0x1f1e6;
  return String.fromCodePoint(base + (code.charCodeAt(0) - 65), base + (code.charCodeAt(1) - 65));
}

export function getCountryName(alpha2: string): string {
  const code = (alpha2 || "").trim().toUpperCase();
  return ALPHA2_TO_COUNTRY_NAME[code] || code || "Unknown";
}

export function formatCountryName(alpha2: string): string {
  const code = (alpha2 || "").trim().toUpperCase();
  if (!code) return "Unknown";
  const name = ALPHA2_TO_COUNTRY_NAME[code];
  return name ? `${name} (${code})` : code;
}

export function formatCountryWithFlag(alpha2: string): string {
  const code = (alpha2 || "").trim().toUpperCase();
  if (!code) return "🌐 Unknown";
  return `${countryFlag(code)} ${getCountryName(code)}`;
}
