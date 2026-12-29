# Lumiverse Alt Frontend

A lightweight, from-scratch alternative frontend for the [Lumiverse](https://github.com/prolix-oc/Lumiverse) backend. It is a separate Preact + Vite app that runs on port `8787` and proxies API, upload, and WebSocket traffic to the untouched backend on port `7860`. The original UI keeps working alongside it.

## Features

- **GPU-light rendering.** No `backdrop-filter`, no ambient animation loops, and no idle polling. The newest 80 messages are rendered and older messages page in on demand.
- **Character-first UI.** Art-card landing page, message cards with character art washes, a collapsible library sidebar, and a full-height extension rail.
- **Chat.** Send, stream, stop, nudge, regenerate, continue, swipes (including background swipes and swipe deletion), edit, Edit and Send, delete, copy, hide from AI, context anchors, fork, and chat rename/delete.
- **Composer and pickers.** Image attachments, persona/connection/preset pickers, persisted prompt-behavior editor, prompt breakdown with token summary and entry inspector, and temporary chats.
- **Group chats.** Ordered members, per-speaker avatars, force-generate as a member, mute/unmute, and add/remove members.
- **Reasoning and metadata.** Persisted reasoning with duration, token counts, model/provider/preset/first-token/speed tooltip, and live streaming hand-off.
- **Spatial Map workspace.** A native, resizable chat-header pane that hosts the [Spatial Map extension](https://github.com/PinkThor/spindle-map), including one-click world generation, Play/Build mirroring, follow modes, quick jump, and settings.
- **Spindle extension host.** Loads extension frontends, bridges host state, events, settings, permissions, UI registries, message tag interceptors, DOM decorators, and composer actions.
- **Native Prism renderer.** Optional host-side dialogue coloring that reproduces the [Prism extension](https://github.com/kittyafterdark/Prism)'s deterministic render plan without loading the extension frontend.
- **Extension effects policy.** Lean mode strips heavy extension CSS and reports reduced motion; Full mode allows effects with a readable scene-light cap.
- **Accessibility and responsive layout.** Focus-trapped Settings dialog, inert background layers, keyboard scrolling, reduced-motion support, and layouts verified from 320 px to 1440 px.

## Requirements

- [Bun](https://bun.sh/) 1.4 or newer
- A running Lumiverse backend on `http://localhost:7860`

## Quick start

```bash
bun install
bun run dev
```

Open `http://127.0.0.1:8787` and sign in with your normal Lumiverse credentials. Sessions, characters, chats, presets, connections, shared settings, and extensions are shared with the original UI. The alt frontend's theme choice and extension-effects switch are local to its origin.

Production preview:

```bash
bun run build
bun run preview
```

Point the proxy at a different backend with `LUMIVERSE_BACKEND`:

```bash
LUMIVERSE_BACKEND=http://127.0.0.1:17860 bun run dev
```

## Scripts

| command | purpose |
|---|---|
| `bun run dev` | Vite dev server on port 8787 |
| `bun run build` | Type-check and build the production bundle |
| `bun run preview` | Serve the production bundle on port 8787 |
| `bun run typecheck` | TypeScript check only |
| `bun test tests` | Run the test suite |
| `bun run verify` | Type-check, test, and build |
| `bun run guard:hover` | Wrap `:hover` CSS rules in `@media (hover: hover)` |

## How the proxy works

`vite.config.ts` proxies `/api`, `/api/spindle-oauth`, and `/uploads` to the backend for both dev and preview servers. The `Origin` header on proxied requests is rewritten to the backend's own origin because the backend validates it against its trusted origins. The session cookie therefore arrives on this origin and is shared with the original UI on `localhost` (cookies ignore ports).

Plain-HTTP access on a LAN or tailnet address is not a browser secure context, which hides APIs such as `crypto.randomUUID`. `src/lib/polyfills.ts` installs a `crypto.getRandomValues`-backed v4 implementation when missing.

## Repository layout

```
src/
  app.tsx, main.tsx            boot, auth gate, shell
  api/                         auth + REST client
  components/                  Sidebar, Landing, ChatView, MessageList, MessageRow, Composer, SettingsModal, …
  harness/                     stepped harness client, store, protocol, timeline, route policy
  lib/                         http, store, markdown (marked + DOMPurify), types, formatting
  prism/                       native Prism renderer and vendored PrismCore
  spindle/                     Spindle extension host
  state/                       app store, actions, WebSocket event wiring
  styles/                      tokens + layout CSS
  ws/                          WebSocket client (ticket auth, ping, stream focus, reconnect)
tests/                         unit and integration tests
scripts/guard-hover.mjs        CSS hover-rule guard
public/                        static assets
```

## Extension host

Extension frontends served by `/api/v1/spindle/:uuid/frontend` are self-contained ES modules exporting `setup(ctx)`. The host lives in `src/spindle/`:

| module | role |
|---|---|
| `runtime.ts` | discovery, manifest fetch, bundle import, `ctx` construction, lifecycle, WS backend-message transport, settings/permissions bridges |
| `state.ts` | UI registry store for drawer tabs, input actions, float widgets, modals, confirms, context menus; effects policy |
| `dom.ts` | `ctx.dom.*`: sanitised inject/uninject with message-DOM replay, scoped style injection, sandbox frames |
| `components.tsx` | host-rendered controls for `ctx.components.mount*` |
| `messages.ts` | tag interceptors and message widgets |
| `decorators.ts` | DOM decorators applied to message-action anchors |
| `composer.ts` | bridge for `ctx.composer.*` |
| `SpindleLayer.tsx` | rail, drawer panel, floating windows, modal/confirm/context-menu layers |

## Known limitations

- **[Canvas extension](https://github.com/j-dandelion/Lumiverse-Canvas) is excluded.** Its drawer reorganisation relies on the original React tree. The useful parts (persisted rail tab order/visibility, resizable drawer, main-column reflow) are implemented natively.
- **World-book and card editors are not implemented.** Card and lorebook editing lives in [Proofsheet](https://github.com/PinkThor/proofsheet), the Blood-based card/lorebook editor, so the alt frontend only reads cards.
- **TTS and audio attachments are not implemented.** These are backend features the alt frontend does not surface.
- **Display-target regexes** that use macros, actions, buttons, trim lists, or prompt-activation rules still need the backend display pipeline and are not applied by the local pass.
- **[Spatial Map](https://github.com/PinkThor/spindle-map)** is hosted in a native pane, but the map canvas, hit testing, toolbar commands, and settings fields still belong to the extension.
- **Not implemented:** drag/drop upload, attachment drafts surviving reload, multi-mention queue/round loop, group settings (card mode, talkiness, order), `sendIfEmpty` automation, prompt-breakdown raw dry-run copy, mobile PWA, and full keyboard shortcuts beyond the documented set.

## License

MIT. See [LICENSE](LICENSE). The vendored Prism core in `src/prism/core/` is a port of Prism by kittyafterdark and carries its own attribution in `src/prism/core/NOTICE` and `src/prism/core/LICENSE`.
