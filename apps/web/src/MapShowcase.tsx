import { ArenaEngine } from '@tankscript/engine';
import { useEffect, useRef, useState } from 'react';
import { BattleScene3D, type SceneView } from './battleScene3D';
import './styles/map-showcase.css';

function frame(scene: BattleScene3D, view: SceneView) {
  scene.resize();
  scene.overview(view);
}

export default function MapShowcase() {
  const params = new URLSearchParams(window.location.search);
  const [view, setView] = useState<SceneView>(params.get('view') === 'top' ? 'top' : 'tilted');
  const [clean, setClean] = useState(params.get('clean') === '1');
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<BattleScene3D | null>(null);
  const currentView = useRef(view);

  function reset(next: SceneView) {
    currentView.current = next;
    setView(next);
    if (scene.current) frame(scene.current, next);
  }

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let observer: ResizeObserver | undefined;
    // Wait out StrictMode's trial mount before allocating the battlefield and its renderer.
    const start = requestAnimationFrame(() => {
      const state = new ArenaEngine().state;
      try {
        scene.current = new BattleScene3D(el, {
          units: state.units,
          nodes: state.resourceNodes.map((node) => ({ ...node, progress: Math.abs(node.captureProgress) })),
          bases: Object.values(state.bases),
          terrain: state.terrain,
          recentAttacks: state.recentAttacks,
          projectiles: state.projectiles,
          vision: 'all',
          tick: state.tick,
          view: currentView.current,
        });
      } catch (error) {
        console.error(error);
        el.textContent = '无法初始化三维地图，请检查 WebGL 和硬件加速设置。';
        return;
      }
      frame(scene.current, currentView.current);
      observer = new ResizeObserver(() => {
        if (scene.current) frame(scene.current, currentView.current);
      });
      observer.observe(el);
    });
    const toggle = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key.toLowerCase() === 'h') setClean((hidden) => !hidden);
      if (event.key === 'Escape') setClean(false);
    };
    window.addEventListener('keydown', toggle);
    return () => {
      window.removeEventListener('keydown', toggle);
      cancelAnimationFrame(start);
      observer?.disconnect();
      scene.current?.dispose();
      scene.current = null;
    };
  }, []);

  return (
    <main className="map-showcase">
      {!clean && (
        <header>
          <a href="?preview=models&panel=terrain" aria-label="返回地形道具检视台">
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M9 4l-6 6 6 6M3 10h14" />
            </svg>
            检视台
          </a>
          <h1>战场全景</h1>
          <span>拖动平移　/　滚轮缩放</span>
          <nav aria-label="地图视角">
            <button type="button" aria-pressed={view === 'tilted'} onClick={() => reset('tilted')}>
              斜俯视
            </button>
            <button type="button" aria-pressed={view === 'top'} onClick={() => reset('top')}>
              正顶视
            </button>
            <button type="button" onClick={() => reset(view)}>
              复位
            </button>
            <button
              type="button"
              aria-label="隐藏工具栏"
              title="隐藏工具栏 · 双击地图或按 H 恢复"
              onClick={() => setClean(true)}
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M2 2l16 16M7.5 4.3Q14 2.8 19 10q-1.4 2.2-3.5 3.7M4.5 6.3Q2.4 7.8 1 10q5 7.2 11.5 5.7M8 8a2.8 2.8 0 0 0 4 4" />
              </svg>
            </button>
          </nav>
        </header>
      )}
      <section aria-label="实战地图全景" onDoubleClick={() => setClean((hidden) => !hidden)}>
        <div className="battle-canvas-3d-host" ref={host} />
      </section>
    </main>
  );
}
