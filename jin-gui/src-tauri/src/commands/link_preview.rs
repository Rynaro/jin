//! Explicit, bounded resolution of public web-link previews for Notes.
//!
//! The command is intentionally opt-in from the editor. It follows only a
//! small redirect chain, rejects local/private destinations, reads bounded
//! response bodies, and never stores a credential or a preview in the vault.

use std::io::Read;
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::sync::mpsc;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use dom_query::Document;
use reqwest::blocking::{Client, Response};
use reqwest::header::{CONTENT_TYPE, LOCATION, USER_AGENT};
use reqwest::redirect::Policy;
use reqwest::Url;
use serde::Serialize;

use crate::error::JinErrorDto;
use crate::external_links::normalized_external_url;

const MAX_REDIRECTS: usize = 5;
const MAX_HTML_BYTES: u64 = 768 * 1024;
const MAX_IMAGE_BYTES: u64 = 512 * 1024;
const PREVIEW_USER_AGENT: &str = "Jin Notes preview/1.1";

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NoteLinkPreviewDto {
    pub title: Option<String>,
    pub image_data_url: Option<String>,
    pub resolved_url: String,
}

fn usage_error(message: impl Into<String>) -> JinErrorDto {
    JinErrorDto {
        code: 2,
        kind: "usage".into(),
        message: message.into(),
        retriable: false,
        details: None,
    }
}

fn preview_error(message: impl Into<String>) -> JinErrorDto {
    JinErrorDto {
        code: 1,
        kind: "other".into(),
        message: message.into(),
        retriable: false,
        details: None,
    }
}

fn is_public_ipv4(address: std::net::Ipv4Addr) -> bool {
    let octets = address.octets();
    !address.is_private()
        && !address.is_loopback()
        && !address.is_link_local()
        && !address.is_broadcast()
        && !address.is_unspecified()
        && !address.is_multicast()
        && octets[0] != 0
        && !(octets[0] == 100 && (64..=127).contains(&octets[1]))
        && !(octets[0] == 192 && octets[1] == 0 && octets[2] == 0)
        && !(octets[0] == 192 && octets[1] == 0 && octets[2] == 2)
        && !(octets[0] == 192 && octets[1] == 88 && octets[2] == 99)
        && !(octets[0] == 192 && octets[1] == 168)
        && !(octets[0] == 198 && matches!(octets[1], 18 | 19))
        && !(octets[0] == 198 && octets[1] == 51 && octets[2] == 100)
        && !(octets[0] == 203 && octets[1] == 0 && octets[2] == 113)
}

fn is_public_ip(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(address) => is_public_ipv4(address),
        IpAddr::V6(address) => {
            !address.is_loopback()
                && !address.is_unspecified()
                && !address.is_multicast()
                && !address.is_unicast_link_local()
                && !address.is_unique_local()
                && address.to_ipv4_mapped().is_none_or(is_public_ipv4)
        }
    }
}

fn validate_url_shape(url: &Url) -> Result<(), JinErrorDto> {
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(usage_error(
            "Only public http or https addresses can show a preview.",
        ));
    }
    let host = url.host_str().expect("checked host");
    if matches!(host, "localhost" | "localhost.") {
        return Err(usage_error("Local addresses cannot show a link preview."));
    }
    if let Ok(address) = host.parse::<IpAddr>() {
        return is_public_ip(address)
            .then_some(())
            .ok_or_else(|| usage_error("Private network addresses cannot show a link preview."));
    }
    Ok(())
}

fn public_socket_addresses(url: &Url) -> Result<Vec<SocketAddr>, JinErrorDto> {
    validate_url_shape(url)?;
    let host = url
        .host_str()
        .expect("checked by validate_url_shape")
        .to_string();
    let port = url.port_or_known_default().unwrap_or(443);
    if let Ok(address) = host.parse::<IpAddr>() {
        return is_public_ip(address)
            .then_some(vec![SocketAddr::new(address, port)])
            .ok_or_else(|| usage_error("Private network addresses cannot show a link preview."));
    }
    let (sender, receiver) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let addresses = (host.as_str(), port)
            .to_socket_addrs()
            .map(|values| values.collect::<Vec<_>>());
        let _ = sender.send(addresses);
    });
    let addresses = receiver
        .recv_timeout(Duration::from_secs(4))
        .map_err(|_| preview_error("Jin could not resolve that public address."))?
        .map_err(|_| preview_error("Jin could not resolve that public address."))?;
    if addresses.is_empty() || addresses.iter().any(|address| !is_public_ip(address.ip())) {
        return Err(usage_error(
            "Private network addresses cannot show a link preview.",
        ));
    }
    Ok(addresses)
}

