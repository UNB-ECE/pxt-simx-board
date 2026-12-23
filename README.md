# UNB Dev Board simulator extension

Companion simulator panel (simx) for the UNB Dev Board's five **BLiXel** RGB
LEDs and its motor driver. The code extension that reports state is
`UNB-ECE/pxt-unbdev-board`; this repository only contains the panel.

- Channel and approved-repo key: `unb-ece/pxt-unbdev-board`
- Production URL: `<editor origin>/simx/unb-ece/pxt-unbdev-board/-/index.html`
- Scope: commanded BLiXel colour/brightness and motor direction/speed.
  Buttons, the 5x5 display, touch, speaker, servos, OLED, CAN, Click modules,
  the ESP32 path and microphone are **not** simulated and are labelled as such.

## Development

```sh
cd simx
npm ci
npm test        # protocol reducer unit tests (node:test)
npm run dev     # http://localhost:5173
npm run build   # static app in simx/dist
```

### Artifact identity manifest (#1079)

`scripts/build-manifest.mjs` hashes the exact staged `simx/dist` files (sorted
path/size/sha256, manifest excluded, timestamps ignored) with a canonical
JSON `artifactDigest`, validates the required target/build metadata, and writes
`simx-artifact.json` beside `index.html`. Run it after a build, for example:

```sh
cd simx
npm run build
npm run build:manifest -- \
  --repo UNB-ECE/pxt-simx-blixel \
  --source-commit "$(git rev-parse HEAD)" \
  --pxt-microbit-commit <40-hex-commit> \
  --pxt-microbit-version 9.1.1 \
  --pxt-core-commit <40-hex-commit> \
  --pxt-core-version 13.2.4 \
  --target-config ../path/to/targetconfig.json \
  --dependency-mode private-source \
  --workflow local --run-id local
```

The platform release build (`scripts/build-simx.sh`) supplies the real target
metadata and stages the manifest beside the panel. Missing target/build
metadata, unsafe paths, symlinks and mismatched digests fail the command.

In the editor, run a local target with the simx dev URL configured and open the
editor at `?simxdev`; the panel then loads from the Vite dev server. Production
serves the built app from the editor's own origin, so no GitHub Pages or pxt
backend is involved. `custom.ts` is a development harness; do not add it and
the real extension to the same project.

## What is a simulator extension?

A simulator extension (referred to as _simx_) is a static web application that complements a traditional MakeCode extension. When you add an extension containing a _simx_ to your MakeCode project, the simulator extension is loaded into a separate iframe within the MakeCode editor:

![simx screenshot](./assets/screenshot-1.png)

Simulator extensions are implemented as part of a standard MakeCode extension, but are organized as a separate project in a subfolder. This keeps them distinct from the main extension’s code.

## Creating a simulator extension

The easiest way to create a simulator extension is to fork this repository and then modify it to fit your needs.

See [./simx/README.md](./simx/README.md) for detailed instructions.

> [!IMPORTANT]
> Simulator extensions are only supported for [Approved Extensions](https://github.com/microsoft/pxt/blob/master/docs/extensions/approval.md), and they must go through an additional approval process. The MakeCode team reserves the right to approve or decline simulator extensions at their discretion. We strongly recommend consulting with the MakeCode team before investing time and resources into creating a simulator extension.

## License

MIT

## Contributing

This project welcomes contributions and suggestions. Most contributions require you to agree to a
Contributor License Agreement (CLA) declaring that you have the right to, and actually do, grant us
the rights to use your contribution. For details, visit https://cla.opensource.microsoft.com.

When you submit a pull request, a CLA bot will automatically determine whether you need to provide
a CLA and decorate the PR appropriately (e.g., status check, comment). Simply follow the instructions
provided by the bot. You will only need to do this once across all repos using our CLA.

This project has adopted the [Microsoft Open Source Code of Conduct](https://opensource.microsoft.com/codeofconduct/).
For more information see the [Code of Conduct FAQ](https://opensource.microsoft.com/codeofconduct/faq/) or
contact [opencode@microsoft.com](mailto:opencode@microsoft.com) with any additional questions or comments.

## Trademarks

This project may contain trademarks or logos for projects, products, or services. Authorized use of Microsoft
trademarks or logos is subject to and must follow
[Microsoft's Trademark & Brand Guidelines](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks/usage/general).
Use of Microsoft trademarks or logos in modified versions of this project must not cause confusion or imply Microsoft sponsorship.
Any use of third-party trademarks or logos are subject to those third-party's policies.

---

#### Metadata (used for search, rendering)

* for PXT/microbit
<script src="https://makecode.com/gh-pages-embed.js"></script><script>makeCodeRender("{{ site.makecode.home_url }}", "{{ site.github.owner_name }}/{{ site.github.repository_name }}");</script>
