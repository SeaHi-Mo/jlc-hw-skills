# jlc-hw — Hardware Development Skills for JLCEDA (EasyEDA Pro)

[中文](README.md) | **English**

Turns the whole chain — **idea → schematic → PCB → manufacturable → powers up** — into a set of skills for AI agents.

Works with [JLCEDA](https://lceda.cn/) (EasyEDA Pro; 嘉立创EDA专业版 in Chinese, **EasyEDA** in English — the same product).

> The skill bodies are written in Chinese, because the domain vocabulary (位号, 封装, 立创商城, 网表…) is Chinese-native. This README is the English entry point; every skill carries English trigger keywords in its `description`, so English prompts resolve correctly.

## Runtime

| Item | Value |
|---|---|
| Client | <https://lceda.cn/> |
| Execution channels | **CLI**: `lceda-pro` (mainland) / `easyeda-pro` (international); **bridge**: `http://localhost:49620`; **MCP**: `lceda-pro --mcp http --port <n>` — all shipped with the client, no external skill required |
| Units | schematic `0.01 inch` (10 mil) / PCB `1 mil` |

How to choose a channel, and what bites on each: [execution-channels.md](skills/jlc-hw/references/execution-channels.md).

## Platform support

| Item | Notes |
|---|---|
| Client | Cross-platform (Windows / macOS / Linux); executable is `lceda-pro.exe` / `lceda-pro` |
| **Helper scripts in this suite** | **Windows only**: `*.ps1`, requires PowerShell 5.1+ (some paths need `pwsh` 7) |
| Task scripts | `skills/jlc-init/scripts/*.js` are **cross-platform** (they run inside the editor, independent of the host OS) |
| macOS / Linux | Scripts do not apply; follow the command sequences in each SKILL.md and drive `lceda-pro` yourself — equivalents in [cli-reference.md](skills/jlc-hw/references/cli-reference.md#平台与脚本) |

## Install

```bash
# Global install: lands in ~/.agents/skills, picked up by DSH (DeepSeek Harness) automatically
npx skills add SeaHi-Mo/jlc-hw-skills -a codex -g -y

# Project-local install: lands in <repo>/.agents/skills
npx skills add SeaHi-Mo/jlc-hw-skills -a codex -y

# See what is in the repo first
npx skills add SeaHi-Mo/jlc-hw-skills -l
```

No `npx skills`? Clone the repo and symlink or copy into any skill scan root:

```bash
git clone git@github.com:SeaHi-Mo/jlc-hw-skills.git
ln -s "$PWD/jlc-hw-skills/skills/"* ~/.dsh/skills/     # or copy
```

## Requirements

**No external skill is required.** The only dependency is the **JLCEDA Pro desktop client** (v4.1.70+, v4.1.118+ recommended) — the CLI, bridge and MCP channels all ship with it.

| Dependency | Notes |
|---|---|
| Desktop client | CLI needs v4.1.70+; Source APIs v4.1.83+; persist wait v4.1.106+; canvas-consistency wait v4.1.118+ |
| Script runtime | PowerShell 5.1+ for the `*.ps1` wrappers only; **`jlc-init/scripts/*.js` do not need Node** — they run inside the editor |

### Dependency self-check

Scripts do not just fail with "not found"; they check first and then point you at the fix:

| Script | Checks | When missing |
|---|---|---|
| `*.ps1` wrappers | PowerShell ≥ 5.1, whether `lceda-pro` exists | Prints the PowerShell upgrade link / client download page (`lceda.cn/page/download`, `easyeda.com/page/download`) |
| `jlc-init/scripts/*.js` | desktop client (`isClient()`), editor version ≥ `4.1.83` | Throws with the same links; the actual `editorVersion` is returned in the result |

Why: the `.js` files target the **editor runtime**, so Node is irrelevant; what actually goes missing is the client itself, or it is too old (Source APIs have version gates).

API and file-format facts come from the client's own `doc` command family (`lceda-pro doc api` / `doc format`), which tracks the installed version. This suite deliberately ships **no** copy of an API catalog that would go stale.

## Skills

| Skill | Stage | Hand-off artifact |
|---|---|---|
| **`jlc-hw`** | Entry point: stage routing, global rules, hand-off protocol | — |
| `jlc-init` | Create a project: ask for a name → create it → rename the default board/schematic/PCB; also **adds a board** to an existing project (asks for the board name first) | Empty project skeleton / one new board |
| `jlc-ref` | Find reference circuits: **CLI first** (scan the in-library reuse blocks, look up datasheets, read the circuit as data), then web (datasheet, reference design, open source), cross-checked | **Reference card** (sources + net table + open questions) |
| `jlc-lib` | Parts & libraries: selection, symbol/footprint checks, LCSC numbers | Part list |
| `jlc-sch` | Schematic: power tree, decoupling, interface protection, cross-page nets | Netlist + single-ended net list |
| `jlc-review` | Schematic review: design-correctness checklist | Issue table with severity |
| `jlc-pcb` | Layout & routing: outline, zones, power, routing, test points | Fully routed PCB |
| `jlc-drc` | Design rules & manufacturability | Zero DRC violations + risk list |
| `jlc-bom` | BOM, substitutes, basic-library preference | Orderable BOM |
| `jlc-fab` | Gerber / drill / pick-and-place, panelization | Fabrication package |
| `jlc-bringup` | First-article check and power-on bring-up | Debug log |

## Reference resources (shipped with the skills)

| File | Contents |
|---|---|
| [skills/jlc-hw/references/cli-reference.md](skills/jlc-hw/references/cli-reference.md) | CLI command table, response envelope, `invoke` contract, four wait barriers, coordinate systems and units, version drift |
| [skills/jlc-hw/references/execution-channels.md](skills/jlc-hw/references/execution-channels.md) | How to choose between CLI / bridge / MCP |
| [skills/jlc-hw/references/schematic-sheet.md](skills/jlc-hw/references/schematic-sheet.md) | `Sheet-Symbol_A4` sheet check, which title-block fields are writable vs derived, write pitfalls |
| [skills/jlc-hw/scripts/detect-eda-cli.ps1](skills/jlc-hw/scripts/detect-eda-cli.ps1) | Read-only probe: edition, executable, version, endpoint connectivity |
| [skills/jlc-hw/scripts/launch-eda.ps1](skills/jlc-hw/scripts/launch-eda.ps1) | Idempotent client launcher: reuses an alive session, otherwise launches and polls until usable |
| [skills/jlc-init/scripts/create-project.js](skills/jlc-init/scripts/create-project.js) | Create a project and rename its default board/schematic/PCB (fallback rebuild, read-back retry, sheet checks, dryRun) |
| [skills/jlc-init/scripts/add-board.js](skills/jlc-init/scripts/add-board.js) | Add a board to the current project and rename it (same fallback and guards) |
| [skills/jlc-init/scripts/add-page.js](skills/jlc-init/scripts/add-page.js) | Add a schematic page under one schematic and name it (duplicate guard, async polling, sheet checks, dryRun) |
| [skills/jlc-init/scripts/delete-page.js](skills/jlc-init/scripts/delete-page.js) | Delete one schematic page: **requires `confirmed:true`** (refuses otherwise), protects the last page, re-reads after delete |
| [skills/jlc-init/scripts/launch-eda.ps1](skills/jlc-init/scripts/launch-eda.ps1) | Client launcher copy shipped with `jlc-init` (no cross-skill references) |
| [skills/jlc-sch/references/schematic-sheet.md](skills/jlc-sch/references/schematic-sheet.md) | Sheet-spec copy shipped with `jlc-sch` (no cross-skill references) |
| [skills/jlc-sch/scripts/check-card.ps1](skills/jlc-sch/scripts/check-card.ps1) | Reference-card gate: sections, sources, cited rows, open questions; exit 0 before drawing |
| [skills/jlc-init/scripts/check-project.ps1](skills/jlc-init/scripts/check-project.ps1) | Project health check: client availability + 17 assertions (names, ownership, board count, sheet settings, stray docs); exit 0 only when clean |
| [skills/jlc-init/scripts/check-project.js](skills/jlc-init/scripts/check-project.js) | The invoke-level implementation behind it; also callable via `--code-file` |

Upstream authority: the official AI-oriented CLI guide at <https://prodocs.easyeda.com/storage/texts/api/guide/cli-for-ai.md>.
**When it conflicts with the installed client, `lceda-pro --help` and `lceda-pro doc` win** — official docs lag releases too.

## Naming

- Suite name `jlc-hw`; every skill is prefixed `jlc-`, lower-case kebab.
- Short nouns name a domain (`jlc-lib`, `jlc-pcb`); a leading verb names a task. Not mixed within one suite.
- No `-skill` / `-tool` / `-assistant` suffixes — they carry no information.

## Design principles

1. **Single source of truth**: API names, signatures and units come from `lceda-pro doc api`; CLI commands from `--help`. These skills say *what to do and how to tell it worked*, never copy API detail (a copy always rots).
2. **Hard acceptance per stage**: no stage passes without it, and acceptance must be observable — netlist, DRC report, exported image, meter reading — never "looks right".
3. **Never guess**: unverified APIs/parameters are marked "to verify", not written into the flow. Process limits (minimum trace/space…) are read from the current JLC manufacturing-capability page, never memorized.
4. **Rebuild over nudge**: for layout-level revisions, delete and re-create the page rather than moving dozens of primitives.
5. **Always confirm through the ask tool**: anything the user must decide (project name, delete/rename, part choice) goes through `ask_user_question` so the answer arrives in the same turn. Never ask in plain text and stall for a second turn, and never decide on the user's behalf.

## License

MIT
