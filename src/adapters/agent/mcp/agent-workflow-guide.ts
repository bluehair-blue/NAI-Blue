/** Agent-facing text. Nothing here is required reading: tools run without it and the application stays the authority. */
export const AGENT_GUIDE_URI_PREFIX = 'nai-blue://guides/'
export const AGENT_WORKFLOW_GUIDE_URI = `${AGENT_GUIDE_URI_PREFIX}agent-workflow/v1`
export const AGENT_V5_PROMPTING_GUIDE_URI = `${AGENT_GUIDE_URI_PREFIX}v5-prompting`
export const AGENT_V5_REFERENCE_GUIDE_URI = `${AGENT_GUIDE_URI_PREFIX}v5-reference`

// Hosts place this in every session, so it holds only rules whose violation the application cannot catch.
export const AGENT_MCP_INSTRUCTIONS = `Tools work directly; no guide read is required. Rules: 1) Generate via these tools; Computer Use/CDP only for app debugging. Never use private APIs, token extraction or approval clicks; report blockers. 2) Generation finishes only when complete:true. 3) If an outcome is unknown or cut off, never generate again with a new requestId; repeat the same call, requestId and input, or read nai-blue://requests/{requestId}. 4) Human approves in the app when requested; active always-approve needs no extra confirmation. 5) V5 Scenes use promptTextMode standard (V5 guide: ${AGENT_V5_PROMPTING_GUIDE_URI}); finished V4.5 prompt text uses verbatim with ucPreset 4, qualityToggle false. Help: ${AGENT_WORKFLOW_GUIDE_URI}`

export const AGENT_TOOL_DESCRIPTIONS = {
    'workspace.get_snapshot': 'Consent status, queue activity and totals. Lists only when named in include (pages: input.offset/limit).',
    'scene.resolve_many': 'Revision, size, model and artifactIds of Scenes; detail:"full" adds prompts and settings.',
    'scene.patch_many': `Create/edit up to 100 Scenes at preset revision. New Scenes need sceneId, name; unclear Scene folder or file naming: ask the human. New preset also presetName, expectedRevision 0. presetArchived archives/restores (changes may be []). V5 guide: ${AGENT_V5_PROMPTING_GUIDE_URI}; preciseReferences: ${AGENT_V5_REFERENCE_GUIDE_URI}. Never generates.`,
    'generation.run': 'Plan, enqueue and wait in one call, at most 100 images. Returns complete, counts and artifacts (artifactId, sceneId, seed, fileName) and outputDirectory; an unfinished stage returns its requestId or runId. planOnly:true only previews cost and planId/planHash. If a stage is unfinished or cut off, repeat the same requestId and input; nothing is submitted twice.',
    'generation.enqueue': 'Queue an exact planId and planHash (from planOnly or production.plan_next); returns runId. Repeating the requestId only observes it; never use a new requestId to force a result.',
    'generation.get_run': 'Run progress: complete, counts, artifacts, next action. waitSeconds waits to finish. jobId with detail:"full" inspects one job.',
    'generation.cancel': 'Request run cancellation; then read the run.',
    'generation.retry_storage': 'Re-save retained output of one job without regenerating.',
    'artifact.get_images': 'Up to 4 saved images: checksum, size and a JPEG preview. maxSide (64-1536) enlarges; region {x,y,width,height} in 0-1 zooms in.',
    'artifact.import': 'Register a .png/.webp from Pictures/NAI_Blue_Import as an artifact usable in Scenes.',
    'r2.get_readiness': 'Whether R2 upload is ready.',
    'advanced.call': `Rare folder/production commands. Input shapes: ${AGENT_GUIDE_URI_PREFIX}advanced`,
} as const

