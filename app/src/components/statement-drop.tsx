import { useQueryClient } from "@tanstack/react-query";
import { FileUp } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { uploadStatement } from "@/lib/api/portfolio.functions";
import { PLATFORM } from "@/lib/format";
import { readFileRows } from "@/lib/read-file";
import { cn } from "@/lib/utils";

type Result = { file: string; ok: boolean; message: string };

/** Drop zone for statements: works out the platform, stores the file, reports what happened to each. */
export function StatementDrop() {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [pending, setPending] = useState(0);
  const busy = pending > 0;
  // Files dropped while others are being read wait for their turn.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const [results, setResults] = useState<Result[]>([]);

  function add(files: File[]) {
    if (!files.length) return;
    if (!busy) setResults([]);
    setPending((n) => n + 1);
    queue.current = queue.current.then(() => store(files)).finally(() => setPending((n) => n - 1));
  }

  async function store(files: File[]) {
    const done: Result[] = [];
    for (const f of files) {
      try {
        const rows = await readFileRows(f);
        const r = await uploadStatement({ data: { fileName: f.name, rows } });
        done.push({
          file: f.name,
          ok: true,
          message:
            r.added === 0
              ? `${PLATFORM[r.source]}: nothing new, every transaction was already here.`
              : `${PLATFORM[r.source]}: ${r.added} transactions added` +
                (r.skipped ? `, ${r.skipped} already here.` : "."),
        });
      } catch (e) {
        const message = (e as Error).message;
        done.push({ file: f.name, ok: false, message });
        // From the start screen the dashboard may take over at once, and this list with it.
        toast.error(`${f.name}: ${message}`, { duration: 15_000 });
      }
    }
    setResults((before) => [...before, ...done]);
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  }

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          add(Array.from(e.dataTransfer.files));
        }}
        className={cn(
          "flex w-full flex-col items-center gap-2 rounded-xl border border-dashed border-muted-foreground/40 bg-card px-6 py-10 text-center transition-colors",
          "hover:border-primary focus-visible:outline-2 focus-visible:outline-ring",
          over && "border-primary bg-accent",
        )}
      >
        <FileUp className="h-6 w-6 text-muted-foreground" aria-hidden />
        <span className="font-medium">
          {busy ? "Reading…" : "Drop your statements here, or click to choose"}
        </span>
        <span className="text-sm text-muted-foreground">
          Revolut, Crypto.com, Bitpanda and Young Platform, as many files as you like
        </span>
      </button>
      <input
        ref={input}
        type="file"
        multiple
        accept=".csv,.xlsx,.xls"
        className="hidden"
        aria-label="Statements"
        onChange={(e) => {
          add(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <ul className="space-y-1 text-sm" aria-live="polite">
        {results.map((r, i) => (
          <li key={`${i}-${r.file}`} className={r.ok ? "text-muted-foreground" : "text-rose-400"}>
            <span className="break-all font-medium text-foreground">{r.file}</span> {r.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ExportHelp() {
  return (
    <div className="grid gap-6 text-sm text-muted-foreground sm:grid-cols-2">
      <div>
        <h3 className="mb-1 font-medium text-foreground">Revolut</h3>
        <p>
          Export the account statement of your trading (Invest) account, in Excel format, from the
          day you opened it to today.
        </p>
      </div>
      <div>
        <h3 className="mb-1 font-medium text-foreground">Crypto.com</h3>
        <p>
          In the app, export the transaction history of the Crypto Wallet, as Excel or CSV. One
          export covers 3 years at most, so make one for each 3-year stretch, back to your first
          transaction, and drop them all here. You only do this once: later, the latest period is
          enough.
        </p>
      </div>
      <div>
        <h3 className="mb-1 font-medium text-foreground">Bitpanda</h3>
        <p>
          Export your transaction history as CSV, for the whole period. Coins and metals are read.
          The lines with your name, date of birth and email are not stored.
        </p>
      </div>
      <div>
        <h3 className="mb-1 font-medium text-foreground">Young Platform</h3>
        <p>
          From a computer, open Tax, then Transaction Report, and choose the orders only (buy, sell,
          swap). The CSV comes by email. It does not list deposits, so euros left on the account are
          not counted.
        </p>
      </div>
    </div>
  );
}
