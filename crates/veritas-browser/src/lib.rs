//! Small synchronous browser ABI for the versioned Personal domain contract.
//! The browser owns the input byte copy and response decoding. The domain
//! code receives no DOM, filesystem, network, clock or random number imports.

#![cfg(target_arch = "wasm32")]
#![deny(unsafe_op_in_unsafe_fn)]

use std::cell::RefCell;

const LIMIT: usize = 8 * 1024 * 1024;

#[derive(Default)]
struct Exchange {
    input: Vec<u8>,
    result: Vec<u8>,
}

thread_local! {
    static EXCHANGE: RefCell<Exchange> = RefCell::new(Exchange::default());
}

// The rules available to the browser never generate IDs or use randomness.
// Keep the target backend closed if a future rule accidentally requests it.
#[unsafe(no_mangle)]
fn __getrandom_v03_custom(_bytes: *mut u8, _len: usize) -> Result<(), getrandom::Error> {
    Err(getrandom::Error::UNSUPPORTED)
}

// Exported names are unique within this standalone WASM module.
#[unsafe(no_mangle)]
pub extern "C" fn abi_version() -> u32 {
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn reserve_inputs(size: u32) -> u32 {
    EXCHANGE.with(|exchange| {
        let mut exchange = exchange.borrow_mut();
        exchange.input.fill(0);
        exchange.input.clear();
        exchange.result.fill(0);
        exchange.result.clear();
        if size == 0
            || size as usize > LIMIT
            || exchange.input.try_reserve_exact(size as usize).is_err()
        {
            return 0;
        }
        exchange.input.resize(size as usize, 0);
        exchange.input.as_mut_ptr() as u32
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn execute() -> u32 {
    EXCHANGE.with(|exchange| {
        let mut exchange = exchange.borrow_mut();
        let reply = match serde_json::from_slice(&exchange.input) {
            Ok(request) => veritas_core::personal::dispatch(&request),
            Err(_) => veritas_core::personal::failure(400, "Check the Personal rule request."),
        };
        exchange.input.fill(0);
        exchange.input.clear();
        exchange.result = serde_json::to_vec(&reply).unwrap_or_default();
        exchange.result.len() as u32
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn response() -> u32 {
    EXCHANGE.with(|exchange| exchange.borrow().result.as_ptr() as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn clear_response() {
    EXCHANGE.with(|exchange| {
        let mut exchange = exchange.borrow_mut();
        exchange.result.fill(0);
        exchange.result.clear();
    });
}
