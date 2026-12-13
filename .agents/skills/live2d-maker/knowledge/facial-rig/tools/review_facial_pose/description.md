Render the current round's preset poses at a common crop and measure visible or geometric defects. Call with `{}`. Returns the rig `revision` and `diagnostics`, plus the default-frame difference when compared with the upstream rig.

Once the round has a draft and a crop, the tool saves a labeled PNG and JSON report under the step's `observations` directory. The result includes an inline preview and the full PNG's `savedPath`. The same round reuses the result for the same revision. Before a sheet is available, the tool returns the revision and diagnostics alone.
