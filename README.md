# dsh-sandbox-presets-extra

English | [简体中文](README.zh-CN.md)

Registers **any number of configured permission presets** in DeepSeek Harness.
Each preset selects a sandbox mode and an approval policy, plus the directories
that become writable on top of whatever that mode already allows.

That covers both directions the harness can express — a `workspace-write` preset
that opens directories beside the session workspace, and a `read-only` preset
that opens exactly the directories it lists and nothing else — and any number of
each.

The three stock sandbox modes are not modified in any way: `read-only`,
`workspace-write`, and `danger-full-access` keep their exact meaning, their
persisted schemas, and their escalation ladder.

## What it adds

One entry in the permission picker per configured preset. A typical table:

| Preset | Sandbox mode | Approval | Writes |
| --- | --- | --- | --- |
| `read-only` | `read-only` | `ask` | nothing |
| `workspace-write` | `workspace-write` | `ask` | workspace + temp areas |
| `workspace-write-extra` | `workspace-write` | `ask` | the above **+ its configured directories** |
| `scratch` | `read-only` | `never` | **only its configured directories** |
| `danger-full-access` | `danger-full-access` | `never` | everything |

A preset is a *permission preset*, not a fourth `SandboxMode`. That distinction
is the whole point: the sandbox mode vocabulary is a closed three-value union
that is written into `sandbox/mode` session events and re-validated by several
foreign projections when a session is restored. A fourth value there would make
every session that used it unreadable. Bundling an existing mode with extra
behaviour is the same approach the shipped `auto` preset takes.

Enablement is per session: a preset's directories apply while that session's last
recorded permission preset is that preset, which survives a restart because the
choice lives in the session log.

A delegated session inherits it. The harness gives a subagent only a bare sandbox
mode and a `never` approval policy, never the preset name of the session that
delegated it, so a subagent's own log records no selection and its directories
would otherwise be empty in both the prompt and the fence. The plugin therefore
reads the selection back from the delegating session, and requires the mode the
delegation pinned to be the preset's own mode — a child deliberately pinned to a
different mode did not receive that preset's write access, so nothing is
inherited then. A chain of delegations is followed to the first recorded
selection, and the grant is re-read on every call rather than frozen at
delegation, so it stays in step with that session — up to the point where it
selects a preset with another sandbox mode, which ends the grant instead of
following it. A child is confined under one mode for its whole life, and a grant
whose mode no longer matches what confines it would describe a boundary the fence
refuses.

Two limits follow from how the parent is read. The selection is looked up in the
live session store, so a delegating session that is no longer live (finished,
evicted, or not yet restored) leaves nothing to read and the child inherits no
directories. And a delegation is only followed up to a fixed small number of
hops, which no ordinary chain reaches.

## How it stays out of the way

The plugin does not disable, replace, or reorder any stock row. It wraps the two
live enforcement services **in place**, and unwraps them exactly on unload:

* the mounted filesystem's containment check (`checkedTarget`) gains a retry of
  its denial against the directories the selected preset grants;
* the sandbox provider's `confine` gains the matching `--bind` pairs — and one
  `--dev-bind` pair per configured device — in the bwrap profile.

The fence retry deliberately covers `read-only` as well: the stock fence refuses
a read-only mutation before it ever resolves the target, so the wrapper resolves
the target itself and compares it against the preset's directories. That is what
lets a `read-only` preset grant writes, and it grants exactly the directories it
lists.

The model-facing note needs the same correction, and it has to be stronger than
a plain statement. The stock `sandbox:policy` note is rendered from the mode
alone: under `read-only` it states that nothing may be modified, and under
`workspace-write` it names only the workspace. A declarative sentence saying the
plugin "additionally" grants directories is easily read as subordinate to that
closed boundary, and the model then treats the session as read-only even for a
path the preset widens. The plugin therefore registers **a runtime context of
its own**, right after the stock note, written as an explicit behavioural
instruction:

* it opens by stating that it **overrides the `Current DSH file policy` note
  above** for the directories it lists;
* it denies the misreading outright — *this session is NOT read-only for those
  directories* — and states the mode-specific exception (`even under the
  read-only policy above` / `including those outside the session workspace`);
* it lists the directories **one per line**, so a path can be matched against
  them, and gives the rule that a path under one of them is writable even when
  the stock note appears to forbid it;
* it tells the model **not to refuse, skip, defer, or request an
  approval/escalation** for such a write, but to call the tool normally, follow
  any denial and escalation guidance it returns, and treat only an actual denial
  as a block — the same fallback the stock `read-only` note already gives itself;
