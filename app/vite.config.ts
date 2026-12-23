// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - tanstackStart, viteReact, tailwindcss, tsConfigPaths, nitro (build-only using cloudflare as a default target),
//     componentTagger (dev-only), VITE_* env injection, @ path alias, React/TanStack dedupe,
//     error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

export default defineConfig({
  // Only this computer can open the app: it shows real holdings and has no sign-in.
  // (The Lovable default listens on the whole local network.)
  vite: {
    server: { host: "127.0.0.1" },
    // Bundled at start-up. Found later, they are re-bundled while the first page loads, which hangs it.
    optimizeDeps: {
      include: [
        "@radix-ui/react-slot",
        "@radix-ui/react-tooltip",
        "@tanstack/react-query",
        "class-variance-authority",
        "clsx",
        "lucide-react",
        "papaparse",
        "sonner",
        "tailwind-merge",
        "xlsx",
        "zod",
      ],
    },
  },
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
});
