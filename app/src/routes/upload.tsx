import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";

import { ExportHelp, StatementDrop } from "@/components/statement-drop";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { deleteStatement } from "@/lib/api/portfolio.functions";
import { day, PLATFORM } from "@/lib/format";
import { coverage, type UploadInfo } from "@/lib/portfolio";
import { useDashboard } from "@/lib/use-dashboard";

export const Route = createFileRoute("/upload")({
  head: () => ({ meta: [{ title: "Statements · Portfolio" }] }),
  component: StatementsPage,
});

function StatementsPage() {
  const queryClient = useQueryClient();
  const { data, error } = useDashboard();
  const uploads = data?.uploads ?? [];

  async function remove(u: UploadInfo) {
    if (!window.confirm(`Remove ${u.fileName} from the tracker? You can add the file again later.`))
      return;
    try {
      await deleteStatement({ data: { id: u.id } });
      await queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Statements</h1>
        <p className="mt-1 max-w-prose text-sm text-muted-foreground">
          Add new exports whenever you like. Transactions that are already here are skipped.
          Everything stays in a file on this computer.
        </p>
      </div>

      {error && <p className="text-sm text-rose-400">{error.message}</p>}
      <StatementDrop />

      {uploads.length > 0 && (
        <ul className="space-y-3 text-sm">
          {coverage(uploads).map((c) => (
            <li key={c.source}>
              <span className="font-medium">{PLATFORM[c.source]}</span>: transactions from{" "}
              {day(c.from)} to {day(c.to)}.
              {c.gaps.map((g) => (
                <p key={g.from} className="mt-0.5 max-w-prose text-muted-foreground">
                  Nothing between {day(g.from)} and {day(g.to)}, where one file ends and the next
                  begins. If you did trade in those days, export that period too.
                </p>
              ))}
            </li>
          ))}
        </ul>
      )}

      {uploads.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Platform</TableHead>
                <TableHead>File</TableHead>
                <TableHead>Period covered</TableHead>
                <TableHead className="text-right">Transactions</TableHead>
                <TableHead className="w-12" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {uploads.map((u) => (
                <TableRow key={u.id}>
                  <TableCell>{PLATFORM[u.source]}</TableCell>
                  <TableCell className="max-w-xs truncate text-muted-foreground" title={u.fileName}>
                    {u.fileName}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {day(u.from)} to {day(u.to)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{u.rows}</TableCell>
                  <TableCell>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove ${u.fileName}`}
                      onClick={() => remove(u)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <ExportHelp />
    </div>
  );
}
