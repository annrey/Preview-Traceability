use std::path::{Path, PathBuf};

fn usable_web_dist(base: &Path) -> Option<PathBuf> {
    let dir = base.join("web/dist");
    if dir.join("index.html").is_file() {
        Some(dir)
    } else {
        None
    }
}

fn usable_demo_bundle(base: &Path) -> Option<PathBuf> {
    let path = base.join("examples/demo.bundle.json");
    if path.is_file() { Some(path) } else { None }
}

pub fn resolve_web_dist(exe_dir: &Path, dev_root: Option<&Path>) -> Option<PathBuf> {
    usable_web_dist(exe_dir).or_else(|| dev_root.and_then(usable_web_dist))
}

pub fn resolve_demo_bundle(exe_dir: &Path, dev_root: Option<&Path>) -> Option<PathBuf> {
    usable_demo_bundle(exe_dir).or_else(|| dev_root.and_then(usable_demo_bundle))
}

fn executable_dir() -> Result<PathBuf, String> {
    let executable = std::env::current_exe()
        .map_err(|error| format!("could not locate the current executable: {error}"))?;
    executable
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| "current executable has no parent directory".to_string())
}

fn dev_root_for_executable(exe_dir: &Path) -> Option<&'static Path> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let target = root.join("target");
    let relative = exe_dir.strip_prefix(&target).ok()?;
    let parts: Vec<String> = relative
        .components()
        .map(|component| component.as_os_str().to_string_lossy().into_owned())
        .collect();
    if cargo_output_dir(
        &parts,
        env!("PREVIEW_TARGET_TRIPLE"),
        env!("PREVIEW_PROFILE_DIR"),
    ) {
        Some(root)
    } else {
        None
    }
}

fn cargo_output_dir(parts: &[String], target_triple: &str, profile_dir: &str) -> bool {
    let is_profile = |part: &String| part == profile_dir;
    match parts {
        [output_profile] => is_profile(output_profile),
        [first, second] => {
            (first == target_triple && is_profile(second))
                || (is_profile(first) && second == "deps")
        }
        [triple, output_profile, deps] => {
            triple == target_triple && is_profile(output_profile) && deps == "deps"
        }
        _ => false,
    }
}

pub fn web_dist_dir() -> Result<PathBuf, String> {
    let exe_dir = executable_dir()?;
    resolve_web_dist(&exe_dir, dev_root_for_executable(&exe_dir)).ok_or_else(|| {
        "portable web assets are unavailable: expected web/dist with index.html beside the executable".into()
    })
}

pub fn demo_bundle_path() -> PathBuf {
    let exe_dir = executable_dir().unwrap_or_else(|_| PathBuf::from("."));
    resolve_demo_bundle(&exe_dir, dev_root_for_executable(&exe_dir))
        .unwrap_or_else(|| exe_dir.join("examples/demo.bundle.json"))
}

#[cfg(test)]
mod tests {
    use super::{cargo_output_dir, dev_root_for_executable, resolve_demo_bundle, resolve_web_dist};
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(name: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "preview-assets-{name}-{}-{unique}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn write_index(root: &Path) {
        let dist = root.join("web/dist");
        fs::create_dir_all(&dist).unwrap();
        fs::write(dist.join("index.html"), "<html></html>").unwrap();
    }

    fn write_demo(root: &Path) {
        let examples = root.join("examples");
        fs::create_dir_all(&examples).unwrap();
        fs::write(examples.join("demo.bundle.json"), b"{}").unwrap();
    }

    #[test]
    fn resolve_web_dist_prefers_executable_adjacent_assets() {
        let root = temp_root("web-priority");
        let exe = root.join("exe");
        let dev = root.join("dev");
        write_index(&exe);
        write_index(&dev);
        assert_eq!(
            resolve_web_dist(&exe, Some(&dev)),
            Some(exe.join("web/dist"))
        );
    }

