//! Workbench-owned finding store: findings and the exact original bundle
//! bytes they anchor to, persisted locally so a review survives restarts.
//!
//! A finding's ID is the SHA-256 of its canonical bytes — saving is
//! idempotent, so a retry after a lost acknowledgement lands on the same
//! ID the first attempt used, which is exactly how a caller checks whether
//! the save already happened. Writes follow the same discipline as
//! `confirm`: unique temp file, never clobber, rename into place, clean up
//! on failure.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use sha2::Digest as _;

/// Root of the workbench-owned store. `PREVIEW_TRACEABILITY_HOME` overrides
/// the default for tests and isolated runs; the store never writes anywhere
/// else.
pub fn store_root() -> PathBuf {
    if let Ok(custom) = std::env::var("PREVIEW_TRACEABILITY_HOME") {
        return PathBuf::from(custom);
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".preview-traceability")
}

fn findings_dir(root: &Path) -> PathBuf {
    root.join("findings")
}

fn bundles_dir(root: &Path) -> PathBuf {
    root.join("bundles")
}

/// Write `bytes` to `target` atomically: unique temp file, fsync-free but
/// crash-tolerant rename, cleanup of our own temp on failure, never removing
/// a file we did not create.
fn atomic_write(target: &Path, bytes: &[u8]) -> io::Result<()> {
    if target.exists() {
        // Content-addressed stores are write-once; the same bytes under the
        // same name are a successful no-op, different bytes are corruption.
        let existing = fs::read(target)?;
        if existing == bytes {
            return Ok(());
        }
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!(
                "{} already exists with different content — the store is corrupted or the ID collided",
                target.display()
            ),
        ));
    }
    let tmp = target.with_extension(format!("{}-tmp", std::process::id()));
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    let result = (|| -> io::Result<()> {
        std::io::Write::write_all(&mut file, bytes)?;
        drop(file);
        fs::rename(&tmp, target)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// Archive the exact bundle bytes a finding anchors to, keyed by digest.
/// The same bytes are stored once no matter how many findings reference
/// them — the digest is the deduplication key.
/// The store holds byte-exact copies of private bundles — restrict it to the
/// owner regardless of the inherited umask.
fn restrict_dir(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

fn valid_digest(digest: &str) -> bool {
    digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit())
}

/// `serde_json::Value` collapses duplicate object names, but byte-exact
/// review must not silently turn two submitted claims into one. The input is
/// already known to be valid JSON, so this scanner only tracks container
/// punctuation and decodes object names with serde's string escaping rules.
pub(crate) fn reject_duplicate_object_keys(bytes: &[u8]) -> Result<(), String> {
    struct Frame {
        object: bool,
        keys: std::collections::HashSet<String>,
        expect_key: bool,
    }
    let mut stack: Vec<Frame> = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'{' => stack.push(Frame {
                object: true,
                keys: std::collections::HashSet::new(),
                expect_key: true,
            }),
            b'[' => stack.push(Frame {
                object: false,
                keys: std::collections::HashSet::new(),
                expect_key: false,
            }),
            b'}' | b']' => {
                let _ = stack.pop();
            }
            b',' => {
                if let Some(top) = stack.last_mut() {
                    if top.object {
                        top.expect_key = true;
                    }
                }
            }
            b':' => {
                if let Some(top) = stack.last_mut() {
                    if top.object {
                        top.expect_key = false;
                    }
                }
            }
            b'"' => {
                let start = index;
                index += 1;
                while index < bytes.len() {
                    match bytes[index] {
                        b'\\' => index += 1,
                        b'"' => break,
                        _ => {}
                    }
                    index += 1;
                }
                if index >= bytes.len() {
                    return Err("finding JSON is not valid".into());
                }
                if let Some(top) = stack.last_mut() {
                    if top.object && top.expect_key {
                        let key: String = serde_json::from_slice(&bytes[start..=index])
                            .map_err(|_| "finding object key is not valid JSON".to_string())?;
                        if !top.keys.insert(key) {
                            return Err("finding JSON contains a duplicate object key".into());
                        }
                        top.expect_key = false;
                    }
                }
            }
            _ => {}
        }
        index += 1;
    }
    Ok(())
}

