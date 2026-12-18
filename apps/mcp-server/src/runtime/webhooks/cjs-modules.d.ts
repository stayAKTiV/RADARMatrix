// The runtime modules under src/runtime are plain CommonJS (.cjs) shared by
// Node and the Workers bundle (esbuild handles the interop). They are
// intentionally untyped; this ambient declaration keeps `tsc` happy when
// TypeScript entry points import them.
declare module "*.cjs";
