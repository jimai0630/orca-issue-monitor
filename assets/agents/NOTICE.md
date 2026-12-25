# Agent icon sources

These local images reproduce the desktop [AgentIcon](https://github.com/stablyai/orca/blob/af1d70b5aac6ed693dd88b749bb05b39d4380c68/src/renderer/src/components/agent/icons/AgentIcon.tsx) catalog in [Orca 1.4.320](https://github.com/stablyai/orca/commit/af1d70b5aac6ed693dd88b749bb05b39d4380c68). The plugin draws them at 14 logical pixels alongside the provider name.

- The 33 [bundled favicons](https://github.com/stablyai/orca/blob/af1d70b5aac6ed693dd88b749bb05b39d4380c68/src/renderer/src/components/agent/icons/agent-favicon-assets.ts) are unchanged [PNG files](https://github.com/stablyai/orca/tree/af1d70b5aac6ed693dd88b749bb05b39d4380c68/src/shared/agent-icons). `openclaude.png` is the unchanged [desktop OpenClaude logo](https://github.com/stablyai/orca/blob/af1d70b5aac6ed693dd88b749bb05b39d4380c68/resources/openclaude-logo.png).
- Codex, Claude and Droid come from [provider-icons.tsx](https://github.com/stablyai/orca/blob/af1d70b5aac6ed693dd88b749bb05b39d4380c68/src/renderer/src/components/status-bar/accounts/provider-icons.tsx). Codex uses the OpenAI symbol. Claude uses the original `#D97757` fill.
- Aider, Copilot, Grok, Kilo, OMP, OpenCode and Pi come from [agent-icon-glyphs.tsx](https://github.com/stablyai/orca/blob/af1d70b5aac6ed693dd88b749bb05b39d4380c68/src/renderer/src/components/agent/icons/agent-icon-glyphs.tsx). That file credits Aider, Primer Octicons, Kilocode, OMP, OpenCode and Pi for their respective artwork.
- The 10 inline SVGs were rendered to transparent 56 × 56 PNGs with resvg 0.45.1 using the original paths, view boxes and fill rules. Six use `currentColor` and have separate white (`-dark`) and black (`-light`) files. OMP gradient stops use sRGB equivalents of the source OKLCH colors.

The images identify third-party products. Review applicable brand permissions before public redistribution. The plugin fetches no assets at runtime.

## Source notices

[Orca license](https://github.com/stablyai/orca/blob/af1d70b5aac6ed693dd88b749bb05b39d4380c68/LICENSE) and [Primer Octicons license](https://github.com/primer/octicons/blob/main/LICENSE) for the Copilot glyph.

```text
MIT License

Copyright (c) 2026 Lovecast Inc.
Copyright (c) 2026 GitHub Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
