//! Destination-isolated inbound synchronization for account registries.

use chrono::{Duration, Utc};
use rusqlite::Connection;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::path::Path;

use crate::google::account::EventSyncTarget;
use crate::google::client::{google_event_id_to_ulid, CalendarClient, HttpClient};
use crate::google::mapping::google_to_jin;
use crate::google::secrets::TokenSet;
use crate::store::fs;
use crate::sync::state::{
    self, OutboxOperationKind, ScopedEventSyncEntry, SyncDestination, MASTER_RECURRENCE_KEY,
};

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct DestinationSyncResult {
    pub account_id: String,
    pub calendar_id: String,
    pub pulled: u32,
    /// True when the local calendar projection changed, including a remote
    /// cancellation that does not count as an imported event.
    pub changed: bool,
    pub pushed: u32,
    pub errors: Vec<String>,
}

fn recurrence_key(item: &serde_json::Value) -> String {
    let original = item.get("originalStartTime");
    original
        .and_then(|value| value.get("dateTime").or_else(|| value.get("date")))
        .and_then(|value| value.as_str())
        .map(|value| {
            let normalized = chrono::DateTime::parse_from_rfc3339(value)
                .map(|date_time| date_time.to_rfc3339())
                .unwrap_or_else(|_| value.to_string());
            match original
                .and_then(|value| value.get("dateTime"))
                .and_then(|_| original.and_then(|value| value.get("timeZone")))
                .and_then(|value| value.as_str())
            {
                Some(tzid) => format!("{normalized}@{tzid}"),
                None => normalized,
            }
        })
        .unwrap_or_else(|| MASTER_RECURRENCE_KEY.to_string())
}

fn canonical_id_for_remote(
    root: &Path,
    target: &EventSyncTarget,
    provider_subject: &str,
    item: &serde_json::Value,
) -> crate::Result<Option<String>> {
    if let Some(remote_id) = item.get("id").and_then(|value| value.as_str()) {
        if let Some(jin_id) = google_event_id_to_ulid(remote_id) {
            let event_path = root.join("events").join(fs::event_filename(&jin_id));
            if event_path.exists() {
                if crate::google::route_ownership::read(&root.join("events"), &jin_id)?.is_none() {
                    return Err(crate::JinError::Integrity(
                        "Google resource id collides with an unrouted local event".to_string(),
                    ));
                }
                return Ok(Some(jin_id));
            }
        }
    }
    // Google-native resource ids are opaque, so they cannot be decoded by
    // `google_event_id_to_ulid`.  A v2 route sidecar is the migration index
    // for pre-existing records; for a resource not in that index, derive a
    // stable id without scanning the whole vault once per remote event.
    deterministic_native_id(target, provider_subject, item)
}

fn bound_canonical_id(
    bindings: &HashMap<(String, String), String>,
    item: &serde_json::Value,
) -> Option<String> {
    item.get("id")
        .and_then(|value| value.as_str())
        .and_then(|remote_id| bindings.get(&(remote_id.to_string(), recurrence_key(item))))
        .cloned()
}

fn deterministic_native_id(
    target: &EventSyncTarget,
    provider_subject: &str,
    item: &serde_json::Value,
) -> crate::Result<Option<String>> {
    let Some(remote_id) = item.get("id").and_then(|value| value.as_str()) else {
        return Ok(None);
    };
    let mut identity = Sha256::new();
    identity.update(b"jin/google-resource/v1\0");
    identity.update(provider_subject.as_bytes());
    identity.update(b"\0");
    identity.update(target.calendar_id.as_bytes());
    identity.update(b"\0");
    identity.update(remote_id.as_bytes());
    identity.update(b"\0");
    identity.update(recurrence_key(item).as_bytes());
    let digest = identity.finalize();
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    Ok(Some(ulid::Ulid::from_bytes(bytes).to_string()))
}

fn preserve_or_write_bound_route(
    root: &Path,
    event_id: &str,
    target: &EventSyncTarget,
) -> crate::Result<()> {
    let events_dir = root.join("events");
    let config = crate::Config::load(root)?;
    crate::google::route_ownership::preserve_or_write_bound(
        &events_dir,
        event_id,
        target,
        &config.google_registry,
    )
}

/// Outbox metadata stays local and must never be sent as a Google Event field.
/// Older rows predate the immutable policy and retain the stable `all` default.
fn organizer_payload_and_updates(
    payload: Option<serde_json::Value>,
) -> crate::Result<(serde_json::Value, String)> {
    let mut payload = payload.unwrap_or_else(|| serde_json::json!({}));
    let object = payload.as_object_mut().ok_or_else(|| {
        crate::JinError::Integrity("organizer outbox payload must be an object".to_string())
    })?;
    let policy = object
        .remove("_jinGuestUpdatePolicy")
        .and_then(|value| value.as_str().map(str::to_string))
        .unwrap_or_else(|| "all".to_string());
    if !matches!(policy.as_str(), "all" | "externalOnly" | "none") {
        return Err(crate::JinError::Integrity(
            "invalid immutable guest update policy in outbox".to_string(),
        ));
    }
    Ok((payload, policy))
}

