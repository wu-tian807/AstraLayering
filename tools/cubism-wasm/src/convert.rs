use serde::Deserialize;
use std::collections::HashMap;
use zipzi_contract::physics_document::PhysicsAsset;
use zipzi_core::{
    document::{CdiParameterEntry, CdiParameterGroup, DisplayInfo},
    state::{AssetContent, AssetRecord, DocumentBuilder, DocumentState, ResourceKey},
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
    draw_order: Option<f32>,
    #[serde(flatten)]
    appearance: FormAppearance,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FormAppearance {
    opacity: Option<f32>,
    multiply_color: Option<[f32; 3]>,
    screen_color: Option<[f32; 3]>,
}

impl FormAppearance {
    fn resolve(&self, base: &Appearance) -> Appearance {
        Appearance {
            opacity: self.opacity.unwrap_or(base.opacity),
            multiply: self.multiply_color.unwrap_or(base.multiply),
            screen: self.screen_color.unwrap_or(base.screen),
        }
    }
}

#[derive(Deserialize)]
struct RotationForm {
    keys: Vec<f32>,
    #[serde(flatten)]
    pose: RotationValues,
    #[serde(flatten)]
    appearance: FormAppearance,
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
    #[serde(flatten)]
    channels: MorphChannels,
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
    draw_order_deltas: Option<Vec<f32>>,
    #[serde(flatten)]
    channels: MorphChannels,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MorphChannels {
    opacity_deltas: Option<Vec<f32>>,
    multiply_deltas: Option<Vec<[f32; 3]>>,
    screen_deltas: Option<Vec<[f32; 3]>>,
    #[serde(default)]
    constraints: Vec<MorphConstraint>,
}

impl MorphChannels {
    fn check(&self, count: usize, target: &str) -> Result<(), Status> {
        if self.opacity_deltas.as_ref().is_some_and(|d| d.len() != count) {
            return Err(Status::error("INVALID_MORPH_OPACITY_COUNT", target));
        }
        if self.multiply_deltas.as_ref().is_some_and(|d| d.len() != count)
            || self.screen_deltas.as_ref().is_some_and(|d| d.len() != count)
        {
            return Err(Status::error("INVALID_MORPH_COLOR_COUNT", target));
        }
        Ok(())
    }

    fn constraints(self, builder: &mut DocumentBuilder) -> Result<Vec<String>, Status> {
        self.constraints.into_iter().map(|constraint| {
            let key = id();
            builder.create_blend_constraint(BlendShapeConstraint {
                id: key.clone(), parameter_id: constraint.parameter,
                keys: constraint.keys, weights: constraint.weights, samples: Vec::new(),
            })?;
            Ok(key)
        }).collect()
    }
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

// The MOC3 writer's default drawing groups include ordinary keyforms only.
// Core also needs room for simultaneous draw-order deltas on each ArtMesh.
// Keys on one slider interpolate, while independent sliders add together.
pub fn runtime_draw_groups(model: DocumentState) -> Result<DocumentState, Status> {
    let mut offsets: HashMap<&str, (f32, f32)> = HashMap::new();
    for id in model.blend_binding_order() {
        let binding = model.blend_binding(id).expect("validated blend binding");
        let DeltaKeyforms::Mesh(keys) = &binding.keyforms else { continue };
        let (lo, hi) = keys.iter().filter_map(|key| key.draw_order)
            .fold((0_f32, 0_f32), |(lo, hi), value| (lo.min(value), hi.max(value)));
        if lo != 0. || hi != 0. {
            let span = offsets.entry(&binding.target_id).or_default();
            span.0 += lo;
            span.1 += hi;
        }
    }
    if offsets.is_empty() { return Ok(model); }
    let mut groups = zipzi_core::draw_order::resolved_groups(&model);
    for group in &mut groups {
        for id in &group.items {
            let Some(&(lo, hi)) = offsets.get(id.as_str()) else { continue };
            let base = model.mesh(id).expect("validated mesh target").draw_order.unwrap_or(0.);
            let mut extend = |order: f32| {
                group.min_order = group.min_order.min((order + lo).floor() as i32);
                group.max_order = group.max_order.max((order + hi).ceil() as i32);
            };
            extend(base);
            if let Some(table) = model.binding_for_mesh(id) {
                for form in &table.keyforms { extend(form.draw_order.unwrap_or(base)); }
            }
        }
    }
    let mut builder = model.builder();
    builder.set_draw_order_groups(Some(groups))?;
    Ok(builder.freeze()?.state)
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
        let (data, appearance, track) = match &item.shapes {
            Shapes::Rotation { forms } => {
                let base = forms.iter().find(|form| neutral(&form.keys))
                    .ok_or_else(|| Status::error("MISSING_NEUTRAL_FORM", &item.name))?;
                let appearance = base.appearance.resolve(&Appearance::default());
                (TransformData::Rotation(RotationTransform { base_angle: 0., pose: rotation(base) }), appearance.clone(),
                 SceneTrack::Rotation {
                    target_id: item.id.clone().into(),
                    keyforms: forms.iter().map(|form| RotationKeyform {
                        keys: form.keys.clone(), rotation: rotation(form),
                        appearance: form.appearance.resolve(&appearance), ..Default::default()
                    }).collect(),
                })
            }
            Shapes::Warp { columns, rows, quad, forms } => {
                let base = forms.iter().find(|form| neutral(&form.keys))
                    .ok_or_else(|| Status::error("MISSING_NEUTRAL_FORM", &item.name))?;
                let appearance = base.appearance.resolve(&Appearance::default());
                (TransformData::Warp(WarpTransform {
                    bezier: None, rows: *rows, columns: *columns, quad: *quad, points: points(&base.positions),
                }), appearance.clone(), SceneTrack::Warp {
                    target_id: item.id.clone().into(),
                    keyforms: forms.iter().map(|form| WarpKeyform {
                        keys: form.keys.clone(), positions: points(&form.positions),
                        appearance: form.appearance.resolve(&appearance),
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
            let n = match &morph.deltas {
                TransformDeltas::Rotation(values) => values.len(),
                TransformDeltas::Warp(values) => values.len(),
            };
            let channels = morph.channels;
            channels.check(n, &item.id)?;
            let (target_kind, keyforms) = match morph.deltas {
                TransformDeltas::Rotation(values) => (BlendShapeTargetKind::Rotation,
                    DeltaKeyforms::Rotation(values.iter().enumerate().map(|(i, v)| DeltaRotationKeyform {
                        origin: Some(Vec2::new(v.origin[0], v.origin[1])),
                        angle: Some(v.angle), scale: Some(v.scale),
                        opacity: channels.opacity_deltas.as_ref().map(|d| d[i]),
                        multiply: channels.multiply_deltas.as_ref().map(|d| d[i]),
                        screen: channels.screen_deltas.as_ref().map(|d| d[i]),
                        ..Default::default()
                    }).collect())),
                TransformDeltas::Warp(values) => (BlendShapeTargetKind::Warp,
                    DeltaKeyforms::Warp(values.iter().enumerate().map(|(i, v)| DeltaWarpKeyform {
                        points: points(v),
                        opacity: channels.opacity_deltas.as_ref().map(|d| d[i]),
                        multiply: channels.multiply_deltas.as_ref().map(|d| d[i]),
                        screen: channels.screen_deltas.as_ref().map(|d| d[i]),
                        ..Default::default()
                    }).collect())),
            };
            let table = id();
            builder.create_blend_key_table(BlendShapeKeyTable {
                id: table.clone(), parameter_id: morph.parameter, keys: morph.keys,
                base_key_idx: morph.base_index, samples: Default::default(), base_sample_id: Default::default(),
            })?;
            let constraint_ids = channels.constraints(&mut builder)?;
            builder.create_blend_binding(BlendShapeBinding {
                id: id(), target_id: item.id.clone(), target_kind, key_table_id: table,
                constraint_ids, keyforms,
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
                    appearance: form.appearance.resolve(&appearance),
                    draw_order: Some(form.draw_order.unwrap_or(item.draw_order)), ..Default::default()
                }).collect(),
            })?;
        }
        for morph in item.morphs {
            let channels = morph.channels;
            channels.check(morph.positions.len(), &item.id)?;
            if morph.draw_order_deltas.as_ref().is_some_and(|d| d.len() != morph.positions.len()) {
                return Err(Status::error("INVALID_MORPH_DRAW_ORDER_COUNT", &item.id));
            }
            let table = id();
            builder.create_blend_key_table(BlendShapeKeyTable {
                id: table.clone(), parameter_id: morph.parameter, keys: morph.keys, base_key_idx: morph.base_index,
                samples: Default::default(), base_sample_id: Default::default(),
            })?;
            let keyforms = DeltaKeyforms::Mesh(morph.positions.iter().enumerate().map(|(i, sample)| DeltaMeshKeyform {
                positions: points(sample),
                opacity: channels.opacity_deltas.as_ref().map(|d| d[i]),
                multiply: channels.multiply_deltas.as_ref().map(|d| d[i]),
                screen: channels.screen_deltas.as_ref().map(|d| d[i]),
                draw_order: morph.draw_order_deltas.as_ref().map(|d| d[i]),
                ..Default::default()
            }).collect());
            let constraint_ids = channels.constraints(&mut builder)?;
            builder.create_blend_binding(BlendShapeBinding {
                id: id(), target_id: item.id.clone(), key_table_id: table,
                target_kind: BlendShapeTargetKind::Mesh, constraint_ids, keyforms,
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

#[test]
fn runtime_orders_span_joint_forms_and_simultaneous_blend_shapes() {
    use serde_json::json;
    let (texture, turn, lift, fold) = (id(), id(), id(), id());
    let parameter = |id: &str, name: &str, kind: &str| json!({
        "id": id, "name": name, "runtime_id": name, "kind": kind,
        "minimum": 0, "maximum": 1, "default_value": 0
    });
    let vertices = [[0, 0], [1, 0], [0, 1]];
    let zeros = [[0, 0]; 3];
    let morph = |id: &str, offsets: [i32; 3]| json!({
        "parameter":id, "keys":[0, 0.5, 1], "baseIndex":0,
        "positions":[zeros, zeros, zeros], "drawOrderDeltas":offsets
    });
    let model = serde_json::from_value(json!({
        "id":id(), "width":64, "height":64, "parts":[], "offscreens":[], "deformers":[],
        "assets":[{"id":texture, "name":"cloth", "width":64, "height":64, "bytes":0}],
        "parameters":[parameter(&turn, "Turn", "normal"), parameter(&lift, "Lift", "blend_shape"),
            parameter(&fold, "Fold", "blend_shape")],
        "meshes":[{
            "id":id(), "runtimeId":"Sleeve", "name":"Sleeve", "assetId":texture, "partId":"", "parentId":"",
            "opacity":1, "blend":"normal", "clipBy":[], "invertMask":false, "drawOrder":200,
            "vertices":vertices, "uvs":vertices, "triangles":[[0, 1, 2]],
            "axes":[{"parameter":turn, "keys":[0, 1]}],
            "forms":[{"keys":[0], "positions":vertices, "drawOrder":200},
                {"keys":[1], "positions":vertices, "drawOrder":250}],
            "morphs":[morph(&lift, [0, 71, 52]), morph(&fold, [0, -50, 84])]
        }]
    })).unwrap();
    let runtime = runtime_draw_groups(build(model).unwrap()).unwrap();
    let group = runtime.drawing_group("").unwrap();
    assert_eq!(group.max_order, 250 + 71 + 84);
}
