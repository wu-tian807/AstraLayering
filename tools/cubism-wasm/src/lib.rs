mod convert;
mod zipzi;
use zipzi::{content_sha256, export_preflight};
use zipzi_contract::project::OpaqueExportProblem;

#[allow(dead_code)]
mod codec {
    // The encoder always omits the retired rig field. No legacy reader is linked.
    mod legacy_skeleton { pub(super) type LegacyRig = serde_json::Value; }
    include!(concat!(env!("OUT_DIR"), "/codec.rs"));
    pub(crate) use encode::encode_state;
}

use std::collections::HashMap;
use serde::Deserialize;
use serde_json::{json, Value};
use zipzi_cmo3::{Cmo3Error, Cmo3Options, DiagnosticSeverity, LossPolicy};
use zipzi_core::state::AssetRecord;

#[no_mangle]
pub extern "C" fn allocate(len: u32) -> *mut u8 {
    Box::into_raw(vec![0; len as usize].into_boxed_slice()) as *mut u8
}

/// The host owns the returned memory only until it instantiates its next module.
#[no_mangle]
pub unsafe extern "C" fn process_request(ptr: *const u8, len: u32) -> u64 {
    let request = std::slice::from_raw_parts(ptr, len as usize);
    let (metadata, payload) = match process(request) {
        Ok(reply) => reply,
        Err(error) => (json!({ "error": error }), Vec::new()),
    };
    let metadata = serde_json::to_vec(&metadata).expect("serializable response metadata");
    let mut result = Vec::with_capacity(4 + metadata.len() + payload.len());
    result.extend_from_slice(&(metadata.len() as u32).to_le_bytes());
    result.extend_from_slice(&metadata);
    result.extend(payload);
    let len = result.len() as u64;
    let ptr = Box::into_raw(result.into_boxed_slice()) as *mut u8;
    (len << 32) | ptr as usize as u64
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    operation: Operation,
    format: Format,
    name: String,
    model: Option<convert::Model>,
    sidecars: Option<zipzi::Sidecars>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Operation { Inspect, Encode, Roundtrip }

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Format { Cmo3, Moc3, Zipzi }

fn process(request: &[u8]) -> Result<(Value, Vec<u8>), String> {
    let (header, body) = request.split_at_checked(4).ok_or("missing header")?;
    let length = u32::from_le_bytes(header.try_into().unwrap()) as usize;
    let (metadata, mut payload) = body.split_at_checked(length).ok_or("truncated metadata")?;
    let Request { operation, format, name, model, sidecars } =
        serde_json::from_slice(metadata).map_err(|error| error.to_string())?;
    if matches!(operation, Operation::Roundtrip) {
        let stats = match format {
            Format::Zipzi => return Err("Expected a Cubism artifact".into()),
            Format::Cmo3 => {
                let model = zipzi_cmo3::import_model(payload).map_err(|error| error.to_string())?.document;
                let physics = model.physics();
                let groups: Vec<_> = physics.iter().flat_map(|asset| asset.data.enabled_settings()).map(|rig|
                    json!({ "id": rig.external_id, "inputs": rig.inputs.len(), "outputs": rig.outputs.len(),
                        "vertices": rig.vertices.len() })
                ).collect();
                json!({ "meshes": model.mesh_order().len(), "parameters": model.parameter_order().len(),
                    "deformers": model.transform_order().len(), "blendShapes": model.blend_binding_order().len(),
                    "blendConstraints": model.blend_constraint_order().len(),
                    "physics": physics.is_some(), "physicsGroups": groups, "offscreens": model.offscreen_order().len() })
            }
            Format::Moc3 => {
                let report = zipzi_moc3::inspect_moc3_safety(payload).map_err(convert::describe)?;
                json!({ "meshes": report.counts.art_meshes, "parameters": report.counts.parameters,
                    "blendConstraints": report.counts.bs_constraints,
                    "deformers": report.counts.deformers, "warps": report.counts.warps, "rotations": report.counts.rotations })
            }
        };
        return Ok((stats, Vec::new()));
    }
    let model = model.ok_or("missing export model")?;
    let mut assets = HashMap::new();
    for asset in &model.assets {
        let (bytes, tail) = payload.split_at_checked(asset.bytes).ok_or("truncated texture")?;
        assets.insert(asset.id.clone(), bytes);
        payload = tail;
    }
    if !payload.is_empty() {
        return Err("unexpected texture bytes".into());
    }
    let has_offscreens = !model.offscreens.is_empty();
    let model = convert::convert(model)?;
    let mut diagnostics = match format {
        Format::Cmo3 => zipzi_cmo3::inspect_export(&model).map_err(|error| error.to_string())?.diagnostics,
        Format::Moc3 | Format::Zipzi => Vec::new(),
    };
    let model = match (format, sidecars) {
        (Format::Zipzi, Some(clips)) => clips.attach(model, &mut diagnostics)?,
        (Format::Moc3, _) => convert::runtime_draw_groups(model).map_err(convert::describe)?,
        _ => model,
    };
    if matches!(format, Format::Moc3) {
        if let Err(status) = zipzi_moc3::check_native_model(&model) {
            diagnostics.push(zipzi_cmo3::Cmo3Diagnostic {
                severity: DiagnosticSeverity::Blocker, code: status.code.clone(),
                object_id: String::new(), message: status.message,
            });
        }
    }
    if matches!(operation, Operation::Inspect) || diagnostics.iter().any(|item| {
        item.severity == DiagnosticSeverity::Blocker || item.severity == DiagnosticSeverity::Loss
    }) {
        return Ok((json!({ "diagnostics": diagnostics }), Vec::new()));
    }
    match format {
        Format::Cmo3 => {
            let resolver = |asset: &AssetRecord| {
                assets.get(&asset.id).filter(|bytes| !bytes.is_empty()).map(|bytes| bytes.to_vec())
                    .ok_or_else(|| Cmo3Error::Asset { asset_id: asset.id.clone(), message: "Missing texture bytes".into() })
            };
            let artifact = zipzi_cmo3::encode_cmo3(&model, &resolver, &Cmo3Options {
                model_name: name,
                loss_policy: LossPolicy::Reject,
                ..Default::default()
            }).map_err(|error| error.to_string())?;
            Ok((json!({ "diagnostics": artifact.report.diagnostics }), artifact.bytes))
        }
        Format::Zipzi => {
            use zipzi_core::{ImageAsset, ImageContent, state::AssetContent};
            let mut images = Vec::new();
            let mut textures = Vec::new();
            for id in model.asset_order() {
                let asset = model.asset(id).ok_or("Missing Zipzi asset")?;
                let AssetContent::Image { width, height, .. } = &asset.content else {
                    return Err("Expected a Zipzi image asset".into());
                };
                let bytes = assets.get(id).filter(|bytes| !bytes.is_empty()).ok_or("Missing texture bytes")?;
                let hash = content_sha256(bytes);
                let path = format!("assets/{hash}.png");
                textures.push(json!({ "asset_id": id, "package_path": path, "width": width, "height": height }));
                images.push(ImageAsset {
                    id: id.clone(), name: asset.name.clone(), unresolved_source: None,
                    content: Some(ImageContent { source: path, width: *width, height: *height, sha256: hash }),
                });
            }
            let document = codec::encode_state(&model, images).map_err(convert::describe)?;
            Ok((json!({ "diagnostics": diagnostics, "textures": textures }), document))
        }
        Format::Moc3 => {
            let version = if has_offscreens {
                zipzi_moc3::Moc3ExportVersion::V53
            } else {
                zipzi_moc3::Moc3ExportVersion::V50
            };
            let artifact = zipzi_moc3::encode_moc3_with_version(&model, version)
                .map_err(convert::describe)?;
            Ok((json!({ "diagnostics": diagnostics, "model3": artifact.model3_json, "textures": artifact.textures }),
                artifact.bytes))
        }
    }
}
