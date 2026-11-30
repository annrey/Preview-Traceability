fn main() {
    println!(
        "cargo:rustc-env=PREVIEW_TARGET_TRIPLE={}",
        std::env::var("TARGET").expect("cargo must provide TARGET")
    );
    println!(
        "cargo:rustc-env=PREVIEW_PROFILE={}",
        std::env::var("PROFILE").expect("cargo must provide PROFILE")
    );
}
