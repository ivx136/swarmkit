# Sprint plan

## Sprint 0 — setup & qualification
- Offline demo runs without network; review generated checkpoints and logs.
- Configure Pi on a dedicated target clone; verify the exact Kenari model is included in your plan.
- With explicit user authorization, compare fixed small tasks and record elapsed time, correctness, retries and actual provider dashboard usage. Never fabricate results.

## Sprint 1 — orchestrator MVP
- Dependency ordering, eight configurable role definitions and sequential execution.
- One live task per explicit launch; resume using checkpoint.
- Report/process status and manual review gate.
- Windows command adapter usability and error handling.

## Sprint 2 — isolation and evaluation
- Git worktree per task, merge only after review, output schema and real sandbox.
- Bounded parallelism (start with 2; benchmark before more).
- Structured Pi JSON/RPC telemetry, genuine provider usage and token caps when supported.
- Test fixtures, deterministic failure cases, quality rubric, reproducible public demo.

## Sprint 3 — portfolio project
- Pick one vertical: DataForge (data quality pipeline), Sentinel QA (QA and bug report harness), DocuFlow (document extraction) or RackSense (CNN showcase).
- A complete narrow example is more valuable than many empty repositories.
- Publish only after private review and explicit decision to make the repo public.
