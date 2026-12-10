//! Narrow WebKit navigation exception for Google Maps note embeds.
//!
//! Wry sends both main-frame and child-frame WebKit navigations through
//! Tauri's `on_navigation` callback. Jin deliberately limits that callback to
//! its own origin, so a Maps iframe needs its own child-frame-only path. The
//! Objective-C proxy forwards every other callback to Wry's original delegate.

use std::ffi::{c_char, CStr};

use tauri::{Runtime, Url, WebviewWindow};

/// Installs a forwarding navigation delegate after Tauri has created the
/// `WKWebView`. The runtime runs this closure on the macOS main thread.
pub fn install_google_maps_frame_navigation_proxy<R: Runtime>(
    window: &WebviewWindow<R>,
) -> tauri::Result<()> {
    window.with_webview(|webview| unsafe {
        jin_install_google_maps_frame_navigation_proxy(webview.inner());
    })
}

/// Called by the Objective-C delegate only for a non-main-frame navigation.
///
/// # Safety
///
/// When non-null, `raw_url` must point to a valid NUL-terminated UTF-8 byte
/// sequence for the duration of this call.
#[no_mangle]
pub unsafe extern "C" fn jin_allows_google_maps_embed_frame_url(raw_url: *const c_char) -> bool {
    if raw_url.is_null() {
        return false;
    }

    let Ok(raw_url) = CStr::from_ptr(raw_url).to_str() else {
        return false;
    };
    let Ok(url) = Url::parse(raw_url) else {
        return false;
    };
    crate::external_links::allows_google_maps_embed_frame_url(&url)
}

unsafe extern "C" {
    fn jin_install_google_maps_frame_navigation_proxy(webview: *mut std::ffi::c_void);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::CString;

    #[test]
    fn ffi_policy_matches_the_rust_maps_frame_policy() {
        let allowed =
            CString::new("https://www.google.com/maps?q=-8.7895889%2C115.1431983&output=embed")
                .unwrap();
        assert!(unsafe { jin_allows_google_maps_embed_frame_url(allowed.as_ptr()) });

        let denied = CString::new("https://www.google.com/maps?q=Jin").unwrap();
        assert!(!unsafe { jin_allows_google_maps_embed_frame_url(denied.as_ptr()) });
        assert!(!unsafe { jin_allows_google_maps_embed_frame_url(std::ptr::null()) });
    }
}
