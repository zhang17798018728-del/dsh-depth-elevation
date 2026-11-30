# dsh-depth-elevation

**Turn your "ask before you build" rule from a prompt convention into harness-level enforcement.**

English | [中文](README.md)

---

## The problem

You wrote a rule into `AGENTS.md` that goes roughly:

> When the user raises a task with room for depth, proactively ask whether to rebuild it at expert level.

It does not work. Not because the model cannot read it — it reads it every single turn — but because **a prompt rule has no forcing function**. Every turn, the model is free to decide the task is too small to bother.

Measured over 62 real sessions from a local dsh session store:

| Metric | Value |
|---|---|
| Substantive tasks that should have triggered | 24 |
| Times the model actually asked | **1 independent task** |
| Fire rate | ~4% |

The model's own reasoning, verbatim:

> *"skip the elevation offer to avoid annoying"*

It knows the rule. It decided not to follow it.

## What this does

A native Cordis plugin that patrols the `agent/pre-step` seam:

```
user input → [plugin: does it match a hard trigger?]
                    ↓ yes
          append a sourced instruction to the entering batch
                    ↓
          the model's first action must be ask_user_question
```

The design decision that matters: **`additionalContext` semantics, never `reject`.**

`PreStepDecision.reject` **drops the user's own message**. A missed offer can be corrected on the next turn; a lost prompt cannot be recovered. That trade-off is deliberate.

## Result

Measured on this machine's real corpus:

| Metric | Result |
|---|---|
| Claimed batches reconstructed | 467 (127 sessions) |
| Gate fires that really happened | 25 |
| Reproduced + explained | 419/467 (90%) |
| Unexplained misses | **0** |
| False positives in armed workspaces | **2/467 (0.4%)** |

The two explanations are both defects this audit fixed: 5 are subagent / non-human
batches the plugin now correctly skips, and 1 is a duplicate offer (the old latch was
keyed on the Agent object, so a resume re-fired).

An earlier version of this file quoted a "match rate" as the result. That is a hit
rate — not a compliance rate, not a success rate. The number that matters is the
false-positive rate on the last line.

Run `node test/decide.test.mjs` to see the numbers for *your* machine. The replay
reads your local session store — not a fixture — reconstructs the **claimed batch**
(`inbox.claim()`, the array `pre-step` really hands the plugin) from the durable
`agent/inbox/spliced` events, and cross-checks its verdict against the gate fires that
actually happened. Unexplained misses must be zero or the suite fails.

The injected instruction now names the clause that fired (e.g. `(b:设计)`,
`(c:material)`) instead of asserting a generic "hard trigger". That lets the logs, the
model, and you tell a real semantic trigger from a regex that happened to hit a path.

## Install

```sh
git clone https://github.com/zhang17798018728-del/dsh-depth-elevation.git
```

```cmd
:: 2. Link into the profile (bundle form, no dependency declaration needed)
mklink /J %USERPROFILE%\.dsh\profiles\<profile>\node_modules\dsh-depth-elevation ^
      path\to\dsh-depth-elevation

:: 3. Add to bundles — edit the profile's package.json
::    "dsh": { "profile": { "bundles": [ ..., "dsh-depth-elevation" ] } }

:: 4. Restart DSH
```

On Linux/macOS, replace `mklink /J` with `ln -s`.

### Working on it

The junction points straight at your clone, so edits take effect with no copy or rebuild:

```sh
python tools/bootstrap-peers.py    # once: extract peers from an installed harness for offline tests
npm test
```

Then open a new session to verify — the plugin loads at session start.

## Configuration

Every key can be overridden in the profile's `cordis.patch.yml`:

```yaml
- id: depth-elevation
  config:
    enabled: true                      # master switch
    verbs: ['设计', '方案', '分析']     # trigger verbs
    exemptPrefix: ['改成', '换成']      # follow-up edits (<=30 chars only)
    minChars: 6                        # single-point query ceiling
    listMinChars: 40                   # minimum length for a list to count as clause (a)
    materialMinChars: 150              # pasted-material threshold
    deliverableMinChars: 20            # deliverable-request threshold
```

> The default `verbs` and exemption lists are Chinese, because the rule this plugin enforces was written for Chinese-language work. Override them for other languages.

## Verification

```sh
npm test
```

Each suite targets a different failure mode. `test/docs.mjs` checks this table against
`test/suites.mjs`, so adding a suite without updating the docs turns the build red
instead of letting the table go stale:

