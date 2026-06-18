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
  // TEMP DIAGNOSTIC probe (remove after the first preview is green): directly
  // test the Supabase connection with `pg`, bypassing Express, returning the raw
  // error so we can see exactly what fails.
  if ((req.url ?? "").includes("__dbtest")) {
    const mask = (s: string) => s.replace(/:[^:@/]+@/, ":***@");
    const url = process.env.DATABASE_URL ?? "";
    try {
      const { Client } = await import("pg");
      const client = new Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
      await client.connect();
      const r = await client.query("select current_user, current_database()");
      await client.end();
      res.statusCode = 200;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ db: "ok", rows: r.rows, urlShape: mask(url).slice(0, 90) }));
    } catch (e) {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ db: "error", detail: e instanceof Error ? e.message : String(e), urlShape: url ? mask(url).slice(0, 90) : "(DATABASE_URL vazio)" }));
    }
    return;
  }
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
