# 生成式游戏美术资源

这些素材使用内置 `image_gen` 生成，并为 Canvas 使用做了标准化尺寸。

- `terrain-atlas.png` 是 1024×1024 的 4×4 地形图集，单格 256×256。索引和地形名称见 `manifest.json`。
- `tanks-red-sprites.png` 与 `tanks-blue-sprites.png` 是 1024×768 的透明坦克序列帧图集，4 列对应 `idle`、`move`、`fire`、`cooldown`，3 行对应 `light`、`medium`、`heavy`。
- `*-generated.png` 保留了生成器输出的原始尺寸版本。

Canvas 接入时先加载 `/assets/game/terrain-atlas.png`，按 `index % 4` 和 `Math.floor(index / 4)` 取地形格。坦克图集使用 `frame * 256` 作为源 x，单位行乘以 256 作为源 y，再以单位坐标为中心绘制。坦克 PNG 带 alpha 通道，可以直接叠加在迷雾和战术网格上。