const INDEX = `# NAI Blue agent workflow

Tools work without reading anything first. Read a topic below only when you reach that case.

Usual order
1. workspace.get_snapshot: consent status (editingApproval, generationApproval) and totals. Add include:["presets"|"scenes"|"folders"|"drafts"] only to look up existing IDs and revisions.
2. scene.patch_many: create or edit Scenes. New Scenes need a caller-owned sceneId and name; a new preset also needs presetId, presetName and expectedRevision 0. Editing needs the preset's current revision (scene.resolve_many).
3. generation.run: plans, enqueues and waits in one call (requestId required). Finished only when complete is true; the result lists artifacts. An unfinished stage continues when you call again with the same requestId and input. planOnly:true only previews.
4. artifact.get_images: view up to 4 saved images per call; maxSide (up to 1536) and region zoom in for detail.

Facts that prevent mistakes
- One plan covers at most 100 images total. budget.maxImages (<=100) and budget.maxAnlas are required; over-budget plans are rejected with zero spend.
- requestId is required on generation.run/enqueue, optional elsewhere. Repeating same ID + input continues/replays without resubmitting; same ID with different input is refused. Never use a new ID to force a result. Reusing a read ID replays the old observation. generation.run stages: {requestId}-plan, {requestId}-enq.
- Results are summaries. detail:"full" returns the whole receipt (prompts, hashes, attempt history).
- Saved results name fileName and directory {root, segments}: root "pictures" is the user's Pictures folder, "bookmark" a folder the human chose in NAI Blue. No disk search is needed.
- A Scene saves into a folder of its name. Files: filenameTemplate, else the app's Scene rule. Keep both readable, no random tails. If unclear, ask the human; never guess.
- Archive throw-away preset: scene.patch_many presetArchived:true, changes [] (false restores; include:["archived"] lists). Only human deletes.
- Completed command != completed generation. Report generated, stored, uploaded and fulfilled counts separately.
- The application decides approval. If a result asks for it, the human approves in NAI Blue and you read nai-blue://requests/{requestId}. With always-approve consent active, add no confirmation, preview gate or self-imposed time, count, cost or concurrency quota.
- V5 Scenes: promptTextMode "standard". Finished V4.5 prompt text: "verbatim" with generation.ucPreset 4 and qualityToggle false.
- The NAI Blue process must be running; window focus, visibility and topmost position do not matter. Reads never start a closed app; plan and edit calls do.
- Never put credentials, binary image data or absolute private paths in tool input.

Topics
- ${AGENT_V5_PROMPTING_GUIDE_URI}: V5 prompting, slots, eye/style rules, debugging
- ${AGENT_V5_REFERENCE_GUIDE_URI}: V5 Precise Reference anti-overfit, cropping & sheets
- ${AGENT_GUIDE_URI_PREFIX}recovery: incomplete runs, unconfirmed submissions, unknown outcomes, storage retry, cancel
- ${AGENT_GUIDE_URI_PREFIX}production: saved production requests above 100 images
- ${AGENT_GUIDE_URI_PREFIX}image-source: Image2Image, Precise Reference, local image import, previews, verbatim prompts, workflow drafts, R2
- ${AGENT_GUIDE_URI_PREFIX}consent: always-approve settings and the one-image validation
- ${AGENT_GUIDE_URI_PREFIX}runtime: installation, restart and reconnect codes
- ${AGENT_GUIDE_URI_PREFIX}advanced: input shapes for advanced.call
`

const RECOVERY = `# Recovery

- complete:false with nextAction "wait": call generation.get_run with waitSeconds. With detail:"full", compare monitor.stateHash to skip unchanged reports.
- status submitted-to-inbox or submission-unconfirmed: the app has not answered yet. That does not prove the app is closed or that focus caused a delay. Repeat the same call with the same requestId and input to keep waiting (generation.run continues from its first unfinished stage; nothing is submitted twice), or read nai-blue://requests/{requestId}. Never use a new requestId to force a result.
- inbox-rejection: the application refused that request, and repeating its requestId returns the same refusal. Fix the cause, then use a new requestId.
- REQUEST_ID_INPUT_MISMATCH: the requestId already belongs to different input. That request is unchanged and nothing new was submitted.
- observation-cancelled: only the waiting stopped. Cancelling an MCP call never cancels Queue work.
- adapter-error with submissionAttempted:false: nothing was submitted. INVALID_COMMAND_INPUT means the arguments; UNSAFE_PAYLOAD means a credential, absolute path or binary-looking text in the input. Rejected input is never echoed. Fix it and call again.
- Any other adapter-error does not prove non-submission. Inspect the request resource before a new request.
- Unknown Provider outcome (COMMAND_OUTCOME_UNKNOWN, AGENT_EXECUTION_UNKNOWN, nextAction review-uncertain-result): stop automatic action. Never create a new generation to force a retry. A missing retained result does not prove the Provider did not generate or charge. Report it to the human.
- nextAction resume-in-app: the run is paused; the human resumes it in NAI Blue.
- recoveryActions retry-storage: generation.retry_storage {runId, jobId} re-saves retained output without regenerating. Read the run afterwards.
- generation.cancel only requests cancellation. Read the run afterwards.
- One job in depth (its jobId is the artifactId without the "artifact:" prefix): generation.get_run with jobId and detail:"full" shows attempts, the retained response checksum, the output reservation and the committed original. localOutputVerified is retained-byte evidence only, not a Provider outcome or billing fact.
- output-destination-occupied / revise-scene-filename-template: that exact filename exists. Without a template the app names files by creation time or 1, 2, 3 and adds _1, _2 itself. Clear or change filenameTemplate with scene.patch_many ({seed} or {datetime:YYYYMMDD_HHmmss} keep it unique and readable); never overwrite or delete the existing result. It is not a revision error. Keep iterating on the same Scene instead of creating a new preset per attempt. Renaming a Scene here keeps the folder it already has; the human's rename in the app moves it.
- A rejected plan has no planId. Use its issue fieldPath and nextAction to repair, then plan again.
- scene-preset-archived / restore-preset, AGENT_PRESET_ARCHIVED, or scene.resolve_many archived:true: the preset is archived. Restore it with scene.patch_many presetArchived:false, then continue.
- draft-resolution-required on a workflow draft: its saved resolution is empty. Ask the human to repair the draft, or use Scene targets. It is not an approval denial.
- Failed, cancelled or skipped jobs are not fulfilment.
- A preview failure in artifact.get_images never authorizes regeneration.
`

