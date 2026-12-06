# AGENTS.md — Skill Registry, Priority & Workflow Constitution

This workspace has **7 skill suites (42 skills)** installed persistently in `/.agents/skills/` for cross-session use in AI Studio Build.

---

## 1. Environment & Compatibility Rules

- **Persistence Location**: All skills live under `/.agents/skills/<skill-name>/SKILL.md` (with `references/`, `templates/`, and `scripts/` preserved from upstream repositories).
- **How to Read Skills**: Always load skills selectively with `view_file` on `/.agents/skills/<skill-name>/SKILL.md`. Never bulk-load unrelated skills.
- **Single-Agent Runtime Adaptation**:
  - Multi-agent pane multiplexers (`herdr`), subagent dispatch (`invoke_agent`, `subagent-driven-development`, `dispatching-parallel-agents`), `scripts/discover-roster.py`, and `git worktree` commands are **not available or unnecessary** in AI Studio Build.
  - Emulate `agent-sop` separation of concerns sequentially in one session: **Intake → Plan → Sole-Writer Implement → Read-Only Self-Review Pass → Evidence-Backed Verification**.
  - `animate-expo` and `write-swift` are **dormant** unless explicitly working on React Native / Swift targets.
- **Tool Mapping**:
  - File reads/edits: `view_file`, `replace_file_content`, `multi_replace_file_content`, `write_to_file`, `list_dir`
  - Shell & verification: `run_command`, `compile_applet`, `lint_applet`, `restart_dev_server`
  - Image exploration: `generate_image` (use only when bespoke artwork, concepts, textures, or editorial visuals genuinely strengthen the task)
  - Progress & clarification: `update_steps`, `ask_question` (only when planning mode or genuine ambiguity requires it)

---

## 2. Priority & Conflict Resolution Order

When multiple instructions or skills apply, resolve priority strictly in this order:

1. **System Constraints & Explicit User Request** — Runtime security, Firebase/OAuth rules, and direct user requirements always win.
2. **Process & Safety Gate (`agent-sop` + `superpowers`)** — Classify risk, plan before complex changes, debug systematically, and verify with real command output before claiming completion.
3. **Art Direction & Image-First Exploration (`ui-art-direction` + `frontend-app-builder`)** — On new UI or major redesigns, explore **3 fundamentally distinct visual concepts** (differing in composition, spatial model, typography, and interaction philosophy—not just colors) and explore visual assets before writing UI code.
4. **Web UI Architecture (`frontend-design` + `ui-design`)** — Translate the strongest, most distinctive concept into coherent typography, hierarchy, spacing, accessibility, and responsive layout.
5. **Motion & Micro-Interaction Craft (`emilkowalski` skills)** — Refine transitions, springs, choreography, gestures, and 60/120fps compositor performance.
6. **Anti-Slop Audit & Final Review (`unslop` + `superpowers`)** — Eliminate generic AI patterns, check edge cases (`break-ui`), and pass build/lint/runtime verification.

### Conflict Resolution Guardrails

- **No Decorative Motion Spam**: `emilkowalski` motion rules + `unslop` / `frontend-design` agree—never scatter fade-in-up animations on every card or section. Use purposeful, responsive, compositor-only (`transform`, `opacity`, `clip-path`) motion and respect `prefers-reduced-motion` plus Audixify's `[data-perf="lite|smooth|full"]` modes.
- **No Unnecessary Image Generation**: `frontend-app-builder` image-first exploration applies to new creative surfaces, hero art, editorial visuals, or bespoke assets—never force `generate_image` on routine logic, backend, or utility tasks.
- **No Over-Engineering**: `superpowers` and `agent-sop` enforce minimal, reversible diffs for small/medium tasks; never invent heavy process ceremonies for tiny 1–2 step fixes.

---

## 3. Selective Invocation Matrix (Read Only What the Task Needs)

