// Magic-link sign-in. No password. Uses the existing Supabase browser
// client (@/integrations/supabase/client) and shadcn/sonner UI already
// used by the upload page.
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";

export const Route = createFileRoute("/login")({
  // A signed-in user never needs the form.
  beforeLoad: async () => {
    const { data } = await supabase.auth.getSession();
    if (data.session) throw redirect({ to: "/dashboard" });
  },
  head: () => ({ meta: [{ title: "Sign in — Portfolio" }] }),
  component: LoginPage,
});

function LoginPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const clean = email.trim().toLowerCase();
    if (!clean.includes("@")) {
      toast.error("Enter a valid email address.");
      return;
    }
    setSending(true);
    try {
      // emailRedirectTo must be allowlisted in Supabase ->
      // Authentication -> Redirect URLs. window.location.origin keeps
      // local dev and production working with the same code.
      const { error } = await supabase.auth.signInWithOtp({
        email: clean,
        options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
      });
      if (error) throw error;
      setSent(true);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="mx-auto max-w-sm space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
        <p className="text-sm text-muted-foreground">
          We&apos;ll email you a sign-in link. No password to remember.
        </p>
      </div>
      {sent ? (
        <div className="rounded-md border border-border bg-card p-4 text-sm">
          Check your inbox for a sign-in link for <span className="font-mono">{email}</span>. The
          link expires after a short time — if it doesn&apos;t arrive, check spam and try again.
          <Button variant="outline" size="sm" className="mt-4" onClick={() => setSent(false)}>
            Use a different email
          </Button>
        </div>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <Button type="submit" className="w-full" disabled={sending}>
            {sending ? "Sending…" : "Email me a sign-in link"}
          </Button>
        </form>
      )}
      <p className="text-xs text-muted-foreground">
        Your portfolio is private to your account. If sign-ups are ever opened to others, each
        account still only sees its own data.
      </p>
    </div>
  );
}