const PRODUCTION = `# Saved production requests

For work above 100 images, through advanced.call. Input shapes: ${AGENT_GUIDE_URI_PREFIX}advanced.

- production.create saves title, source, seedPolicy and a total budget of at most 2400 images. Scene source: up to 100 unique presetId/sceneId targets with expectedRevision and count. Preset source: presetId and expectedRevision, capturing every saved Scene and count. It captures exact targets, counts, seeds and source hashes. It does not enqueue or authorize the children.
- production.list finds saved requests. production.get returns the latest revision, totalImages, childCount, admittedImages, estimatedAnlasReserved, maxAnlas, children and nextAction. Only "complete" means the production is fulfilled.
- For nextAction review-next-batch: production.plan_next {productionId, expectedRevision} returns a child plan of at most 100 images. Submit its planId and planHash with generation.enqueue, then follow it with generation.get_run and read production.get again.
- Plan the next child only after the previous child is fully fulfilled. Nothing dispatches the next child automatically.
- Editing the source Scenes stops progression. A Scene revision that changed only because results were linked can be replanned while the captured source hash still matches.
- The total production budget and per-child approval stay enforced. There are no per-run, hourly, daily or concurrency quotas; the Queue owns scheduling and the delay between generations.
`

const IMAGE_SOURCE = `# Image2Image, Precise Reference, local images, previews, verbatim prompts, workflow drafts, R2

- artifactId comes from generation.run, generation.get_run or scene.resolve_many once storage succeeded. artifact.get_images returns contentChecksum, the checksum of the original, and sourceWidth/sourceHeight.
- Previews are JPEG, 480 px on the long side by default. maxSide (64-1536) enlarges one; region {x, y, width, height} (0-1 fractions of the original) zooms into eyes, hands or small props. Previews are never upscaled. Transparent output uses true straight alpha, but previews flatten it onto white, so verify alpha and any interior pinholes/holes in the saved original. Metadata-stripping save modes fill alpha with opaque black; keep the default embedded mode.
- A local image (for example one the human edited outside NAI Blue): you or the human put the .png or .webp in Pictures/NAI_Blue_Import. Call artifact.import {fileName} with the bare file name, then use the returned artifactId and contentChecksum in imageSource or preciseReferences. Keep the file there while Scenes use it. It needs active editing consent; importing the same bytes again returns the same artifact.
- scene.patch_many imageSource: {mode:"img2img", artifactId, contentChecksum, strength, noise}, with strength and noise in [0,1]. null clears it. It binds the original bytes, not the preview. This is Image2Image.
- scene.patch_many preciseReferences (Precise Reference; V5 Full, V5 Curated, V4.5 and V4, not V5 Full Medium): 1-10 distinct {artifactId, contentChecksum, referenceType "character"|"style"|"character&style"|"outfit", strength, fidelity?, preferSameOutfit?}. Any generated artifact or one registered with artifact.import works.
- V5 references: strength 0-5 and no fidelity (a value is ignored). "outfit" copies only the clothing. preferSameOutfit, on "character" and "character&style" only, keeps the reference's outfit; left out it is false for "character" and true for "character&style". The image is centre-cropped to the nearest aspect ratio, never padded. Works with generation.transparentBackground:true on V5 Full (+0 Anlas in planOnly; set ucPreset:4 and qualityToggle:false and strip bg/quality/"blank page" tags—see ${AGENT_V5_PROMPTING_GUIDE_URI}). For V5 anti-overfit prompting, dynamic cropping and character-sheet workflow read ${AGENT_V5_REFERENCE_GUIDE_URI}.
- V4.5 and V4 references: strength and fidelity 0-1 (fidelity 0.6 when left out). "outfit" or a strength above 1 is rejected at plan time (fieldPath preciseReferences); preferSameOutfit is ignored.
- NovelAI charges 5 Anlas per reference per image on every model; NAI Blue includes this in estimatedAnlas and budget.maxAnlas (budget at least 5 * references * images on top of base cost).
- Without preciseReferences a Scene uses the character references the human enabled in NAI Blue. With a list, or null for none, it uses exactly that and inherits nothing. Vibe Transfer cannot be set here; the app's enabled vibes still apply.
- promptTextMode "verbatim" (V4.5, with generation.ucPreset 4 and qualityToggle false) sends each positive, negative and character segment exactly as written: spacing, order, repeats, comments and literal wildcard text, with no fragment expansion. Folder common prompts and connected contributions still combine in the normal order, so keep additional and common text empty when the caption must equal one supplied string. "standard" restores default processing. The mode is bound into plan hashes; nothing changes it automatically.
- Workflow-draft source: count must equal the draft's imageCount from the snapshot. Draft overwrite, R2 delivery and pinned credentials are not supported through this adapter; use an auto credential and fail-only local destination, or Scene targets.
- R2: check r2.get_readiness when upload is requested. Folder R2 preferences and autoUpload express intent only.
- Folder changes: folder.plan_changes then folder.apply_changes with the same changes, expectedRevision and expectedPlanHash. Use parent folder IDs and safe child path segments; absolute paths are not supported.
- Existing live compatibility evidence applies only to its own route and parameters. Do not carry it over from a text generation to Image2Image or another model.
`

