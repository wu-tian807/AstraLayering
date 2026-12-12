Fit keyforms from the saved KRA and rig in one edit. The current round selects the fit. An empty draft accepts an omitted `revision`. Refitting existing poses and fitting gaze highlights require the current `revision` and can overwrite the fitted targets.

- Eye opening uses the current side. With `blinkSource: "artwork"` (default), separate sclera and upper lid or lash layers define the opening. The fit adds intermediate poses, clips inner layers to the sclera and adjusts separate highlights. `meeting` sets the closure position from the upper edge toward the lower edge (0.5–0.95, default 0.82).
- With `blinkSource: "poses"`, the current `revision` and an authored closed-eye shape are required. Missing blink samples are interpolated from neighboring poses without changing existing shapes or clipping. The result maps opening values to pose names in `poses`. This mode does not accept `meeting`.
- Gaze derives only the separate highlights' motion from the iris layer's four directional lattices.
- Mouth fitting requires separate lips and mouth interior, one enabled transparency mask on the interior's group and a neutral opening strictly between 0 and 1. It sets mesh densities and fits opening, shape and the visibility of interior details.
- Smile fitting uses both eyes' sclera and upper lid or lash layers. It writes both smile poses and their corrections across the inherited blink. `strength` controls the arch and narrowing (0.5–1.5, default 1).

The result includes the new `revision`, binding and fit details, followed by the same diagnostics and comparison sheet as `review_facial_pose`. Missing or ambiguous source layers can prevent fitting.