pub fn pull_destination<H: HttpClient>(
    root: &Path,
    conn: &Connection,
    target: &EventSyncTarget,
    auth_generation: u64,
    route_generation: u64,
    tokens: &TokenSet,
    http: &H,
) -> crate::Result<DestinationSyncResult> {
    let _pull_guard = crate::ops::sync::acquire_destination_pull_lock(root, target)?;
    let destination = SyncDestination::google(
        target.account_id.as_str().to_string(),
        target.calendar_id.clone(),
    );
    let config = crate::Config::load(root)?;
    let portable_workspace = crate::Config::is_portable_workspace(root);
    let provider_subject = config
        .google_registry
        .account(&target.account_id)?
        .provider_subject
        .as_deref()
        .ok_or_else(|| {
            crate::JinError::Auth(
                "Google account identity must be verified before syncing".to_string(),
            )
        })?
        .to_string();
    let mut portable_bindings = crate::google::route_ownership::remote_bindings(
        &config.events_dir(),
        target,
        &config.google_registry,
    )?;
    state::ensure_destination(conn, &destination, 0, 0)?;
    let mut result = DestinationSyncResult {
        account_id: target.account_id.to_string(),
        calendar_id: target.calendar_id.clone(),
        ..Default::default()
    };
    let client = CalendarClient {
        http,
        calendar_id: &target.calendar_id,
        access_token: &tokens.access_token,
    };

    let mut token = state::get_scoped_sync_token(conn, &destination)?;
    // A destination with an existing cursor may contain unchanged legacy
    // working-location mirrors.  Fresh bootstraps receive eventType directly
    // and therefore do not need the extra full-resource scan.
    let needs_working_location_backfill =
        token.is_some() && !state::working_location_backfill_completed(conn, &destination)?;
    let mut bootstrap = token.is_none();
    let mut page_token: Option<String> = None;
    loop {
        let response = {
            let _request_guard = crate::ops::sync::acquire_provider_request_guard(
                root,
                target,
                auth_generation,
                route_generation,
                false,
            )?;
            if bootstrap {
                client.list_bootstrap(
                    page_token.as_deref(),
                    &(Utc::now() - Duration::days(365)).to_rfc3339(),
                )?
            } else {
                client.list_incremental_page(
                    token.as_deref().unwrap_or_default(),
                    page_token.as_deref(),
                )?
            }
        };
        if matches!(response.status, 401 | 403) {
            return Err(crate::JinError::Auth(
                "Google credentials or calendar authorization were revoked".to_string(),
            ));
        }
        if response.full_sync_required {
            state::set_scoped_sync_token(conn, &destination, None)?;
            state::clear_scoped_clean_entries(conn, &destination)?;
            bootstrap = true;
            token = None;
            page_token = None;
            continue;
        }
        let items = response.items;
        // Plan stable canonical identities for the whole page before writing
        // any event. Occurrences may precede their recurring master in Google's
        // response, so master identity cannot depend on item order.
        let mut planned_ids = HashMap::<String, String>::new();
        for item in &items {
            let Some(remote_id) = item.get("id").and_then(|value| value.as_str()) else {
                continue;
            };
            let key = recurrence_key(item);
            let mapped = state::get_scoped_entry_by_remote_id(conn, &destination, remote_id, &key)?;
            // A portable route can identify a cancellation even when this
            // device has not built its local map yet.
            let jin_id = if let Some(entry) = mapped {
                entry.jin_id
            } else if let Some(jin_id) = bound_canonical_id(&portable_bindings, item) {
                jin_id
            } else if item.get("status").and_then(|value| value.as_str()) == Some("cancelled") {
                continue;
            } else {
                canonical_id_for_remote(root, target, &provider_subject, item)?
                    .unwrap_or_else(crate::id::new_ulid)
            };
            planned_ids.insert(remote_id.to_string(), jin_id);
        }
        for item in &items {
            if item.get("status").and_then(|value| value.as_str()) == Some("cancelled") {
                continue;
            }
            let Some(master_remote_id) = item
                .get("recurringEventId")
                .and_then(|value| value.as_str())
            else {
                continue;
            };
            if planned_ids.contains_key(master_remote_id) {
                continue;
            }
            let master_jin_id = state::get_scoped_entry_by_remote_id(
                conn,
                &destination,
                master_remote_id,
                MASTER_RECURRENCE_KEY,
            )?
            .map(|entry| entry.jin_id)
            .or_else(|| {
                portable_bindings
                    .get(&(
                        master_remote_id.to_string(),
                        MASTER_RECURRENCE_KEY.to_string(),
                    ))
                    .cloned()
            })
            .or_else(|| {
                deterministic_native_id(
                    target,
                    &provider_subject,
                    &serde_json::json!({"id": master_remote_id}),
                )
                .ok()
                .flatten()
            })
            .ok_or_else(|| crate::JinError::Integrity("recurring master missing id".to_string()))?;
            planned_ids.insert(master_remote_id.to_string(), master_jin_id.clone());
            // Persist the occurrence→master reservation so a later page or
            // incremental response assigns the real master the same Jin id.
            state::upsert_scoped_entry(
                conn,
                &ScopedEventSyncEntry {
                    destination: destination.clone(),
                    jin_id: master_jin_id,
                    recurrence_key: MASTER_RECURRENCE_KEY.to_string(),
                    google_event_id: Some(master_remote_id.to_string()),
                    ical_uid: item
                        .get("iCalUID")
                        .and_then(|value| value.as_str())
                        .map(str::to_string),
                    etag: None,
                    google_updated: None,
                    last_synced_at: None,
                },
            )?;
        }
        for item in items {
            let Some(remote_id) = item.get("id").and_then(|value| value.as_str()) else {
                result.errors.push("Google event missing id".to_string());
                continue;
            };
            let key = recurrence_key(&item);
            let existing =
                state::get_scoped_entry_by_remote_id(conn, &destination, remote_id, &key)?;
            let jin_id = planned_ids
                .get(remote_id)
                .cloned()
                .unwrap_or_else(crate::id::new_ulid);
            let current_path = root.join("events").join(fs::event_filename(&jin_id));
            if current_path.exists()
                && crate::google::route_ownership::read(&root.join("events"), &jin_id)?.is_some()
            {
                crate::google::route_ownership::validate_local(
                    &root.join("events"),
                    &jin_id,
                    target,
                    &config.google_registry,
                )?;
            }
            if item.get("status").and_then(|value| value.as_str()) == Some("cancelled") {
                let mapped_jin_id = existing
                    .as_ref()
                    .map(|entry| entry.jin_id.clone())
                    .unwrap_or_else(|| jin_id.clone());
                let path = root.join("events").join(format!("{mapped_jin_id}.md"));
                if path.exists() {
                    result.changed = true;
                    if portable_workspace
                        && crate::google::route_ownership::is_clean(
                            &root.join("events"),
                            &mapped_jin_id,
                        )? != Some(true)
                    {
                        // The provider tombstone is acknowledged locally,
                        // but never used to overwrite/delete a divergent
                        // shared canonical file.  Removing this device's
                        // map prevents a stale later pull from treating it
                        // as a clean provider projection.
                        if existing.is_some() {
                            state::delete_scoped_entry(conn, &destination, &mapped_jin_id, &key)?;
                        }
                        result.errors.push(format!(
                            "preserved local changes for {} after Google cancellation",
                            mapped_jin_id
                        ));
                        continue;
                    }
                    let mut event = fs::read_event(&path)?;
                    if event.frontmatter.source == crate::model::event::EventSource::Jin {
                        if existing.is_some() {
                            state::delete_scoped_entry(conn, &destination, &mapped_jin_id, &key)?;
                        }
                        if key == MASTER_RECURRENCE_KEY {
                            crate::google::route_ownership::clear(
                                &root.join("events"),
                                &mapped_jin_id,
                            )?;
                        }
                        crate::sync::audit::append_scoped_audit_entry(
                            &crate::Config::load(root)?.sync_dir(),
                            &crate::sync::audit::ScopedAuditEntry {
                                timestamp: Utc::now().to_rfc3339(),
                                operation_id: format!("remote-delete:{}:{}", mapped_jin_id, key),
                                operation: "remote_cancel".to_string(),
                                provider: destination.provider.clone(),
                                account_id: destination.account_id.clone(),
                                calendar_id: destination.calendar_id.clone(),
                                jin_id: mapped_jin_id.clone(),
                                recurrence_key: key.clone(),
                                google_event_id: existing
                                    .as_ref()
                                    .and_then(|entry| entry.google_event_id.clone()),
                                base_etag: existing.as_ref().and_then(|entry| entry.etag.clone()),
                                remote_etag: item
                                    .get("etag")
                                    .and_then(|v| v.as_str())
                                    .map(str::to_string),
                                attempted_delta: serde_json::json!({}),
                                attempted_post_hash: "none".to_string(),
                                remote_snapshot: item.clone(),
                                remote_snapshot_hash: format!(
                                    "sha256:{:x}",
                                    Sha256::digest(serde_json::to_vec(&item).unwrap_or_default())
                                ),
                                resolution: "unpublish".to_string(),
                                winner: "jin".to_string(),
                            },
                        )?;
                    } else {
                        event.frontmatter.status = crate::model::event::EventStatus::Cancelled;
                        event.frontmatter.updated = Utc::now().fixed_offset();
                        let cancelled_revision = format!(
                            "sha256:{:x}",
                            Sha256::digest(fs::render_event_bytes(&event)?)
                        );
                        fs::write_event(&root.join("events"), &event)?;
                        crate::google::route_ownership::stamp_clean_if_current(
                            &root.join("events"),
                            &mapped_jin_id,
                            &cancelled_revision,
                        )?;
                    }
                }
                continue;
            }
            // A first pull on another device only establishes its local map
            // for a pre-existing canonical event. It must not overwrite a
            // newer edit that has arrived through the shared vault but has not
            // reached Google yet.
            let canonical_clean = if current_path.exists() {
                crate::google::route_ownership::is_clean(&root.join("events"), &jin_id)?
            } else {
                Some(true)
            };
            if portable_workspace && current_path.exists() && canonical_clean != Some(true) {
                preserve_or_write_bound_route(root, &jin_id, target)?;
                crate::google::route_ownership::bind_remote(
                    &root.join("events"),
                    &jin_id,
                    target,
                    &config.google_registry,
                    remote_id,
                    &key,
                )?;
                portable_bindings.insert((remote_id.to_string(), key.clone()), jin_id.clone());
                state::upsert_scoped_entry(
                    conn,
                    &ScopedEventSyncEntry {
                        destination: destination.clone(),
                        jin_id,
                        recurrence_key: key,
                        google_event_id: Some(remote_id.to_string()),
                        ical_uid: item
                            .get("iCalUID")
                            .and_then(|value| value.as_str())
                            .map(str::to_string),
                        etag: item
                            .get("etag")
                            .and_then(|value| value.as_str())
                            .map(str::to_string),
                        google_updated: item
                            .get("updated")
                            .and_then(|value| value.as_str())
                            .map(str::to_string),
                        last_synced_at: Some(Utc::now().to_rfc3339()),
                    },
                )?;
                result.pulled += 1;
                continue;
            }
            if current_path.exists()
                && existing
                    .as_ref()
                    .and_then(|entry| entry.etag.as_deref())
                    .is_some_and(|etag| {
                        Some(etag) == item.get("etag").and_then(|value| value.as_str())
                    })
                && canonical_clean == Some(true)
            {
                if needs_event_type_backfill(
                    root,
                    conn,
                    &destination,
                    &jin_id,
                    &key,
                    &current_path,
                    &item,
                )? {
                    let revision = enrich_working_location_type(&current_path, &item)?;
                    crate::google::route_ownership::stamp_clean_if_current(
                        &root.join("events"),
                        &jin_id,
                        &revision,
                    )?;
                    result.pulled += 1;
                }
                if let Some(repair) = temporal_projection_repair(
                    conn,
                    &destination,
                    &jin_id,
                    &key,
                    &current_path,
                    &item,
                )? {
                    let revision = apply_temporal_projection_repair(&current_path, repair)?;
                    crate::google::route_ownership::stamp_clean_if_current(
                        &root.join("events"),
                        &jin_id,
                        &revision,
                    )?;
                    result.pulled += 1;
                }
                crate::google::route_ownership::stamp_provider_start_tzid(
                    &root.join("events"),
                    &jin_id,
                    provider_start_tzid(&item),
                )?;
                continue;
            }
            let mut frontmatter = google_to_jin(&item, &jin_id, &target.calendar_id)?;
            if let Some(master_remote_id) = item
                .get("recurringEventId")
                .and_then(|value| value.as_str())
            {
                frontmatter.master_id = planned_ids.get(master_remote_id).cloned();
            }
            let mut body = String::new();
            if current_path.exists() {
                let current = fs::read_event(&current_path)?;
                body = current.body;
                if current.frontmatter.source == crate::model::event::EventSource::Jin {
                    frontmatter.source = current.frontmatter.source;
                    frontmatter.authority = current.frontmatter.authority;
                    frontmatter.derived_from = current.frontmatter.derived_from;
                }
            }
            let projected = crate::model::event::Event { frontmatter, body };
            let projected_revision = format!(
                "sha256:{:x}",
                Sha256::digest(fs::render_event_bytes(&projected)?)
            );
            fs::write_event(&root.join("events"), &projected)?;
            preserve_or_write_bound_route(root, &jin_id, target)?;
            crate::google::route_ownership::bind_remote(
                &root.join("events"),
                &jin_id,
                target,
                &config.google_registry,
                remote_id,
                &key,
            )?;
            crate::google::route_ownership::stamp_provider_start_tzid(
                &root.join("events"),
                &jin_id,
                provider_start_tzid(&item),
            )?;
            crate::google::route_ownership::stamp_clean_if_current(
                &root.join("events"),
                &jin_id,
                &projected_revision,
            )?;
            portable_bindings.insert((remote_id.to_string(), key.clone()), jin_id.clone());
            state::upsert_scoped_entry(
                conn,
                &ScopedEventSyncEntry {
                    destination: destination.clone(),
                    jin_id,
                    recurrence_key: key,
                    google_event_id: Some(remote_id.to_string()),
                    ical_uid: item
                        .get("iCalUID")
                        .and_then(|value| value.as_str())
                        .map(str::to_string),
                    etag: item
                        .get("etag")
                        .and_then(|value| value.as_str())
                        .map(str::to_string),
                    google_updated: item
                        .get("updated")
                        .and_then(|value| value.as_str())
                        .map(str::to_string),
                    last_synced_at: Some(Utc::now().to_rfc3339()),
                },
            )?;
            result.pulled += 1;
        }
        page_token = response.next_page_token;
        if page_token.is_some() {
            continue;
        }
        if let Some(next) = response.next_sync_token {
            state::set_scoped_sync_token(conn, &destination, Some(&next))?;
        }
        break;
    }

    if bootstrap {
        // A successful bootstrap already saw typed event resources.  Record
        // that fact so its first incremental pull does not add a redundant
        // full working-location scan.
        state::mark_working_location_backfill_completed(conn, &destination)?;
    }

    if needs_working_location_backfill && !bootstrap {
        reconcile_legacy_working_locations(
            root,
            conn,
            target,
            auth_generation,
            route_generation,
            &destination,
            &client,
            &config.google_registry,
            &mut result,
        )?;
    }

    if destination_has_google_recurring_master(root, conn, &destination)? {
        pull_occurrence_snapshot(
            root,
            conn,
            target,
            auth_generation,
            route_generation,
            &destination,
            &client,
            &config.google_registry,
            &mut portable_bindings,
            &mut result,
        )?;
    }
    Ok(result)
}

