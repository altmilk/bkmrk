//! bkmrk's search index: tantivy over files the caller provides, compiled to
//! WebAssembly for the extension (`wasm`) and natively for the tests.
pub mod api;
pub mod collect;
pub mod engine;
pub mod query;
pub mod schema;
pub mod similar;
pub mod store;
#[cfg(target_arch = "wasm32")]
pub mod wasm;

#[cfg(test)]
mod tests;