fn preview_client(url: &Url) -> Result<Client, JinErrorDto> {
    let host = url.host_str().expect("checked by public_socket_addresses");
    let addresses = public_socket_addresses(url)?;
    Client::builder()
        .redirect(Policy::none())
        .no_proxy()
        .resolve_to_addrs(host, &addresses)
        .timeout(Duration::from_secs(8))
        .connect_timeout(Duration::from_secs(4))
        .build()
        .map_err(|_| preview_error("Jin could not prepare a link preview."))
}

fn response_bytes(response: Response, limit: u64) -> Result<Vec<u8>, JinErrorDto> {
    let mut body = Vec::new();
    response
        .take(limit + 1)
        .read_to_end(&mut body)
        .map_err(|_| preview_error("Jin could not read that link preview."))?;
    if body.len() as u64 > limit {
        return Err(preview_error("That link preview is too large to load."));
    }
    Ok(body)
}

fn response_prefix(response: Response, limit: u64) -> Result<Vec<u8>, JinErrorDto> {
    let mut body = Vec::new();
    response
        .take(limit)
        .read_to_end(&mut body)
        .map_err(|_| preview_error("Jin could not read that link preview."))?;
    Ok(body)
}

fn is_canonical_google_maps_url(url: &Url) -> bool {
    let full_host = url.host_str().unwrap_or_default().to_ascii_lowercase();
    let host = full_host
        .strip_prefix("www.")
        .or_else(|| full_host.strip_prefix("maps."))
        .unwrap_or(&full_host);
    let labels = host.split('.').collect::<Vec<_>>();
    let google_domain = labels.len() >= 2
        && labels[0] == "google"
        && labels[1..]
            .iter()
            .all(|label| label.len() == 2 || *label == "com");
    google_domain && url.path().starts_with("/maps")
}

enum FetchResult {
    Maps(Url),
    Response(Url, Response),
}

fn fetch_following_redirects(initial: Url, limit: u64) -> Result<FetchResult, JinErrorDto> {
    let mut current = initial;
    for _ in 0..=MAX_REDIRECTS {
        validate_url_shape(&current)?;
        if is_canonical_google_maps_url(&current) {
            return Ok(FetchResult::Maps(current));
        }
        let client = preview_client(&current)?;
        let response = client
            .get(current.clone())
            .header(USER_AGENT, PREVIEW_USER_AGENT)
            .send()
            .map_err(|_| preview_error("Jin could not reach that link preview."))?;
        if response.status().is_redirection() {
            let location = response
                .headers()
                .get(LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| preview_error("That link preview returned an invalid redirect."))?;
            current = current
                .join(location)
                .map_err(|_| preview_error("That link preview returned an invalid redirect."))?;
            continue;
        }
        if !response.status().is_success() {
            return Err(preview_error(format!(
                "That link preview returned HTTP {}.",
                response.status()
            )));
        }
        let content_length = response.content_length().unwrap_or(0);
        let mime = content_type(&response).unwrap_or_default();
        if content_length > limit && mime.starts_with("image/") {
            return Err(preview_error("That link preview is too large to load."));
        }
        return Ok(FetchResult::Response(current, response));
    }
    Err(preview_error("That link redirected too many times."))
}

fn content_type(response: &Response) -> Option<String> {
    response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| {
            value
                .split(';')
                .next()
                .unwrap_or(value)
                .trim()
                .to_ascii_lowercase()
        })
}

fn compact_text(value: &str) -> Option<String> {
    let text = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let compact = text.chars().take(240).collect::<String>();
    (!compact.is_empty()).then_some(compact)
}

