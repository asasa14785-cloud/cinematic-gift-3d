# Interactive Sketchfab 3D Experience

تجربة سينمائية تفاعلية ثلاثية الأبعاد مبنية على **React + Vite + Three.js** (واجهة عربية RTL).
The project renders a stylized cinema/museum scene with downloadable-free GLB models, audio and video,
plus an interactive narration layer (guest name, subtitles, placards and prompts).

## Features

- Three.js renderer with GLB scene models (`cinema`, `museum`, `plane`, `walkman`, `boards`).
- Progressive loading screen with Arabic labels.
- Interactive elements: subtitles, place labels, info cards, and prompts.
- Guest personalization via `public/config.json` or `?name=` query param.
- Tailwind CSS v4 styling with RTL layout.
- Single-file build option via `vite-plugin-singlefile`.

## Getting started

```bash
npm install
npm run dev
```

Open the printed local URL in your browser.

### Build

```bash
npm run build
npm run preview
```

## Project structure

```
index.html
public/
  config.json          # guest name and runtime config
  media/               # video.mp4, message.wav
  models/              # cinema.glb, museum.glb, plane.glb, walkman.glb, boards.glb
src/
  main.tsx             # app entry
  App.tsx              # UI overlay + experience bootstrap
  index.css            # Tailwind entry and base styles
  engine/Experience.ts # Three.js scene, interaction and timeline
  engine/art.ts        # procedural art / material helpers
  utils/cn.ts          # class name helper
```

## Configuration

`public/config.json`:

```json
{
  "guestName": "..."
}
```

You can override the guest name with `?name=YourName` in the URL.

## Tech stack

- React 19, TypeScript 5.9
- Vite 7
- Three.js 0.187, three-mesh-bvh
- Tailwind CSS 4
- meshoptimizer, gltf-transform (assets tooling)

## License

Add a license of your choice before distributing the bundled media assets.