const CONSENT = `# Consent

- workspace.get_snapshot reports editingApproval and generationApproval for this client. Both are human-only checkboxes in NAI Blue (Data Hub, AI editing), off by default and kept across restarts. Never enable them for the human.
- Active editing consent covers future scene.patch_many and folder.apply_changes. Observe mode, global pause and folder permissions still apply.
- Active generation consent covers generation.enqueue and artifact.upscale for the human's directed work. It adds no image, Anlas or cumulative quota. generationApproval.allowsSyntheticOnly also permits supported synthetic-only routes, including new prompts, poses and random seeds, without a fresh one-image canary.
- With consent active, continue from a valid plan to enqueue without asking. The general requiresHumanApproval capability flag does not override this client's active consent.
- Editing consent never implies generation consent. Uploads, overwrite, deletion and Queue recovery keep their own authority. Toggling consent never replays pending or unknown requests.
- Compatibility status synthetic-only is a label to keep in reports, never live or captured evidence. Unsupported and known-divergence routes stay blocked.
- Without generation consent, the human can approve a one-image validation in the NAI Blue inbox panel: exactly 1 image, budget.maxImages 1, budget.maxAnlas at most 17, fail-only local output, no R2. The grant binds that request and plan hash and is used once.
- Exact plan budget, targets, revisions, authentication and credentials are checked by the application in every case.
`

const RUNTIME = `# Runtime

- nai-blue://runtime reports the registered installation without starting it. nai-blue://capabilities probes the running application.
- APP_NOT_RUNNING: the app is closed. Reads leave it closed; a validated plan or edit call starts the registered app.
- APP_STARTING: wait and repeat the same call. It reports one existing probe; do not create repeated probes.
- APP_RUNTIME_RESTART_REQUIRED: the human safely restarts the existing app. APP_RUNTIME_UPGRADE_REQUIRED: a compatible build must be deployed. MCP_ADAPTER_RECONNECT_REQUIRED: reconnect this MCP server because the adapter source changed.
- APP_RUNTIME_CHANGED: the app changed before accepting the request; call again. Saved receipts stay readable across updates.
- Never search for old executable copies, kill a process, install a download or create a backup. "Latest" means the deployed installation, not an internet release. Equal version numbers can have different hashes.
- capability-probe-unconfirmed / app-state-unconfirmed: no completed probe receipt was observed. It does not prove the process stopped; inspect the probe's requestResource without resubmitting.
- requiresAppProcess means the process must exist, not that its window is in front.
`

