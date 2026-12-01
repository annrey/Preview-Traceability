fn main() {
    println!(
        "cargo:rustc-env=PREVIEW_TARGET_TRIPLE={}",
        std::env::var("TARGET").expect("cargo must provide TARGET")
    );
    let fallback_profile = std::env::var("PROFILE").expect("cargo must provide PROFILE");
    let profile_dir = std::env::var("OUT_DIR")
        .ok()
        .and_then(|out_dir| {
            let out_dir = std::path::Path::new(&out_dir);
            let hash_dir = out_dir.parent()?;
            let build_dir = hash_dir.parent()?;
            if build_dir.file_name()? != std::ffi::OsStr::new("build") {
                return None;
            }
            build_dir
                .parent()?
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
        })
        .unwrap_or(fallback_profile);
    println!("cargo:rustc-env=PREVIEW_PROFILE_DIR={profile_dir}");
}
