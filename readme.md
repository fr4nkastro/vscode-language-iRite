iRite for Visual Studio Code
============================

This extension adds support for the iRite Language to Visual Studio
Code. It supports:

-   Syntax Colorization
-   Snippets
-   Preprocessing
-   Compiling
-   Deployment to Indicator
-   Opt-in database schema editing with backup and generated `main.iri` hints
-   **iRite: Fieldbus Suite**: fieldbus card settings, inferred register map and a read-only Modbus TCP client
-   **iRite: Regenerate main.iri from .rev** (explorer menu on `.rev`, or the button after saving in the editors): regenerates `main.iri` from the `.rev` and keeps a backup

Installation
============

This is the IPESAH fork of the Rice Lake extension. It is not on the
Visual Studio Marketplace; install it from the `.vsix` file attached to
each GitHub release. It requires VS Code 1.85 or later.

1.  Download `irite-<version>.vsix` from the
    [latest release](https://github.com/fr4nkastro/vscode-language-iRite/releases/latest).
2.  Install it, either way:
    -   In VS Code, open the Extensions view (`Ctrl+Shift+X`), click
        the `...` menu at the top, choose **Install from VSIX...** and
        pick the downloaded file.
    -   From a terminal: `code --install-extension irite-<version>.vsix`
3.  Reload the window (**Developer: Reload Window**) if VS Code asks.
4.  Turn off automatic updates for this extension: right-click
    **iRite** in the Extensions view and clear **Auto Update**.

The fork keeps the extension id `RLWS.irite`, so it replaces the Rice
Lake extension from the Marketplace. With Auto Update on, VS Code could
replace the fork with a newer Rice Lake version.

To update, install the newer `.vsix` the same way. To go back to the
Rice Lake version, uninstall the extension and install **iRite** from
the Marketplace.

Firmware images of the 1280 are not included in the package; import
them from your own firmware copy (see *Built-in firmware images*).
Building and deploying (F7/F8) still needs Revolution and the iRite
compiler, as described below.

Compilation and Deployment
--------------------------

-   Ensure Revolution is installed:
    [Revolution](https://www.ricelake.com/en-us/products/product-details/revolution-scale-software#/resources-downloads "Revolution Scale Software")
-   Click the "iRite: Build" button, this will initally generate an
    irite.settings.json file in your directory

### Linux / macOS (via Wine)

Revolution only ships for Windows. On Linux/macOS the extension runs the
build engine through [Wine](https://www.winehq.org/) instead:

1.  Install Wine (Debian/Ubuntu also needs the 32-bit architecture, since
    the engine is a 32-bit .NET binary):
    ```
    sudo dpkg --add-architecture i386
    sudo apt update
    sudo apt install wine
    ```
2.  `iRite_preprocessor.exe` is a .NET assembly, so it also needs
    [wine-mono](https://dl.winehq.org/wine/wine-mono/) — Debian/Ubuntu
    don't package it, so install the `.msi` manually:
    ```
    curl -LO https://dl.winehq.org/wine/wine-mono/11.2.0/wine-mono-11.2.0-x86.msi
    wine msiexec /i wine-mono-11.2.0-x86.msi /qn
    ```
3.  Copy the Revolution `iRite Editor` folder (`iRite_preprocessor.exe`,
    its dependency DLLs — `rlws.dll`, `log4net.dll`, `newtonsoft.json.dll`,
    etc. — and the `Compilers` folder) into your Wine prefix at the same
    relative path as the Windows default, so the extension's default
    settings work without any changes:
    ```
    ~/.wine/drive_c/Program Files (x86)/Rice Lake Weighing Systems/Revolution/iRite Editor/
    ```
    You do not need the full Revolution installer or `iriteeditor.exe` —
    only `iRite_preprocessor.exe`, its DLLs, and `Compilers/` are required
    for `irite.build`/`irite.deploy`.
4.  If you place the toolchain somewhere else, update `irite.build.enginePath`
    and `irite.build.compilerPath` in your VS Code settings to match. On
    Linux, filesystem paths are case-sensitive — make sure the casing
    matches the files on disk exactly.

### Active .rev

A project folder (the one with `main.src`) can hold several `.rev` files. The
Fieldbus Suite, database diagram / schema editor, screen preview, screen
editor, call map, **Regenerate main.iri** and **Generate Documentation** share
one active `.rev`, resolved in this order: explicit file (explorer menu or the
custom editor's file) -> saved selection -> `main.rev` -> the only `.rev` ->
ask (quick pick; the pick is saved).

-   The selection is saved per project (workspace state) and survives reopening
    panels and restarting VS Code. A saved file that no longer exists falls
    back to the order above.
-   **iRite: Select active .rev** (quick pick of every `.rev` of the folder) and
    a status bar item showing the active file.
-   The Fieldbus Suite, ERD, screen preview and call map panels have a dropdown
    at the top listing the folder's `.rev` files. Choosing one switches both
    the file shown and the file written, and the panel recomputes; open panels
    follow a change made elsewhere. In the Fieldbus Suite each entry shows its
    fieldbus slots (`scale.a.rev — fieldbus: slot 1`, `scale.b.rev — no
    fieldbus card`).
-   Write confirmations (Fieldbus Save / Add card, schema save, screen editor
    save, regenerate `main.iri`) and the documentation result message name the
    `.rev`.
-   The headless CLI and the Language Model tools are unchanged: they receive
    the `.rev` explicitly (`--rev` / `rev`).

### Screen preview

Run **iRite: Preview Screens** from the Command Palette, or right-click a
`.rev` file in the explorer (or use the editor-title button on a `.rev`).
Without a `.rev` argument it uses the active `.rev` of the project (see
"Active .rev"); without a project it looks next to the active file (walking
upwards) or in the workspace.

It shows every 1280 screen of the project (widgets from the `.rev`, images
from `sdimages/`), a screen selector and an "All screens" thumbnail grid.
The panel refreshes when the `.rev` or sources change.

-   **Panel size**: `7" 800x480` (default, the size `.rev` coordinates are
    authored for) or `12" 1280x800`. On 12" every widget is scaled by 1.6
    (uniform scale, so authored proportions are kept) and the leftover 32 px
    is drawn as a hatched letterbox band. Switching back restores 7".
-   **Widget list** (beside the canvas, below it on narrow views): every
    widget of the screen with id, type, alias, x/y/w/h and reference count.
    Selecting a row selects the widget on the canvas and vice versa. Hover and
    selection are drawn as an outline overlay, so selecting a full-screen
    background never hides the widgets above it.
-   **Hide / show** a widget with the eye icon to see what sits behind it;
    *Show all* restores the screen. **Bring to front / send to back**
    (arrow buttons) override the paint order to inspect stacking; *Reset order*
    restores it. All of this is **preview only**: it is kept per panel
    (`vscode.setState` and the extension's memory, so it survives refreshes)
    and is never written to the `.rev`.
-   **Code links**: click a widget to see its references grouped by file and
    routine (call arguments, `if`/`elsif` conditions and any other use, such as
    an assignment or a plain comparison); each one opens `file:line`. The screen
    header shows the screen name (from the `UiScreen` record assigned in
    `uiLoadSettingsUi`, as in the IPESAH projects) and the routine that
    `handler WidgetClicked` dispatches to for that screen (its entry point).

Limitations:

-   Read-only: the `.rev` and sources are never modified.
-   7" usable area is 800x388 px (800x480 panel minus a 92 px header). For
    12" the header height (92 x 1.6 = 147 px) and the position of the
    letterbox band are **assumptions**, not measured on a real 12" unit.
-   Paint order is assumed to be widget id ascending.
-   Some `.rev` fields are still unknown (e.g. label alignment); unknown
    widget types are drawn as hatched boxes.
-   Missing built-in images (`local://N.png`) and missing files are drawn as dashed
    placeholders until imported or provided.
-   Scales show a sample weight; screen names are not stored in the `.rev`,
    so they are read from the code convention above and screens are always
    identified by number too.

### Built-in firmware images

Run **iRite: Import 1280 Built-in Images from Firmware** and select a firmware
`update` folder or its `rootfs.tar`. Images are Rice Lake property and are not
shipped with this extension. They are cached in VS Code extension global storage
under `firmware-images/<firmwareVersion>/{default,7,12}/`, with a manifest.
The notification lists rejected images (not PNG / too large); a re-import of an existing version with fewer usable images keeps the current cache and warns.
Multiple versions coexist; `irite.firmware.imagesVersion` selects one (otherwise
the latest imported version). Reopen Preview Screens and the screen editor after
import. The image widget (type 7) picker includes numbered built-ins and
`sdimages/` files; Bitmap (type 2) retains its style selector, not a file picker.
The panel variant is preferred, followed by default and the other panel.

### Screen editor (opt-in, writes the `.rev`)

Right-click a `.rev` and choose **iRite: Edit Screens** (or "Open With..." >
"iRite: Edit Screens"). It is never the default editor of `.rev` files.

-   **Palette:** a toolbox lists every widget type the 1280 supports (the
    legacy numeric type is listed but cannot be created). Drag an item onto the
    canvas to add a widget at the drop point (snap applies) on the current
    screen, with Revolution's default size, caption and colours; clicking an item
    adds it at a default position. A new widget gets the lowest free id
    (starting at 1; ids of widgets deleted in the same session stay reserved
    until you save) and a default alias (`lbl4`, `bar7`, ...). Existing ids are
    never renumbered.
-   **Property inspector:** the selected widget shows all its properties with
    typed controls (lists for enumerations, color input, numbers with ranges,
    text, image path with the `sdimages/` files suggested). The alias must be an
    iRite identifier of at most 8 characters and unique; captions are at most 64
    characters and cannot contain commas.
-   **Delete** (Delete key or button): before a widget is deleted or its alias
    renamed, the editor lists the code references (reuse of the preview's
    reference index) and warns when the alias is used in code.
-   **`main.iri` hint:** saving never edits `main.iri`. After adding,
    renaming or deleting widgets the panel shows the exact constant lines to add
    or update, and the post-save message offers **Regenerate main.iri** (command
    `iRite: Regenerate main.iri from .rev`; the previous file is kept as a backup).
-   Drag a widget, use the arrow keys (1 px; **Shift**: one grid step), drag the
    resize handles, or type x / y / w / h. **Snap** and the grid size
    (`irite.editor.snap`, `irite.editor.gridSize`) are in the toolbar.
    Scale (type 1) and symbol (type 6) widgets store no size: only x and y.
    Full-screen backdrops are not draggable on the canvas (use the fields or
    the arrow keys) so they are not moved by accident.
-   Everything is edited in 7" pixels. On the 12" view the pointer movement is
    converted back to 7" pixels.
-   Undo, redo, the dirty marker, save and revert are the standard VS Code ones.
-   Saving changes only the `WDGT#n` lines you edited, added or removed (one
    line per affected widget) and, because the `Config` text changed, the
    `ConfigHash` header line. BOM, CRLF, key order, widget ids, line order, other
    lines and `<Printers>` are kept. Saving without edits does not touch the
    file.
-   Z-order buttons (front, back, one step) and hide/show are **view only** and
    are not saved: Revolution paints in widget id order and the ids are the
    constants of the generated `main.iri`, so they are never renumbered.
-   **Integrity hash:** `ConfigHash` is recomputed on every save that changes
    the widgets (SHA-1 of the UTF-16LE `Config` text; the recipe reproduces the
    stored hash of files Revolution wrote). **Still unverified:** that Revolution
    opens an edited file without complaint and that a 1280 loads it. The first
    save of a session asks you to confirm and copies the file to `main.rev.bak`
    (a timestamped name when that exists) first. Open the saved file in
    Revolution before loading it on an indicator, and keep the backup until you
    have. Restore with: copy the `.bak` over the `.rev`.
-   A save is refused when the file changed on disk since it was opened.

### Copilot Chat tools (agent mode)

The extension registers **Language Model tools** so GitHub Copilot Chat (agent
mode) and other in-IDE agents can inspect and edit an iRite project without leaving VS Code.
**Requires VS Code 1.95 or later** (older builds cannot install this version).

To use them: open Copilot Chat, switch to **Agent** mode, open the tools picker
(the wrench icon) and make sure the **iRite** tools are enabled. You can also
force one with a `#` reference in the prompt, for example
`#iriteScreens list the screens` or `#iriteDiagnose what is wrong in this project?`.

Read tools (they never modify anything):

| Tool | Reference | Returns |
| ---- | --------- | ------- |
| `irite_screens` | `#iriteScreens` | screens of the `.rev` (number, names, widget count) |
| `irite_widgets` | `#iriteWidgets` | widgets of one screen (optional `screen`, `panel` 7 or 12) with properties, boxes and overlaps; defaults to the lowest screen and long lists are truncated with a note |
| `irite_diagnose` | `#iriteDiagnose` | the `rev-cli diagnose` JSON plus the entries that the iRite collections (`irite-sfc`, `irite-db-access`) currently show in the Problems panel |
| `irite_dbSchema` | `#iriteDbSchema` | database tables and fields (Revolution type names and codes) stored in the `.rev` |
| `irite_fieldbusMap` | `#iriteFieldbusMap` | fieldbus register map inferred from the code (optionally with the card config of a `.rev` via `cardRev`/`slot`, or manual swap, types and sizes) |
| `irite_fieldbusCard` | `#iriteFieldbusCard` | fieldbus option-card configuration (`FB.*` keys, typed settings, `fileHash`) of every slot or one `slot` |
| `irite_modbusRead` | `#iriteModbusRead` | **read-only** Modbus TCP read (FC03/FC04) of a host the user names, raw and decoded; with `map` it reads the inferred `toMaster` range |
| `irite_modbusProbeSize` | `#iriteModbusProbeSize` | **read-only** size-unit probe (FC03/FC04, at most 4 single-register reads) of `FB.INPUT/OUTPUT.SIZE` against a host the user names; needs `base`; evidence `device`, never saved |

The tools that take a `.rev` (including the fieldbus ones) use the **active `.rev`** (see "Active .rev") when `rev`/`cardRev` is omitted, without prompting; when it cannot be decided they fail and ask for `rev` (`irite_fieldbusMap` without a card runs from the code only and says so). Fieldbus results name the `.rev` used (`revUsed`: file, reason, slot). The CLI keeps an explicit `--rev`.

Every tool takes an optional `rev` (a `.rev` file or the project folder). Without
it the tool uses the workspace's `main.rev` next to `main.src`, and asks for `rev`
when there is none or more than one. Only paths **inside the open workspace
folders** are accepted; anything else (including `..` and other drives) is refused.
The results are the same JSON as the headless CLI below. The `irite-sfc` live
entries exist only while the SFC diagram is open.

**Write tools** (preview by default):

- Widgets: `#iriteWidgetSet`, `#iriteWidgetAdd`, `#iriteWidgetRm`.
- Database: `#iriteDbAddTable`, `#iriteDbRmTable`, `#iriteDbAddField`,
  `#iriteDbSetField`, `#iriteDbRmField`, `#iriteDbMoveField`.
- Fieldbus card: `#iriteFieldbusSet` (existing `FB.*` values only), `#iriteFieldbusAddCard` (adds a card to a free option slot).
- Generated aliases and types: `#iriteRegenIri`. No other tool regenerates the `.iri`.

For example, ask `#iriteWidgetSet preview moving widget 12 to x=40 without writing`.
To apply, ask explicitly. In a trusted workspace, VS Code then shows an iRite
confirmation with the target, proposed changes and warnings. Approve **Apply**
only if they match your request. This confirmation is required even if Copilot
allows the tool call automatically. Changes to the target or an input on disk
invalidate the plan; run the tool again to preview it. A dirty target text
document in VS Code must be saved or closed first. The tools reuse the CLI's
backup, atomic replacement and readback behavior, and return a JSON result,
including the backup path when one is created.

Copilot Chat Agent mode was smoke-tested in VS Code. Edited files are not yet verified in Revolution or on a 1280.

#### Headless CLI (for agents and scripts)

`dist/rev-cli.js` (bundled with the extension, no dependencies). The read
commands never modify the file; the `widget` and `db` commands write only with `--write`:

```
node rev-cli.js screens <file.rev>
node rev-cli.js widgets <file.rev> [--screen n] [--panel 7|12]
node rev-cli.js render  <file.rev> --screen n [--panel 7|12] [--out screen.svg] [--firmware-images <dir>]
node rev-cli.js widget set <file.rev> <id> <field>=<value>... [--write] [--expect-hash <sha256>]
node rev-cli.js widget add <file.rev> <type> --screen n [field=value...] [--write] [--expect-hash <sha256>]
node rev-cli.js widget rm  <file.rev> <id> [--force] [--write] [--expect-hash <sha256>]
node rev-cli.js regen-iri <file.rev> [--write] [--expect-hash <sha256>]
node rev-cli.js diagnose <project-dir|file.rev|main.src>
node rev-cli.js fieldbus card <file.rev> [--slot n]
node rev-cli.js fieldbus set <file.rev> --slot n KEY=VALUE... [--write] [--expect-hash <sha256>]
node rev-cli.js fieldbus add-card <file.rev> --slot n [--write] [--expect-hash <sha256>]
node rev-cli.js fieldbus map <project-dir|main.src> [--rev <file.rev> [--slot n]] [--swap None|Byte|Word|Both] [--register-base n] [--output-type t] [--output-size n] [--input-type t] [--input-size n]
node rev-cli.js modbus read --host <ip> [--port 502] [--unit 1] [--fn 3|4] --address <n> --count <n> [--timeout-ms 2000] [--type int16|uint16|int32|uint32|real32] [--swap None|Byte|Word|Both]
node rev-cli.js modbus read --host <ip> --map <project-dir|main.src> [--rev <file.rev> [--slot n]]
node rev-cli.js modbus probe-size --host <ip> [--port 502] [--unit 1] [--fn 3|4] --base <n> --type INT16|UINT16|INT32|UINT32|UINT64 --size <n> [--timeout-ms 2000]
node rev-cli.js modbus probe-size --host <ip> --rev <file.rev> --slot <n> --side input|output --base <n> [...]
```

`screens` and `widgets` print JSON (type name, named properties `props`, boxes,
panel boxes, overlaps, out-of-bounds); `render` prints an SVG with the same panel geometry, widget
boxes and paint order as the preview. An MCP tool can run it as a subprocess and
read stdout (for example `node <extension>/dist/rev-cli.js widgets main.rev
--screen 2`). PNG is not produced (it needs a rasterizer dependency); convert
the SVG with any tool, for example a browser or `rsvg-convert`. The optional
firmware directory is either the `firmware-images` cache root or a specific
version directory. An explicitly supplied directory must contain a usable image
cache or render fails. Missing images in a usable cache remain placeholders.
Rendered built-ins use absolute `file:` URIs, not copies;
viewers may restrict local file access and the SVG is not portable without the
cache. Generated project documentation uses the selected cache's 7-inch variant
in the same way; regenerate it after importing.

**Widget write commands** use the screen editor's own rules (widget catalog
fields, ranges and enums, id and alias rules, `<=` 255 characters per line):
`set` changes editable fields by catalog name (as listed in `props` of
`widgets`), `add` takes the lowest free id (1..999), the catalog defaults and
the default alias (`lbl7`; `--screen`, and optionally `x=`/`y=` and other
fields), `rm` removes a widget and is refused while code still references its
alias unless `--force` (references come from `main.src` in the `.rev` folder;
without it a warning says they were not checked).

**Database write commands** use the database schema editor's own pure logic
(model, validation, save plan): table and field names (max 8 ASCII characters,
iRite identifiers, no reserved words, no duplicates), v308 designer limits (128
tables, 100 fields per table, up to 2000000 records, string sizes 1..255, fixed
sizes per type) and the default size when a type changes. `<type>` is the
Revolution name (case-insensitive: `Long Integer`, `Variable Length String`, ...)
or the numeric code 1..8 (1 Byte, 2 Short Integer, 3 Long Integer, 4 Single
Precision Real, 5 Double Precision Real, 6 Fixed Length String, 7 Variable
Length String, 8 DateTime). Tables and fields are matched by name
(case-insensitive); positions are 1-based. Fields of an unknown type code stay
read-only (`set-field` is refused), exactly as in the editor. A table needs at
least one field, so `add-table` takes `--field Name:type[:size]` (repeatable;
`--records` defaults to 1). Only `DB.SCHEMA`/`DB.ALIAS` lines and `ConfigHash` change.
`main.iri` is never written: `warnings` say its database types and
`<Table>_<Field>` constants change (the new text is in `iriHint`) and that renamed,
deleted or reordered fields can break code and DB access routines; regenerate
it with `regen-iri` or from the extension.

**`regen-iri <file.rev>`** regenerates `<rev basename>.iri` (`main.iri`) with the
same generator as **iRite: Regenerate main.iri from .rev**. It is a dry-run by
default and reports `changes` as `unchanged`, `create` (missing target) or
`replace`, with `added`/`removed` line counts and a sample of the changed lines
(`addedLines`, `removedLines`). `--write` keeps the extension's rules: the previous
file is copied first to `main.iri.bak` (a timestamped name when it exists, never
overwritten), a failed backup leaves the target untouched, identical content
writes nothing and a missing target is created without a backup. The `.rev` is
never written. `fileHash` and `--expect-hash` refer to the bytes of the `.iri`
target (SHA-256 hex; `fileHash` is `null` when it does not exist, which a
`--expect-hash` refuses with exit 4). Result:
`{ ok, command, file, dryRun, fileHash, newHash?, backup?, changes, warnings }`.
Not verified against Revolution v310.

**`diagnose <project-dir|file.rev|main.src>`** is read-only and prints the rules
that populate the Problems view, with the extension's default settings, as JSON
`{ ok, command, project, rev, diagnostics: [{ source, severity, file, line?,
message, code? }], counts: { total, bySource, bySeverity } }`. `source` is
`irite-sfc` (Petri FSM checks), `irite-db-access` (missing or pending per-table
routines; severity `warning`) or `widgets` (`overlap` and `out-of-bounds`, as in
`widgets`; `line` is the `WDGT` line of the `.rev`). The project is the
`main.src` of the folder (or next to the `.rev`) and the `.rev` is the `main.rev`
beside it; without `main.src` only widget diagnostics are produced. It exits 0
even when it reports diagnostics, 1 when nothing is readable, 2 on usage errors.

Safety rules of every write command:

-   **Dry-run by default**: without `--write` nothing is touched; the JSON
    shows the planned `changes`. `--dry-run` is accepted explicitly.
-   `--write` applies: the file is backed up first (`main.rev.bak`, a
    timestamped name when it exists; never overwritten), replaced atomically
    (temp file and rename), `ConfigHash` is recomputed, and the result is read
    back and validated. BOM, CRLF, `WDGT` line order and every untouched byte
    are kept. If the backup fails, the file is not touched.
-   `--expect-hash <sha256>` refuses a stale file: the SHA-256 (hex) of the raw
    bytes must match. Every result carries `fileHash` (the hash before the
    change) so an agent can do dry-run, review, then `--write --expect-hash
    <fileHash>`. After a write, `newHash` is the hash of the new file.
-   `main.iri` is never written by these commands; the constant lines that
    change are listed in `warnings` (and `iriHint`). Revolution and 1280
    acceptance of an edited `.rev` stays unverified.

JSON on stdout: `{ "ok", "command", "file", "dryRun", "fileHash", "newHash"?,
"backup"?, "changes": [{ "op": "set|add|rm" (widgets) or "addTable|rmTable|addField|setField|rmField|moveField" (db), ... }], "warnings": [] }`;
errors are `{ "ok": false, "command", "file", "fileHash"?, "error", ... }`
(a refused `widget rm` also lists `references`).

| Exit | Meaning |
| ---- | ------- |
| 0 | OK (a dry-run that plans a change is also 0) |
| 1 | the file cannot be read |
| 2 | usage error (unknown command or option, missing or malformed argument) |
| 3 | validation error or refusal (unknown field or id, out of range, bad alias, referenced widget without `--force`); nothing written |
| 4 | stale file (`--expect-hash` mismatch, or the file changed while planning); nothing written |
| 5 | I/O failure while backing up, writing or reading back (the message names the backup) |

### Fieldbus Suite

Run **iRite: Fieldbus Suite** for a project containing `main.src`. One panel
shows, for the 1280's fieldbus option card:

-   **Card settings** read from the project's `.rev` (`FB.*#<slot>` lines, per
    option-card slot 1..6): data format, byte swap, network, input/output name,
    type and size, node addresses. Revolution v308 files carry 5 keys, v309/v310
    files 42 (15 editable). A `.rev` with no fieldbus card has no `FB.*` lines;
    the map still works from the code and the panel offers **Add fieldbus card**
    (below).
-   **Register map** inferred from the iRite code (`GetImage`, `SetImage`,
    `GetImageReal`, `SetImageReal`, `data[<const>] := expr`, slot constants and
    `-- 4xxxxx` comments) plus the card config (swap, input/output type and
    size). Per entry: name, direction (to master / from master), slot, Modicon
    register address and count, data type, source `file:line` and where each fact
    came from (code, constant, comment, card config, assumption). The register
    base is an inference and can be overridden. Card **size units are
    UNCONFIRMED**: the map does not use `FB.*.SIZE` for bounds.
    The map resolves **init loops** (`for i := a to b loop data[i] := <constant>;
    end loop` is recorded as an initialization of slots `a..b`, no warning) and
    **bounded computed indexes** (constants plus a variable whose range is known
    from for-loop bounds, `if/elsif` guards or call-site literals/constants of
    the routine's parameter): one entry per resolved slot, evidence `code`.
    Comments stay as corroborating evidence and a warning is shown when they
    disagree. An index that cannot be bounded stays a warning and does not affect
    the rest of the map.
-   **Messages** about the map have severity `warning` (something may be wrong)
    or `info` (how to read the result: resolved indexes, init loops, size unit).
    Each says what is and is not affected.
-   **Size readings.** For each side with a known type and size, both readings
    are shown without choosing one (`20 elements = 40 registers` vs
    `20 registers = 10 elements`) and each is checked against the inferred image
    span (fits / spare registers / overflow).
-   **Size-unit probe** (read only; button per side; needs the image base).
    Reads the last register and the first register past each reading (FC03/FC04
    only, at most 4 reads of 1 register) and reports consistent / contradicted /
    inconclusive per reading (Modbus exception 02 past the end means the end
    was found). The result is evidence `device`: it is not saved, the card
    setting is unchanged and the unit stays UNCONFIRMED. Also available as
    `rev-cli modbus probe-size` and `irite_modbusProbeSize`.
-   **Live Modbus TCP** (host, port 502, unit id and timeout configurable; read
    once or poll): decodes the inferred entries, or any address range, as
    int16/uint16/int32/uint32/real32 next to the raw registers. **Swap** modes
    `None`, `Byte` (bytes inside each register), `Word` (register order) and `Both`
    can be chosen to diagnose a wrong swap. The client is **read only**: only
    function codes 3 (holding) and 4 (input) are sent and nothing is ever written
    to the device. It has no runtime dependency.

The card editor is **opt-in**. Enable editing, change values (checked with
Revolution's enums, ranges and size rounding; adjusted values come with a
warning), apply them and **Save**: it asks for confirmation, copies the `.rev` to
`main.rev.bak` (a timestamped name when it exists), refuses a stale file,
recomputes `ConfigHash`, writes atomically and validates the readback. Only
existing editable `FB.*#<slot>` values change: Save never edits `HARDWARE` and
never adds or removes keys or cards (that is the separate **Add fieldbus card**
action below). `main.iri` is not touched (Revolution
generates nothing for fieldbus). **Unverified:** that Revolution opens an edited
file and that a 1280 loads it; open it in Revolution and keep the backup.
**Add fieldbus card.** When the `.rev` has no card (or to use a further slot), pick a
free option slot (`HARDWARE` value 0; slots that hold another card are never
offered or replaced) and press **Add fieldbus card**. After a confirmation that
lists the change, the slot's `HARDWARE` value becomes Fieldbus (8) and the whole
default `FB.*#<slot>` block of the file's key set is written (5 keys for
v308, 42 for v309/v310; after the comm-port lines, before `STRM.*`), with the same
backup, stale-file refusal, `ConfigHash` recomputation and readback as the
editor. Then edit the new card as usual. **Unverified** in Revolution and on a
1280, like every write.

Reference: `docs/rev-format.md` "Fieldbus".

The same features are available headless (`rev-cli fieldbus card|set|add-card|map`,
`modbus read|probe-size`, above; `fieldbus set` follows the write-command safety rules,
dry-run by default) and as Copilot Chat tools. `modbus` has no write command.

### Database schema editor (opt-in)

Run **iRite: Show Database Diagram** for a project containing `main.src`.
The diagram opens read-only with **Edit schema** off; enable it to edit the
project's `.rev` database schema in the diagram. **iRite: Edit Database Schema**
opens the same ERD in edit mode. Without a `.rev`, the diagram remains available,
but schema editing is disabled with a message. The write target is the
active `.rev` (see "Active .rev"); the panel dropdown switches it. The
confirmation names the target file.

Add, rename or delete tables; edit record limits; and add, rename, delete or
reorder columns and edit their type and size. The picker and diagram show
Revolution type names; changing type applies its designer default size. Numeric
codes remain in `.rev`; unknown codes and None (0) are preserved as raw values
and their columns cannot be edited. Unchanged legacy size combinations are
preserved with warnings. Edits are sent to the draft as you type; the editor
marks pending changes and lets you restore removed rows. **Discard** resets the
draft to its last saved state. Validation errors appear in the view and block
**Save**; the save shortcut is Ctrl+S (Cmd+S on macOS).

**Save** explicitly writes the draft: it asks for confirmation, backs up the
original, refuses a stale file, recomputes `ConfigHash`, writes atomically and
checks the schema by reading it back. Saving with no changes reports that fact.
If a write or readback fails after writing starts, restore the backup before
continuing. Re-run either database diagram command to reload the file from disk;
the recovery warning remains visible, and the editor does not retry the write.
Watcher refresh is deferred while editing or while other pending work blocks it.
Cancelling confirmation preserves the pending draft, including when switching
back to the diagram.
Saving never writes `main.iri`: afterwards use the **Regenerate main.iri** button
or `iRite: Regenerate main.iri from .rev` (the previous file is kept as a backup)
or the displayed declarations and constants. Renames, deletions and field
order changes can break existing code and DB access routines; review both.
Designer type defaults and size controls do not establish device acceptance.
The editor enforces v308 designer limits for new or changed names, field and table counts, and record counts. It estimates record, table and total bytes from stored sizes and warns above Revolution's 460,000,000-byte row-color threshold; this is not a proven indicator hard limit. Firmware enforcement, overhead and any per-table memory cap remain unconfirmed. Opening an edited file in Revolution and loading it on an indicator remain unverified; check both before production and keep the backup.

### Database diagram (ERD)

Run **iRite: Show Database Diagram** from the Command Palette. The extension
finds the project's `main.src` (next to the active file, walking upwards, or
in the workspace), reads every `type X is database ("Alias") ... end database;`
and the `DB.SCHEMA`/`DB.ALIAS` entries of the `.rev` next to it, and draws one
card per table with field types, string sizes and record limits.

-   Fields or tables that exist only in the code or only in the `.rev` are
    listed as diagnostics (schema drift).
-   iRite has no foreign keys: dashed relations are *inferred* from field
    names (`CustID` -> `Customer.Id`, a field equal to another table's key).
-   Click a table header to open its declaration. Wheel zooms, drag pans.

### Sequence diagram (SFC / Grafcet)

Run **iRite: Show Sequence Diagram (SFC)**. It derives a PLC-style Grafcet
from the Petri state machine convention:

-   Steps are the members of the `STATES` enum; transitions are the members of
    `TRANSITIONS` (sentinels `NullState`/`NullTransition` are skipped).
-   A transition's target comes from `SetState(..., X)` under
    `CurrentTransition = T`; its source steps come from where
    `CmdSetTransition` / `SetHandlerTransition` / `CmdSetTransitionFromHandler`
    emit it (inside a step's `Cmd*` entry routine or under a `= Step` guard).
    Transitions emitted without a step guard are drawn in a "from any step"
    lane.
-   Diagnostics flag unreachable steps and transitions without target or
    never emitted. They are also published to the **Problems** panel
    (source `iRite SFC`) while the diagram is open, with the file and line
    when known; click one to open it. Severities: transition without target =
    Error; unreachable step / transition never emitted / enum missing /
    conflicting targets = Warning; step without entry routine = Information.
    Entries without a location are attached to `main.src` line 1. The
    entries are refreshed when the sources change and removed when the
    diagram tab is closed.
-   Click a step to open its entry routine, a transition to list the code
    that emits it.

Settings: `irite.sfc.statesEnum`, `irite.sfc.transitionsEnum` (enum names,
default `STATES` / `TRANSITIONS`) and `irite.sfc.initialStep` (default: a step
named Standby/Idle/Init, else the first one).

#### Editing and saving the SFC layout

The automatic layout can be refined by hand; the sources are never touched.

-   **Drag** a step or a transition bar to move it. A step takes its outgoing
    bars with it unless a bar was positioned by hand.
-   **Bend points**: double-click (or Alt+click) a line to add one, drag it to
    route the line, double-click or right-click it to remove it.
-   Zoom (wheel) and pan (drag the background) work as before and are kept
    when the diagram refreshes.
-   The layout is saved automatically to `.vscode/irite-sfc.layout.json` in
    the workspace folder of the project (next to `main.src` when there is no
    workspace folder), keyed by step / transition name (case-insensitive), so
    it survives reopening and can be committed. New steps or transitions use the
    automatic layout; entries for names that no longer exist are ignored,
    listed in the side panel and kept in the file until you reset.
-   **Reset layout** (button in the side panel, or the command
    **iRite: Reset SFC Layout**) deletes the saved layout of that diagram.
-   If the layout file is invalid or written by a newer version, the diagram
    shows the automatic layout, says so in the side panel and does not
    overwrite the file.

The ERD is read-only until schema editing is enabled; the SFC layout editor
never writes the sources or `.rev`. Both diagrams refresh when the sources or
`.rev` change.

### Call map (modules and routines)

Run **iRite: Show Call Map**. It answers *how do the modules talk to each
other?* with a read-only, C4-style map you drill into by clicking. It is built
from the call sites the parser finds, starting at `main.src` and following
`#include`.

-   **Level 1, System**: the program and, when a `.rev` sits next to
    `main.src`, its neighbours (scales, EDP ports, digital I/O, databases).
    Click a neighbour to list its entries; click the program to continue.
-   **Level 2, Modules**: one node per included `.iri` that declares routines
    (`main.src` and declaration-only files such as the generated `main.iri` are
    not drawn), grouped in frames by folder. An arrow is "caller module calls
    callee module" and carries the number of calls. Hover a module to highlight
    its calls, click an arrow to list every call behind it (caller routine ->
    callee routine, `file:line`), click a module to open Level 3.
    **Collapse to folders** turns each folder into one node.
-   **Level 3, Routines**: the routines of the module, the modules that call
    into it on the left and the modules it calls on the right (one box per
    module). Click a routine to highlight its callers and callees and see them
    in the side panel; click another module to open it. Double-click a routine
    to open its declaration.
-   **Breadcrumb** (`System > Modules > module > routine`) goes back to any
    level. **Find a routine** is case-insensitive (iRite identifiers are) and
    selecting a result shows its callers, callees and the modules involved.
-   **Go to definition** and every `file:line` link open the file at that
    line; only files of the loaded project can be opened.
-   Calls to names the project does not declare (built-in API such as
    `SelectScreen`) are hidden; **Show built-ins** adds one collapsed
    "built-ins" node. A forward declaration resolves to its implementation.
    Parameterless calls (`Foo;`) are only detected for routines the project
    declares.

Wheel zooms, drag pans; the map refreshes when sources or the `.rev` change
and keeps the level you were on. It never writes `.src`, `.iri` or `.rev`.

### Database access routines (IPESAH standard)

Every `type X is database ("Table") ... end database;` is expected to come with
a fixed set of routines (the first field is the key; every routine returns a
`SysCode`; `db` is the configurable prefix):

| Group | Routine |
| --- | --- |
| `crud` | `dbTableCreate(<all fields>)`, `dbTableRead(key)`, `dbTableUpdate(<all fields>)`, `dbTableDelete(key)` |
| `record` | `dbTableGetRecord(key; var vRecord: TableDatabase)` |
| `getters` | `dbTableGet<Field>(key; var vValue: <type>)` per field |
| `setters` | `dbTableSet<Field>(key; value: <type>)` per field |
| `search` | `dbTableSearch(sColumn: string; sValue: string; var vResult: integer)` |

-   A Warning on the `type ... is database` line lists the missing routines
    (`Table Trans: missing routines dbTransGetNetW, ...`). Adding a field adds
    its getter and setter to the list. Names are matched case-insensitively.
-   Quick Fix **Scaffold N missing DB routine(s)** (or **iRite: Scaffold DB
    Access Routines**) appends compilable stubs to `src/db/<Table>.iri` and adds
    `#include src\db\<Table>.iri` to `main.src` right after the file that
    declares the table (skipped when already present). Existing routines are
    never overwritten or duplicated. Each stub returns `SysInvalidRequest`
    and carries `-- TODO(irite-db): pending implementation`; the warning
    stays until that line is removed. Check that callers come after the
    module in the `#include` order.
-   **iRite: Export Pending DB Routines (JSON)** writes
    `.irite/db-pending.json` (schema `irite.dbAccess.pending`, `version: 1`):
    one item per missing/pending routine with table, field, group, routine,
    signature, description, status, stub file/line and scaffold target. Another
    extension or an MCP can call the command `irite.dbAccess.exportPending`
    with `{ "mainSrc": "<path>" }` to get the same JSON back without writing.

Settings: `irite.dbAccess.enabled`, `severity` (default Warning),
`routinePrefix` (default `db`), `exclusions` (`"Settings"`, `"Settings:search"`,
`"*:setters"`), `moduleFolder` (default `src/db`) and `exportPath`.

### Project documentation

Run **iRite: Generate Project Docs**. It writes Markdown documentation of the
project (the folder of `main.src`) to `docs/generated/`:

-   `index.md`: summary (files in include order, counts, links, generation
    timestamp and extension version).
-   `erd.md`: database diagram (Mermaid `erDiagram`), a table per database and
    drift diagnostics. Relations are inferred from field names.
-   `sfc.md`: SFC flowchart (Mermaid), steps and transitions tables with
    `file:line` links.
-   `screens.md` and `screens/screen-<n>.svg`: widget tables per screen and an
    approximate SVG wireframe.
-   `routines.md`: handlers, procedures and functions per file.
-   `callmap.md`: module-to-module call map (Mermaid `flowchart`, one subgraph per
    folder, edges labelled with the call count) and a table with every call site.
    `routines.md` links to it.

Every generated file starts with the marker
`<!-- Generated by iRite extension: do not edit; regenerate with "iRite: Generate Project Docs" -->`.
Files in `docs/generated/` that exist **without** the marker are never
overwritten: they are skipped and reported. Nothing else is deleted, and the
`.rev` and the iRite sources are never written.

The Mermaid diagrams only render in a Markdown preview with Mermaid support
(for example GitHub, or a VS Code Markdown preview extension that adds
Mermaid); the built-in VS Code preview shows them as plain code blocks.

### irite.settings.json

Defaults are established on build, but must be modified for which
indicator you are deploying to. \* method: TCP, RS232 \* indicator:
1280, 920, 880, 820 \* ipaddress: If using TCP connection \* tcpport: If
using TCP connection \* comport: If using RS232 \* baudrate: If using
RS232 \* databits: If using RS232 \* parity: If using RS232 \* stopbits:
If using RS232

Deployment
==========

-   Ensure the irite.settings.json file has been modified to your system
    specs and then click iRite: Deploy