const V5_PROMPTING = `# NovelAI Diffusion V5 prompting guide (NAI Blue MCP)

## 1. Principles
- Keep user tags/weights/styles verbatim (suggest edits w/ reasons); no invented styles/filler; outputs beat assumptions.

## 2. MCP slots & V5 models
- scene.patch_many (promptTextMode:"standard"; "verbatim"=V4.5):
  - prompts.base: fixed global style (artists, medium, lineart/shading/surface/color/meta); prompts.additional: multi-char shared deltas.
  - prompts.negative (Global UC): fixed style/defect base; no speculative antonyms.
  - prompts.character (slot 1): per-shot vars (comp, bg, light, skin, eyes/hair/age/vibe, outfit+support, props, action); no global style.
  - prompts.characterNegative: ZERO-UC FIRST (""). Add 1-2 unweighted tags only for 2+ seed drift; drop if unhelpful. No ::, global, or target/parent nouns.
- Models:
  - nai-diffusion-5-full (1471 tok) / curated (703): k_euler, karras, steps:24-28, cfgScale:5.5-7.2 (5.5-6 neutral; 28/6.5-7.2 crisper), cfgRescale:0 (defaults: k_euler_ancestral, 28, cfg 5, ucPreset:0, qualityToggle:true). No variety/vibeTransfer. Refs: ${AGENT_V5_REFERENCE_GUIDE_URI}, ${AGENT_GUIDE_URI_PREFIX}image-source.
  - nai-diffusion-5-full-medium (1471 tok): steps:14 (28 fails), k_euler_ancestral, cfgRescale:0, ucPreset:0, empty negatives, preciseReferences:null.
- Transparent BG (generation.transparentBackground; V5 only, off if omitted):
  - true: user asks, cutout/sprite/asset, or default when no bg prompt is needed. false: scenic/opaque bg (set explicitly; patches keep old value). Full Medium forces ucPreset:0 (blank page), likely incompatible (code-inferred, untested).
  - Prompt-driven: set ucPreset:4 (default 0 & 3 inject "blank page", breaking alpha) & qualityToggle:false (default true). Strip "blank page"/empty-bg UC, quality tags, & any bg-affecting tags (# background, scenery/weather, simple/white/blurry background, landscape, rooms) from all slots; artist & meta exempt.
  - Auto-appends "transparent background" after base+additional: never hand-write it; end base with global line ("- meta:"), not "- surface:".
  - Measured: straight alpha (no white halo on white clothes/hair/fingers; rare pinholes -> interior flood-fill); painterly/sketch styles can leave interior semi-transparent holes—verify saved original alpha (JPEG previews show white; metadata-strip saves turn black -> keep embedded). Works with V5 Full preciseReferences (+0 Anlas planOnly), avoiding text-only flattening.

## 3. 16-layer checklist (internal)
1)Frame 2)Medium 3)View 4)Space 5)Layout 6)Lineart 7)Subjects(all equal) 8)Pose/state 9)Light/weather 10)Color 11)Surface 12)Atmosphere 13)Focus 14)Motion 15)Density 16)Overlays/text.
- Parts: human (face/hair/body/skin/outfit/acc/footwear), object (size/silhouette+joints/material/state). Map unrenderables to visual cues.

## 4. Prompt engineering
- V5: single-pass conditioning (not Thinking LLM); logic rules ("not A, only B", "scope: face only") fail. Front->back bias + global attention -> isolate via Character Prompts/Positioning.
- Hierarchy: token strength > order >= weight > labels.
- Anti-overfit: no stacked high-freq synonyms (jitome+half-closed eyes) or extremes (skinny); pair 1 anchor + everyday words.
- Strip physically contradicted/hidden tags: closed eyes -> drop iris/pupil/eye-shape; from behind -> drop eyes/face/bangs/chest/front details; omit occluded parts.
- Hygiene & NL:
  - Ban fluff: minimalist/subtle/sleek/refined/modern/stylish/sophisticated/clean/intricate/crisp/gentle(ly)/slightly/softly/faintly/barely/gaze (muted ok; avoid warm/cold if color precision matters).
  - Lists: drop wearing/featuring/showing/having/decorated with & filler and/a/the ("black coat, black boots"); ok in natural-language phrases/sentences for grammar.
  - Hyphens: chin-length->short hair, bob cut; waist-length->very long hair; form-fitting->tight; matte-black->matte black; no tailored/sculpted/flowing/cascading.
  - Abstract nouns (build/aesthetic/vibe/design/style/look/appearance/elements/features/details/finish/palette/aura/silhouette) -> concrete tags.
  - Natural language (design/mood/action): phrases in "- key:" bullets with tags; full short sentences only as an entire "## ..." block. Strong on aura/silhouette/drape/action, weak on fine details -> anchor coverage + lock details via sheet/ref. Keep base style, HEX & UC tag-based.
  - Optional: age/build/vibe (tall, petite, stern, cool); wear/prep (wrapped/tied/hanging/draped/tucked/unbuttoned/rolled up; with/on/at/over/under/above/around/from/into).
- Size: small|medium|large|huge|gigantic (not tiny/miniature/massive/enormous/colossal/oversized/giant; baggy=loose fit).
- Anchors/limits:
  - Skin (required): pale/fair/tan/dark skin drift as states -> "{color name} (#HEX) skin" (light ivory (#RRGGBB) skin); reserve pale skin for actual state.
  - Age: 30-40s women -> "mature female"+empty UC; on bishoujo drift add UC "youthful, teenager, baby face, girlish" (no "girl"); "older woman"=60-70s.
  - Asymmetry: anchor part+single/asymmetrical/at temple; paired ("asymmetrical, single thin, single thick") works, BUT text can't lock left/right ("left side"/"right side" ~6:4) or exact ratio -> flip/img2img/ref.
  - Wear/support: state attachment+support ("full leather bib apron, shoulder straps, tied at waist", "wrapped around waist, tied at hip", "tucked into skirt, top button undone").
  - Hair/form: avoid vague tags ("messy short", bare "parted/swept bangs"=50:50 forehead drift). Split "## hair style": "- back hair:" (cut+volume+color), "- front hair:" (part+bangs+forehead), "- sidelocks:" (length/shape/asym). Same for outfits/props unless ref-covered.
  - Pose/rare props: split-arm poses fail -> 1 anchor (img2img/ref for contact). Drop technical modifiers ("anatomical heart-shaped"->ovals); use high-freq shape ("heart-shaped brass case") or ref.

## 5. Style, eyes, V5 Markdown & text
- Style/UC: artist: is global (keys organize, don't mask). Order: first->face/overall, mid->outfit/props/lineart, last->bg/finish. Top/mid: "render face/coloring by artist:<name>" ("by">"like"). lineart/shading/surface/color/meta = global style only. UC shifts V5 style strongly—keep minimal.
- Eyes: top of eyes:/face: (unweighted; 1.05-1.2:: if drifting). "droopy narrow half-closed eyes" works ("droopy jitome"/"jitome, droopy eyes"/"droopy narrowed eyes" fail). Add "{color} (#HEX) eyes", pupils, lashes, marks. Steer emotion via brows+mouth+looking dir, not angry/happy/sad.
- V5 Markdown (V5 only, recommended):
  - "# sec" -> "## sub" -> "- key: val," (# composition, # background, # character appearance -> ## hair style, ## tops [- outer/inner wear:], ## bottoms, ## footwear, ## action, # props). V5 standard keeps #/bullets/1-breaks; NEVER # on V4/V4.5.
  - Alt: flat 1-word keys. Ban JSON ({}/[] weights, "..." text), XML (<...> fragments), dot keys (top.shirt:), YAML indent, prose labels.
  - 1 line/object: [color(+#HEX)+material/surface+size+noun+wear/state+anchor]; object surfaces stay on object lines, not surface:. Skin HEX required; no dupes.
  - Weights in values only ("- eyes: 1.15::...::,"), no 1.0::, minimal (1.05-1.2::/0.7-0.9::; 0.5-0.65:: artists; <=3); space before :: after digits ("2::year 2026 ::").
- V5 text: omit *text: keys & "..." on non-text cuts. Text cuts: carrier+quotes ('1.1::white speech bubble:"<text>"::'); auto-appends ", teXt: ..." (no manual Text:). Drop "no text" (qualityToggle:false); check Korean/long text via artifact.get_images.
- Hard ban (-weight): if UC fails; unlabeled at bottom ("-0.5::hollow ring halo::"), no key, test 1 path, no target/parent nouns.

## 6. Debugging (2+ seeds, 1 var/step; artifact.get_images maxSide<=1536, region)
1) Recheck §4. 2) Observed drift: UC->hard ban. 3) Bleed firewall: opaque/matte/plain neighbors, distinct mono materials, sparse glowing. 4) No cannibalizing nouns. 5) Bound exposure ("narrow bare midriff above belt").
`

