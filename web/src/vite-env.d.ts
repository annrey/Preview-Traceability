/// <reference types="vite/client" />

// Standalone Vite preview uses only this Node builtin; keep the frontend dependency-free.
declare module 'node:fs' {
  export function readFileSync(path:URL):Uint8Array;
}
