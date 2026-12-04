# TraceBlueprint roadmap

These milestones describe planned work. Synthetic tests establish mechanics but do not substitute for independent use.

## Next: one complete review

1. **Make the first trace fast.** Let a new reviewer select a symptom, see possible source links, confirm one or leave it unresolved, and save a finding. Target ten minutes from selected capture and source to a confirmed link and usable finding. Record help, errors, and corrections. Record an unresolved outcome separately; it does not meet the timing gate.
2. **Reopen and compare a fix.** Put the original and changed evidence beside the same object. Preserve both revisions, exact artifact references, and test receipts. Exercise moved or renamed source, an absent object, an ambiguous match, wrong bytes, and a same-ID live workspace without silently rebinding the original.
3. **Prove the handoff independently.** Run one consented local workflow outside this repository with a real symptom and a selected agent export. A second reviewer should reopen it unassisted. Keep originals local; publish only sanitized conclusions.

## Expand after the review loop works

- Support visible outcomes beyond controls: status changes, motion, scene transitions, and gameplay outcomes. Test one web case and one scene or game case before generalizing adapters.
- Bring the workbench path controls and gap explanations in line with bounded CLI traversal. Standalone HTML already shows a declared path; extend guided review without treating that path as execution evidence.
- Add node previews and focusable spatial layers. Measure whether they help reviewers locate the next useful step faster than a static graph; keep 2D available.
- Add lightweight QA and follow-up around a finding. Marking a task done must not verify a link or a test.

## v1.0 release gates

| Gate | Required evidence |
| --- | --- |
| V1 · First value | An unfamiliar human confirms a symptom-to-source link and saves a usable finding within ten minutes. Report help and corrections. |
| V2 · Review loop | Capture, compare, export, relocate, and reopen the same finding without losing its original anchor or evidence. |
| V3 · Trustworthy contract | Browser and CLI agree. Negative cases keep candidate versus confirmed, source found versus behavior observed, and missing versus mismatched distinct. |
| V4 · Independent proof | A second reviewer reopens a consented external workflow unassisted. Only sanitized conclusions leave the local project. |
| V5 · Release engineering | Verify packaging, launch, restart, upgrade, and handoff on each promised platform; tag and sign the qualified release. |

[Product requirements](rpd.md) · [Vision](vision.md)