const V5_REFERENCE = `# NovelAI Diffusion V5 Precise Reference guide (NAI Blue MCP)

## 1. Use & flow
- When: preciseReferences (style/character/character&style/outfit) on V5 Full/Curated, or sheets/crops. Text-only: ${AGENT_V5_PROMPTING_GUIDE_URI}; Full Medium & inpaint unsupported. Schema/cost: ${AGENT_GUIDE_URI_PREFIX}image-source.
- Flow: 1) Sheet (§4) & crop visible parts; 2) Subtractive bridge prompts (§2); 3) Asymmetric strengths (§3); check via artifact.get_images.

## 2. Subtractive prompting & style-anchor calibration
- Precedence over ${AGENT_V5_PROMPTING_GUIDE_URI}: for ref-covered parts, overrides text-only detail rules (skin HEX, specs, base style/artists).
- Bridge prompt: name visible garment/accessory categories+placement (pose, expression, eyes, build; e.g. "unbuttoned white shirt, black pants, white wired earphone in ear, single wristwatch on one wrist"); omit ornate adj, fine shapes, HEX, ref textures. Missing items mutate/clone; duplicated specs overfit/stiffen.
- Style anchors:
  - generation.qualityToggle:false mandatory (Scene defaults true; adds noise at style>=2).
  - Strip base style tags (no artist:/quality/lineart/shading/medium/style-steering light); keep scene-only (framing, bg, pose, scene lighting; daytime anchors adapt).
  - Transparent BG: default transparentBackground:true when no bg is needed. Verified w/ V5 Full multi-ref (ucPreset:4, qualityToggle:false, no bg/blank-page/quality tags): clean straight alpha (no halo), fixes text-only flattening, +0 Anlas planOnly (v5-prompting §2).
  - Never reuse target's SAME image as style/character&style (even 1.0 overfits ink/gloss/texture) or stack style+face+outfit from 1 image.
  - Multi-style (preferred): blend 2-3 OTHER chars of same style & gender/shading grammar (1.0+1.0 or 1.0+1.0+0.75) to cancel quirks & extract pure style without >=3.0 overfit.
  - Cross-gender/shading mismatch (sharp muscular male vs soft female cast): female anchors soften anatomy & flatten shading even w/ UC -> use target's DIFFERENT pose as primary style (1.0) + light shared-cast anchors (0.5 each).
- Anchor-leak guards (characterNegative:"", add unweighted tags for observed leaks only):
  - Color/tint: state target hair ("black hair") & block anchor cast ("blue hair", "green hair, green tint, green cord"; beats crop edit).
  - Eyes/vibe: anchor unweighted in character ("droopy narrowed eyes", "tsurime", "tareme", "unsmiling, cold stoic expression"; :: splits prop lines). Never put ref's natural lid height ("narrowed eyes", "half-closed eyes") in characterNegative (forces wide eyes).
  - Body/slots: state build ("small/medium breasts", "broad shoulders, flat masculine chest"); block leaks ("large/huge breasts, busty", "blush, feminine", "smile, smirk", "fang, fangs, skin fang", "gloves").
- Character / Outfit refs:
  - Split face (character, preferSameOutfit:false, 1.0) + outfit (outfit, 0.5) so source ink/gloss won't fight target style. Omit hidden parts; outfit swaps use style+face only (preferSameOutfit:false drops coats/snow).
  - Detail crops (watch/emblems): only if needed, 0.5 + singular placement ("single wristwatch on one wrist").
  - Angle: V5 Full generalizes side profile, over-shoulder, full body & closed eyes from frontal crop, but left/right flips—add side profile/angle crops to lock.

## 3. Strength, settings & cost bounds
- Strength (V5 0-5, no fidelity): start at 1 and adjust in 0.5 increments.
  - Multi-style (2-3 others): 0.75-1.0 each (sum 2-2.75). Hybrid: target different-pose 1.0 + shared-cast 0.5 each. Single fallback: 2.0-2.5 (>=3 overfits; 2.0 on plain bg avoids ghosting).
  - Face (character, preferSameOutfit:false): 1.0 (0.5->takeover; >=1.5->dup props). Outfit/detail: 0.5 (<=0.75 single-slot).
- V5 Full ref settings: k_euler, karras, steps:28, cfgScale:6.5-7.0, cfgRescale:0, qualityToggle:false, ucPreset:4 (0 softens props & breaks alpha).
- Bucket fit: cover-scales to nearest of 97 buckets (<=1MP) & center-crops (no padding); center subjects near standard ratios (clean >=832x1216/1024x1024 crop directly).
- Budget: max 10 distinct artifactIds/Scene; +5 Anlas/ref/image (in estimatedAnlas & maxAnlas).

## 4. Character-sheet pipeline (6 steps)
1) Design via text-only V5 (${AGENT_V5_PROMPTING_GUIDE_URI}, preciseReferences:null).
2) Generate multi-angle views (side profile, back, key details) via MCP.
3) Upscale: advanced.call {command:"artifact.upscale", requestId, input:{artifactId, contentChecksum, maxAnlas}} (/ai/upscale, <=3MP -> Pictures/NAI_Blue_Upscale; 1 Anlas <=1MP, ceil(px/1MP*7) 1-3MP).
4) Merge into a sheet with nanobanana/Google Flow preserving art style.
5) Import via Pictures/NAI_Blue_Import -> artifact.import; re-upscale if <=3MP (>25MB saves w/ exceedsPreviewLimit:true).
6) Crop visible parts -> Pictures/NAI_Blue_Import -> artifact.import -> bind in scene.patch_many preciseReferences (keep files).
`