fn archive_bundle(root: &Path, digest: &str, bytes: &[u8]) -> io::Result<()> {
    if !valid_digest(digest) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "bundle digest must be hexadecimal"));
    }
    let dir = bundles_dir(root);
    fs::create_dir_all(&dir)?;
    restrict_dir(&dir)?;
    atomic_write(&dir.join(format!("{digest}.json")), bytes)
}

#[derive(Debug, PartialEq, Eq)]
pub enum VerifiedArchive {
    Missing,
    Unreadable(String),
    DigestMismatch,
}

/// Availability of the original bundle means present AND byte-consistent with
/// its digest — a restore under the wrong filename is not availability.
pub fn verified_archive(
    root: &Path,
    digest: &str,
    sha256: impl Fn(&[u8]) -> String,
) -> Result<Vec<u8>, VerifiedArchive> {
    let bytes = archived_bundle(root, digest).map_err(|e| match e {
        ArchiveError::NotFound => VerifiedArchive::Missing,
        ArchiveError::Unreadable(error) => VerifiedArchive::Unreadable(error),
    })?;
    if sha256(&bytes) != digest {
        return Err(VerifiedArchive::DigestMismatch);
    }
    Ok(bytes)
}

#[derive(Debug, PartialEq, Eq)]
pub enum ArchiveError {
    NotFound,
    Unreadable(String),
}

/// A missing archive and an unreadable one are different outcomes — a
/// permission or IO failure must never masquerade as absence.
pub fn archived_bundle(root: &Path, digest: &str) -> Result<Vec<u8>, ArchiveError> {
    if !valid_digest(digest) {
        return Err(ArchiveError::NotFound);
    }
    fs::read(bundles_dir(root).join(format!("{digest}.json"))).map_err(|e| {
        if e.kind() == io::ErrorKind::NotFound {
            ArchiveError::NotFound
        } else {
            ArchiveError::Unreadable(e.to_string())
        }
    })
}

/// The anchor must resolve in the exact bundle being archived — a finding
/// pinned to a snapshot or object the bundle does not contain could never be
/// re-read against it.
pub fn validate_anchor(bundle_bytes: &[u8], finding: &Value) -> Result<(), String> {
    let bundle: Value = serde_json::from_slice(bundle_bytes)
        .map_err(|e| format!("workbench bundle failed to parse: {e}"))?;
    let snapshot = finding["anchor"]["snapshotId"].as_str().unwrap_or_default();
    let object = finding["anchor"]["objectId"].as_str().unwrap_or_default();
    let empty = Vec::new();
    let versions = bundle["versions"].as_array().unwrap_or(&empty);
    let Some(version) = versions
        .iter()
        .find(|v| v["id"].as_str() == Some(snapshot))
    else {
        return Err(format!(
            "finding anchor references snapshot '{snapshot}', which the current bundle does not contain"
        ));
    };
    let nodes_empty = Vec::new();
    let known: Vec<&str> = version["nodes"]
        .as_array()
        .unwrap_or(&nodes_empty)
        .iter()
        .filter_map(|n| n["id"].as_str())
        .collect();
    if !known.contains(&object) {
        return Err(format!(
            "finding anchor references object '{object}', which snapshot '{snapshot}' does not contain"
        ));
    }
    Ok(())
}

