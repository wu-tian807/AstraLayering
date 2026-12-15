Edit parameter definitions and parameter-to-form bindings in the current Cubism rig. Submit the revision from `inspect_rig` and a batch of operations. Use the returned revision for the next edit.

- `set_parameter` creates or updates a parameter (`id`, `min`, `max`, `default`, optional `name` and `repeat`). Use it to match a parameter's default value to the character's actual rest illustration (for example, setting `ParamMouthOpenY` `default` to `0.25` or `0.35` when the character's original mouth is slightly open).
- `set_binding` creates or updates a parameter binding (`id`, `source`, `mode`, `axes`, `keyforms`). Each entry in `keyforms` maps a grid coordinate string (such as `"0,1"` for axis 0 index 0 and axis 1 index 1) to a pose name in `source` or `"rest"` for the unmodified artwork. Choose axis keypoints and place `"rest"` at the coordinate that matches the character's original artwork; add extra keypoints when smoother transitions are needed.
- `remove_binding` and `remove_parameter` remove bindings or parameters within the current step's writable scope.

The result contains the new revision and the operation names in `applied`. Request `parameters` from `inspect_rig` to inspect the saved definitions and bindings.
