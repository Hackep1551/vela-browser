fn main() {
    println!("cargo:rerun-if-changed=../assets/app.ico");
    println!("cargo:rerun-if-changed=../assets/app.rgba");
    println!("cargo:rerun-if-changed=ui/vela.html");
    println!("cargo:rerun-if-changed=ui/vela-windows.html");
    println!("cargo:rerun-if-changed=ui/theme");
    assert!(
        std::path::Path::new("ui/vela.html").is_file()
            && std::path::Path::new("ui/vela-windows.html").is_file(),
        "Run npm ci and npm run build in the repository root first"
    );
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    #[cfg(target_os = "windows")]
    winresource::WindowsResource::new()
        .set_icon("../assets/app.ico")
        .set("ProductName", "Vela Browser")
        .set("FileDescription", "Vela Browser")
        .set("OriginalFilename", "Vela.exe")
        .compile()
        .expect("Windows icon and version metadata");
}
