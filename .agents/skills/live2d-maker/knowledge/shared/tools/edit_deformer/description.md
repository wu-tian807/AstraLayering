Edit the current Cubism rig's structure with a `revision` from `inspect_rig` or the last edit and a nonempty batch of `operations`. The batch is applied in order and saved together. The result includes the new `revision` for later edits and either a structure summary or, in compact mode, the applied operation names.

- Create Warp or Rotation deformers and optionally attach targets by paint layer UUID or deformer ID. A Warp can derive its bounds from the targets at the supplied parameter values, with an eight-pixel margin in parent space.
- Reparent using `parent: null` for the root. World preservation defaults to enabled and uses the supplied parameter values. If the available forms cannot represent the required geometry, adjust the authored forms or explicitly request `preserveWorld: false`.
- Use `set_layer_override` for clipping (including inverted clipping), structural ArtMesh subdivision (`mesh: [cols, rows]`), and per-layer rendering options. Pass `override: null` to clear an override.
- Use `set_glue` or `remove_glue` for seam pairs and `set_axis` plus `set_mirror_pair` for symmetry. `cascade: true` permits removal of dependent references.
