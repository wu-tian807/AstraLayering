// ProjectIo owns native filesystem publication. For WASI, compile only its
// in-memory codec and animation adapters from the same locked checkout as zipzi-core.
use std::{env, fs, path::Path, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=Cargo.lock");
    println!("cargo:rerun-if-changed=Cargo.toml");
    let output = Command::new(env::var_os("CARGO").unwrap())
        .args(["metadata", "--format-version=1", "--locked", "--offline", "--filter-platform"])
        .arg(env::var("TARGET").unwrap())
        .output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let metadata: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    let core = metadata["packages"].as_array().unwrap().iter()
        .find(|pkg| pkg["name"] == "zipzi-core").expect("locked zipzi-core");
    let codec = Path::new(core["manifest_path"].as_str().unwrap())
        .parent().unwrap().parent().unwrap().join("zipzi-project/src/codec");
    let root = fs::read_to_string(codec.join("mod.rs")).unwrap();
    let version = root.lines().find(|line| line.starts_with("pub const CURRENT_DOCUMENT_VERSION:"))
        .expect("Zipzi document version");
    let mut source = format!("{version}\n");
    for module in ["view", "types", "motion_tracks", "encode"] {
        let path = codec.join(format!("{module}.rs"));
        source.push_str(&format!("#[path = {path:?}] mod {module};\n"));
    }
    let project = codec.parent().unwrap();
    source.push_str(&format!(
        "#[path = {project:?}] pub(crate) mod sidecars {{ pub mod motion; pub mod expression; }}\n"
    ));
    fs::write(Path::new(&env::var_os("OUT_DIR").unwrap()).join("codec.rs"), source).unwrap();
}