/// Upgrade only already-imported, clean Google mirrors that the normal
/// incremental stream cannot see because their etag has not changed.  Google
/// returns the unexpanded master/standalone resources here; the regular,
/// bounded occurrence snapshot below then refreshes active materializations.
#[allow(clippy::too_many_arguments)]
fn reconcile_legacy_working_locations<H: HttpClient>(
    root: &Path,
    conn: &Connection,
    target: &EventSyncTarget,
    auth_generation: u64,
    route_generation: u64,
    destination: &SyncDestination,
    client: &CalendarClient<'_, H>,
    registry: &crate::google::account::GoogleRegistry,
    result: &mut DestinationSyncResult,
) -> crate::Result<()> {
    let mut page_token = None;
    let mut deferred = false;
    let mut remote_items = Vec::new();
    loop {
        let response = {
            let _request_guard = crate::ops::sync::acquire_provider_request_guard(
                root,
                target,
                auth_generation,
                route_generation,
                false,
            )?;
            client.list_working_locations(page_token.as_deref())?
        };
        if matches!(response.status, 401 | 403) {
            return Err(crate::JinError::Auth(
                "Google credentials or calendar authorization were revoked".to_string(),
            ));
        }
        if !(200..300).contains(&response.status) {
            return Err(crate::JinError::Offline(format!(
                "Google working-location reconciliation failed with HTTP {}",
                response.status
            )));
        }
        remote_items.extend(response.items);
        page_token = response.next_page_token;
        if page_token.is_none() {
            break;
        }
    }

    // Do not mutate a single canonical file until every page was fetched.
    // A transient page-two error thus leaves the legacy projection untouched
    // and retryable rather than creating a partial invisible upgrade.
    for item in remote_items {
        let Some(remote_id) = item.get("id").and_then(|value| value.as_str()) else {
            continue;
        };
        if item.get("eventType").and_then(|value| value.as_str()) != Some("workingLocation")
            || item.get("status").and_then(|value| value.as_str()) == Some("cancelled")
        {
            continue;
        }
        let key = recurrence_key(&item);
        let Some(entry) = state::get_scoped_entry_by_remote_id(conn, destination, remote_id, &key)?
        else {
            // This narrow migration never creates new identities.  Normal
            // sync remains authoritative for unknown resources.
            continue;
        };
        let path = root.join("events").join(fs::event_filename(&entry.jin_id));
        if !path.exists() {
            continue;
        }
        if crate::google::route_ownership::read(&root.join("events"), &entry.jin_id)?.is_some() {
            crate::google::route_ownership::validate_local(
                &root.join("events"),
                &entry.jin_id,
                target,
                registry,
            )?;
        }
        if state::has_active_outbox_for_event(conn, destination, &entry.jin_id, &key)?
            || (crate::Config::is_portable_workspace(root)
                && crate::google::route_ownership::is_clean(&root.join("events"), &entry.jin_id)?
                    != Some(true))
        {
            // Do not overwrite a pending/local edit.  Keep the marker
            // absent so the eventual clean mirror is upgraded on retry.
            deferred = true;
            continue;
        }
        let current = fs::read_event(&path)?;
        if current.frontmatter.source != crate::model::event::EventSource::Google
            || current.frontmatter.event_type.as_deref() == Some("workingLocation")
        {
            continue;
        }
        let mut projected = current;
        projected.frontmatter.event_type = Some("workingLocation".to_string());
        if projected.frontmatter.title.trim().is_empty() {
            projected.frontmatter.title = crate::google::mapping::working_location_label(&item)
                .unwrap_or_else(|| "Working location".to_string());
        }
        let projected_revision = format!(
            "sha256:{:x}",
            Sha256::digest(fs::render_event_bytes(&projected)?)
        );
        fs::write_event(&root.join("events"), &projected)?;
        crate::google::route_ownership::stamp_clean_if_current(
            &root.join("events"),
            &entry.jin_id,
            &projected_revision,
        )?;
        result.pulled += 1;
    }
    if !deferred {
        state::mark_working_location_backfill_completed(conn, destination)?;
    }
    Ok(())
}

fn destination_has_google_recurring_master(
    root: &Path,
    conn: &Connection,
    destination: &SyncDestination,
) -> crate::Result<bool> {
    for entry in state::list_scoped_entries_for_destination(conn, destination)? {
        if entry.recurrence_key != MASTER_RECURRENCE_KEY {
            continue;
        }
        let path = root.join("events").join(fs::event_filename(&entry.jin_id));
        if !path.exists() {
            continue;
        }
        if crate::Config::is_portable_workspace(root)
            && crate::google::route_ownership::is_clean(&root.join("events"), &entry.jin_id)?
                != Some(true)
        {
            continue;
        }
        let event = fs::read_event(&path)?;
        if event.frontmatter.source == crate::model::event::EventSource::Google
            && !event.frontmatter.recurrence.is_empty()
        {
            return Ok(true);
        }
    }
    Ok(false)
}

#[allow(clippy::too_many_arguments)]
fn pull_occurrence_snapshot<H: HttpClient>(
    root: &Path,
    conn: &Connection,
    target: &EventSyncTarget,
    auth_generation: u64,
    route_generation: u64,
    destination: &SyncDestination,
    client: &CalendarClient<'_, H>,
    registry: &crate::google::account::GoogleRegistry,
    portable_bindings: &mut HashMap<(String, String), String>,
    result: &mut DestinationSyncResult,
) -> crate::Result<()> {
    let now = Utc::now();
    let time_min = (now - Duration::days(365)).to_rfc3339();
    let time_max = (now + Duration::days(730)).to_rfc3339();
    let mut page_token = None;
    let mut seen = HashSet::<(String, String)>::new();

    loop {
        let response = {
            let _request_guard = crate::ops::sync::acquire_provider_request_guard(
                root,
                target,
                auth_generation,
                route_generation,
                false,
            )?;
            client.list_occurrences(page_token.as_deref(), &time_min, &time_max)?
        };
        if matches!(response.status, 401 | 403) {
            return Err(crate::JinError::Auth(
                "Google credentials or calendar authorization were revoked".to_string(),
            ));
        }
        if !(200..300).contains(&response.status) {
            return Err(crate::JinError::Offline(format!(
                "Google occurrence snapshot failed with HTTP {}",
                response.status
            )));
        }
        for item in response.items {
            ingest_occurrence(
                root,
                conn,
                target,
                destination,
                registry,
                portable_bindings,
                item,
                &mut seen,
                result,
            )?;
        }
        page_token = response.next_page_token;
        if page_token.is_none() {
            break;
        }
    }

    reconcile_occurrence_snapshot(root, conn, destination, &seen)
}