* it names the selected preset, says the grant applies *only while that preset
  remains selected*, and declares a later snapshot naming a different preset
  authoritative, so an older snapshot left in the history invalidates itself.

A delegated session gets the same note with one wording change, because it never
recorded the selection itself: instead of saying the preset is selected it says
the session **was delegated from one running that preset**, and that the grant
follows that session. Naming a preset the child's own runtime context does not
contain is exactly the claim the note tells the model to trust only when a
snapshot names it.

A `danger-full-access` preset contributes nothing: that mode already restricts
nothing, so an extra-dirs grant would be a false statement rather than a
correction.

The note is a context of its own rather than an amendment of the stock one, and
that distinction is what makes it reach the model. The agent loop re-resolves
every runtime context **from its registered provider** while preparing each
request, then logs the result as the snapshot the next step reads. A copy of
another subsystem's entry that this plugin rewrote in the
`system-prompt/assemble` waterfall is therefore present in a direct `assemble()`
call and absent from every real step — the provider's own text replaces it. A
provider of this plugin's own survives that refresh, and re-rendering from the
live selection is what makes the note follow a preset switch. Registering under
the stock name is not an option either, since the system-prompt service keys
contexts by name within one layer and rejects a duplicate.

The context is deliberately *not* marked required: the stock `sandbox:policy`
context is optional too, and `suppressRuntimeContext()` drops every optional
context together. Keeping them in the same fate avoids an instruction that says
it "overrides the note above" when no note above was rendered.

Two consequences follow, and both matter:

* **Failure is safe.** If this plugin does not load, the harness keeps the stock
  filesystem and sandbox rather than losing them. (The alternative — disabling
  the stock rows and inserting replacements — has no such fallback, and Cordis
  refuses to register two providers of the same service name, so it cannot be
  made safe by shadowing.)
* **It is additive.** The stock check stays authoritative for every case it
  already handled; only its own denial is reconsidered.

## Configuration

Both surfaces are supported.

### Profile config

```yaml
- id: sandbox-presets-extra
  name: dsh-sandbox-presets-extra
  config:
    presets:
      # The session workspace plus a few caches.
      workspace-write-extra:
        writableDirs:
          - /srv/shared-assets
          - ~/notes
      # No workspace write at all; only these two directories.
      scratch:
        sandbox: read-only
        approval: never
        writableDirs:
          - /tmp
          - ~/scratch
      # Kernel device access for confined commands, nothing else writable.
      gpu:
        devices: [/dev/dri]
      # A relabelled entry: the client shows `name`, falling back to the key.
      rust-tools:
        sandbox: workspace-write
        writableDirs: [~/.cargo, ~/.rustup]
        name: Rust tools
        description: Workspace plus the cargo and rustup caches
```

| Field | Default | Meaning |
| --- | --- | --- |
| `sandbox` | `workspace-write` | `read-only`, `workspace-write`, or `danger-full-access` |
| `approval` | `ask` | `ask` or `never` |
| `writableDirs` | `[]` | Directories writable on top of the selected mode |
| `devices` | `[]` | Device paths exposed to confined commands as `--dev-bind` |
| `name` | the preset key | Optional display label |
| `description` | none | Optional one-line description |

Omit `name` unless you want a specific label: the picker derives its text from
the preset key otherwise (`workspace-write-extra` renders as
`Workspace Write Extra`), while a supplied label is shown verbatim, in English,
because the client localizes only its own built-in presets.

Directory entries must be absolute. A leading `~` is expanded. Existing
symlinks are resolved when the configuration is loaded. A missing directory
is granted on the next call after it is created at its resolved path, without
reloading the plugin. Non-directory entries are reported and skipped. A
preset with an unsupported `sandbox` or `approval` value, or a reserved
name (`custom` or `auto`), is reported and skipped.

An entry prefixed with `workspace:` names a path **relative to the session
workspace**, and is resolved separately for each session:

```yaml
workspace-write-extra:
  writableDirs:
    - /srv/shared-assets
    - workspace:notes        # <session workspace>/notes
    - workspace:cargo/target # <session workspace>/cargo/target
```

A directory below the workspace is resolved per call, against the root the
harness folds for the calling session, rather than once while the plugin loads:
the workspace belongs to the session, and the plugin does not know it yet at
that point. One entry therefore means the same thing in every session, and the
model-facing note names the real path.

