# Mandelbrot Fractal Explorer

A high-performance Mandelbrot set tile generator built with Rust and a web-based visualization tool using Leaflet.js. This project features a custom color palette inspired by the Databy.io aesthetic.

## Project Structure

- **generator/**: Rust Tile Engine.
- **tiles/**: Generated PNG tiles (standard z/x/y structure).
- **index.html**: Leaflet.js Web Viewer.
- **.gitignore**: Git exclusion rules.

## Prerequisites

1. **Rust Toolchain**: Install via rustup.rs
2. **Build Tools**: Ensure build-essential is installed on your Ubuntu machine.

## Generating the Tiles

The generator uses Rayon for data-parallelism, utilizing every core on your CPU.

1. Navigate to the generator folder:
   cd generator

2. Clean previous tiles (Optional):
   rm -rf ../tiles/*

3. Run the high-performance build:
   cargo run --release

*Note: The --release flag is mandatory for performance.*

## Viewing the Fractal

1. Start a local server from the root directory:
   cd fractals/web
   npx http-server -p 8080

2. Open your browser:
   Navigate to http://localhost:8080

## Design & Math
- **Target Location**: Seahorse Valley (x: -0.75, y: 0.1)
- **Color Palette**: Databy.io inspired (#f7941d Orange, #ef4136 Red).
- **Smoothing**: Uses Renormalization logic to ensure smooth color transitions.
- **Tiling**: Follows standard XYZ tile format (256x256 pixels).

## Storage Note
At max_zoom = 8, the script generates 65,536 files. Ensure you have 1GB of free disk space.