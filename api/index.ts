// Vercel Node serverless function entrypoint that wraps the Express monolith.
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