#[allow(clippy::too_many_arguments)]
fn ingest_occurrence(
    root: &Path,
    conn: &Connection,
    target: &EventSyncTarget,
    destination: &SyncDestination,
    registry: &crate::google::account::GoogleRegistry,
    portable_bindings: &mut HashMap<(String, String), String>,
    item: serde_json::Value,
    seen: &mut HashSet<(String, String)>,
    result: &mut DestinationSyncResult,
) -> crate::Result<()> {
    let Some(remote_id) = item.get("id").and_then(|value| value.as_str()) else {
        result
            .errors
            .push("Google occurrence missing id".to_string());
        return Ok(());
    };
    let Some(master_remote_id) = item
        .get("recurringEventId")
        .and_then(|value| value.as_str())
    else {
        return Ok(());
    };
    let key = recurrence_key(&item);
    if key == MASTER_RECURRENCE_KEY {
        result.errors.push(format!(
            "Google occurrence {remote_id} missing originalStartTime"
        ));
        return Ok(());
    }
    if item.get("status").and_then(|value| value.as_str()) == Some("cancelled") {
        return Ok(());
    }
    let Some(master) = state::get_scoped_entry_by_remote_id(
        conn,
        destination,
        master_remote_id,
        MASTER_RECURRENCE_KEY,
    )?
    else {
        result.errors.push(format!(
            "Google occurrence {remote_id} references an unknown recurring master"
        ));
        return Ok(());
    };
    let existing = state::get_scoped_entry_by_remote_id(conn, destination, remote_id, &key)?;
    let jin_id = existing
        .as_ref()
        .map(|entry| entry.jin_id.clone())
        .or_else(|| bound_canonical_id(portable_bindings, &item))
        .unwrap_or_else(|| {
            let subject = registry
                .account(&target.account_id)
                .ok()
                .and_then(|account| account.provider_subject.as_deref());
            subject
                .and_then(|subject| {
                    deterministic_native_id(target, subject, &item)
                        .ok()
                        .flatten()
                })
                .unwrap_or_else(crate::id::new_ulid)
        });
    let path = root.join("events").join(fs::event_filename(&jin_id));
    if crate::Config::is_portable_workspace(root)
        && path.exists()
        && crate::google::route_ownership::read(&root.join("events"), &jin_id)?.is_some()
    {
        crate::google::route_ownership::validate_local(
            &root.join("events"),
            &jin_id,
            target,
            registry,
        )?;
    }
    let incoming_etag = item
        .get("etag")
        .and_then(|value| value.as_str())
        .map(str::to_string);
    seen.insert((remote_id.to_string(), key.clone()));

    if incoming_etag.is_some()
        && existing.as_ref().and_then(|entry| entry.etag.as_ref()) == incoming_etag.as_ref()
        && path.exists()
    {
        let current = fs::read_event(&path)?;
        if current.frontmatter.master_id.as_deref() == Some(master.jin_id.as_str()) {
            if needs_event_type_backfill(root, conn, destination, &jin_id, &key, &path, &item)? {
                let revision = enrich_working_location_type(&path, &item)?;
                crate::google::route_ownership::stamp_clean_if_current(
                    &root.join("events"),
                    &jin_id,
                    &revision,
                )?;
                result.pulled += 1;
            }
            if let Some(repair) =
                temporal_projection_repair(conn, destination, &jin_id, &key, &path, &item)?
            {
                let revision = apply_temporal_projection_repair(&path, repair)?;
                crate::google::route_ownership::stamp_clean_if_current(
                    &root.join("events"),
                    &jin_id,
                    &revision,
                )?;
                result.pulled += 1;
            }
            crate::google::route_ownership::stamp_provider_start_tzid(
                &root.join("events"),
                &jin_id,
                provider_start_tzid(&item),
            )?;
            return Ok(());
        }
    }

    if crate::Config::is_portable_workspace(root)
        && path.exists()
        && crate::google::route_ownership::is_clean(&root.join("events"), &jin_id)? != Some(true)
    {
        preserve_or_write_bound_route(root, &jin_id, target)?;
        crate::google::route_ownership::bind_remote(
            &root.join("events"),
            &jin_id,
            target,
            registry,
            remote_id,
            &key,
        )?;
        portable_bindings.insert((remote_id.to_string(), key.clone()), jin_id.clone());
        result
            .errors
            .push(format!("preserved local changes for occurrence {jin_id}"));
        return Ok(());
    }

    let mut frontmatter = google_to_jin(&item, &jin_id, &target.calendar_id)?;
    frontmatter.master_id = Some(master.jin_id);
    let mut body = String::new();
    if path.exists() {
        let current = fs::read_event(&path)?;
        body = current.body;
        if current.frontmatter.source == crate::model::event::EventSource::Jin {
            frontmatter.source = current.frontmatter.source;
            frontmatter.authority = current.frontmatter.authority;
            frontmatter.derived_from = current.frontmatter.derived_from;
        }
    }
    let projected = crate::model::event::Event { frontmatter, body };
    let projected_revision = format!(
        "sha256:{:x}",
        Sha256::digest(fs::render_event_bytes(&projected)?)
    );
    fs::write_event(&root.join("events"), &projected)?;
    preserve_or_write_bound_route(root, &jin_id, target)?;
    crate::google::route_ownership::bind_remote(
        &root.join("events"),
        &jin_id,
        target,
        registry,
        remote_id,
        &key,
    )?;
    crate::google::route_ownership::stamp_provider_start_tzid(
        &root.join("events"),
        &jin_id,
        provider_start_tzid(&item),
    )?;
    portable_bindings.insert((remote_id.to_string(), key.clone()), jin_id.clone());
    crate::google::route_ownership::stamp_clean_if_current(
        &root.join("events"),
        &jin_id,
        &projected_revision,
    )?;
    state::upsert_scoped_entry(
        conn,
        &ScopedEventSyncEntry {
            destination: destination.clone(),
            jin_id,
            recurrence_key: key,
            google_event_id: Some(remote_id.to_string()),
            ical_uid: item
                .get("iCalUID")
                .and_then(|value| value.as_str())
                .map(str::to_string),
            etag: incoming_etag,
            google_updated: item
                .get("updated")
                .and_then(|value| value.as_str())
                .map(str::to_string),
            last_synced_at: Some(Utc::now().to_rfc3339()),
        },
    )?;
    result.pulled += 1;
    Ok(())
}

fn provider_start_tzid(item: &serde_json::Value) -> Option<&str> {
    item.get("start")
        .and_then(|value| value.get("timeZone"))
        .and_then(serde_json::Value::as_str)
}

/// Whether an otherwise unchanged provider item may safely bypass the normal
/// same-etag skip solely to add its Google working-location classification.
/// This must remain narrower than ordinary pull conflict handling.
fn needs_event_type_backfill(
    root: &Path,
    conn: &Connection,
    destination: &SyncDestination,
    jin_id: &str,
    recurrence_key: &str,
    path: &Path,
    item: &serde_json::Value,
) -> crate::Result<bool> {
    if item.get("eventType").and_then(|value| value.as_str()) != Some("workingLocation") {
        return Ok(false);
    }
    let events_dir = path.parent().unwrap_or(path);
    let clean = crate::google::route_ownership::is_clean(events_dir, jin_id)?;
    if state::has_active_outbox_for_event(conn, destination, jin_id, recurrence_key)?
        || clean == Some(false)
        || (crate::Config::is_portable_workspace(root) && clean != Some(true))
    {
        return Ok(false);
    }
    let event = fs::read_event(path)?;
    Ok(
        event.frontmatter.source == crate::model::event::EventSource::Google
            && event.frontmatter.event_type.as_deref() != Some("workingLocation"),
    )
}

/// Whether an unchanged Google resource is an authoritative clean mirror that
/// still contains the old offset-as-wall-time projection.  This deliberately
/// compares only fresh provider `start`/`end` mapping; recurrence identity and
/// all other provider metadata remain untouched.
struct TemporalProjectionRepair {
    event: crate::model::event::Event,
    start: Option<chrono::NaiveDateTime>,
    end: Option<chrono::NaiveDateTime>,
}

fn temporal_projection_repair(
    conn: &Connection,
    destination: &SyncDestination,
    jin_id: &str,
    recurrence_key: &str,
    path: &Path,
    item: &serde_json::Value,
) -> crate::Result<Option<TemporalProjectionRepair>> {
    let event = fs::read_event(path)?;
    let start = endpoint_legacy_projection(
        item.get("start"),
        &event.frontmatter.start,
        event.frontmatter.start_tzid.as_deref(),
    );
    let end = endpoint_legacy_projection(
        item.get("end"),
        &event.frontmatter.end,
        event.frontmatter.end_tzid.as_deref(),
    );
    if start.is_none() && end.is_none() {
        return Ok(None);
    }
    let events_dir = path.parent().unwrap_or(path);
    let clean = crate::google::route_ownership::is_clean(events_dir, jin_id)?;
    if state::has_active_outbox_for_event(conn, destination, jin_id, recurrence_key)?
        || clean != Some(true)
    {
        return Ok(None);
    }

    if event.frontmatter.source != crate::model::event::EventSource::Google
        || event.frontmatter.authority != crate::model::event::EventSource::Google
    {
        return Ok(None);
    }
    Ok(Some(TemporalProjectionRepair { event, start, end }))
}

/// Apply only the current provider start/end projection to an eligible mirror.
/// `originalStartTime` is recurrence identity, not the event's current clock.
fn apply_temporal_projection_repair(
    path: &Path,
    mut repair: TemporalProjectionRepair,
) -> crate::Result<String> {
    if let Some(start) = repair.start {
        repair.event.frontmatter.start = crate::model::event::TemporalValue::DateTime(start);
    }
    if let Some(end) = repair.end {
        repair.event.frontmatter.end = crate::model::event::TemporalValue::DateTime(end);
    }
    let revision = format!(
        "sha256:{:x}",
        Sha256::digest(fs::render_event_bytes(&repair.event)?)
    );
    fs::write_event(path.parent().unwrap_or(path), &repair.event)?;
    Ok(revision)
}

fn endpoint_legacy_projection(
    source: Option<&serde_json::Value>,
    current: &crate::model::event::TemporalValue,
    current_tzid: Option<&str>,
) -> Option<chrono::NaiveDateTime> {
    let source = source?;
    let tzid = source.get("timeZone").and_then(serde_json::Value::as_str)?;
    let value = source.get("dateTime").and_then(serde_json::Value::as_str)?;
    let instant = chrono::DateTime::parse_from_rfc3339(value).ok()?;
    let zone = tzid.parse::<chrono_tz::Tz>().ok()?;
    let legacy = instant.naive_local();
    let projected = instant.with_timezone(&zone).naive_local();
    (current_tzid == Some(tzid)
        && matches!(current, crate::model::event::TemporalValue::DateTime(value) if *value == legacy)
        && legacy != projected)
        .then_some(projected)
}

/// Keep same-etag classification upgrades deliberately narrow: provider type
/// (and only an empty-title fallback) may change, never canonical timing,
/// recurrence, body, or other remote fields.
fn enrich_working_location_type(path: &Path, item: &serde_json::Value) -> crate::Result<String> {
    let mut event = fs::read_event(path)?;
    event.frontmatter.event_type = Some("workingLocation".to_string());
    if event.frontmatter.title.trim().is_empty() {
        event.frontmatter.title = crate::google::mapping::working_location_label(item)
            .unwrap_or_else(|| "Working location".to_string());
    }
    let revision = format!(
        "sha256:{:x}",
        Sha256::digest(fs::render_event_bytes(&event)?)
    );
    fs::write_event(path.parent().unwrap_or(path), &event)?;
    Ok(revision)
}

