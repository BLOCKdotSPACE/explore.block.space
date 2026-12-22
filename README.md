# The Mempool Open Source Project® [![mempool](https://img.shields.io/endpoint?url=https://dashboard.cypress.io/badge/simple/ry4br7/master&style=flat-square)](https://dashboard.cypress.io/projects/ry4br7/runs)

https://user-images.githubusercontent.com/93150691/226236121-375ea64f-b4a1-4cc0-8fad-a6fb33226840.mp4

<br>

Mempool is the fully-featured mempool visualizer, explorer, and API service running at [mempool.space](https://mempool.space/). 

It is an open-source project developed and operated for the benefit of the Bitcoin community, with a focus on the emerging transaction fee market that is evolving Bitcoin into a multi-layer ecosystem.

# Installation Methods

Mempool can be self-hosted on a wide variety of your own hardware, ranging from a simple one-click installation on a Raspberry Pi full-node distro all the way to a robust production instance on a powerful FreeBSD server. 

Most people should use a <a href="#one-click-installation">one-click install method</a>.

Other install methods are meant for developers and others with experience managing servers. If you want support for your own production instance of Mempool, or if you'd like to have your own instance of Mempool run by the mempool.space team on their own global ISP infrastructure—check out <a href="https://mempool.space/enterprise" target="_blank">Mempool Enterprise®</a>.

<a id="one-click-installation"></a>
## One-Click Installation

Mempool can be conveniently installed on the following full-node distros: 
- [Umbrel](https://github.com/getumbrel/umbrel)
- [RaspiBlitz](https://github.com/rootzoll/raspiblitz)
- [RoninDojo](https://code.samourai.io/ronindojo/RoninDojo)
- [myNode](https://github.com/mynodebtc/mynode)
- [StartOS](https://github.com/Start9Labs/start-os)
- [nix-bitcoin](https://github.com/fort-nix/nix-bitcoin/blob/a1eacce6768ca4894f365af8f79be5bbd594e1c3/examples/configuration.nix#L129)

**We highly recommend you deploy your own Mempool instance this way.** No matter which option you pick, you'll be able to get your own fully-sovereign instance of Mempool up quickly without needing to fiddle with any settings.

## Advanced Installation Methods

Mempool can be installed in other ways too, but we only recommend doing so if you're a developer, have experience managing servers, or otherwise know what you're doing.

- See the [`docker/`](./docker/) directory for instructions on deploying Mempool with Docker.
- See the [`backend/`](./backend/) and [`frontend/`](./frontend/) directories for manual install instructions oriented for developers.
- See the [`production/`](./production/) directory for guidance on setting up a more serious Mempool instance designed for high performance at scale.

## Deployment (block.space)

explore.block.space follows `master`. A one-minute timer runs
`tools/autodeploy.sh`, which fast-forwards the checkout and rebuilds whichever
half changed: `backend/` is compiled and `mempool-api` restarted once its chain
tip follows the node; `frontend/` gets the full localized production build,
staged in `dist-next` and swapped in, then `mempool-web` is restarted and
smoke-checked. A failed check swaps the previous build back. Uncommitted edits
in the checkout pause deploys until they are committed or discarded.

## Link previews (block.space)

What WhatsApp, Telegram and X show for a pasted link is decided in
`frontend/previews/` and applied by `frontend/serve-native.js`:

- `/block/<hash or height>` gets a card with the block's own figures and an
  image drawn for it (`/og/block/<hash>.png`).
- `/mempool-block/<n>` gets a card that names the position in the queue and
  carries no figures: clients cache a preview for days, and a pending block
  changes every few seconds.
- Every other page gets the default card from `frontend/src/index.mempool.html`.

The tags are written into the page for every visitor, not only for crawlers.
Images are SVG rasterised by resvg, the one package in `frontend/previews`
(installed by the deployer); without it pages fall back to the default image.
Change a card's design and bump `DESIGN` in `frontend/previews/index.js`, or
clients keep showing the old picture. Tests: `cd frontend/previews && npm ci && npm test`.
