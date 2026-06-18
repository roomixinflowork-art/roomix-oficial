// esbuild ENTRY for the Vercel serverless function.
//
// This file is bundled by `npm run build:server` (esbuild) into `api/index.mjs`,
// which is the file Vercel actually deploys as the function. Bundling is required
// because server.ts (and its whole import graph) uses explicit `.ts` import
// specifiers that only `tsx` resolves at runtime — Vercel's Node runtime cannot
// resolve `../server.ts` directly (ERR_MODULE_NOT_FOUND). esbuild inlines the
// entire app graph here, leaving only npm packages as external imports.
//
// The leading underscore keeps Vercel from auto-detecting THIS source file as a
// function; only the built `api/index.mjs` becomes the function.
//
// Setting ROOMIX_SERVERLESS=1 makes server.ts return the built app instead of
// binding a port / starting in-process workers. The Express app instance is
// memoized across warm invocations.
process.env.ROOMIX_SERVERLESS = "1";

import type { IncomingMessage, ServerResponse } from "node:http";
import { startServer } from "../server.ts";

type ExpressLikeApp = (req: IncomingMessage, res: ServerResponse) => void;

let appPromise: Promise<ExpressLikeApp> | null = null;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (!appPromise) {
    appPromise = startServer() as Promise<ExpressLikeApp>;
  }
  const app = await appPromise;
  return app(req, res);
}