fn reconcile_occurrence_snapshot(
    root: &Path,
    conn: &Connection,
    destination: &SyncDestination,
    seen: &HashSet<(String, String)>,
) -> crate::Result<()> {
    for entry in state::list_scoped_entries_for_destination(conn, destination)? {
        if entry.recurrence_key == MASTER_RECURRENCE_KEY {
            continue;
        }
        let Some(remote_id) = entry.google_event_id.as_deref() else {
            continue;
        };
        if seen.contains(&(remote_id.to_string(), entry.recurrence_key.clone()))
            || state::has_active_outbox_for_event(
                conn,
                destination,
                &entry.jin_id,
                &entry.recurrence_key,
            )?
        {
            continue;
        }
        let path = root.join("events").join(fs::event_filename(&entry.jin_id));
        if !path.exists() {
            continue;
        }
        if crate::Config::is_portable_workspace(root)
            && crate::google::route_ownership::is_clean(&root.join("events"), &entry.jin_id)?
                != Some(true)
        {
            continue;
        }
        let event = fs::read_event(&path)?;
        if event.frontmatter.source != crate::model::event::EventSource::Google
            || (event.frontmatter.recurring_event_id.is_none()
                && event.frontmatter.master_id.is_none())
        {
            continue;
        }
        std::fs::remove_file(&path)?;
        crate::google::route_ownership::clear(&root.join("events"), &entry.jin_id)?;
        state::delete_scoped_entry(conn, destination, &entry.jin_id, &entry.recurrence_key)?;
    }
    Ok(())
}

pub fn drain_destination<H: HttpClient>(
    root: &Path,
    conn: &Connection,
    target: &EventSyncTarget,
    auth_generation: u64,
    route_generation: u64,
    tokens: &TokenSet,
    http: &H,
) -> crate::Result<u32> {
    drain_destination_event(
        root,
        conn,
        target,
        auth_generation,
        route_generation,
        tokens,
        http,
        None,
    )
}

/// Drain only the selected canonical event when invoked from its detail view.
/// All claiming, generation, ETag and interrupted-write guards remain shared.
#[allow(clippy::too_many_arguments)] // Provider routing and selection are independent call-site inputs.
pub fn drain_destination_event<H: HttpClient>(
    root: &Path,
    conn: &Connection,
    target: &EventSyncTarget,
    auth_generation: u64,
    route_generation: u64,
    tokens: &TokenSet,
    http: &H,
    event_id: Option<&str>,
) -> crate::Result<u32> {
    drain_destination_selected(
        root,
        conn,
        target,
        auth_generation,
        route_generation,
        tokens,
        http,
        event_id,
        None,
    )
}

/// Deliver exactly one RSVP operation.  This is the user-facing fast path:
/// selecting an invitation response must never publish an unrelated edit that
/// happens to target the same canonical event.
#[allow(clippy::too_many_arguments)]
pub fn drain_invitation_response_operation<H: HttpClient>(
    root: &Path,
    conn: &Connection,
    target: &EventSyncTarget,
    auth_generation: u64,
    route_generation: u64,
    tokens: &TokenSet,
    http: &H,
    event_id: &str,
    operation_id: &str,
) -> crate::Result<u32> {
    drain_destination_selected(
        root,
        conn,
        target,
        auth_generation,
        route_generation,
        tokens,
        http,
        Some(event_id),
        Some(operation_id),
    )
}

