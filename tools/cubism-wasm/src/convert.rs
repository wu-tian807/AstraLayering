use serde::Deserialize;
use zipzi_contract::physics_document::PhysicsAsset;
use zipzi_core::{
    document::{CdiParameterEntry, CdiParameterGroup, DisplayInfo},
    state::{AssetContent, AssetRecord, DocumentState, ResourceKey},
    types::*,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: String,
    pub width: f32,
    pub height: f32,
    pub parameters: Vec<Parameter>,
    #[serde(default)]
    pub parameter_groups: Vec<ParameterGroup>,
    pub assets: Vec<Asset>,
    pub parts: Vec<Part>,
    pub offscreens: Vec<Offscreen>,
    pub deformers: Vec<Deformer>,
    pub meshes: Vec<Drawable>,
    pub physics: Option<PhysicsAsset>,
}

#[derive(Deserialize)]
pub struct ParameterGroup {
    id: String,
    name: String,
    members: Vec<String>,
}

#[derive(Deserialize)]
pub struct Asset {
    pub id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub bytes: usize,
}

#[derive(Deserialize)]
struct Axis {
    parameter: String,
    keys: Vec<f32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Form {
    keys: Vec<f32>,
    positions: Vec<[f32; 2]>,
    opacity: Option<f32>,
    draw_order: Option<f32>,
    multiply_color: Option<[f32; 3]>,
    screen_color: Option<[f32; 3]>,
}

#[derive(Deserialize)]
struct RotationForm {
    keys: Vec<f32>,
    #[serde(flatten)]
    pose: RotationValues,
}

#[derive(Deserialize)]
struct RotationValues {
    origin: [f32; 2],
    angle: f32,
    scale: f32,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum TransformDeltas {
    Rotation(Vec<RotationValues>),
    Warp(Vec<Vec<[f32; 2]>>),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TransformMorph {
    parameter: String,
    keys: Vec<f32>,
    base_index: usize,
    deltas: TransformDeltas,
    opacity_deltas: Option<Vec<f32>>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Shapes {
    Rotation { forms: Vec<RotationForm> },
    Warp { columns: u32, rows: u32, #[serde(default)] quad: bool, forms: Vec<Form> },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Deformer {
    id: String,
    runtime_id: String,
    name: String,
    part_id: String,
    parent_id: String,
    axes: Vec<Axis>,
    #[serde(default)]
    morphs: Vec<TransformMorph>,
    #[serde(flatten)]
    shapes: Shapes,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Drawable {
    id: String,
    runtime_id: String,
    name: String,
    part_id: String,
    parent_id: String,
    asset_id: String,
    vertices: Vec<[f32; 2]>,
    uvs: Vec<[f32; 2]>,
    triangles: Vec<[u32; 3]>,
    draw_order: f32,
    opacity: f32,
    multiply_color: Option<[f32; 3]>,
    screen_color: Option<[f32; 3]>,
    double_sided: Option<bool>,
    blend: BlendMode,
    raw_blend: Option<u32>,
    clip_by: Vec<String>,
    invert_mask: bool,
    axes: Vec<Axis>,
    forms: Vec<Form>,
    morphs: Vec<Morph>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Morph {
    parameter: String,
    keys: Vec<f32>,
    base_index: usize,
    positions: Vec<Vec<[f32; 2]>>,
    opacity_deltas: Option<Vec<f32>>,
    #[serde(default)]
    constraints: Vec<MorphConstraint>,
}

#[derive(Deserialize)]
struct MorphConstraint {
    parameter: String,
    keys: Vec<f32>,
    weights: Vec<f32>,
}

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn axes(values: &[Axis]) -> Vec<BindingAxis> {
    values.iter().map(|axis| BindingAxis {
        parameter_id: axis.parameter.clone(),
        keys: axis.keys.clone(),
        ..Default::default()
    }).collect()
}

fn points(values: &[[f32; 2]]) -> Vec<Vec2> {
    values.iter().map(|&[x, y]| Vec2::new(x, y)).collect()
}

fn rotation(form: &RotationForm) -> RotationPose {
    RotationPose {
        origin: PreciseVec2::new(form.pose.origin[0].into(), form.pose.origin[1].into()),
        angle: form.pose.angle,
        scale: form.pose.scale,
        ..Default::default()
    }
}

pub fn describe(status: Status) -> String {
    format!("{}: {}", status.code, status.message)
}

pub fn convert(model: Model) -> Result<DocumentState, String> {
    build(model).map_err(describe)
}

fn build(model: Model) -> Result<DocumentState, Status> {
    let mut builder = DocumentState::new(model.id, ModelSetup {
        source_canvas: Some(Canvas::new(model.width, model.height, Vec2::new(model.width / 2., model.height / 2.), 1.)),
        export: ExportSettings {
            // The runtime uses one model unit per canvas width. Keep artwork in pixels.
            pixels_per_unit: model.width,
            bounds: Some([-model.width / 2., -model.height / 2., model.width / 2., model.height / 2.]),
            ..Default::default()
        },
    })?.builder();
    for asset in model.assets {
        builder.create_asset(AssetRecord {
            id: asset.id,
            name: asset.name,
            content: AssetContent::Image {
                resource: ResourceKey::new(), width: asset.width, height: asset.height,
            },
        })?;
    }
    let defaults: std::collections::HashMap<_, _> = model.parameters.iter()
        .map(|p| (p.id.clone(), p.default_value)).collect();
    if !model.parameter_groups.is_empty() {
        let mut membership = std::collections::HashMap::new();
        let groups = model.parameter_groups.into_iter().map(|group| {
            let uuid = id();
            for key in group.members {
                membership.insert(key, uuid.clone());
            }
            CdiParameterGroup {
                id: uuid, runtime_id: group.id, name: group.name,
                parent_id: None, extensions: Default::default(),
            }
        }).collect();
        let entries = model.parameters.iter().map(|p| CdiParameterEntry::Resolved {
            parameter_id: p.id.clone(), group_id: membership.get(&p.runtime_id).cloned(),
            extensions: Default::default(),
        }).collect();
        builder.set_display_info(DisplayInfo {
            parameters: Some(entries), parameter_groups: Some(groups), ..Default::default()
        })?;
    }
    for parameter in model.parameters {
        builder.create_parameter(parameter)?;
    }
    for part in model.parts {
        builder.create_part(part)?;
    }
    for item in model.deformers {
        let neutral = |keys: &[f32]| keys.len() == item.axes.len() && item.axes.iter().zip(keys)
            .all(|(axis, value)| defaults.get(&axis.parameter) == Some(value));
        let mut appearance = Appearance::default();
        let (data, track) = match &item.shapes {
            Shapes::Rotation { forms } => {
                let base = forms.iter().find(|form| neutral(&form.keys))
                    .ok_or_else(|| Status::error("MISSING_NEUTRAL_FORM", &item.name))?;
                (TransformData::Rotation(RotationTransform { base_angle: 0., pose: rotation(base) }),
                 SceneTrack::Rotation {
                    target_id: item.id.clone().into(),
                    keyforms: forms.iter().map(|form| RotationKeyform {
                        keys: form.keys.clone(), rotation: rotation(form), ..Default::default()
                    }).collect(),
                })
            }
            Shapes::Warp { columns, rows, quad, forms } => {
                let base = forms.iter().find(|form| neutral(&form.keys))
                    .ok_or_else(|| Status::error("MISSING_NEUTRAL_FORM", &item.name))?;
                appearance.opacity = base.opacity.unwrap_or(1.);
                (TransformData::Warp(WarpTransform {
                    bezier: None, rows: *rows, columns: *columns, quad: *quad, points: points(&base.positions),
                }), SceneTrack::Warp {
                    target_id: item.id.clone().into(),
                    keyforms: forms.iter().map(|form| WarpKeyform {
                        keys: form.keys.clone(), positions: points(&form.positions),
                        appearance: Appearance { opacity: form.opacity.unwrap_or(1.), ..Default::default() },
                        ..Default::default()
                    }).collect(),
                })
            }
        };
        builder.create_transform(Transform {
            id: item.id.clone(), runtime_id: item.runtime_id, name: item.name,
            part_id: PartId::optional(item.part_id), parent_id: SpaceParentId::transform(item.parent_id),
            data, appearance, ..Default::default()
        })?;
        if !item.axes.is_empty() {
            builder.create_scene_binding(SceneBinding { id: id(), axes: axes(&item.axes), track })?;
        }
        for morph in item.morphs {
            let (target_kind, keyforms) = match morph.deltas {
                TransformDeltas::Rotation(values) => (BlendShapeTargetKind::Rotation,
                    DeltaKeyforms::Rotation(values.iter().map(|v| DeltaRotationKeyform {
                        origin: Some(Vec2::new(v.origin[0], v.origin[1])),
                        angle: Some(v.angle), scale: Some(v.scale), ..Default::default()
                    }).collect())),
                TransformDeltas::Warp(values) => (BlendShapeTargetKind::Warp,
                    DeltaKeyforms::Warp(values.iter().enumerate().map(|(i, v)| DeltaWarpKeyform {
                        points: points(v),
                        opacity: morph.opacity_deltas.as_ref().and_then(|d| d.get(i)).copied(),
                        ..Default::default()
                    }).collect())),
            };
            let table = id();
            builder.create_blend_key_table(BlendShapeKeyTable {
                id: table.clone(), parameter_id: morph.parameter, keys: morph.keys,
                base_key_idx: morph.base_index, samples: Default::default(), base_sample_id: Default::default(),
            })?;
            builder.create_blend_binding(BlendShapeBinding {
                id: id(), target_id: item.id.clone(), target_kind, key_table_id: table,
                constraint_ids: Vec::new(), keyforms,
            })?;
        }
    }
    let mut masks = Vec::new();
    for item in model.meshes {
        let appearance = Appearance {
            opacity: item.opacity,
            multiply: item.multiply_color.unwrap_or([1.; 3]),
            screen: item.screen_color.unwrap_or([0.; 3]),
        };
        builder.create_mesh(Mesh {
            id: item.id.clone(), runtime_id: item.runtime_id, name: item.name,
            texture_asset_id: item.asset_id.into(), vertex_ids: (0..item.vertices.len() as u32).collect(),
            base_positions: points(&item.vertices), uvs: points(&item.uvs), triangles: item.triangles,
            part_id: item.part_id, parent_id: SpaceParentId::transform(item.parent_id),
            appearance, draw_order: Some(item.draw_order), blend_mode: item.blend,
            raw_blend_mode: item.raw_blend, inverted_mask: item.invert_mask,
            double_sided: item.double_sided.unwrap_or(true),
            ..Default::default()
        })?;
        if !item.clip_by.is_empty() {
            masks.push((item.id.clone(), item.clip_by));
        }
        if !item.axes.is_empty() {
            builder.create_binding(MeshBinding {
                id: id(), mesh_id: item.id.clone(), axes: axes(&item.axes),
                keyforms: item.forms.into_iter().map(|form| MeshKeyform {
                    keys: form.keys, positions: points(&form.positions),
                    appearance: Appearance {
                        opacity: form.opacity.unwrap_or(item.opacity),
                        multiply: form.multiply_color.unwrap_or(appearance.multiply),
                        screen: form.screen_color.unwrap_or(appearance.screen),
                    },
                    draw_order: Some(form.draw_order.unwrap_or(item.draw_order)), ..Default::default()
                }).collect(),
            })?;
        }
        for morph in item.morphs {
            if morph.opacity_deltas.as_ref().is_some_and(|d| d.len() != morph.positions.len()) {
                return Err(Status::error("INVALID_MORPH_OPACITY_COUNT", &item.id));
            }
            let table = id();
            builder.create_blend_key_table(BlendShapeKeyTable {
                id: table.clone(), parameter_id: morph.parameter, keys: morph.keys, base_key_idx: morph.base_index,
                samples: Default::default(), base_sample_id: Default::default(),
            })?;
            let mut constraint_ids = Vec::new();
            for constraint in morph.constraints {
                let key = id();
                builder.create_blend_constraint(BlendShapeConstraint {
                    id: key.clone(), parameter_id: constraint.parameter,
                    keys: constraint.keys, weights: constraint.weights, samples: Vec::new(),
                })?;
                constraint_ids.push(key);
            }
            builder.create_blend_binding(BlendShapeBinding {
                id: id(), target_id: item.id.clone(), key_table_id: table,
                target_kind: BlendShapeTargetKind::Mesh, constraint_ids,
                keyforms: DeltaKeyforms::Mesh(morph.positions.iter().enumerate().map(|(i, sample)| DeltaMeshKeyform {
                    positions: points(sample),
                    opacity: morph.opacity_deltas.as_ref().map(|d| d[i]),
                    ..Default::default()
                }).collect()),
            })?;
        }
    }
    for (id, clip) in masks {
        let mut mesh = builder.mesh(&id).expect("created mesh").clone();
        mesh.masks = clip;
        builder.replace_mesh(mesh)?;
    }
    for offscreen in model.offscreens {
        builder.create_offscreen(offscreen)?;
    }
    builder.replace_physics(model.physics)?;
    Ok(builder.freeze()?.state)
}
