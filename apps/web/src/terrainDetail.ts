import * as THREE from 'three';

/** Uniform shared by every wind-driven material of one battlefield, in seconds. */
export type Clock = { value: number };

/** Tileable value noise on an n-cell lattice. */
function periodic(cells: number, seed: number) {
  const grid = new Float32Array(cells * cells);
  let s = seed;
  for (let i = 0; i < grid.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    grid[i] = s / 4294967296;
  }
  return (u: number, v: number) => {
    const x = u * cells,
      y = v * cells;
    const ix = Math.floor(x),
      iy = Math.floor(y);
    const fx = x - ix,
      fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx),
      sy = fy * fy * (3 - 2 * fy);
    const at = (a: number, b: number) => grid[(b % cells) * cells + (a % cells)];
    const top = at(ix, iy) * (1 - sx) + at(ix + 1, iy) * sx;
    const bottom = at(ix, iy + 1) * (1 - sx) + at(ix + 1, iy + 1) * sx;
    return top * (1 - sy) + bottom * sy;
  };
}

/**
 * One tiling sheet for sand and rock. RG: surface slope, B: grain, A: pebble cover.
 * It adds close-range texture that the 10 px-per-tile map painting cannot hold.
 */
export function detailTexture() {
  const n = 256;
  const layers = [periodic(16, 11), periodic(37, 23), periodic(83, 71)];
  const stones = periodic(29, 97);
  const height = new Float32Array(n * n),
    cover = new Float32Array(n * n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = x / n,
        v = y / n,
        i = y * n + x;
      cover[i] = THREE.MathUtils.smoothstep(stones(u, v), 0.7, 0.82);
      height[i] = layers[0](u, v) * 0.42 + layers[1](u, v) * 0.33 + layers[2](u, v) * 0.25 + cover[i] * 0.42;
    }
  const data = new Uint8Array(n * n * 4);
  const h = (x: number, y: number) => height[((y + n) % n) * n + ((x + n) % n)];
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const byte = (value: number) => THREE.MathUtils.clamp(Math.round(value), 0, 255);
      data[i * 4] = byte(128 + (h(x - 1, y) - h(x + 1, y)) * 340);
      data[i * 4 + 1] = byte(128 + (h(x, y - 1) - h(x, y + 1)) * 340);
      data[i * 4 + 2] = byte(height[i] * 190);
      data[i * 4 + 3] = byte(cover[i] * 255);
    }
  const texture = new THREE.DataTexture(data, n, n);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/** Adds the sheet to a standard material by world position. It fades out before it can shimmer. */
