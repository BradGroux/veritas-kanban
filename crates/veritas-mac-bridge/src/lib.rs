//! The versioned C boundary for VeritasMac. Shared domain operations never
//! receive a Swift object, file path, credential or network callback.

mod coding;

use std::{panic, ptr, slice};

use serde_json::{Value, json};

const MAX_BYTES: usize = 8 * 1024 * 1024;

#[repr(C)]
pub struct VkCoreResponse {
    data: *mut u8,
    len: usize,
    code: u32,
}

impl VkCoreResponse {
    fn error(code: u32) -> Self {
        Self {
            data: ptr::null_mut(),
            len: 0,
            code,
        }
    }

    fn from_bytes(bytes: Vec<u8>) -> Self {
        let boxed = bytes.into_boxed_slice();
        let len = boxed.len();
        Self {
            data: Box::into_raw(boxed).cast(),
            len,
            code: 0,
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn vk_core_bridge_version() -> u32 {
    1
}

/// Borrow input bytes for this call. The caller owns a successful output and
/// must release it through `vk_core_free_v1`.
///
/// # Safety
///
/// If nonnull and within the accepted size, `data` must point to `len`
/// initialized bytes readable for the duration of this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vk_core_call_v1(data: *const u8, len: usize) -> VkCoreResponse {
    if data.is_null() || len == 0 || len > MAX_BYTES {
        return VkCoreResponse::error(1);
    }
    // SAFETY: The caller supplied readable input for the duration of the call.
    // The length was checked before constructing the slice.
    let bytes = unsafe { slice::from_raw_parts(data, len) };
    match panic::catch_unwind(|| call(bytes)) {
        Ok(Some(bytes)) => VkCoreResponse::from_bytes(bytes),
        Ok(None) => VkCoreResponse::error(2),
        Err(_) => VkCoreResponse::error(3),
    }
}

fn call(bytes: &[u8]) -> Option<Vec<u8>> {
    let response = match serde_json::from_slice::<Value>(bytes) {
        Ok(request) if request["action"] == "coding.evidence" => coding::check(&request),
        Ok(request) => veritas_core::personal::dispatch(&request),
        Err(_) => json!({
            "version":1, "ok":false,
            "error":{"status":400,"message":"Check the personal board request."}
        }),
    };
    let mut response_bytes = BoundedResponse(Vec::new());
    serde_json::to_writer(&mut response_bytes, &response).ok()?;
    Some(response_bytes.0)
}

struct BoundedResponse(Vec<u8>);

impl std::io::Write for BoundedResponse {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if bytes.len() > MAX_BYTES - self.0.len() {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Release exactly one response from `vk_core_call_v1`.
///
/// # Safety
///
/// If nonnull, `data` and `len` must be the original response pair and
/// must not have been released before.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vk_core_free_v1(data: *mut u8, len: usize) {
    if !data.is_null() {
        // SAFETY: The original pointer and length came from Box::into_raw.
        unsafe { drop(Box::from_raw(ptr::slice_from_raw_parts_mut(data, len))) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet(data: &[u8]) -> Value {
        // SAFETY: Input is live through the synchronous call.
        let result = unsafe { vk_core_call_v1(data.as_ptr(), data.len()) };
        assert_eq!(result.code, 0);
        // SAFETY: This is the only read before releasing the returned bytes.
        let value =
            serde_json::from_slice(unsafe { slice::from_raw_parts(result.data, result.len) });
        // SAFETY: The returned allocation is released exactly once.
        unsafe { vk_core_free_v1(result.data, result.len) };
        value.unwrap()
    }

    #[test]
    fn versioned_dispatch_owns_its_response_and_rejects_invalid_input() {
        assert_eq!(vk_core_bridge_version(), 1);
        let input = br#"{"version":1,"action":"board.links","board":{"tasks":[]}}"#;
        assert_eq!(packet(input)["ok"], true);
        assert_eq!(packet(b"malformed")["error"]["status"], 400);
        assert_eq!(
            packet(br#"{"version":2,"action":"board.links","board":{"tasks":[]}}"#)["ok"],
            false
        );
        // SAFETY: The null and oversize arguments fail before any dereference.
        assert_eq!(unsafe { vk_core_call_v1(ptr::null(), 0) }.code, 1);
        assert_eq!(
            unsafe { vk_core_call_v1(input.as_ptr(), MAX_BYTES + 1) }.code,
            1
        );
    }
}