<!-- suites:begin -->
| Suite | What it checks |
|---|---|
| `decide` | Matcher: curated cases, policy guards, and a replay of real **claimed batches** cross-checked against what actually fired on disk |
| `apply` | Wiring: seam registration, provenance, user prompt untouched, one gate per session |
| `e2e` | A realistic multi-message batch: ordering, provenance, downstream reject passthrough |
| `regress` | What the plugin promises about itself: linear time, session-level dedupe, subagent skip, reject recovery |
| `fidelity` | Whether the four-part rewritten prompt is actually produced after 升维 (classifier self-check + real corpus) |
| `encoding` | Every Python entry point survives a cp1252 stdout |
| `live` | The restart check's verdict function, fixture-proven (no host required) |
| `contract` | The machine contract for `live_probe.mjs --json`: exactly one JSON object on stdout, both modes distinguishable |
| `docs` | Documentation guard: this table matches `test/suites.mjs`, and every command and path it names exists |
<!-- suites:end -->

The decision logic lives in `lib/decide.js` as a pure function, so **the verifier exercises the shipping code**, not a reimplementation of it.

Running offline needs the peers (the harness supplies them at runtime); extract them once:

```sh
python tools/bootstrap-peers.py
```

The history replay only runs where a local dsh session corpus exists. With no corpus (CI) it prints a skip; with a corpus that cannot be decoded it **fails** — a skipped layer must never read as a pass.

### After a restart

A restart is the one moment where "it worked yesterday" stops being evidence. Three
layers check three different things and are reported separately, because "the tests
pass" is not the same claim as "the host that is running right now is gating":

```sh
npm run check:restart
```

| Layer | Command | What it checks | Needs the host |
|---|---|---|---|
| `suites` | `node test/all.mjs` | The shipping code still behaves | no |
| `mount` | `python tools/verify_elevation_plugin.py` | The profile still composes the row, the runtime path is still a live junction, the old hook is still retired | yes (installed harness) |
| `live` | `node tools/live_probe.mjs` | In the **running** host: the fiber is ACTIVE, `inject: ['agents']` resolved, the handler is registered, it gates a substantive prompt, it exempts `收到`, and the live matcher agrees with its fixture table | yes (waits 120s by default) |

The `live` layer attaches to the host's own Inspector (CDP `127.0.0.1:9230`) and
drives the registered `agent/pre-step` handler for real. Both output modes share one
`checks[]` array: human-readable by default, one JSON object under `--json`, which
`tools/post-restart-check.mjs` consumes directly instead of scraping prose.

Its only side effect is the plugin's module-private one-shot latch (a Set of agent
ids); the probe restores it by object identity and re-scans to confirm, so no real
session loses its single offer.

When the host is not up, or its Inspector is off, that layer reports `UNAVAILABLE`
and the process exits **2** — a layer that did not run never reads as PASS. Without a
host, the `live` suite inside `npm test` proves the verdict function on fixtures.

## Audit

`docs/AUDIT.md` records a full audit (2026-10-21): 148 real transcripts replayed, 16 mutation-tested defects, harness contract decompiled. Verdict: the premise holds (the model complied 100% of the time, versus 4% under prompt-only), but the suite killed only 37.5% of mutations and there were 1 P0 performance defect and 3 P1 logic defects — all fixed, with `test/regressions.mjs` guarding them.

## Changelog (v0.1.2)

- **Noise isolation**: `batchText()` aggregates only human-sourced (`source.kind === 'user'`) messages; `humanText()` strips `meow-memory` preambles and `[advisor:*]` lines; `matchClause()` exempts automated `[meow-memory-reflect]` / `[meow-memory-dream]` turns.
- **Durable latch v2**: `latchProjection` upgraded to `stateVersion: 2` (`{ injections, asked }`), latching immediately once an `assistant/message` (`data.message.content`) invokes `ask_user_question` directly or via PTC `run_code`, while allowing retry after transient pre-reply failures up to `MAX_GATE_INJECTIONS`; falls back to a process-local `Set` when `sessionProjections` is absent.
- **Tighter `a:path` & peer range**: drive-qualified paths still gate unconditionally, while bare filenames (adding `.pptx`/`.pdf`) require `PATH_BASENAME_MIN_CHARS`; broadened `peerDependencies` to cover DSH `0.2.2-rc.x`, `schemastery 3.19+`, and `cordis 4.1+`.

## Known limitations

- A human prompt is judged once per session, not per follow-up. Steps without new human input never gate.
- Subagent sessions are never gated: the harness refuses human interaction from a live child, so an offer there could only burn a turn.
- Judgement is textual heuristics, not semantic understanding.
- It errs toward asking once too often rather than skipping silently. That is intentional.

## Related

The idea behind the elevation question comes from the "Ambition, Altitude & Depth" framing — if you want the reasoning framework itself rather than the enforcement, see the `ambitious-depth` skill that ships with this setup.

## License

[MIT](LICENSE)
