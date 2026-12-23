import { DATE_COLUMN, excelTimestamp, skipPreamble, type Row } from "./parsers";

/** Reads one statement file, in the browser, into rows keyed by column header. */
export async function readFileRows(file: File): Promise<Row[]> {
  const name = file.name.toLowerCase();
  let raw: Record<string, unknown>[];
  if (name.endsWith(".csv")) {
    const Papa = (await import("papaparse")).default;
    raw = Papa.parse<Record<string, unknown>>(
      skipPreamble((await file.text()).replace(/^\uFEFF/, "")),
      {
        header: true,
        skipEmptyLines: true,
      },
    ).data;
  } else if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
    const XLSX = await import("xlsx");
    const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
    raw = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "" });
  } else if (name.endsWith(".pdf")) {
    throw new Error("PDF statements cannot be read. Export it again as Excel or CSV.");
  } else {
    throw new Error("Only .xlsx and .csv files are supported.");
  }
  const time = DATE_COLUMN["crypto.com"];
  return raw.map((r) => {
    const row: Row = Object.fromEntries(
      Object.entries(r).map(([k, v]) => [k.trim(), String(v ?? "").trim()]),
    );
    if (time in row) row[time] = excelTimestamp(row[time]);
    return row;
  });
}