/// Save a finding and the original bundle bytes it was exported from.
/// Returns the stable finding ID.
pub fn save_finding(
    root: &Path,
    finding_bytes: &[u8],
    bundle_digest: &str,
    bundle_bytes: &[u8],
    sha256: impl Fn(&[u8]) -> String,
) -> Result<String, String> {
    // The finding must at least parse and carry the anchor shape — the store
    // does not re-validate semantics (that is `review`'s job), but it never
    // archives bytes that cannot be a finding at all.
    let finding: Value = serde_json::from_slice(finding_bytes)
        .map_err(|e| format!("finding is not valid JSON: {e}"))?;
    reject_duplicate_object_keys(finding_bytes)?;
    if !matches!(finding["schemaVersion"].as_u64(), Some(1 | 2))
        || finding["anchor"]["snapshotId"].as_str().is_none()
        || finding["anchor"]["objectId"].as_str().is_none()
    {
        return Err("finding must carry schemaVersion 1 or 2 and an anchor with snapshotId and objectId".into());
    }
    validate_anchor(bundle_bytes, &finding)?;
    // A finding bound to a different bundle's digest must not be archived
    // against this one — the archived bytes would fail its own digest check.
    if let Some(bound) = finding["anchor"]["bundleSha256"].as_str() {
        if !bound.eq_ignore_ascii_case(bundle_digest) {
            return Err(
                "finding is bound to a different bundle digest; load that bundle before saving it"
                    .into(),
            );
        }
    }
    let normalized_digest = bundle_digest.to_ascii_lowercase();
    archive_bundle(root, &normalized_digest, bundle_bytes).map_err(|e| e.to_string())?;
    let id = sha256(finding_bytes);
    let submitted_json = String::from_utf8(finding_bytes.to_vec())
        .map_err(|_| "finding bytes must be valid UTF-8".to_string())?;
    let envelope = json!({
        "envelopeVersion": 2,
        "submittedJson": submitted_json,
        "meta": {
            "findingId": id,
            "bundleDigest": normalized_digest,
            "snapshotId": finding["anchor"]["snapshotId"],
            "objectId": finding["anchor"]["objectId"],
            "title": finding["title"],
        },
    });
    let dir = findings_dir(root);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    restrict_dir(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{id}.json"));
    if path.exists() {
        if let Ok(existing_bytes) = fs::read(&path) {
            if let Ok(existing) = serde_json::from_slice::<Value>(&existing_bytes) {
                let legacy_bundle_matches = finding["anchor"]["bundleSha256"].as_str().is_some()
                    || existing["meta"]["bundleDigest"]
                        .as_str()
                        .is_some_and(|stored| stored.eq_ignore_ascii_case(&normalized_digest));
                let same_legacy_claims = existing.get("envelopeVersion").is_none()
                    && existing["finding"] == finding
                    && existing["meta"]["findingId"]
                        .as_str()
                        .is_some_and(|stored_id| stored_id.eq_ignore_ascii_case(&id))
                    && legacy_bundle_matches;
                if same_legacy_claims {
                    return Ok(id);
                }
            }
        }
    }
    atomic_write(
        &path,
        serde_json::to_string_pretty(&envelope).unwrap().as_bytes(),
    )
    .map_err(|e| e.to_string())?;
    Ok(id)
}

#[derive(Debug)]
pub enum LoadError {
    NotFound,
    Corrupt(String),
}

/// A missing finding and an unreadable one are different outcomes — a corrupt
/// stored finding must never look like absence.
pub fn load_finding(root: &Path, id: &str) -> Result<Value, LoadError> {
    let path = findings_dir(root).join(format!("{id}.json"));
    let bytes = fs::read(&path).map_err(|e| {
        if e.kind() == io::ErrorKind::NotFound {
            LoadError::NotFound
        } else {
            LoadError::Corrupt(e.to_string())
        }
    })?;
    serde_json::from_slice(&bytes).map_err(|e| LoadError::Corrupt(e.to_string()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum FindingIntegrity {
    Rehashed,
    LegacyUnrehashable,
}

impl FindingIntegrity {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Rehashed => "rehashed",
            Self::LegacyUnrehashable => "legacy-unrehashable",
        }
    }
}

#[derive(Debug)]
pub struct FindingReadback {
    pub envelope: Value,
    pub finding: Value,
    pub meta: Value,
    pub finding_bytes: Option<Vec<u8>>,
    pub bundle_digest: String,
    pub integrity: FindingIntegrity,
}

fn corrupt(message: impl Into<String>) -> LoadError {
    LoadError::Corrupt(message.into())
}

fn digest_for_readback(finding: &Value, meta: &Value) -> String {
    finding["anchor"]["bundleSha256"]
        .as_str()
        .or_else(|| meta["bundleDigest"].as_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn derived_meta(finding: &Value, meta: &Value, finding_id: &str, bundle_digest: &str) -> Value {
    let mut derived = meta.clone();
    derived["findingId"] = json!(finding_id);
    derived["bundleDigest"] = json!(bundle_digest);
    derived["snapshotId"] = finding["anchor"]["snapshotId"].clone();
    derived["objectId"] = finding["anchor"]["objectId"].clone();
    derived["title"] = finding["title"].clone();
    derived
}

/// Read a stored finding through its integrity contract. Version-2 envelopes
/// are authoritative only when the exact submitted bytes rehash to both the
/// lookup key and embedded ID; legacy envelopes predate rehashable bytes and
/// remain readable with that limit explicit.
pub fn read_finding(
    root: &Path,
    id: &str,
    sha256: impl Fn(&[u8]) -> String,
) -> Result<FindingReadback, LoadError> {
    let envelope = load_finding(root, id)?;
    if let Some(version) = envelope.get("envelopeVersion") {
        if version.as_u64() != Some(2) {
            return Err(corrupt(format!(
                "unsupported envelope version {}; expected 2",
                version.as_u64().map(|v| v.to_string()).unwrap_or_else(|| "non-integer".into())
            )));
        }
        let submitted = envelope["submittedJson"]
            .as_str()
            .ok_or_else(|| corrupt("version-2 envelope is missing submitted bytes"))?;
        let finding_bytes = submitted.as_bytes().to_vec();
        let actual_id = sha256(&finding_bytes);
        let embedded_id = envelope["meta"]["findingId"]
            .as_str()
            .ok_or_else(|| corrupt("version-2 envelope is missing its finding ID"))?;
        if actual_id != id || embedded_id != actual_id {
            return Err(corrupt("stored finding bytes do not rehash to their finding ID"));
        }
        let finding: Value = serde_json::from_slice(&finding_bytes)
            .map_err(|_| corrupt("submitted finding bytes cannot be parsed"))?;
        reject_duplicate_object_keys(&finding_bytes)
            .map_err(|_| corrupt("submitted finding bytes contain duplicate object keys"))?;
        let bundle_digest = digest_for_readback(&finding, &envelope["meta"]);
        let meta = derived_meta(&finding, &envelope["meta"], &actual_id, &bundle_digest);
        return Ok(FindingReadback {
            envelope,
            finding,
            meta,
            finding_bytes: Some(finding_bytes),
            bundle_digest,
            integrity: FindingIntegrity::Rehashed,
        });
    }
    if envelope["finding"].is_object() && envelope["meta"].is_object() {
        let finding = envelope["finding"].clone();
        let meta = envelope["meta"].clone();
        let bundle_digest = digest_for_readback(&finding, &meta);
        return Ok(FindingReadback {
            envelope,
            finding,
            meta,
            finding_bytes: None,
            bundle_digest,
            integrity: FindingIntegrity::LegacyUnrehashable,
        });
    }
    Err(corrupt("stored finding is neither a supported version-2 envelope nor a legacy envelope"))
}

/// Err means the store itself cannot be enumerated — a permission or IO
/// failure is never the same answer as an empty store.
pub fn list_findings(root: &Path) -> Result<Vec<Value>, String> {
    let entries = match fs::read_dir(findings_dir(root)) {
        Ok(entries) => entries,
        // No store directory yet is a genuinely empty store.
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("finding store cannot be enumerated: {e}")),
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        // An unreadable entry is not absence: surface it as damaged rather
        // than flattening the store to a clean-looking list.
        let damaged = || {
            json!({
                "findingId": path.file_stem().and_then(|s| s.to_str()).unwrap_or("unknown"),
                "damaged": true,
                "title": "(stored finding cannot be read)",
            })
        };
        match path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .map(|id| read_finding(root, id, |bytes| format!("{:x}", sha2::Sha256::digest(bytes))))
        {
            Some(Ok(readback)) => {
                let mut meta = readback.meta;
                meta["findingIntegrity"] = json!(readback.integrity.as_str());
                out.push(meta);
            }
            _ => out.push(damaged()),
        }
    }
    out.sort_by(|a, b| a["findingId"].as_str().cmp(&b["findingId"].as_str()));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sha256(bytes: &[u8]) -> String {
        use sha2::Digest;
        format!("{:x}", sha2::Sha256::digest(bytes))
    }

    fn test_root() -> PathBuf {
        // Tests in one process share the pid and run in parallel — unique
        // roots per test or they trample each other's files.
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let unique = COUNTER.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "pt-findings-test-{}-{unique}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.subsec_nanos())
                .unwrap_or_default()
        ));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn finding() -> Vec<u8> {
        serde_json::to_vec(&json!({
            "schemaVersion": 1,
            "anchor": {"snapshotId": "v1", "objectId": "target:start"},
            "title": "Start fails",
            "reproduction": "click",
            "expected": "starts",
            "actual": "fails",
        }))
        .unwrap()
    }

    #[test]
    fn saving_is_idempotent_and_archives_original_bytes() {
        let root = test_root();
        let bundle = br#"{"schemaVersion":1,"versions":[{"id":"v1","nodes":[{"id":"target:start","kind":"target"}]}]}"#;
        let digest = sha256(bundle);
        let first = save_finding(&root, &finding(), &digest, bundle, sha256).unwrap();
        let second = save_finding(&root, &finding(), &digest, bundle, sha256).unwrap();
        assert_eq!(first, second, "same finding bytes land on the same ID");
        assert_eq!(archived_bundle(&root, &digest).as_deref(), Ok(&bundle[..]));
        let loaded = load_finding(&root, &first).unwrap();
        let round_tripped: Value = serde_json::from_str(loaded["submittedJson"].as_str().unwrap()).unwrap();
        assert_eq!(round_tripped["title"], json!("Start fails"));
        let list = list_findings(&root).unwrap();
        assert_eq!(list.len(), 1, "a retried save never duplicates the finding");
        assert_eq!(list[0]["bundleDigest"], json!(digest));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn archive_digest_is_a_hex_filename_component_not_a_path() {
        let root = test_root();
        let bundle = br#"{"schemaVersion":1,"versions":[{"id":"v1","nodes":[{"id":"target:start"}]}]}"#;
        let error = save_finding(&root, &finding(), "../outside", bundle, sha256).unwrap_err();
        assert!(error.contains("digest"), "{error}");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("outside.json"), bundle).unwrap();
        assert_eq!(archived_bundle(&root, "../outside"), Err(ArchiveError::NotFound));
        assert_eq!(fs::read(root.join("outside.json")).unwrap(), bundle);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_bytes_that_cannot_be_a_finding() {
        let root = test_root();
        assert!(save_finding(&root, b"not json", "d", b"{}", sha256).is_err());
        assert!(save_finding(&root, b"{}", "d", b"{}", sha256).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn conflicting_content_at_an_existing_id_is_an_error_not_overwrite() {
        let root = test_root();
        let bundle = br#"{"versions":[{"id":"v1","nodes":[{"id":"target:start"}]}]}"#;
        let digest = sha256(bundle);
        let id = save_finding(&root, &finding(), &digest, bundle, sha256).unwrap();
        // Corrupt the stored file, then retry the same save: the store must
        // refuse rather than silently overwrite.
        let path = findings_dir(&root).join(format!("{id}.json"));
        fs::write(&path, b"corrupted").unwrap();
        assert!(save_finding(&root, &finding(), &digest, bundle, sha256).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn verified_archive_distinguishes_missing_mismatch_and_valid() {
        let root = test_root();
        let bundle = br#"{"versions":[{"id":"v1","nodes":[{"id":"target:start"}]}]}"#;
        let digest = sha256(bundle);
        save_finding(&root, &finding(), &digest, bundle, sha256).unwrap();
        assert!(verified_archive(&root, &digest, sha256).is_ok());
        // Missing archive is distinct.
        let missing = "00".repeat(32);
        assert!(matches!(
            verified_archive(&root, &missing, sha256),
            Err(VerifiedArchive::Missing)
        ));
        // Bytes restored under the wrong digest are not availability.
        let wrong = bundles_dir(&root).join(format!("{digest}.json"));
        fs::write(&wrong, b"corrupted bytes").unwrap();
        assert!(matches!(
            verified_archive(&root, &digest, sha256),
            Err(VerifiedArchive::DigestMismatch)
        ));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn new_envelope_preserves_exact_submitted_bytes() {
        let root = test_root();
        let bundle = br#"{"schemaVersion":1,"versions":[{"id":"v1","nodes":[{"id":"target:start","kind":"target"}]}]}"#;
        let digest = sha256(bundle);
        let submitted = concat!(
            "{\r\n",
            "  \"schemaVersion\": 1,\r\n",
            "  \"anchor\": {\"snapshotId\": \"v1\", \"objectId\": \"target:start\"},\r\n",
            "  \"title\": \"Start \\u2026 fails\",\r\n",
            "  \"reproduction\": \"click\",\r\n",
            "  \"expected\": \"starts\",\r\n",
            "  \"actual\": \"fails\"\r\n",
            "}\n",
        )
        .as_bytes()
        .to_vec();
        let id = save_finding(&root, &submitted, &digest, bundle, sha256).unwrap();
        let envelope = load_finding(&root, &id).unwrap();
        assert_eq!(envelope["envelopeVersion"], json!(2));
        assert_eq!(
            envelope["submittedJson"].as_str().unwrap().as_bytes(),
            submitted.as_slice()
        );
        assert_eq!(envelope["meta"]["findingId"], json!(sha256(&submitted)));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn byte_equivalent_json_with_different_whitespace_gets_distinct_ids() {
        let root = test_root();
        let bundle = br#"{"schemaVersion":1,"versions":[{"id":"v1","nodes":[{"id":"target:start","kind":"target"}]}]}"#;
        let digest = sha256(bundle);
        let compact = br#"{"schemaVersion":1,"anchor":{"snapshotId":"v1","objectId":"target:start"},"title":"Start fails","reproduction":"click","expected":"starts","actual":"fails"}"#.to_vec();
        let pretty = concat!(
            "{\n",
            "  \"schemaVersion\": 1,\n",
            "  \"anchor\": { \"snapshotId\": \"v1\", \"objectId\": \"target:start\" },\n",
            "  \"title\": \"Start fails\",\n",
            "  \"reproduction\": \"click\",\n",
            "  \"expected\": \"starts\",\n",
            "  \"actual\": \"fails\"\n",
            "}\n",
        )
        .as_bytes()
        .to_vec();
        assert_eq!(
            serde_json::from_slice::<Value>(&compact).unwrap(),
            serde_json::from_slice::<Value>(&pretty).unwrap()
        );
        let compact_id = save_finding(&root, &compact, &digest, bundle, sha256).unwrap();
        let pretty_id = save_finding(&root, &pretty, &digest, bundle, sha256).unwrap();
        assert_ne!(compact_id, pretty_id);
        for (id, original) in [(compact_id, compact), (pretty_id, pretty)] {
            let envelope = load_finding(&root, &id).unwrap();
            assert_eq!(
                envelope["submittedJson"].as_str().unwrap().as_bytes(),
                original.as_slice()
            );
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn mixed_case_bound_digest_uses_same_archive_key_without_rewriting_bytes() {
        let root = test_root();
        let bundle = br#"{"schemaVersion":1,"versions":[{"id":"v1","nodes":[{"id":"target:start","kind":"target"}]}]}"#;
        let digest = sha256(bundle);
        let upper = digest.to_ascii_uppercase();
        let submitted = format!(
            "{{\"schemaVersion\":1,\"anchor\":{{\"snapshotId\":\"v1\",\"objectId\":\"target:start\",\"bundleSha256\":\"{upper}\"}},\"title\":\"Start fails\",\"reproduction\":\"click\",\"expected\":\"starts\",\"actual\":\"fails\"}}"
        )
        .into_bytes();
        let id = save_finding(&root, &submitted, &digest, bundle, sha256).unwrap();
        let envelope = load_finding(&root, &id).unwrap();
        let round_tripped = envelope["submittedJson"].as_str().unwrap();
        assert!(round_tripped.contains(&upper));
        let archive_names: Vec<String> = fs::read_dir(bundles_dir(&root))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert!(archive_names.iter().any(|name| name == &format!("{digest}.json")));
        assert!(!archive_names.iter().any(|name| name == &format!("{upper}.json")));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn readback_rehashes_v2_and_ignores_cached_metadata_drift() {
        let root = test_root();
        let bundle = br#"{"schemaVersion":1,"versions":[{"id":"v1","nodes":[{"id":"target:start","kind":"target"}]}]}"#;
        let digest = sha256(bundle);
        let submitted = format!(
            "{{\"schemaVersion\":1,\"anchor\":{{\"snapshotId\":\"v1\",\"objectId\":\"target:start\",\"bundleSha256\":\"{digest}\"}},\"title\":\"Start fails\",\"reproduction\":\"click\",\"expected\":\"starts\",\"actual\":\"fails\"}}"
        )
        .into_bytes();
        let id = save_finding(&root, &submitted, &digest, bundle, sha256).unwrap();
        let path = findings_dir(&root).join(format!("{id}.json"));
        let mut envelope: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        envelope["meta"]["title"] = json!("edited cache");
        envelope["meta"]["snapshotId"] = json!("edited-snapshot");
        envelope["meta"]["objectId"] = json!("edited-object");
        envelope["meta"]["bundleDigest"] = json!("00".repeat(32));
        fs::write(&path, serde_json::to_string_pretty(&envelope).unwrap()).unwrap();

        let readback = read_finding(&root, &id, sha256).unwrap();
        assert_eq!(readback.integrity, FindingIntegrity::Rehashed);
        assert_eq!(readback.integrity.as_str(), "rehashed");
        assert_eq!(readback.envelope["envelopeVersion"], json!(2));
        assert_eq!(readback.finding_bytes, Some(submitted.clone()));
        assert_eq!(readback.finding["title"], json!("Start fails"));
        assert_eq!(readback.meta["snapshotId"], json!("v1"));
        assert_eq!(readback.meta["objectId"], json!("target:start"));
        assert_eq!(readback.bundle_digest, digest);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn damaged_v2_submitted_bytes_are_corrupt_not_rescued_by_cache() {
        let root = test_root();
        let bundle = br#"{"schemaVersion":1,"versions":[{"id":"v1","nodes":[{"id":"target:start","kind":"target"}]}]}"#;
        let digest = sha256(bundle);
        let id = save_finding(&root, &finding(), &digest, bundle, sha256).unwrap();
        let path = findings_dir(&root).join(format!("{id}.json"));
        let mut envelope: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        envelope["submittedJson"] = json!(envelope["submittedJson"].as_str().unwrap().replace("Start fails", "Changed claim"));
        fs::write(&path, serde_json::to_string_pretty(&envelope).unwrap()).unwrap();
        assert!(matches!(read_finding(&root, &id, sha256), Err(LoadError::Corrupt(_))));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn legacy_envelope_is_readable_but_unrehashable() {
        let root = test_root();
        let id = "a".repeat(64);
        let legacy = json!({
            "finding": {
                "schemaVersion": 1,
                "anchor": {"snapshotId": "v1", "objectId": "target:start"},
                "title": "Legacy title",
                "reproduction": "click",
                "expected": "starts",
                "actual": "fails"
            },
            "meta": {
                "findingId": id,
                "bundleDigest": "b".repeat(64),
                "snapshotId": "v1",
                "objectId": "target:start",
                "title": "Legacy title"
            }
        });
        fs::create_dir_all(findings_dir(&root)).unwrap();
        fs::write(
            findings_dir(&root).join(format!("{id}.json")),
            serde_json::to_string_pretty(&legacy).unwrap(),
        )
        .unwrap();
        let readback = read_finding(&root, &id, sha256).unwrap();
        assert_eq!(readback.integrity, FindingIntegrity::LegacyUnrehashable);
        assert_eq!(readback.finding_bytes, None);
        assert_eq!(readback.finding["title"], json!("Legacy title"));
        assert_eq!(readback.bundle_digest, "b".repeat(64));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn unknown_envelope_version_fails_explicitly() {
        let root = test_root();
        let id = "c".repeat(64);
        fs::create_dir_all(findings_dir(&root)).unwrap();
        fs::write(
            findings_dir(&root).join(format!("{id}.json")),
            serde_json::to_string_pretty(&json!({"envelopeVersion": 99, "meta": {"findingId": id}})).unwrap(),
        )
        .unwrap();
        match read_finding(&root, &id, sha256) {
            Err(LoadError::Corrupt(error)) => assert!(error.contains("unsupported envelope version"), "{error}"),
            other => panic!("expected corrupt unsupported envelope, got {other:?}"),
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn missing_submitted_bytes_are_a_damaged_list_row() {
        let root = test_root();
        let bundle = br#"{"schemaVersion":1,"versions":[{"id":"v1","nodes":[{"id":"target:start","kind":"target"}]}]}"#;
        let digest = sha256(bundle);
        let id = save_finding(&root, &finding(), &digest, bundle, sha256).unwrap();
        let path = findings_dir(&root).join(format!("{id}.json"));
        let mut envelope: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        envelope.as_object_mut().unwrap().remove("submittedJson");
        fs::write(&path, serde_json::to_string_pretty(&envelope).unwrap()).unwrap();
        assert!(matches!(read_finding(&root, &id, sha256), Err(LoadError::Corrupt(_))));
        let list = list_findings(&root).unwrap();
        assert_eq!(list[0]["damaged"], json!(true));
        assert!(list[0].get("findingIntegrity").is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn legacy_readback_does_not_rewrite_the_envelope() {
        let root = test_root();
        let id = "d".repeat(64);
        let legacy = json!({
            "finding": {
                "schemaVersion": 1,
                "anchor": {"snapshotId": "v1", "objectId": "target:start"},
                "title": "Legacy title",
                "reproduction": "click",
                "expected": "starts",
                "actual": "fails"
            },
            "meta": {"findingId": id, "bundleDigest": "e".repeat(64)}
        });
        fs::create_dir_all(findings_dir(&root)).unwrap();
        let path = findings_dir(&root).join(format!("{id}.json"));
        let original = serde_json::to_vec_pretty(&legacy).unwrap();
        fs::write(&path, &original).unwrap();
        let readback = read_finding(&root, &id, sha256).unwrap();
        assert_eq!(readback.integrity.as_str(), "legacy-unrehashable");
        assert_eq!(fs::read(&path).unwrap(), original);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn same_id_retry_against_an_intact_legacy_envelope_is_a_noop() {
        let root = test_root();
        let bundle = br#"{"schemaVersion":1,"versions":[{"id":"v1","nodes":[{"id":"target:start","kind":"target"}]}]}"#;
        let digest = sha256(bundle);
        let submitted = finding();
        let id = sha256(&submitted);
        let parsed: Value = serde_json::from_slice(&submitted).unwrap();
        let legacy = json!({
            "finding": parsed,
            "meta": {
                "findingId": id,
                "bundleDigest": digest,
                "snapshotId": "v1",
                "objectId": "target:start",
                "title": "Start fails"
            }
        });
        fs::create_dir_all(findings_dir(&root)).unwrap();
        let path = findings_dir(&root).join(format!("{id}.json"));
        let original = serde_json::to_vec_pretty(&legacy).unwrap();
        fs::write(&path, &original).unwrap();
        assert_eq!(save_finding(&root, &submitted, &digest, bundle, sha256).unwrap(), id);
        assert_eq!(fs::read(&path).unwrap(), original);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn unbound_legacy_retry_against_another_bundle_is_not_acknowledged() {
        let root = test_root();
        let bundle_one = br#"{"schemaVersion":1,"versions":[{"id":"v1","nodes":[{"id":"target:start","kind":"target"}]}]}"#;
        let bundle_two = br#"{"schemaVersion":1,"versions":[{"id":"v1","label":"different bytes","nodes":[{"id":"target:start","kind":"target"}]}]}"#;
        let digest_one = sha256(bundle_one);
        let digest_two = sha256(bundle_two);
        let submitted = finding();
        let id = sha256(&submitted);
        let parsed: Value = serde_json::from_slice(&submitted).unwrap();
        let legacy = json!({
            "finding": parsed,
            "meta": {"findingId": id, "bundleDigest": digest_one}
        });
        fs::create_dir_all(findings_dir(&root)).unwrap();
        fs::write(
            findings_dir(&root).join(format!("{id}.json")),
            serde_json::to_vec_pretty(&legacy).unwrap(),
        )
        .unwrap();
        assert!(save_finding(&root, &submitted, &digest_two, bundle_two, sha256).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn duplicate_object_keys_are_rejected_instead_of_collapsed() {
        let root = test_root();
        let bundle = br#"{"schemaVersion":1,"versions":[{"id":"v1","nodes":[{"id":"target:start","kind":"target"}]}]}"#;
        let digest = sha256(bundle);
        let duplicate = br#"{"schemaVersion":1,"anchor":{"snapshotId":"v1","objectId":"target:start","objectId":"target:start"},"title":"Start fails","reproduction":"click","expected":"starts","actual":"fails"}"#;
        assert!(save_finding(&root, duplicate, &digest, bundle, sha256).is_err());
        assert!(reject_duplicate_object_keys(
            br#"{"anchor":{"objectId":"a","obje\u0063tId":"b"}}"#
        )
        .is_err());
        assert!(reject_duplicate_object_keys(br#"{"items":[{"id":1},{"id":2}]}"#).is_ok());

        let valid = finding();
        let id = save_finding(&root, &valid, &digest, bundle, sha256).unwrap();
        let path = findings_dir(&root).join(format!("{id}.json"));
        let mut envelope: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        envelope["submittedJson"] = json!(String::from_utf8_lossy(duplicate));
        envelope["meta"]["findingId"] = json!(sha256(duplicate));
        fs::write(&path, serde_json::to_string_pretty(&envelope).unwrap()).unwrap();
        let duplicate_id = sha256(duplicate);
        fs::rename(&path, findings_dir(&root).join(format!("{duplicate_id}.json"))).unwrap();
        assert!(matches!(
            read_finding(&root, &duplicate_id, sha256),
            Err(LoadError::Corrupt(_))
        ));
        let _ = fs::remove_dir_all(&root);
    }
}
