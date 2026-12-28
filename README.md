# Toofan

A first-person arena shooter that runs in a browser tab. One small farm, 1v1, 2v2 or 3v3, and nearly everything in it can be picked up, thrown, hidden behind, kicked over or blown apart.

![The barn losing a wall to a bomb](docs/bomb.jpg)

## Run it
Needs Node 24 or newer.

```bash
npm install
npm run dev
```

That starts the game server and the page, at http://127.0.0.1:5173. `npm run check` runs every test and rule.

One file is missing on purpose: the player character comes from Mixamo and may not be redistributed as a file. To add it, save three.js's example [`Soldier.glb`](https://github.com/mrdoob/three.js/blob/dev/examples/models/gltf/Soldier.glb) as `assets-src/model/Soldier.glb` and run `npm run assets soldier`.

## How it works
- **Server decides, client predicts.** Both run the same movement and weapon code from `shared/` at 60 ticks a second, so your own actions show up at once and the server corrects only what differs.
- **WebRTC data channels** carry the game over UDP, with WebSocket as a fallback.
- **The map is about 1,500 small pieces.** Destruction is a list of piece numbers, which keeps it cheap to send. Pieces that lose their support fall.
- **Three.js** renders it; Rapier moves loose objects, on the server only.

`CLAUDE.md` has the map of the code and the rules the repository enforces.

## Contributing

Contributions are welcome! To contribute, please open an issue, and it will be resolved the following morning. Issues are handled in the following ways:

- Spam/ill-written issues will be discarded. Please do not contribute these.
- Small bug-fix / easy issues will be automatically implemented in the game.
- Complex issues that require clarification or more detail may receive a response, and you can continue the conversation.
- You can also create meta-issues. These are issues that will be periodically addressed. One example meta-issue is to add new maps; we will add a new map every day but keep the issue open. You do not need to label your issue as a meta-issue, but it does make handling it easier. 

## Credits
- Textures, models and sky: [Poly Haven](https://polyhaven.com), CC0
- Character: Adobe Mixamo
- Approach to enforced rules: [Lauren Tan's pstack](https://github.com/cursor/plugins/tree/main/pstack), MIT
