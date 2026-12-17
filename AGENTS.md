# Repository development

## Code and prompts

- The workbench lives in `web/`. Workflows, tools, and prompts live in `.agents/skills/live2d-maker/`. Read the relevant skill and pipeline docs before changing their contracts.
- **Step prompts define goals, aesthetics, and what to observe—never tool mechanics.** State the artistic/motion target, decision points, what to observe (such as overall motion rhythm and fine local detail), deliverables, and acceptance criteria within the step's editing and preview scopes. Prefer clean visual or video references paired with concise intent over long walls of prose or prohibitions. Leave tool choice and viewing cadence to the agent unless the workflow depends on a specific side effect, never leak character names into general prompts, and never treat Krita layer names as binding constraints.
- **Tool descriptions define their own contract—never cross-teach other tools.** Explain when the tool helps, its coordinate/physical unit scales, inputs, outputs, and how to reuse its results so agents do not blind-guess scales or rebuild capabilities in scripts. Keep each tool description scoped to itself (for example, `view_rig` describes rendering and its returned `videoPath` / motion summary, while video browsing, sampling cadence, and paging belong in the video viewer's own description).
- **Preserve authoring freedom and guard real invariants only.** Give agents general primitives to choose parameter ranges, rest placements, key layouts, and grouping from the artwork instead of rigid presets or scripted step orders. Keep programmatic checks to true structural and data invariants (valid snapshots, no dangling visible layers without parent deformers, standard parameter catalog IDs, consistent references); avoid checks on tool-call sequences/counts or regex assertions on Krita layer names.
- Trace unclear constraints to the original PR or failure case. Review the assembled prompt alongside its tool descriptions, consolidate repeated instructions, and resolve contradictions at their source.
- Get the user's approval before adding a prompt template variable or adding a new prompt input to a step, even when reusing an existing variable name.

## Artwork and workflow state

- Saved KRA files are the source of truth. Author models bind native layer UUIDs. PNG exports and texture caches are derived from the artwork. Preserve cumulative geometry and apply upstream deformation once.
- Check the producer and consumer together when changing a step boundary. Follow generated output, reused input, and interrupted delivery through the actual entry points.
- Register each stage with its logical order, input contract, official output paths and execution function. Edit the cumulative model in the task root. Use stable form IDs, and take historical inputs from the selected execution's Git commit. Keep progress, assignments and drafts out of the delivery. Cover a multi-step handoff and interrupted resume when adding a stage.
- Keep task Git history for step commits, traceability, historical inputs, previews, exports and targeted retries. Determine editing and deletion permissions from the current model and the step's declared capabilities. Never infer edit permissions from Git history, an opening snapshot, or which step created an object. Treat task commits and `agents/agent.jsonl` as append-only. Retrying a completed step restores only affected paths and immediately appends a separate `restore:` commit before dispatch. Keep the old commits reachable. Never rewrite history or use `git revert` for retry. Continuing, resuming or retrying unfinished work adds no recovery commit.
- Track step completion, intermediate round progress, and persistent agent sessions independently. Preserve the documented behavior of continue, resume, and retry. Cover dispatch and recovery changes with targeted tests.
- Fix incorrect grouping, ranges, and other upstream assumptions at their source. Preserve valid work and repair only affected dependencies. Resolve recoverable constraint conflicts within the workflow and mark completion only when the required output is valid. Prefer the smallest evidence-backed fix and avoid blanket retries, extra review stages, and speculative fallbacks.

## Checks and commits

- Run the checks relevant to the change. For skill code, run `pnpm check` in the skill directory. For workbench code, run `pnpm check:web` from the repository root. Prefer existing fixtures for dispatch and file contracts.
- Test program behavior. For prompts, check file assembly, injected inputs, tools, and workflow behavior. Keep assertions about authored wording out of tests.
- Keep commits focused, inspect staged files, and preserve unrelated work. Exclude credentials, generated caches, and runtime task outputs.