A `workspace:` entry must be relative — `workspace:/etc` and `workspace:~/x` are
refused with a warning — and may not contain `..`, which is refused rather than
silently clamped so a configuration cannot escape the workspace.

The resolved directory is then checked against the filesystem on every call: it
must exist, be a directory, and still resolve to a path inside the session
workspace. The workspace is writable by the session, so a subpath below it can
be anything the session put there — a symlink to `/` would otherwise widen the
preset into a write grant for the whole filesystem. An entry that fails the
check is **not granted** and is reported once, so the note in the prompt lists
exactly the directories the fence will accept. For the same reason a directory
is re-checked right before it is bound into the bwrap profile: a bind source
that disappeared would make bwrap reject the whole confined command, which would
cost the session every shell command rather than one refused write.

`writableDirs` only has an effect under a confined mode. A preset selecting
`danger-full-access` may list them — they stay visible in the table — but that
mode confines nothing, so they grant nothing extra and the model-facing note is
left untouched.

`devices` is a separate field because it grants something a directory grant
cannot express: the stock profile mounts an empty `--dev /dev` over the whole
root, so every device node the host has is absent inside the sandbox. A listed
path — a directory of nodes such as `/dev/dri`, or a single node such as
`/dev/kvm` — is mounted back with `--dev-bind <path> <path>`. The dev-bind form
is what makes it work: a plain `--bind` mounts with `nodev`, so a confined child
that opens `/dev/dri/renderD128` through it gets `EACCES` and the node is visible
but unusable. A path only has to exist, so unlike `writableDirs` it may be a
file, and it is checked again right before the profile is built, for the same
reason a directory is.

Nothing listed in `devices` widens the filesystem fence: the write and edit
tools still refuse that path, and the model-facing note does not name it.
Registering a device hands confined commands raw kernel access to that node —
`/dev/dri` reaches the GPU of the host — so grant it deliberately rather than as
a convenience.

Like `writableDirs`, `devices` only has an effect under a confined mode.

Preset order is configuration order, which is the order the picker offers them.

### Presets as session defaults

A configured preset is selectable for the running session but is not offered in
the settings page's default-permission list. `defaultPreset` is persisted in the
profile and resolved again while the permission service is constructed, which
happens before any plugin can contribute a name; a name that exists only while
this plugin holds its entry in the live table therefore cannot be a default.
Writing one back would fail to resolve on the next construction and the config
editor would roll the file back.

To make a configured preset the default for new sessions, declare it in the
`permission` row's `presets` as well, so it resolves without this plugin loaded.
This plugin then shadows that entry while it is loaded and restores it on
unload, and the name stays in the defaults list.

### Settings page

`presets` is a volatile field, so the whole table also appears on the Settings
page and edits apply live to every session in the profile. The page edits it as
one document rather than as a nested form, so the profile patch above stays the
natural place to write it.

## Compatibility with the harness

This plugin declares no `@deepseek-ai/dsh-*` peer range, and the harness checks
only such peers. Its compatibility therefore rests on something narrower and
more exact: **the shape of the mounted services it reads and wraps** (plus one
context name). That shape is what the code actually uses, and it is pinned by
`test/contract.test.js` against the real classes, so a harness upgrade that
moves any of it fails the suite immediately rather than narrowing a preset in
production.

| Depends on | Used by |
| --- | --- |
| `fs.checkedTarget(target, policy)` rejects with code `FS_SANDBOX_DENIED` | `src/fs.js` |
| `fs.resolve(path)` resolves a target carrying `targetKey` | `src/fs.js` |
| `sandbox.confine(argv, policy, signal)` resolves to an object carrying `argv` | `src/provider.js` |
| Policy fields `mode` and `sessionId`; result field `argv` | both wrappers |
| `permissionPresets.presets` and `emitCatalogChanged()` | `src/service.js` |
| `permissionPresets.permissionState(session)`, returning the recorded knobs | `src/service.js` |
| `sandboxPolicy.resolve({session})`, returning `workspaceRoot` and `sessionId` | `src/service.js` |
| `sessions.get(id)`, returning a live session or `undefined` | `src/service.js` |
| The prompt registry: `context({name, order, text})` and `getContextOrder(name)` | `src/service.js` |

Several properties keep this robust across upgrades:

* The wrappers call the stock methods through `await`, so a stock method that
  changes between synchronous and asynchronous keeps working.
* Both wrappers operate on the returned object rather than assuming a bare argv,
  so a return value that grows fields keeps working.