#[allow(clippy::too_many_arguments)]
fn drain_destination_selected<H: HttpClient>(
    root: &Path,
    conn: &Connection,
    target: &EventSyncTarget,
    auth_generation: u64,
    route_generation: u64,
    tokens: &TokenSet,
    http: &H,
    event_id: Option<&str>,
    operation_id: Option<&str>,
) -> crate::Result<u32> {
    let destination = SyncDestination::google(
        target.account_id.as_str().to_string(),
        target.calendar_id.clone(),
    );
    let client = CalendarClient {
        http,
        calendar_id: &target.calendar_id,
        access_token: &tokens.access_token,
    };
    let mut pushed = 0;
    for listed_operation in state::list_route_outbox_for_drain(conn, &destination)? {
        if let Some(selected_operation_id) = operation_id {
            if listed_operation.operation_id != selected_operation_id {
                continue;
            }
            if listed_operation.operation != OutboxOperationKind::RespondInvitation {
                return Err(crate::JinError::InvalidInput(
                    "selected calendar action is not an invitation response".to_string(),
                ));
            }
        }
        if event_id.is_some_and(|id| listed_operation.jin_id != id) {
            if operation_id.is_some() {
                return Err(crate::JinError::InvalidInput(
                    "selected invitation response does not match its canonical event".to_string(),
                ));
            }
            continue;
        }
        let operation = listed_operation;
        // Organizer mutations can notify guests. Once a process has claimed a
        // row, a crash leaves the provider outcome unknowable. Keep the row
        // visible and recoverable, but require a refresh/review instead of
        // replaying a write that may already have sent an update.
        if operation.state == "sending"
            && operation.operation != OutboxOperationKind::RespondInvitation
        {
            state::pause_outbox_operation(
                conn,
                &destination,
                &operation.operation_id,
                "interrupted_provider_write_requires_review",
            )?;
            continue;
        }
        if operation.auth_generation != auth_generation
            || operation.route_generation != route_generation
        {
            state::pause_outbox_operation(
                conn,
                &destination,
                &operation.operation_id,
                "provider_permission_changed",
            )?;
            if operation.operation == OutboxOperationKind::RespondInvitation {
                let config = crate::Config::load(root)?;
                let mut center = crate::notification_center::NotificationCenter::open(
                    &config.notification_center_path(),
                )?;
                center.disable_invitation_response(
                    &operation.operation_id,
                    "credential_or_route_generation_changed",
                    Utc::now(),
                )?;
            }
            continue;
        }
        let path = root
            .join("events")
            .join(fs::event_filename(&operation.jin_id));
        if !path.exists() {
            if operation.operation == OutboxOperationKind::RespondInvitation {
                state::obsolete_outbox_operation(
                    conn,
                    &destination,
                    &operation.operation_id,
                    "canonical_missing",
                )?;
                let config = crate::Config::load(root)?;
                let mut center = crate::notification_center::NotificationCenter::open(
                    &config.notification_center_path(),
                )?;
                center.finish_attempt_obsolete(
                    &operation.operation_id,
                    "The invitation no longer exists.",
                    Utc::now(),
                )?;
            } else {
                state::pause_outbox_operation(
                    conn,
                    &destination,
                    &operation.operation_id,
                    "canonical_missing",
                )?;
            }
            continue;
        }
        let bytes = std::fs::read(&path)?;
        let current_revision = format!("sha256:{:x}", Sha256::digest(&bytes));
        let event = fs::parse_event_bytes(&bytes)?;
        let config = crate::Config::load(root)?;
        if crate::google::route_ownership::read(&config.events_dir(), event.id())?.is_some() {
            crate::google::route_ownership::validate_local(
                &config.events_dir(),
                event.id(),
                target,
                &config.google_registry,
            )?;
        }
        if operation.operation == OutboxOperationKind::RespondInvitation {
            pushed += drain_invitation_response(
                root,
                conn,
                target,
                auth_generation,
                route_generation,
                &client,
                &destination,
                &operation,
                &event,
            )?;
            continue;
        }
        if operation.operation != OutboxOperationKind::Delete {
            let (payload, _) = organizer_payload_and_updates(operation.payload.clone())?;
            if let Err(error) = crate::google::client::validate_event_write_times(&payload) {
                state::pause_outbox_operation(
                    conn,
                    &destination,
                    &operation.operation_id,
                    "timezone_required",
                )?;
                return Err(error);
            }
        }
        let Some(operation) =
            state::claim_outbox_operation(conn, &destination, &operation.operation_id)?
        else {
            continue;
        };
        if current_revision != operation.canonical_revision {
            state::pause_outbox_operation(
                conn,
                &destination,
                &operation.operation_id,
                "canonical_superseded",
            )?;
            continue;
        }
        if event.frontmatter.status == crate::model::event::EventStatus::Cancelled
            && operation.operation != OutboxOperationKind::Delete
        {
            state::pause_outbox_operation(
                conn,
                &destination,
                &operation.operation_id,
                "local_tombstone",
            )?;
            continue;
        }
        let mut response = {
            let _request_guard = crate::ops::sync::acquire_provider_request_guard(
                root,
                target,
                operation.auth_generation,
                operation.route_generation,
                true,
            )?;
            let (payload, send_updates) = organizer_payload_and_updates(operation.payload.clone())?;
            match operation.operation {
                OutboxOperationKind::Insert => client.insert_event_with_updates(
                    &crate::google::client::ulid_to_google_event_id(&operation.jin_id)?,
                    payload,
                    &send_updates,
                )?,
                OutboxOperationKind::Patch => client.patch_event_with_updates(
                    operation.google_event_id.as_deref().ok_or_else(|| {
                        crate::JinError::Integrity("patch outbox row missing event id".to_string())
                    })?,
                    operation.base_etag.as_deref().ok_or_else(|| {
                        crate::JinError::Integrity("patch outbox row missing base etag".to_string())
                    })?,
                    payload,
                    &send_updates,
                )?,
                OutboxOperationKind::Delete => client.delete_event_with_updates(
                    operation.google_event_id.as_deref().ok_or_else(|| {
                        crate::JinError::Integrity("delete outbox row missing event id".to_string())
                    })?,
                    operation.base_etag.as_deref().unwrap_or("*"),
                    &send_updates,
                )?,
                OutboxOperationKind::RespondInvitation => unreachable!(),
            }
        };
        if matches!(response.status, 401 | 403) {
            state::pause_outbox_operation(
                conn,
                &destination,
                &operation.operation_id,
                "provider_permission_changed",
            )?;
            return Err(crate::JinError::Auth(
                "Google credentials or calendar authorization were revoked".to_string(),
            ));
        }
        if response.status == 412 {
            let remote_id = operation.google_event_id.as_deref().ok_or_else(|| {
                crate::JinError::Integrity("412 outbox row missing event id".to_string())
            })?;
            let remote_response = {
                let _request_guard = crate::ops::sync::acquire_provider_request_guard(
                    root,
                    target,
                    operation.auth_generation,
                    operation.route_generation,
                    true,
                )?;
                client.get_event(remote_id)?
            };
            if matches!(remote_response.status, 401 | 403) {
                state::pause_outbox_operation(
                    conn,
                    &destination,
                    &operation.operation_id,
                    "provider_permission_changed",
                )?;
                return Err(crate::JinError::Auth(
                    "Google credentials or calendar authorization were revoked".to_string(),
                ));
            }
            if remote_response.status != 200 {
                state::pause_outbox_operation(
                    conn,
                    &destination,
                    &operation.operation_id,
                    "conflict_unresolved",
                )?;
                continue;
            }
            let current_digest = format!("sha256:{:x}", Sha256::digest(std::fs::read(&path)?));
            if current_digest != operation.canonical_revision {
                state::pause_outbox_operation(
                    conn,
                    &destination,
                    &operation.operation_id,
                    "canonical_superseded",
                )?;
                continue;
            }
            let remote = remote_response.body;
            let remote_bytes = serde_json::to_vec(&remote).map_err(|error| {
                crate::JinError::Integrity(format!("serialize remote snapshot: {error}"))
            })?;
            let remote_etag = remote
                .get("etag")
                .and_then(|value| value.as_str())
                .map(str::to_string)
                .or(remote_response.etag);
            let mut frontmatter = google_to_jin(&remote, &operation.jin_id, &target.calendar_id)?;
            // Remote-wins resolves the conflicting fields, not the canonical
            // ownership policy. A Jin-origin item remains a Jin item and a
            // later remote delete therefore unpublishes rather than erasing it.
            if event.frontmatter.source == crate::model::event::EventSource::Jin {
                frontmatter.source = event.frontmatter.source.clone();
                frontmatter.authority = event.frontmatter.authority.clone();
                frontmatter.derived_from = event.frontmatter.derived_from.clone();
            }
            let projected = crate::model::event::Event {
                frontmatter,
                body: event.body,
            };
            let projected_revision = format!(
                "sha256:{:x}",
                Sha256::digest(fs::render_event_bytes(&projected)?)
            );
            fs::write_event(&root.join("events"), &projected)?;
            // The revision was checked immediately before this write.  Stamp
            // the remote projection explicitly so a peer update that arrives
            // later cannot be mistaken for this acknowledged revision.
            crate::google::route_ownership::stamp_clean_if_current(
                &root.join("events"),
                &operation.jin_id,
                &projected_revision,
            )?;
            crate::sync::audit::append_scoped_audit_entry(
                &crate::Config::load(root)?.sync_dir(),
                &crate::sync::audit::ScopedAuditEntry {
                    timestamp: Utc::now().to_rfc3339(),
                    operation_id: operation.operation_id.clone(),
                    operation: format!("{:?}", operation.operation).to_lowercase(),
                    provider: destination.provider.clone(),
                    account_id: destination.account_id.clone(),
                    calendar_id: destination.calendar_id.clone(),
                    jin_id: operation.jin_id.clone(),
                    recurrence_key: operation.recurrence_key.clone(),
                    google_event_id: operation.google_event_id.clone(),
                    base_etag: operation.base_etag.clone(),
                    remote_etag,
                    attempted_delta: crate::sync::audit::redacted_delta(
                        &operation
                            .payload
                            .clone()
                            .unwrap_or_else(|| serde_json::json!({})),
                    ),
                    attempted_post_hash: operation.canonical_revision.clone(),
                    remote_snapshot: remote,
                    remote_snapshot_hash: format!("sha256:{:x}", Sha256::digest(&remote_bytes)),
                    resolution: "remote-wins".to_string(),
                    winner: "google".to_string(),
                },
            )?;
            state::complete_outbox_operation(conn, &destination, &operation.operation_id)?;
            continue;
        }
        if operation.operation == OutboxOperationKind::Insert && response.status == 409 {
            let deterministic_id =
                crate::google::client::ulid_to_google_event_id(&operation.jin_id)?;
            response = client.get_event(&deterministic_id)?;
            if response.status != 200
                || response.body.get("id").and_then(|value| value.as_str())
                    != Some(deterministic_id.as_str())
            {
                state::pause_outbox_operation(
                    conn,
                    &destination,
                    &operation.operation_id,
                    "insert_conflict_unresolved",
                )?;
                continue;
            }
        }
        let successful = (200..300).contains(&response.status);
        if !successful {
            let message = response
                .body
                .pointer("/error/message")
                .and_then(|value| value.as_str())
                .map(|message| {
                    message
                        .chars()
                        .filter(|character| !character.is_control())
                        .take(500)
                        .collect::<String>()
                })
                .filter(|message| !message.is_empty())
                .unwrap_or_else(|| "Google rejected the calendar change".to_string());
            state::pause_outbox_operation(
                conn,
                &destination,
                &operation.operation_id,
                &format!("provider_http_{}: {message}", response.status),
            )?;
            return Err(crate::JinError::InvalidInput(format!(
                "Google could not save '{}': {message} (HTTP {}). The change is saved in Jin; review it in Settings > Calendars & Sync.",
                event.frontmatter.title, response.status,
            )));
        }
        if operation.operation != OutboxOperationKind::Delete {
            let provider_id = response
                .body
                .get("id")
                .and_then(|value| value.as_str())
                .map(str::to_string)
                .or(operation.google_event_id.clone())
                .or_else(|| crate::google::client::ulid_to_google_event_id(&operation.jin_id).ok());
            state::upsert_scoped_entry(
                conn,
                &ScopedEventSyncEntry {
                    destination: destination.clone(),
                    jin_id: operation.jin_id.clone(),
                    recurrence_key: operation.recurrence_key.clone(),
                    google_event_id: provider_id.clone(),
                    ical_uid: event.frontmatter.ical_uid.clone(),
                    etag: response
                        .body
                        .get("etag")
                        .and_then(|value| value.as_str())
                        .map(str::to_string)
                        .or(response.etag),
                    google_updated: response
                        .body
                        .get("updated")
                        .and_then(|value| value.as_str())
                        .map(str::to_string),
                    last_synced_at: Some(Utc::now().to_rfc3339()),
                },
            )?;
            if let Some(provider_id) = provider_id {
                preserve_or_write_bound_route(root, &operation.jin_id, target)?;
                let config = crate::Config::load(root)?;
                crate::google::route_ownership::bind_remote(
                    &config.events_dir(),
                    &operation.jin_id,
                    target,
                    &config.google_registry,
                    &provider_id,
                    &operation.recurrence_key,
                )?;
            }
            // A peer can save a newer canonical file while this request is in
            // flight.  Completing the acknowledged local operation is still
            // correct, while the shared route stays dirty until that peer's
            // edit is reconciled.
            crate::google::route_ownership::stamp_clean_if_current(
                &root.join("events"),
                &operation.jin_id,
                &operation.canonical_revision,
            )?;
        }
        state::complete_outbox_operation(conn, &destination, &operation.operation_id)?;
        pushed += 1;
    }
    Ok(pushed)
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct InvitationResponseOutboxIntent {
    schema_version: u32,
    self_email: String,
    response_status: String,
    provider_subject: String,
}

#[allow(clippy::too_many_arguments)]
fn drain_invitation_response<H: HttpClient>(
    root: &Path,
    conn: &Connection,
    target: &EventSyncTarget,
    auth_generation: u64,
    route_generation: u64,
    client: &CalendarClient<'_, H>,
    destination: &SyncDestination,
    operation: &crate::sync::state::OutboxOperation,
    event: &crate::model::event::Event,
) -> crate::Result<u32> {
    let recovering_sending = operation.state == "sending";
    let intent: InvitationResponseOutboxIntent =
        serde_json::from_value(operation.payload.clone().ok_or_else(|| {
            crate::JinError::Integrity("RSVP outbox row missing intent".to_string())
        })?)
        .map_err(|error| {
            crate::JinError::Integrity(format!("invalid RSVP outbox intent: {error}"))
        })?;
    if intent.schema_version != 1
        || !matches!(
            intent.response_status.as_str(),
            "accepted" | "tentative" | "declined"
        )
        || intent.self_email.trim().is_empty()
        || operation.base_etag.as_deref().is_none_or(str::is_empty)
        || operation
            .google_event_id
            .as_deref()
            .is_none_or(str::is_empty)
    {
        state::pause_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "invalid_rsvp_intent",
        )?;
        return Ok(0);
    }
    let config = crate::Config::load(root)?;
    let account = config.google_registry.account(&target.account_id)?;
    let current_subject = account.provider_subject.as_deref();
    if operation.auth_generation != auth_generation
        || operation.route_generation != route_generation
        || current_subject != Some(intent.provider_subject.as_str())
    {
        state::pause_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "credential_or_route_generation_changed",
        )?;
        let mut center = crate::notification_center::NotificationCenter::open(
            &config.notification_center_path(),
        )?;
        center.disable_invitation_response(
            &operation.operation_id,
            "credential_generation_changed",
            Utc::now(),
        )?;
        return Ok(0);
    }
    let _request_guard = crate::ops::sync::acquire_provider_request_guard(
        root,
        target,
        operation.auth_generation,
        operation.route_generation,
        true,
    )?;
    let claimed = if recovering_sending {
        state::get_route_outbox_operation(conn, destination, &operation.operation_id)?
    } else {
        state::claim_invitation_outbox(conn, destination, &operation.operation_id)?
    };
    let Some(mut claimed) = claimed else {
        return Ok(0);
    };
    if claimed.state != "sending" {
        return Ok(0);
    }
    let operation = &mut claimed;
    crate::google::route_ownership::validate_local(
        &config.events_dir(),
        event.id(),
        target,
        &config.google_registry,
    )?;
    let self_responses = event
        .frontmatter
        .attendees
        .as_deref()
        .unwrap_or_default()
        .iter()
        .filter(|attendee| attendee.is_self == Some(true))
        .collect::<Vec<_>>();
    let canonical_self = match self_responses.as_slice() {
        [attendee] if attendee.email.as_deref() == Some(intent.self_email.as_str()) => *attendee,
        _ => {
            state::pause_outbox_operation(
                conn,
                destination,
                &operation.operation_id,
                "self_attendee_changed",
            )?;
            let mut center = crate::notification_center::NotificationCenter::open(
                &config.notification_center_path(),
            )?;
            center.disable_invitation_response(
                &operation.operation_id,
                "self_attendee_changed",
                Utc::now(),
            )?;
            return Ok(0);
        }
    };
    let mut center =
        crate::notification_center::NotificationCenter::open(&config.notification_center_path())?;
    if event.frontmatter.status == crate::model::event::EventStatus::Cancelled {
        state::obsolete_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "invitation_cancelled",
        )?;
        center.finish_attempt_obsolete(
            &operation.operation_id,
            "The invitation was cancelled.",
            Utc::now(),
        )?;
        return Ok(0);
    }
    if canonical_event_has_ended(event, Utc::now()) {
        state::obsolete_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "invitation_ended",
        )?;
        center.finish_attempt_obsolete(
            &operation.operation_id,
            "The invitation has ended.",
            Utc::now(),
        )?;
        return Ok(0);
    }
    if recovering_sending {
        let remote_id = operation.google_event_id.as_deref().ok_or_else(|| {
            crate::JinError::Integrity("RSVP outbox row missing event id".to_string())
        })?;
        let remote = client.get_event(remote_id)?;
        if matches!(remote.status, 401 | 403) {
            state::pause_outbox_operation(
                conn,
                destination,
                &operation.operation_id,
                "reauth_required",
            )?;
            center.disable_invitation_response(
                &operation.operation_id,
                "reauth_required",
                Utc::now(),
            )?;
            return Ok(0);
        }
        if matches!(remote.status, 404 | 410) {
            state::obsolete_outbox_operation(
                conn,
                destination,
                &operation.operation_id,
                "invitation_missing",
            )?;
            center.finish_attempt_obsolete(
                &operation.operation_id,
                "The invitation no longer exists.",
                Utc::now(),
            )?;
            return Ok(0);
        }
        if remote.status != 200 {
            state::pause_outbox_operation(
                conn,
                destination,
                &operation.operation_id,
                "sending_recovery_failed",
            )?;
            center.finish_attempt_failed(
                &operation.operation_id,
                "provider_failed",
                "The interrupted invitation response could not be verified.",
                true,
                Utc::now(),
            )?;
            return Ok(0);
        }
        if remote.body.get("status").and_then(|value| value.as_str()) == Some("cancelled")
            || google_event_has_ended(&remote.body, Utc::now())
        {
            import_invitation_provider_state(
                root,
                conn,
                target,
                destination,
                operation,
                event,
                &remote,
            )?;
            state::obsolete_outbox_operation(
                conn,
                destination,
                &operation.operation_id,
                "invitation_obsolete",
            )?;
            center.finish_attempt_obsolete(
                &operation.operation_id,
                "The invitation is no longer actionable.",
                Utc::now(),
            )?;
            return Ok(0);
        }
        match remote_self_response(&remote.body, &intent.self_email).as_deref() {
            Some(status) if status == intent.response_status => {
                import_invitation_provider_state(
                    root,
                    conn,
                    target,
                    destination,
                    operation,
                    event,
                    &remote,
                )?;
                state::complete_outbox_operation(conn, destination, &operation.operation_id)?;
                center.finish_attempt_succeeded(&operation.operation_id, Utc::now())?;
                return Ok(1);
            }
            Some(status) if status != "needsAction" => {
                let observed = status.to_string();
                import_invitation_provider_state(
                    root,
                    conn,
                    target,
                    destination,
                    operation,
                    event,
                    &remote,
                )?;
                state::complete_outbox_operation(conn, destination, &operation.operation_id)?;
                center.finish_attempt_superseded(&operation.operation_id, &observed, Utc::now())?;
                return Ok(0);
            }
            Some("needsAction") => {
                operation.base_etag = remote
                    .body
                    .get("etag")
                    .and_then(|value| value.as_str())
                    .map(str::to_string)
                    .or(remote.etag);
            }
            _ => {
                state::pause_outbox_operation(
                    conn,
                    destination,
                    &operation.operation_id,
                    "self_attendee_changed",
                )?;
                center.disable_invitation_response(
                    &operation.operation_id,
                    "self_attendee_changed",
                    Utc::now(),
                )?;
                return Ok(0);
            }
        }
    }
    match canonical_self.response_status.as_deref() {
        Some(status) if status == intent.response_status => {
            state::complete_outbox_operation(conn, destination, &operation.operation_id)?;
            center.finish_attempt_succeeded(&operation.operation_id, Utc::now())?;
            return Ok(1);
        }
        Some(status) if status != "needsAction" => {
            state::complete_outbox_operation(conn, destination, &operation.operation_id)?;
            center.finish_attempt_superseded(&operation.operation_id, status, Utc::now())?;
            return Ok(0);
        }
        _ => {}
    }
    center.mark_attempt_sending(&operation.operation_id, Utc::now())?;
    let remote_id = operation.google_event_id.as_deref().ok_or_else(|| {
        crate::JinError::Integrity("RSVP outbox row missing event id".to_string())
    })?;
    let body = crate::google::mapping::invitation_response_patch(
        &intent.self_email,
        &intent.response_status,
    );
    let response_result = client.respond_to_event(
        remote_id,
        operation.base_etag.as_deref().ok_or_else(|| {
            crate::JinError::Integrity("RSVP outbox row missing base etag".to_string())
        })?,
        body.clone(),
    );
    let response = match response_result {
        Ok(response) => response,
        Err(error @ crate::JinError::Offline(_)) => {
            state::requeue_sending_outbox(conn, destination, &operation.operation_id)?;
            center.mark_attempt_queued(&operation.operation_id, Utc::now())?;
            return Err(error);
        }
        Err(error) => return Err(error),
    };
    if response.status == 412 {
        return handle_invitation_412(
            root,
            conn,
            target,
            client,
            destination,
            operation,
            event,
            &intent,
            body,
            &mut center,
        );
    }
    if matches!(response.status, 401 | 403) {
        state::pause_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "reauth_required",
        )?;
        center.disable_invitation_response(
            &operation.operation_id,
            "reauth_required",
            Utc::now(),
        )?;
        return Ok(0);
    }
    if !(200..300).contains(&response.status) {
        let retryable = response.status == 429 || response.status >= 500;
        let reason = format!("provider_http_{}", response.status);
        state::pause_outbox_operation(conn, destination, &operation.operation_id, &reason)?;
        center.finish_attempt_failed(
            &operation.operation_id,
            &reason,
            "Google did not accept the invitation response.",
            retryable,
            Utc::now(),
        )?;
        return Ok(0);
    }
    let confirmed = confirmed_event_response(client, remote_id, response)?;
    let observed = remote_self_response(&confirmed.body, &intent.self_email);
    if observed.as_deref() != Some(intent.response_status.as_str()) {
        state::pause_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "provider_confirmation_mismatch",
        )?;
        center.finish_attempt_failed(
            &operation.operation_id,
            "provider_failed",
            "Google did not confirm the selected invitation response.",
            true,
            Utc::now(),
        )?;
        return Ok(0);
    }
    import_invitation_provider_state(
        root,
        conn,
        target,
        destination,
        operation,
        event,
        &confirmed,
    )?;
    state::complete_outbox_operation(conn, destination, &operation.operation_id)?;
    center.finish_attempt_succeeded(&operation.operation_id, Utc::now())?;
    Ok(1)
}

