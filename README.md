# CodeCity

Type any public GitHub repository and explore it as a 3D city at night.

- **Folders** become districts, and subfolders become neighbourhoods inside them.
- **Files** become buildings: the bigger the file, the taller the building.
- **Colour** shows the file type, and the legend lets you highlight one type at a time.

Every repository gets its own city. Where downtown sits, which side the river runs on and how the streets fall are all seeded by the repository's name, so the same repo always builds the same city.

## Try it

Open the site, type `owner/repo` (or paste a GitHub link), and press **Build city**. Some good ones to start with:

- `pallets/flask`
- `BurntSushi/ripgrep`
- `mrdoob/three.js`

Hover a building to see the file. Click it to open its card, and double-click to fly to it. Drag to orbit, scroll to zoom, and press `/` to search for a file.

## Run it locally

There's no build step, but the browser won't load JavaScript modules from a file opened directly, so serve the folder:

```sh
python -m http.server 8000
```

Then open <http://localhost:8000>.

## How it's built

Plain JavaScript and [three.js](https://threejs.org), with no framework or bundler.

| File | What it does |
| --- | --- |
| `src/github.js` | Fetches the repository's file tree from the GitHub API |
| `src/layout.js` | Turns the tree into districts, blocks, buildings, streets and parks |
| `src/outskirts.js` | Plans the river, its islands, the bridge and the suburbs around the city |
| `src/warp.js` | Bends the tidy plan into curving streets and uneven crossings, seeded per repository |
| `src/scene.js` | Renders it all: instanced buildings with shader-drawn windows, traffic, bloom, and the camera |
| `src/main.js` | The interface: search, legend, file card and view controls |

The GitHub API allows 60 requests an hour without signing in. Each city uses two, and results are cached for the browser session.
