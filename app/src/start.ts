import { createStart, createMiddleware } from "@tanstack/react-start";

import { renderErrorPage } from "./lib/error-page";

const errorMiddleware = createMiddleware().server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    console.error(error);
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

// The app has no sign-in and holds real figures, so it answers only to pages opened on this computer:
// not to other machines, and not to another website open in the same browser.
const localOnly = createMiddleware().server(async ({ next, request }) => {
  const host = new URL(`http://${request.headers.get("host") ?? ""}`).hostname;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(host);
  const foreign =
    request.method !== "GET" &&
    !["same-origin", "none", null].includes(request.headers.get("sec-fetch-site"));
  if (!local || foreign) return new Response("Local access only", { status: 403 });
  return next();
});

export const startInstance = createStart(() => ({
  requestMiddleware: [errorMiddleware, localOnly],
}));