#[allow(clippy::too_many_arguments)]
fn handle_invitation_412<H: HttpClient>(
    root: &Path,
    conn: &Connection,
    target: &EventSyncTarget,
    client: &CalendarClient<'_, H>,
    destination: &SyncDestination,
    operation: &crate::sync::state::OutboxOperation,
    canonical: &crate::model::event::Event,
    intent: &InvitationResponseOutboxIntent,
    body: serde_json::Value,
    center: &mut crate::notification_center::NotificationCenter,
) -> crate::Result<u32> {
    let remote_id = operation.google_event_id.as_deref().ok_or_else(|| {
        crate::JinError::Integrity("412 RSVP outbox row missing event id".to_string())
    })?;
    let remote = client.get_event(remote_id)?;
    if matches!(remote.status, 401 | 403) {
        state::pause_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "reauth_required",
        )?;
        center.disable_invitation_response(
            &operation.operation_id,
            "reauth_required",
            Utc::now(),
        )?;
        return Ok(0);
    }
    if matches!(remote.status, 404 | 410) {
        state::obsolete_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "invitation_missing",
        )?;
        center.finish_attempt_obsolete(
            &operation.operation_id,
            "The invitation no longer exists.",
            Utc::now(),
        )?;
        return Ok(0);
    }
    if remote.status != 200 {
        state::pause_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "conflict_unresolved",
        )?;
        center.finish_attempt_failed(
            &operation.operation_id,
            "provider_failed",
            "The invitation changed and could not be refreshed.",
            true,
            Utc::now(),
        )?;
        return Ok(0);
    }
    if remote.body.get("status").and_then(|value| value.as_str()) == Some("cancelled")
        || google_event_has_ended(&remote.body, Utc::now())
    {
        import_invitation_provider_state(
            root,
            conn,
            target,
            destination,
            operation,
            canonical,
            &remote,
        )?;
        state::obsolete_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "invitation_obsolete",
        )?;
        center.finish_attempt_obsolete(
            &operation.operation_id,
            "The invitation is no longer actionable.",
            Utc::now(),
        )?;
        return Ok(0);
    }
    match remote_self_response(&remote.body, &intent.self_email).as_deref() {
        Some(status) if status == intent.response_status => {
            import_invitation_provider_state(
                root,
                conn,
                target,
                destination,
                operation,
                canonical,
                &remote,
            )?;
            state::complete_outbox_operation(conn, destination, &operation.operation_id)?;
            center.finish_attempt_succeeded(&operation.operation_id, Utc::now())?;
            return Ok(1);
        }
        Some(status) if status != "needsAction" => {
            let observed = status.to_string();
            import_invitation_provider_state(
                root,
                conn,
                target,
                destination,
                operation,
                canonical,
                &remote,
            )?;
            state::complete_outbox_operation(conn, destination, &operation.operation_id)?;
            center.finish_attempt_superseded(&operation.operation_id, &observed, Utc::now())?;
            return Ok(0);
        }
        Some("needsAction") => {}
        _ => {
            state::pause_outbox_operation(
                conn,
                destination,
                &operation.operation_id,
                "self_attendee_changed",
            )?;
            center.disable_invitation_response(
                &operation.operation_id,
                "self_attendee_changed",
                Utc::now(),
            )?;
            return Ok(0);
        }
    }
    let refreshed_etag = remote
        .body
        .get("etag")
        .and_then(|value| value.as_str())
        .map(str::to_string)
        .or(remote.etag.clone())
        .ok_or_else(|| {
            crate::JinError::Integrity("refetched RSVP event missing etag".to_string())
        })?;
    if state::outbox_attempt_count(conn, destination, &operation.operation_id)? >= 1 {
        state::pause_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "rsvp_second_412",
        )?;
        center.finish_attempt_failed(
            &operation.operation_id,
            "provider_failed",
            "The invitation changed again. Review it before retrying.",
            true,
            Utc::now(),
        )?;
        return Ok(0);
    }
    state::prepare_outbox_retry(conn, destination, &operation.operation_id, &refreshed_etag)?;
    let retry_result = client.respond_to_event(remote_id, &refreshed_etag, body);
    let retry = match retry_result {
        Ok(response) => response,
        Err(error @ crate::JinError::Offline(_)) => {
            state::requeue_sending_outbox(conn, destination, &operation.operation_id)?;
            center.mark_attempt_queued(&operation.operation_id, Utc::now())?;
            return Err(error);
        }
        Err(error) => return Err(error),
    };
    if retry.status == 412 {
        state::pause_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "rsvp_second_412",
        )?;
        center.finish_attempt_failed(
            &operation.operation_id,
            "provider_failed",
            "The invitation changed again. Review it before retrying.",
            true,
            Utc::now(),
        )?;
        return Ok(0);
    }
    if matches!(retry.status, 401 | 403) {
        state::pause_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "reauth_required",
        )?;
        center.disable_invitation_response(
            &operation.operation_id,
            "reauth_required",
            Utc::now(),
        )?;
        return Ok(0);
    }
    if matches!(retry.status, 404 | 410) {
        state::obsolete_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "invitation_missing",
        )?;
        center.finish_attempt_obsolete(
            &operation.operation_id,
            "The invitation no longer exists.",
            Utc::now(),
        )?;
        return Ok(0);
    }
    if !(200..300).contains(&retry.status) {
        let reason = format!("provider_http_{}", retry.status);
        state::pause_outbox_operation(conn, destination, &operation.operation_id, &reason)?;
        center.finish_attempt_failed(
            &operation.operation_id,
            &reason,
            "Google did not accept the invitation response.",
            retry.status == 429 || retry.status >= 500,
            Utc::now(),
        )?;
        return Ok(0);
    }
    if retry.body.get("status").and_then(|value| value.as_str()) == Some("cancelled")
        || (retry.body.get("end").is_some() && google_event_has_ended(&retry.body, Utc::now()))
    {
        import_invitation_provider_state(
            root,
            conn,
            target,
            destination,
            operation,
            canonical,
            &retry,
        )?;
        state::obsolete_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "invitation_obsolete",
        )?;
        center.finish_attempt_obsolete(
            &operation.operation_id,
            "The invitation is no longer actionable.",
            Utc::now(),
        )?;
        return Ok(0);
    }
    let confirmed = confirmed_event_response(client, remote_id, retry)?;
    if matches!(confirmed.status, 401 | 403) {
        state::pause_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "reauth_required",
        )?;
        center.disable_invitation_response(
            &operation.operation_id,
            "reauth_required",
            Utc::now(),
        )?;
        return Ok(0);
    }
    if matches!(confirmed.status, 404 | 410) {
        state::obsolete_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "invitation_missing",
        )?;
        center.finish_attempt_obsolete(
            &operation.operation_id,
            "The invitation no longer exists.",
            Utc::now(),
        )?;
        return Ok(0);
    }
    if !(200..300).contains(&confirmed.status) {
        let reason = format!("provider_http_{}", confirmed.status);
        state::pause_outbox_operation(conn, destination, &operation.operation_id, &reason)?;
        center.finish_attempt_failed(
            &operation.operation_id,
            &reason,
            "Google did not confirm the invitation response.",
            confirmed.status == 429 || confirmed.status >= 500,
            Utc::now(),
        )?;
        return Ok(0);
    }
    if confirmed
        .body
        .get("status")
        .and_then(|value| value.as_str())
        == Some("cancelled")
        || google_event_has_ended(&confirmed.body, Utc::now())
    {
        import_invitation_provider_state(
            root,
            conn,
            target,
            destination,
            operation,
            canonical,
            &confirmed,
        )?;
        state::pause_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "invitation_obsolete",
        )?;
        center.finish_attempt_obsolete(
            &operation.operation_id,
            "The invitation is no longer actionable.",
            Utc::now(),
        )?;
        return Ok(0);
    }
    if remote_self_response(&confirmed.body, &intent.self_email).as_deref()
        != Some(intent.response_status.as_str())
    {
        state::pause_outbox_operation(
            conn,
            destination,
            &operation.operation_id,
            "provider_confirmation_mismatch",
        )?;
        center.finish_attempt_failed(
            &operation.operation_id,
            "provider_failed",
            "Google did not confirm the selected invitation response.",
            true,
            Utc::now(),
        )?;
        return Ok(0);
    }
    import_invitation_provider_state(
        root,
        conn,
        target,
        destination,
        operation,
        canonical,
        &confirmed,
    )?;
    state::complete_outbox_operation(conn, destination, &operation.operation_id)?;
    center.finish_attempt_succeeded(&operation.operation_id, Utc::now())?;
    Ok(1)
}

