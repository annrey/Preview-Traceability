fn main() {
    println!(
        "cargo:rustc-env=PREVIEW_TARGET_TRIPLE={}",
        std::env::var("TARGET").expect("cargo must provide TARGET")
    );
}
