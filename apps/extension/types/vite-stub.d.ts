// Stands in for vite in tsconfig.background.json. WXT's type declarations
// import vite, whose types reference @types/node, and Node's globals
// (localStorage, process, Buffer) would pass the background check.
export {};
