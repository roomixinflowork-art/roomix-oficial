// esbuild ENTRY for the Vercel serverless function (lives OUTSIDE api/ so Vercel
// does not register the source as a second function — only the built
// api/index.mjs becomes the lambda).
//
// `npm run build:server` bundles this file with esbuild into api/index.mjs.
// Bundling is required because server.ts (and its whole import graph) uses
// explicit `.ts` import specifiers that only `tsx` resolves at runtime — the
// Vercel Node runtime cannot resolve `./server.ts` directly. esbuild inlines the
// entire app graph here, leaving only npm packages as external imports.
//
// Setting ROOMIX_SERVERLESS=1 makes server.ts return the built app instead of
// binding a port / starting in-process workers. The Express app instance is
// memoized across warm invocations.
process.env.ROOMIX_SERVERLESS = "1";

import type { IncomingMessage, ServerResponse } from "node:http";
import { startServer } from "./server.ts";

type ExpressLikeApp = (req: IncomingMessage, res: ServerResponse) => void;

let appPromise: Promise<ExpressLikeApp> | null = null;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (!appPromise) {
      appPromise = startServer() as Promise<ExpressLikeApp>;
    }
    const app = await appPromise;
    return app(req, res);
  } catch (err) {
    appPromise = null;
    const detail = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
    // eslint-disable-next-line no-console
    console.error("SERVERLESS_INIT_ERROR", detail);
    res.statusCode = 500;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "SERVERLESS_INIT_ERROR", detail }));
  }
}