export function addSurfaceDetail(material: THREE.MeshStandardMaterial, sheet: THREE.Texture, rock: boolean) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.detailSheet = { value: sheet };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 detailPosition;')
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\ndetailPosition = (modelMatrix*vec4(transformed,1.)).xyz;',
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D detailSheet;
        varying vec3 detailPosition;
        vec4 sheetDetail;
        float detailFade;`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        ${
          rock
            ? `// Side faces are mapped along the cliff, with the grain stretched into beds.
        vec3 face = abs(normalize(cross(dFdx(detailPosition),dFdy(detailPosition))));
        vec4 topSheet = texture2D(detailSheet,detailPosition.xz*.46);
        vec4 sideSheet = texture2D(detailSheet,vec2((detailPosition.x+detailPosition.z)*.27,detailPosition.y*.95));
        sheetDetail = mix(sideSheet,topSheet,smoothstep(.45,.8,face.y));
        float natural = 1.;`
            : `sheetDetail = texture2D(detailSheet,detailPosition.xz*.37);
        vec4 broad = texture2D(detailSheet,detailPosition.zx*.083+.31);
        sheetDetail = mix(sheetDetail,broad,.3);
        // Asphalt and concrete are neutral grey. Keep pebbles off them.
        float high = max(diffuseColor.r,max(diffuseColor.g,diffuseColor.b));
        float low = min(diffuseColor.r,min(diffuseColor.g,diffuseColor.b));
        float natural = mix(.28,1.,smoothstep(.12,.42,(high-low)/max(high,.001)));`
        }
        detailFade = natural*(1.-smoothstep(38.,105.,length(vViewPosition)));
        float grain = (sheetDetail.b-.37)*${rock ? '1.25' : '1.05'};
        diffuseColor.rgb *= 1.+grain*detailFade;
        ${rock ? '' : 'diffuseColor.rgb = mix(diffuseColor.rgb,diffuseColor.rgb*vec3(.74,.7,.68),sheetDetail.a*.55*detailFade);'}`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        vec2 slopeDetail = (sheetDetail.rg-.502)*${rock ? '1.7' : '1.35'}*detailFade;
        normal = normalize(normal+(viewMatrix*vec4(slopeDetail.x,0.,slopeDetail.y,0.)).xyz);`,
      );
  };
  material.customProgramCacheKey = () => `surface-detail-${rock}`;
}

/** Bend instanced plants with a travelling gust. The sway grows with height, so roots stay put. */
export function addWind(material: THREE.MeshStandardMaterial, clock: Clock, amount: number) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.windClock = clock;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float windClock;')
      .replace(
        '#include <project_vertex>',
        `vec4 mvPosition = vec4(transformed,1.);
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix*mvPosition;
          vec2 root = instanceMatrix[3].xz;
          float gust = .55+.45*sin(windClock*.63-dot(root,vec2(.11,.07)));
          float flutter = sin(windClock*2.3+root.x*1.7+root.y*2.1)+.4*sin(windClock*5.1+root.x*4.+position.y*3.);
          float bend = position.y*position.y*${amount.toFixed(4)}*gust;
          mvPosition.x += bend*(1.1+flutter*.62);
          mvPosition.z += bend*(.35+flutter*.4);
        #endif
        mvPosition = modelViewMatrix*mvPosition;
        gl_Position = projectionMatrix*mvPosition;`,
      );
  };
  material.customProgramCacheKey = () => `wind-${amount}`;
}

/**
 * Water depth over the bed, 4 samples per tile. The shader derives its colour, clarity and foam from it,
 * so the waterline follows the real intersection with the banks.
 */
export function depthTexture(size: number, level: number, height: (x: number, z: number) => number) {
  const scale = 4,
    n = size * scale;
  const data = new Uint8Array(n * n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const depth = level - height((x + 0.5) / scale, (y + 0.5) / scale);
      data[y * n + x] = THREE.MathUtils.clamp(Math.round(128 + depth * 1000), 0, 255);
    }
  const texture = new THREE.DataTexture(data, n, n, THREE.RedFormat);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

export function addWaterSurface(
  material: THREE.MeshStandardMaterial,
  clock: Clock,
  waves: THREE.Texture,
  depth: THREE.Texture,
  size: number,
) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      waterClock: clock,
      waveSheet: { value: waves },
      depthSheet: { value: depth },
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 waterPosition;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nwaterPosition = position.xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float waterClock;
        uniform sampler2D waveSheet;
        uniform sampler2D depthSheet;
        varying vec2 waterPosition;
        // Two crossing swells plus fine chop, all from one height tile.
        float waves(vec2 p){
          return texture2D(waveSheet,p*.17+vec2(.011,.019)*waterClock).r*.5
            + texture2D(waveSheet,p.yx*.23+vec2(-.017,.008)*waterClock).r*.34
            + texture2D(waveSheet,p*.61+vec2(.03,-.022)*waterClock).r*.16;
        }`,
      )
      .replace(
        '#include <map_fragment>',
        `float bed = (texture2D(depthSheet,waterPosition/${size.toFixed(1)}+.5).r-.502)*.255;
        float swell = waves(waterPosition);
        float deep = smoothstep(.0,.062,bed);
        diffuseColor.rgb = mix(vec3(.17,.2,.115),diffuseColor.rgb,deep);
        // Foam laps up and down the bank with the swell.
        float lap = bed-.008+(swell-.5)*.021+.004*sin(waterClock*.9+waterPosition.x+waterPosition.y);
        float foam = (1.-smoothstep(.0,.011,abs(lap)))*smoothstep(.36,.6,swell);
        diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.66,.63,.52),foam*.6);
        diffuseColor.a = mix(.3,.86,deep)+foam*.35;`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `vec2 e = vec2(.09,0.);
        vec2 slope = vec2(swell-waves(waterPosition+e.xy),swell-waves(waterPosition+e.yx));
        normal = normalize(normal+(viewMatrix*vec4(slope.x,0.,slope.y,0.)).xyz*.42);`,
      );
  };
  material.customProgramCacheKey = () => 'swamp-water';
}
