Edit structure in the current Cubism rig. Submit the revision from `inspect_rig` and a batch of operations. Use the returned revision for the next edit.

- Create Warp or Rotation deformers and optionally attach targets by paint layer UUID or deformer ID. A Warp can derive its bounds from the targets at the supplied parameter values, with an eight-pixel margin in parent space.
- Reparent using `parent: null` for the root. World preservation defaults to enabled and uses the supplied parameter values. If the available forms cannot represent the required geometry, adjust the authored forms or explicitly request `preserveWorld: false`.
- Use `set_layer_override` for clipping (including inverted clipping), structural ArtMesh subdivision (`mesh: [cols, rows]`), and per-layer rendering options. Pass `override: null` to clear an override.
- Use `set_glue` or `remove_glue` for seam pairs and `set_axis` plus `set_mirror_pair` for symmetry. `cascade: true` permits removal of dependent references.
- To refine the transition of an existing binding, use `insert_keyform` with `bindingId`, its zero-based `axisIndex`, and an intermediate numeric `value`. This preserves neighboring keys and inserts an interpolated starting pose. Read the returned binding's keyforms, then edit the new pose with `edit_form`. Step write permissions apply to the binding and its poses.
