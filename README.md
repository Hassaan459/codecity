# CodeCity

Type any public GitHub repository and explore it as a 3D city.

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

Choose **Daylight preview** on the landing page or in **View** to compare Day with the original Night scene. Press it again to switch back.

Choose **Drive** in the repository panel to take the coupe through the city. Use WASD or the arrow keys to steer, accelerate, brake and reverse. Space applies the handbrake, R resets the car, and Escape returns to Orbit. Touch controls appear on smaller screens and touch devices.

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
| `src/realism.js` | Ground textures, wet streets, day and night sky reflections, and reflected street lights |
| `src/trees.js` | Realistic trees: bark-textured trunks and limbs carrying cards of photographed leaves near the camera, and pictures of those same trees (baked once at load, with their lighting directions) further away, so tens of thousands of trees stay smooth |
| `src/assets.js` | Loads the downloaded car models, with simple stand-ins for drawing far away |
| `src/outskirts.js` | Plans the river, its islands, the bridge, and suburbs of winding streets, cul-de-sacs and houses |
| `src/roads.js` | Joins every street into one road network of junctions and road pieces, with one or two lanes each way |
| `src/traffic.js` | Drives cars along that network: lanes, turns at junctions and traffic lights |
| `src/drive.js` | Player steering, braking, grip, road and building collisions, and bridge elevation |
| `src/player-car.js` | The original player coupe with steerable wheels and brake lights |
| `src/models.js` | Builds the models: loads the cars, and makes buses, people, boats, clouds, roofs, lamps and signals |
| `src/scene.js` | Renders it all: buildings with photo-textured facades and shader-drawn windows, streets, houses, trees, traffic, pedestrians, day and night skies, bloom and the camera |
| `src/main.js` | The interface: search, legend, file card and view controls |

The GitHub API allows 60 requests an hour without signing in. Each city uses two, and results are cached for the browser session.

## Credits

Car models by [Kenney](https://kenney.nl): [Car Kit](https://kenney.nl/assets/car-kit), CC0 (public domain), in `assets/cars` with its licence.

Trees are built in code (`src/trees.js`) from CC0 photographs, in `assets/trees`:

- Leaves: scanned leaves from [ambientCG](https://ambientcg.com), arranged into leafy twigs and conifer branches in `foliage.webp`: [Leaf Set 001](https://ambientcg.com/view?id=LeafSet001), [Leaf Set 010](https://ambientcg.com/view?id=LeafSet010), [Leaf Set 014](https://ambientcg.com/view?id=LeafSet014), [Leaf Set 016](https://ambientcg.com/view?id=LeafSet016), [Leaf Set 019](https://ambientcg.com/view?id=LeafSet019) and [Leaf Set 024](https://ambientcg.com/view?id=LeafSet024)
- Bark: [Bark Brown 02](https://polyhaven.com/a/bark_brown_02) and [Pine Bark](https://polyhaven.com/a/pine_bark) from [Poly Haven](https://polyhaven.com)

Houses are modelled in code (`src/houses.js`) and dressed with CC0 photo textures from [Poly Haven](https://polyhaven.com), in `assets/houses`: [Red Brick 03](https://polyhaven.com/a/red_brick_03), [Weathered Plank Siding](https://polyhaven.com/a/weathered_plank_siding), [White Stucco 02](https://polyhaven.com/a/white_stucco_02) and [Roof Slates 02](https://polyhaven.com/a/roof_slates_02).

Ground textures in `assets/textures` come from [Poly Haven](https://polyhaven.com/license) (CC0). The 2K WebP base colours use [Grass Ground](https://polyhaven.com/a/grass_ground), [Asphalt 04](https://polyhaven.com/a/asphalt_04) and [Concrete Pavement](https://polyhaven.com/a/concrete_pavement). Each 1K surface map packs the matching OpenGL normal X and Y into red and green and roughness into blue. [Withered Grass](https://polyhaven.com/a/withered_grass), [Brown Mud 03](https://polyhaven.com/a/brown_mud_03) and [Asphalt 02](https://polyhaven.com/a/asphalt_02) supply the 1K dry grass, dirt and crack layers. A generated seamless noise map controls blending, stains and colour variation.

High-resolution ground maps use anisotropic filtering for grazing views. Building facades reuse the credited stucco photograph, and roof and concrete finishes reuse the pavement surface maps. Low keeps the two offset or rotated base samples and noise masks. Medium adds the secondary photos, surface maps and regional colour variation. High and Ultra add fine grain that fades with distance and a second crack direction. Auto drops these layers on its two lowest rungs.
