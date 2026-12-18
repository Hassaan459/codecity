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
| `src/layout.js` | Turns the tree into districts, blocks, buildings, streets and parks; streets come in three widths (arterials, avenues, local streets), small cities get longer blocks with fewer cross streets, and some blocks are left open as tree-lined squares |
| `src/lighting.js` | Night lighting: every street lamp, porch light and shop window is baked into one light map per city, which every surface reads (so thousands of lamps cost one texture lookup), plus soft shadowing where buildings meet the ground and the final colour grade |
| `src/realism.js` | Photo textures on the ground, wet streets with puddles, night-sky reflections, street lights reflected in the road |
| `src/assets.js` | Loads the downloaded car, house and tree models, with simple stand-ins for drawing far away |
| `src/outskirts.js` | Plans the river, its islands, the bridge, and suburbs of winding streets, cul-de-sacs and houses |
| `src/roads.js` | Joins every street into one road network of junctions and road pieces, with one or two lanes each way |
| `src/traffic.js` | Drives cars along that network: lanes, turns at junctions and traffic lights |
| `src/models.js` | Builds the models: loads the cars, and makes buses, people, boats, clouds, roofs, lamps and signals |
| `src/scene.js` | Renders it all: buildings with shader-drawn windows, streets, houses, traffic, pedestrians, bloom and the camera |
| `src/main.js` | The interface: search, legend, file card and view controls |

The GitHub API allows 60 requests an hour without signing in. Each city uses two, and results are cached for the browser session.

## Credits

Models by [Kenney](https://kenney.nl), all CC0 (public domain), each folder with its licence:

- Cars: [Car Kit](https://kenney.nl/assets/car-kit), in `assets/cars`
- Trees: [Nature Kit](https://kenney.nl/assets/nature-kit), in `assets/trees`

Houses are modelled in code (`src/houses.js`) and dressed with CC0 photo textures from [Poly Haven](https://polyhaven.com), in `assets/houses`: [Red Brick 03](https://polyhaven.com/a/red_brick_03), [Weathered Plank Siding](https://polyhaven.com/a/weathered_plank_siding), [White Stucco 02](https://polyhaven.com/a/white_stucco_02) and [Roof Slates 02](https://polyhaven.com/a/roof_slates_02).

Ground textures (asphalt, grass, concrete pavement) from [Poly Haven](https://polyhaven.com), CC0, in `assets/textures`.