    #[test]
    fn resolve_web_dist_uses_dev_root_only_when_packaged_assets_are_absent() {
        let root = temp_root("web-fallback");
        let exe = root.join("exe");
        let dev = root.join("dev");
        fs::create_dir_all(&exe).unwrap();
        write_index(&dev);
        assert_eq!(
            resolve_web_dist(&exe, Some(&dev)),
            Some(dev.join("web/dist"))
        );
    }

    #[test]
    fn resolve_web_dist_returns_none_when_neither_asset_tree_exists() {
        let root = temp_root("web-missing");
        let exe = root.join("exe");
        let dev = root.join("dev");
        fs::create_dir_all(&exe).unwrap();
        fs::create_dir_all(&dev).unwrap();
        assert_eq!(resolve_web_dist(&exe, Some(&dev)), None);
    }

    #[test]
    fn resolve_web_dist_rejects_asset_directory_without_index_html() {
        let root = temp_root("web-empty");
        let exe = root.join("exe");
        fs::create_dir_all(exe.join("web/dist")).unwrap();
        assert_eq!(resolve_web_dist(&exe, None), None);
    }


    #[test]
    fn dev_root_excludes_portable_packages_under_target() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let cargo_outputs = [
            root.join(format!("target/{}", env!("PREVIEW_PROFILE_DIR"))),
            root.join(format!("target/{}/deps", env!("PREVIEW_PROFILE_DIR"))),
            root.join(format!("target/{}/{}", env!("PREVIEW_TARGET_TRIPLE"), env!("PREVIEW_PROFILE_DIR"))),
            root.join(format!("target/{}/{}/deps", env!("PREVIEW_TARGET_TRIPLE"), env!("PREVIEW_PROFILE_DIR"))),
        ];
        for path in cargo_outputs {
            if cfg!(debug_assertions) {
                assert!(dev_root_for_executable(&path).is_some(), "{}", path.display());
            } else {
                assert!(dev_root_for_executable(&path).is_none(), "{}", path.display());
            }
        }
        assert!(dev_root_for_executable(&root.join("target/portable/preview-provenance")).is_none());
        assert!(dev_root_for_executable(&root.join("target/staging/preview-provenance")).is_none());
        assert!(dev_root_for_executable(&root.join("target/not-the-build-target/debug")).is_none());
    }

    #[test]
    fn dev_root_accepts_actual_test_executable_output_dir() {
        let exe = std::env::current_exe().unwrap();
        let exe_dir = exe.parent().unwrap();
        let checkout_target = Path::new(env!("CARGO_MANIFEST_DIR")).join("target");
        let expected = cfg!(debug_assertions) && exe_dir.strip_prefix(&checkout_target).is_ok();
        assert_eq!(
            dev_root_for_executable(exe_dir).is_some(),
            expected,
            "{}",
            exe_dir.display()
        );
    }

    fn path_parts(path: &str) -> Vec<String> {
        path.split('/').map(str::to_string).collect()
    }

    #[test]
    fn cargo_output_dir_uses_exact_target_and_profile() {
        assert!(cargo_output_dir(&path_parts("custom-dev"), "unit-test-target", "custom-dev"));
        assert!(cargo_output_dir(&path_parts("custom-dev/deps"), "unit-test-target", "custom-dev"));
        assert!(cargo_output_dir(&path_parts("unit-test-target/custom-dev"), "unit-test-target", "custom-dev"));
        assert!(cargo_output_dir(&path_parts("unit-test-target/custom-dev/deps"), "unit-test-target", "custom-dev"));
        assert!(!cargo_output_dir(&path_parts("other-target/custom-dev"), "unit-test-target", "custom-dev"));
        assert!(!cargo_output_dir(&path_parts("debug"), "unit-test-target", "custom-dev"));
    }

    #[test]
    fn resolve_demo_bundle_prefers_executable_adjacent_demo() {
        let root = temp_root("demo-priority");
        let exe = root.join("exe");
        let dev = root.join("dev");
        write_demo(&exe);
        write_demo(&dev);
        assert_eq!(
            resolve_demo_bundle(&exe, Some(&dev)),
            Some(exe.join("examples/demo.bundle.json"))
        );
    }
}