fn meta_content(document: &Document, names: &[&str]) -> Option<String> {
    names.iter().find_map(|name| {
        let selector = format!(r#"meta[property="{name}"], meta[name="{name}"]"#);
        document
            .select(&selector)
            .attr("content")
            .and_then(|content| compact_text(&content))
    })
}

fn document_title(document: &Document) -> Option<String> {
    compact_text(&document.select("title").text())
}

fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

fn safe_image_data_url(document_url: &Url, image: &str) -> Option<String> {
    let image_url = document_url.join(image).ok()?;
    let FetchResult::Response(_, response) =
        fetch_following_redirects(image_url, MAX_IMAGE_BYTES).ok()?
    else {
        return None;
    };
    let declared_mime = content_type(&response)?;
    if !declared_mime.starts_with("image/") {
        return None;
    }
    let bytes = response_bytes(response, MAX_IMAGE_BYTES).ok()?;
    let mime = image_mime(&bytes)?;
    Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}

pub fn resolve_note_link_preview_fn(url: String) -> Result<NoteLinkPreviewDto, JinErrorDto> {
    let initial = normalized_external_url(&url)
        .ok_or_else(|| usage_error("Only complete http or https addresses can show a preview."))?;
    validate_url_shape(&initial)?;
    let (resolved, response) = match fetch_following_redirects(initial, MAX_HTML_BYTES)? {
        FetchResult::Maps(resolved) => {
            return Ok(NoteLinkPreviewDto {
                title: Some("Google Maps location".into()),
                image_data_url: None,
                resolved_url: resolved.into(),
            });
        }
        FetchResult::Response(resolved, response) => (resolved, response),
    };
    let mime = content_type(&response).unwrap_or_default();
    if matches!(
        mime.as_str(),
        "image/jpeg" | "image/png" | "image/gif" | "image/webp"
    ) {
        let bytes = response_bytes(response, MAX_IMAGE_BYTES)?;
        let Some(actual_mime) = image_mime(&bytes) else {
            return Ok(NoteLinkPreviewDto {
                title: resolved.host_str().map(str::to_string),
                image_data_url: None,
                resolved_url: resolved.into(),
            });
        };
        return Ok(NoteLinkPreviewDto {
            title: resolved.host_str().map(str::to_string),
            image_data_url: Some(format!(
                "data:{actual_mime};base64,{}",
                STANDARD.encode(bytes)
            )),
            resolved_url: resolved.into(),
        });
    }
    if !mime.is_empty() && !mime.starts_with("text/html") && !mime.contains("xhtml") {
        return Ok(NoteLinkPreviewDto {
            title: resolved.host_str().map(str::to_string),
            image_data_url: None,
            resolved_url: resolved.into(),
        });
    }
    let bytes = response_prefix(response, MAX_HTML_BYTES)?;
    let document = Document::from(String::from_utf8_lossy(&bytes).into_owned());
    let title = meta_content(&document, &["og:title", "twitter:title"])
        .or_else(|| document_title(&document))
        .or_else(|| resolved.host_str().map(str::to_string));
    let image = meta_content(
        &document,
        &["og:image", "twitter:image", "twitter:image:src"],
    )
    .and_then(|image| safe_image_data_url(&resolved, &image));
    Ok(NoteLinkPreviewDto {
        title,
        image_data_url: image,
        resolved_url: resolved.into(),
    })
}

#[tauri::command]
pub async fn resolve_note_link_preview(url: String) -> Result<NoteLinkPreviewDto, JinErrorDto> {
    tokio::task::spawn_blocking(move || resolve_note_link_preview_fn(url))
        .await
        .map_err(|_| preview_error("Jin could not prepare that link preview."))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metadata_uses_open_graph_before_title_and_decodes_entities() {
        let document = r#"<html><head><title>Fallback &amp; title</title><meta property="og:title" content="A &amp; B"><meta property="og:image" content="/preview.png"></head></html>"#;
        let document = Document::from(document);
        assert_eq!(meta_content(&document, &["og:title"]), Some("A & B".into()));
        assert_eq!(
            meta_content(&document, &["og:image"]),
            Some("/preview.png".into())
        );
        assert_eq!(document_title(&document), Some("Fallback & title".into()));
    }

    #[test]
    fn public_url_validation_rejects_private_and_credentials() {
        for raw in [
            "http://127.0.0.1/",
            "http://[::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://u:p@example.com/",
        ] {
            let url = Url::parse(raw).unwrap();
            assert!(public_socket_addresses(&url).is_err(), "{raw}");
        }
    }

    #[test]
    fn maps_detection_accepts_only_supported_google_maps_hosts() {
        for raw in [
            "https://www.google.com/maps/place/SAKA",
            "https://maps.google.co.uk/maps/place/SAKA",
        ] {
            assert!(
                is_canonical_google_maps_url(&Url::parse(raw).unwrap()),
                "{raw}"
            );
        }
        for raw in [
            "https://google.com.evil.test/maps/place/SAKA",
            "https://maps.google.evil/maps/place/SAKA",
            "https://www.google.com/not-maps/place/SAKA",
        ] {
            assert!(
                !is_canonical_google_maps_url(&Url::parse(raw).unwrap()),
                "{raw}"
            );
        }
    }

    #[test]
    #[ignore = "opt-in public integration probe; never runs in the ordinary suite"]
    fn resolves_public_saka_maps_and_claude_previews() {
        let maps = resolve_note_link_preview_fn("https://maps.app.goo.gl/ZtCHxJ5qVp6dnEDM6".into())
            .expect("the published SAKA Museum directions link resolves");
        assert!(
            is_canonical_google_maps_url(&Url::parse(&maps.resolved_url).unwrap()),
            "{maps:?}"
        );
        assert!(
            maps.resolved_url.contains("place")
                || maps.resolved_url.contains("query")
                || maps.resolved_url.contains("cid")
                || maps.resolved_url.contains("@"),
            "{maps:?}"
        );

        let claude = resolve_note_link_preview_fn("https://claude.com/pricing".into())
            .expect("the public Claude pricing page resolves");
        assert_eq!(
            claude.title.as_deref(),
            Some("Plans & pricing | Claude by Anthropic")
        );
        assert!(
            claude
                .image_data_url
                .as_deref()
                .is_some_and(|image| image.starts_with("data:image/jpeg;base64,")),
            "{claude:?}"
        );
    }
}
