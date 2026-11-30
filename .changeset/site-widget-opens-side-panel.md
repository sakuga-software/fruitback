---
'@fruitback/extension': minor
---

In team mode, the widget that a site embeds itself can open the side panel of the extension. `window.fruitbackExtension` now has `openSidebar`, which the site passes to `init` beside the transport (see the team mode of `docs/install.md`). The button of the dock that shows every note then opens the side panel, as it does on a widget that the extension mounts. The panel opens only in a click or a key of the person, at most once in 2 s for a tab. When the browser refuses the panel or says nothing for 3 s, the widget opens its own list. The field is optional, so the version of the API stays at 1.
