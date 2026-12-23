const eurFmt = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" });
const signedFmt = new Intl.NumberFormat("en-IE", {
  style: "currency",
  currency: "EUR",
  signDisplay: "exceptZero",
});

export const PLATFORM = {
  revolut: "Revolut",
  "crypto.com": "Crypto.com",
  bitpanda: "Bitpanda",
  young: "Young Platform",
} as const;

export const eur = (n: number) => eurFmt.format(n);
export const signedEur = (n: number) => signedFmt.format(n);
export const pct = (n: number) => `${n > 0 ? "+" : ""}${n.toFixed(1)}%`;
export const qty = (n: number) =>
  new Intl.NumberFormat("en-IE", { maximumSignificantDigits: 6 }).format(n);
/** Unit prices: enough digits for coins worth fractions of a cent. */
export const unitPrice = (n: number) =>
  n >= 1 ? eur(n) : `€${new Intl.NumberFormat("en-IE", { maximumSignificantDigits: 4 }).format(n)}`;
export const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-IE", { day: "numeric", month: "short", year: "numeric" });
export const time = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IE", { hour: "2-digit", minute: "2-digit" });
export const tone = (n: number | null) =>
  n == null || Math.abs(n) < 0.005 ? "" : n > 0 ? "text-emerald-400" : "text-rose-400";
