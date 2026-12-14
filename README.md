# Selene Moon Base

A cartoon low-poly 3D moon base game that runs in the browser, built with [Three.js](https://threejs.org/).

**Play it:** https://andres-aguilar-dev.github.io/selene-moon-base/

## How to play

- **Base:** drag to rotate the camera, scroll or pinch to zoom.
- **Travel:** pick a destination (Earth, Mars, Jupiter, Saturn) and launch.
- **Flight:** dodge meteors with the arrow keys or WASD (on-screen arrows on phones), and collect coins, crystals and power-ups.
- **Hangar:** buy and equip rockets with different lives, agility and perks.
- **Shop:** upgrade the magnet, engines and cargo hold.
- **Build:** add a crystal mine, control tower, laboratory, orbital bank and warning radar to the base.
- **Missions:** finish goals for extra credits.

Progress is saved in the browser (localStorage).

## Features

- English and Spanish, switchable with the **EN / ES** button (top right).
- Soft synthesized music and sound effects (Web Audio API), with separate music and master mute buttons. Press **M** to toggle the music.
- FPS counter with the real frame rate and a measured maximum.
- Automatic quality tiers for low-end devices; force one with `?q=low`, `?q=mid` or `?q=high`.

## Run locally

It is a static site with no build step. Serve the folder with any static server, for example:

```bash
npx serve .
```

## Files

- `index.html`: page markup.
- `style.css`: UI styles.
- `game.js`: scene, game logic, audio and translations.

## License

[MIT](LICENSE)
