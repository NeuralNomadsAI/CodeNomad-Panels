# CodeNomad Panels

Official right-panel extensions for CodeNomad, written in PsychoScript (JavaScript or TypeScript drawn with Rune's own elements). CodeNomad lists `catalog.json` under **Customize right panel → Extensions**; each entry is a ZIP attached to a release of this repository.

The HTML extensions of CodeNomad 1 live in [CodeNomad-Extensions](https://github.com/NeuralNomadsAI/CodeNomad-Extensions).

## Extensions

| Folder | Extension |
|---|---|
| [design](design) | Light table for the images the Design agent creates in the Design conversation. |
| [notes](notes) | One note per conversation, kept by project. |
| [contribute](contribute) | Browse issues and pull requests and open their linked worktrees. |

## Writing one

A folder holds `manifest.json`, one entry module (`init.js`, `init.ts`, `init.jsx` or `init.tsx`) and up to 15 more root `.js`/`.ts`/`.jsx`/`.tsx`/`.json` modules. The script reaches the application only through `require("@codenomad")`, which holds the methods of the manifest's permissions. With `opencode.agents`, the folder also carries OpenCode agents and skills under `opencode/` (`agents/<id>.md`, `skills/<id>/SKILL.md` and their notices, 16 files in all besides the manifest); CodeNomad adds them to OpenCode while the panel is enabled. They are ordinary OpenCode files: [`design/opencode`](design/opencode) also works copied into a project's `.opencode/` folder. The format, limits and permissions are in CodeNomad's [`dev-docs/PANEL_EXTENSIONS.md`](https://github.com/NeuralNomadsAI/CodeNomad/blob/dev/dev-docs/PANEL_EXTENSIONS.md#rune-panel-scripts).

Preview a folder from a CodeNomad checkout; saving a file reloads the panel, and an optional `preview.json` beside it answers the application's calls:

```sh
PANEL_DIR=<folder> cargo run -p codenomad-panel-script --features preview --example panel-preview -- --size 420x900 --theme dark
```

## Publishing

1. Raise `version` in the folder's `manifest.json`, then build the ZIP: `python scripts/package.py <folder> dist`. It prints the SHA-256.
2. Attach the ZIP to a release tagged `<folder>-v<version>`.
3. Add or update the folder's entry in `catalog.json`: its exact manifest, a description, the SHA-256 and `release.tag`/`release.asset`. CodeNomad refuses a ZIP whose digest or manifest differs from its entry.

One pull request per extension change; check the panel in the preview before opening it.

## Licence

MIT.