export const AGENT_GUIDE_TOPICS: Readonly<Record<string, string>> = {
    'agent-workflow/v1': INDEX, 'v5-prompting': V5_PROMPTING, 'v5-reference': V5_REFERENCE, recovery: RECOVERY, production: PRODUCTION,
    'image-source': IMAGE_SOURCE, consent: CONSENT, runtime: RUNTIME,
}
export const AGENT_WORKFLOW_GUIDE = INDEX
export const AGENT_V5_PROMPTING_GUIDE = V5_PROMPTING
export const AGENT_V5_REFERENCE_GUIDE = V5_REFERENCE

const RECOVERY_URI = `${AGENT_GUIDE_URI_PREFIX}recovery`
const RUNTIME_URI = `${AGENT_GUIDE_URI_PREFIX}runtime`
const UNKNOWN_OUTCOME = `Outcome unknown. Do not generate again; report to the human. ${RECOVERY_URI}`
// Repeating a stage ID only observes it (the inbox never publishes an ID that left a trace), so resuming is safe.
export const RUN_RESUME_HINT = 'Call generation.run again with the same requestId and input to continue; nothing is submitted twice.'
const CODE_HINTS: Readonly<Record<string, string>> = {
    INVALID_COMMAND_INPUT: 'Arguments do not match this tool\'s input schema. Nothing was submitted.',
    UNSAFE_PAYLOAD: 'Input contained a credential, absolute path or binary-looking text. Nothing was submitted.',
    REQUEST_CANCELLED: 'Cancelled before submission. Nothing was submitted.',
    AGENT_MCP_REQUEST_FAILED: `This does not prove non-submission. Read nai-blue://requests/{requestId}, or repeat the same call with the same requestId and input; never use a new requestId to force a result. ${RECOVERY_URI}`,
    REQUEST_ID_INPUT_MISMATCH: 'This requestId already belongs to a request with different input. That request is unchanged and nothing new was submitted. Use a new requestId for different input, or repeat the original input to continue.',
    APP_NOT_RUNNING: 'NAI Blue is closed. Reads never start it; a plan or edit call does.',
    APP_STARTING: 'NAI Blue is starting. Repeat the same call shortly.',
    APP_RUNTIME_RESTART_REQUIRED: `The human restarts NAI Blue. ${RUNTIME_URI}`,
    APP_RUNTIME_UPGRADE_REQUIRED: `A compatible build must be deployed. ${RUNTIME_URI}`,
    MCP_ADAPTER_RECONNECT_REQUIRED: 'Adapter source changed. Reconnect this MCP server.',
    AGENT_APPROVAL_REQUIRED: 'The human approves in NAI Blue. Then read nai-blue://requests/{requestId}; no new request is needed.',
    AGENT_EXECUTION_UNKNOWN: UNKNOWN_OUTCOME,
    COMMAND_OUTCOME_UNKNOWN: UNKNOWN_OUTCOME,
    IMPORT_FILE_NOT_FOUND: 'No such file in Pictures/NAI_Blue_Import (the folder now exists). Copy the image there (or ask the human to), then call artifact.import again with a new requestId.',
    IMPORT_ORIGINAL_MISSING: 'These bytes were imported earlier under the returned fileName, which is no longer in Pictures/NAI_Blue_Import. Rename or copy the file back to that name, then call artifact.import with it (new requestId).',
    IMPORT_NOT_AN_IMAGE:'The file is not a readable PNG or WebP image. Ask the human for a valid export.',
    IMPORT_TOO_LARGE: 'The file is over 25 MB. Ask the human for a smaller PNG or WebP.',
    IMPORT_UNAVAILABLE: 'The import folder or artifact store could not be used. Report it to the human.',
    AGENT_PRESET_ARCHIVED: 'That preset is archived. Restore it first (scene.patch_many presetArchived:false, changes [] or your edits), or use another preset. Archived presets: workspace.get_snapshot include:["archived"].',
    AGENT_PRESET_NOT_ARCHIVABLE: 'The default preset cannot be archived. Nothing changed.',
    AGENT_EDITING_CONSENT_REQUIRED: `Needs this client's active editing consent, which only the human turns on in NAI Blue. Nothing was read. ${AGENT_GUIDE_URI_PREFIX}consent`,
    UPSCALE_PROVIDER_BUSY: 'NovelAI request gate is busy (active generation or cooldown). Nothing was sent or spent; wait and retry with a new requestId.',
    UPSCALE_BUDGET_EXCEEDED: 'Estimated upscale Anlas exceeds input.maxAnlas. Nothing was sent or spent; raise maxAnlas or skip upscale.',
    UPSCALE_TOO_LARGE: 'Source image exceeds NovelAI\'s 3MP upscale limit. Nothing was sent or spent.',
    UPSCALE_SOURCE_UNAVAILABLE: 'Source artifact is missing, unreadable, or contentChecksum does not match. Nothing was sent or spent.',
    UPSCALE_CREDENTIALS_MISSING: 'No active NovelAI API key in NAI Blue. Nothing was sent; ask the human to sign in.',
    UPSCALE_PROVIDER_REJECTED: 'NovelAI refused the upscale request before execution. Fix the cause before retrying with a new requestId.',
    UPSCALE_NOT_DISPATCHED: 'Upscale stopped before reaching NovelAI. Nothing was spent.',
    UPSCALE_SOURCE_OUTCOME_UNKNOWN: `An earlier upscale for this exact source has an unknown outcome. Do not retry automatically; report to the human. ${RECOVERY_URI}`,
    UPSCALE_STORAGE_FAILED: `NovelAI upscale succeeded but local saving failed; the temporary output is retained. Never call upscale with a new requestId—restart NAI Blue or ask the human to recover it. ${RECOVERY_URI}`,
    UPSCALE_TARGET_CHANGED: 'Source artifact changed before execution. Nothing was sent; re-check the artifact and retry with a new requestId.',
}
const KEEP_WAITING = 'Repeat the same call with the same requestId and input to keep waiting; nothing is submitted twice. Or read nai-blue://requests/{requestId}.'
const STATUS_HINTS: Readonly<Record<string, string>> = {
    'submitted-to-inbox': `Not answered yet; this does not prove the app is closed. ${KEEP_WAITING}`,
    'submission-unconfirmed': `Submission unconfirmed. ${KEEP_WAITING}`,
    'observation-cancelled': 'Only waiting stopped. Read nai-blue://requests/{requestId} for the outcome.',
    'inbox-rejection': 'The application refused the request envelope; repeating this requestId returns the same refusal. Report the code, or fix the cause and use a new requestId.',
}

/** Corrective text travels with the failure so an agent reads a topic only after hitting that case. */
export function agentHint(facts: { code?: unknown; status?: unknown; state?: unknown }, requestId?: string): string | undefined {
    const text = (typeof facts.code === 'string' ? CODE_HINTS[facts.code] : undefined)
        ?? (typeof facts.status === 'string' ? STATUS_HINTS[facts.status] : undefined)
        ?? (facts.state === 'accepted' ? 'Accepted, not finished. Read nai-blue://requests/{requestId} later; no new request is needed.'
            : facts.state === 'needs-input' ? CODE_HINTS.AGENT_APPROVAL_REQUIRED : undefined)
    return text?.replace(/\{requestId\}/g, requestId ?? '{requestId}')
}