### A. Workflow, Planning, Engineering & Verification
- **Agent SOP** (`/.agents/skills/agent-sop/SKILL.md`): Task risk classification (tiny / medium / high-risk), phase gates, evidence-backed verification, and structured review checklists (`references/review-checklist.md`).
- **Superpowers** (`/.agents/skills/using-superpowers/SKILL.md`):
  - New feature / redesign ideation → `/.agents/skills/brainstorming/SKILL.md`
  - Multi-step implementation roadmap → `/.agents/skills/writing-plans/SKILL.md` & `/.agents/skills/executing-plans/SKILL.md`
  - Bugs & failures → `/.agents/skills/systematic-debugging/SKILL.md`
  - Tests & regression safety → `/.agents/skills/test-driven-development/SKILL.md`
  - Pre-completion gate → `/.agents/skills/verification-before-completion/SKILL.md`
  - Quality review → `/.agents/skills/requesting-code-review/SKILL.md` & `/.agents/skills/receiving-code-review/SKILL.md`
  - Branch wrap-up / authoring skills → `/.agents/skills/finishing-a-development-branch/SKILL.md`, `/.agents/skills/writing-skills/SKILL.md`, `/.agents/skills/diagnosing-superpowers/SKILL.md`

### B. UI Design, Art Direction & Image-First Exploration (Mandatory for Web UI Work)
- **Anthropic Frontend Design** (`/.agents/skills/frontend-design/SKILL.md`): Mandatory baseline for every web UI task—typography personality, asymmetric/editorial composition, restraint, and anti-template craft. (Complement with system `/skills/system_skills/frontend_design/SKILL.md` when triggered.)
- **UI Art Direction** (`/.agents/skills/ui-art-direction/SKILL.md`): Explore ≥3 fundamentally distinct visual directions, define the product-specific concept sentence, visual vocabulary, and signature interaction before coding.
- **UI Design** (`/.agents/skills/ui-design/SKILL.md`): Implement coherent tokens, geometry, spacing, responsive translation, and run `references/ui-review.md` & `references/anti-slop.md`.
- **Frontend App Builder** (`/.agents/skills/frontend-app-builder/SKILL.md`): Image-first visual exploration (`generate_image`), strict color/icon/copy fidelity, surface gates, and visual QA.
- **Unslop** (`/.agents/skills/unslop/SKILL.md`): Audit and strip generic AI SaaS tells using the 9-pass refinement sequence (`references/signs.md`, `references/tokens.md`, `references/visuals.md`, `references/effects.md`, `references/cjk.md`, `references/rtl.md`).

### C. Animation, Micro-Interactions & Performance (Emil Kowalski)
Prioritize these 5 core skills for motion work:
1. `/.agents/skills/animate/SKILL.md` — Easing, spring physics, durations, and interactive motion recipes (`RECIPES.md`).
2. `/.agents/skills/choreograph/SKILL.md` — Sequenced leads, follows, parallel transitions, and stagger restraint (`RECIPES.md`).
3. `/.agents/skills/review-animations/SKILL.md` — Strict motion audit against `STANDARDS.md`.
4. `/.agents/skills/animation-performance/SKILL.md` — Fix dropped frames, layout thrashing, and non-compositor animations.
5. `/.agents/skills/prototype/SKILL.md` — Rapidly prototype and compare multiple UI/motion variations (`PICKER.md`).

Additional Emil Kowalski specialists (load only when specifically relevant):
- Design engineering & cheatsheets: `emil-design-eng` (includes `references/performance-cheatsheet.md`, `references/ui-cheatsheet.md`), `apple-design`, `animation-vocabulary`, `pick-ui-library`, `ask-emil`, `ask-sonner`, `learn-taste`
- Auditing & layout/mobile polish: `improve-animations`, `find-animation-opportunities`, `remove-animations`, `gestures`, `mobile-native`, `break-ui`, `fix-layout-shift`
- Dormant native platforms: `animate-expo`, `write-swift`

---

## 4. Creative & Engineering Standard for New UI / Major Redesigns

When creating new interfaces or performing major redesigns:
1. **Explore 3 Distinct Concepts Internally**: Vary spatial architecture, visual storytelling, typography hierarchy, and interaction model—never pick the safest template.
2. **Choose Character Over Safety**: Select the boldest direction that stays genuinely usable, accessible, responsive, and fast.
3. **Visual Media & Craft**: Explore bespoke photography/illustration/textures (`generate_image`), expressive typography, deliberate asymmetry, and tactile material contrast where appropriate.
4. **Verify Everything**: Never claim completion until `compile_applet`, `lint_applet`, and functional verification pass with observed evidence.