fn confirmed_event_response<H: HttpClient>(
    client: &CalendarClient<'_, H>,
    event_id: &str,
    response: crate::google::client::HttpResponse,
) -> crate::Result<crate::google::client::HttpResponse> {
    if response
        .body
        .get("id")
        .and_then(|value| value.as_str())
        .is_some()
    {
        return Ok(response);
    }
    client.get_event(event_id)
}

fn remote_self_response(resource: &serde_json::Value, self_email: &str) -> Option<String> {
    let matches = resource
        .get("attendees")
        .and_then(|value| value.as_array())?
        .iter()
        .filter(|attendee| {
            attendee.get("self").and_then(|value| value.as_bool()) == Some(true)
                && attendee.get("email").and_then(|value| value.as_str()) == Some(self_email)
        })
        .collect::<Vec<_>>();
    match matches.as_slice() {
        [attendee] => attendee
            .get("responseStatus")
            .and_then(|value| value.as_str())
            .map(str::to_string),
        _ => None,
    }
}

fn google_event_has_ended(resource: &serde_json::Value, now: chrono::DateTime<Utc>) -> bool {
    let Some(end) = resource.get("end") else {
        return true;
    };
    if let Some(value) = end.get("dateTime").and_then(|value| value.as_str()) {
        return chrono::DateTime::parse_from_rfc3339(value)
            .map(|value| value.with_timezone(&Utc) <= now)
            .unwrap_or(true);
    }
    if let Some(value) = end.get("date").and_then(|value| value.as_str()) {
        return chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
            .map(|date| date <= now.date_naive())
            .unwrap_or(true);
    }
    true
}

fn canonical_event_has_ended(
    event: &crate::model::event::Event,
    now: chrono::DateTime<Utc>,
) -> bool {
    match &event.frontmatter.end {
        crate::model::event::TemporalValue::Date(date) => *date <= now.date_naive(),
        crate::model::event::TemporalValue::DateTime(value) => {
            let tzid = event
                .frontmatter
                .end_tzid
                .as_deref()
                .or(event.frontmatter.start_tzid.as_deref())
                .unwrap_or("UTC");
            crate::time::resolve_to_utc(*value, tzid)
                .map(|resolved| resolved.utc() <= now)
                .unwrap_or(true)
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn import_invitation_provider_state(
    root: &Path,
    conn: &Connection,
    target: &EventSyncTarget,
    destination: &SyncDestination,
    operation: &crate::sync::state::OutboxOperation,
    canonical: &crate::model::event::Event,
    response: &crate::google::client::HttpResponse,
) -> crate::Result<()> {
    let mut frontmatter = google_to_jin(&response.body, &operation.jin_id, &target.calendar_id)?;
    frontmatter.master_id = canonical.frontmatter.master_id.clone();
    let event = crate::model::event::Event {
        frontmatter,
        body: canonical.body.clone(),
    };
    let projected_revision = format!(
        "sha256:{:x}",
        Sha256::digest(fs::render_event_bytes(&event)?)
    );
    let current_revision = format!(
        "sha256:{:x}",
        Sha256::digest(std::fs::read(
            root.join("events")
                .join(fs::event_filename(&operation.jin_id))
        )?)
    );
    let write_projection = !crate::Config::is_portable_workspace(root)
        || current_revision == operation.canonical_revision;
    if write_projection {
        fs::write_event(&root.join("events"), &event)?;
        crate::google::route_ownership::stamp_clean_if_current(
            &root.join("events"),
            &operation.jin_id,
            &projected_revision,
        )?;
    }
    state::upsert_scoped_entry(
        conn,
        &ScopedEventSyncEntry {
            destination: destination.clone(),
            jin_id: operation.jin_id.clone(),
            recurrence_key: operation.recurrence_key.clone(),
            google_event_id: operation.google_event_id.clone(),
            ical_uid: event.frontmatter.ical_uid.clone(),
            etag: response
                .body
                .get("etag")
                .and_then(|value| value.as_str())
                .map(str::to_string)
                .or(response.etag.clone()),
            google_updated: response
                .body
                .get("updated")
                .and_then(|value| value.as_str())
                .map(str::to_string),
            last_synced_at: Some(Utc::now().to_rfc3339()),
        },
    )?;
    Ok(())
}