* A session's selection is read from the service that owns it, not from the
  session projection store, where `stateOf(session, key)` is deprecated and warns
  once per key; `permissionState` is the same value the owner uses for its own
  `current`, and an activation that has not finished yet reads as no selection
  rather than as a failure.

When a mounted service does not expose the expected seam at all, the plugin
**reports it once per service** and leaves the instance untouched. It never
disables a stock row, so the failure mode of any unexpected harness shape is a
logged warning and stock behaviour — never a missing filesystem or sandbox.

Tested against harness `0.2.2-rc.2`. That release raises the minimum Node.js to
`24.9`, so this plugin declares the same floor in `engines`, and its CI matrix
starts there.
The pinned version matters beyond the floor: the harness shapes the plugin reads
change between prereleases — session pinning, delegated policy, and writable-root
registration all moved in `0.2.2-rc.2` — so the contract suite tracks the version
in `devDependencies`, and a profile running a different one is a case the suite
was not written against.

The declared peer ranges name the prerelease lines explicitly, as in
`^4.0.5 || ^4.2.0-0` and `^3.18.4 || ^3.20.0-0`. Plain semver excludes every
prerelease of a `major.minor.patch` tuple that the range never mentions, so
`^4.0.5` alone rejects the `4.2.0-alpha` line that a harness prerelease ships.
Naming each line admits that line while still rejecting a later major.

Neither package is a `@deepseek-ai/dsh` dependent, so the harness boot-time
requirement check skips both, and `bun install` does not evaluate peer ranges at
all. npm is the only installer that enforces them, and it fails the install with
`ERESOLVE`.

## Platform support

* **Linux with `bwrap`** — fully supported. The configured directories join the
  bubblewrap profile as `--bind <dir> <dir>` and the configured devices as
  `--dev-bind <path> <path>`, so confined commands agree with the write/edit
  tools and can open the devices they were granted.
* **Linux with `landlock`, and macOS `seatbelt`** — the write/edit tools are
  widened, but confined commands are not, because those profiles are built
  inside packages this plugin cannot extend. A warning is logged once instead of
  pretending otherwise.
* **Windows** — not supported.

## Layout

| File | Role |
| --- | --- |
| `src/service.js` | `ctx.sandboxPresets`: owns the configured preset table, decides per session which preset applies, resolves `workspace:` entries against the calling session, wraps the two enforcement services, publishes the presets, and registers the model-facing note beside the stock sandbox note. |
| `src/presets.js` | Normalizes the configured table and expands each preset's directories. |
| `src/fs.js` | Wraps the live filesystem's containment check. |
| `src/provider.js` | Wraps the live sandbox provider's `confine`. |
| `src/roots.js` | Path expansion and containment checks. |
| `src/plan.js` | Pure bwrap argv transformation. |
| `cordis.patch.yml` | Inserts the one plugin row. |
| `test/contract.test.js` | Pins the harness seams this plugin extends. |
| `test/support/host.js` | A real Cordis application plus resolution of the DSH packages the running `dsh` installed. |
| `test/support/views.js` | Views exposing the private members the contract suite has to read. |
| `scripts/require-no-skips.mjs` | Fails the run if any case skipped. |

The sources are plain JavaScript with JSDoc types, and `src/contracts.d.ts`
carries the structural shapes JSDoc states poorly. The package runs **from
source**: `main` and `exports` point at `src/`, so there is no build step and no
`lib/` — what you edit is exactly what the harness loads.

Note that the profile installs this package by **symlink** (`link:`), pointing at
this working tree, so an edit to `src/` is live for the profile immediately;
only the plugin must be reloaded.

## Typecheck

```sh
bun install --frozen-lockfile
bun check           # checkJs over src/ and test/
```

Bun uses Koffi's Linux prebuilt binary with its install script blocked.

The DSH packages are peer/dev dependencies only for their `.d.ts`; the runtime
imports nothing from them that the harness does not already provide.

## Tests

```
bun test
bun run no-skips    # fail if any test is skipped
```

`src/roots.js`, `src/plan.js`, `src/presets.js`, and the two wrappers are
dependency-free and run anywhere. The contract and integration suites need the
DSH packages to be resolvable, so they run from an installed profile: the
contract suite pins the real stock seams, and the integration suite assembles the
real filesystem and sandbox provider and asserts both the widening and its exact
reversal on unload. Every suite that needs those packages skips with a reason
when they are absent, and never passes vacuously. Nothing to build first: the
suite runs against the same `src/` the harness loads.
