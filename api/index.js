// Vercel serverless function entry. Kept tiny and COMMITTED so @vercel/node
// compiles+invokes it natively. It re-exports the esbuild bundle
// (../serverless-build.mjs, produced by `npm run build:server`), which inlines
// server.ts and its whole `.ts` import graph. A bare built .mjs as the function
// was loaded but not invoked by Vercel; this thin re-export is the reliable
// pattern.
export { default } from "../serverless-build.mjs";
