//! Ephemeral proof that a portable migration completed on this process.
//!
//! A path alone is never enough to promote a migration: the proof binds the
//! exact legacy root, fresh portable root and canonical byte manifests.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use jin_core::ops::export::ExportManifest;

#[derive(Clone)]
pub(super) struct CompletedMigrationProof {
    pub source: PathBuf,
    pub destination: PathBuf,
    pub source_manifest: ExportManifest,
    pub destination_manifest: ExportManifest,
    pub portable_workspace_marker: Vec<u8>,
    pub created: Instant,
}

static PROOFS: OnceLock<Mutex<BTreeMap<PathBuf, CompletedMigrationProof>>> = OnceLock::new();
fn proofs() -> &'static Mutex<BTreeMap<PathBuf, CompletedMigrationProof>> {
    PROOFS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

pub(super) fn record(proof: CompletedMigrationProof) {
    let mut proofs = proofs().lock().expect("migration proof lock");
    proofs.retain(|_, proof| proof.created.elapsed() < std::time::Duration::from_secs(10 * 60));
    proofs.insert(proof.destination.clone(), proof);
}

pub(super) fn consume(destination: &Path) -> Option<CompletedMigrationProof> {
    proofs()
        .lock()
        .expect("migration proof lock")
        .remove(destination)
}
