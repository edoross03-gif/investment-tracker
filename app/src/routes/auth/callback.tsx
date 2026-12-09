// Magic-link landing page. supabase-js v2 uses the PKCE flow by default,
// so the link arrives with ?code=... and this page must exchange it for
// a session before redirecting. Without this route the user clicks the
// link and still looks logged out.
// Add `<site>/auth/callback` to Supabase -> Authentication -> Redirect URLs.
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/auth/callback")({
  component: AuthCallbackPage,
});

function AuthCallbackPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const params = new URLSearchParams(window.location.search);
      const code = params.get("code");
      if (!code) {
        // Older / implicit-flow links carry the tokens in the URL hash
        // instead; supabase-js picks those up automatically on load.
        // If there is already a session, go straight to the dashboard.
        const { data } = await supabase.auth.getSession();
        if (data.session) {
          navigate({ to: "/dashboard" });
          return;
        }
        setError("This sign-in link is missing its code. Request a new one.");
        return;
      }
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) {
        setError(error.message);
        return;
      }
      navigate({ to: "/dashboard" });
    })();
  }, [navigate]);

  if (error) {
    return (
      <div className="mx-auto max-w-sm space-y-4">
        <h1 className="text-xl font-semibold">Sign-in link didn&apos;t work</h1>
        <p className="text-sm text-muted-foreground">{error}</p>
        <p className="text-sm text-muted-foreground">
          Links expire and can only be used once. Request a fresh one from the sign-in page.
        </p>
        <a href="/login" className="text-sm text-primary hover:underline">
          Back to sign in
        </a>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-sm">
      <p className="text-sm text-muted-foreground">Signing you in…</p>
    </div>
  );
}
