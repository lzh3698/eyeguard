const CONTRACT = 'eyeguard.probe-bridge/1';
const VERSION = '1.0.0';
const MARKER = Object.freeze({ contract: CONTRACT, engine: 'three', version: VERSION });

function finite(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function resolve(value) {
  return typeof value === 'function' ? value() : value;
}

function readSize(renderer) {
  if (!renderer) return undefined;
  if (typeof renderer.getSize === 'function') {
    const size = renderer.getSize();
    if (size) return [finite(size.width ?? size.x), finite(size.height ?? size.y)];
  }
  if (renderer.domElement) {
    return [finite(renderer.domElement.width), finite(renderer.domElement.height)];
  }
  return undefined;
}

export function createThreeProbe(options = {}) {
  const { scene, camera, renderer, player, sceneName, dimension = '3d', navmesh } = options;
  if (!scene) throw new Error('Three.js 探针需要传入 scene');

  function collect() {
    let meshes = 0;
    let visibleMeshes = 0;
    let skeleton = { root: null, mounted: false, boneCount: 0, missing: [] };
    const loaded = [];
    const missing = [];

    const processObject = (object) => {
      if (!object) return;
      if (object.isMesh) {
        meshes += 1;
        if (object.visible !== false) visibleMeshes += 1;
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
          if (!material) {
            missing.push(object.name || '<unnamed>');
          } else if (loaded.length < 64) {
            loaded.push(material.name || material.uuid || 'material');
          }
        }
      }
      if (!skeleton.mounted && object.isSkinnedMesh && object.skeleton) {
        const bones = object.skeleton.bones ?? [];
        skeleton = {
          root: bones[0]?.name ?? object.name ?? null,
          mounted: bones.length > 0,
          boneCount: bones.length,
          missing: [],
        };
      }
    };

    if (typeof scene.traverse === 'function') {
      scene.traverse(processObject);
    } else {
      const visit = (object) => {
        processObject(object);
        for (const child of object?.children ?? []) visit(child);
      };
      visit(scene);
    }

    return { meshes, visibleMeshes, skeleton, loaded, missing };
  }

  function snapshot() {
    const collected = collect();
    const target = resolve(player);
    const position = target?.position ?? target ?? {};
    const cameraPosition = camera?.position ?? {};
    const renderInfo = renderer?.info?.render ?? {};
    const resolution = readSize(renderer);
    const extra = resolve(options.extra);
    const navmeshValue = resolve(navmesh);

    return {
      ...(extra && typeof extra === 'object' ? extra : {}),
      eyeguard_bridge: MARKER,
      scene: {
        name: sceneName ?? scene.name ?? 'three-scene',
        dimension,
      },
      player: {
        x: finite(position.x),
        y: finite(position.y),
        z: finite(position.z),
        visible: Boolean(target) && target.visible !== false,
      },
      camera: {
        x: finite(cameraPosition.x),
        y: finite(cameraPosition.y),
        z: finite(cameraPosition.z),
        fov: finite(camera?.fov),
        near: finite(camera?.near),
        far: finite(camera?.far),
        valid: Boolean(camera),
        visible: Boolean(camera) && camera.visible !== false,
      },
      skeleton: collected.skeleton,
      materials: {
        status: collected.missing.length > 0 ? 'missing' : 'ready',
        loaded: collected.loaded,
        missing: collected.missing,
        drawCalls: finite(renderInfo.calls, collected.meshes),
      },
      render: {
        frames: finite(renderInfo.frame ?? options.frames),
        fps: finite(options.fps),
        triangles: finite(renderInfo.triangles),
        meshes: collected.meshes,
        visibleMeshes: collected.visibleMeshes,
        ...(resolution ? { resolution } : {}),
      },
      ...(navmeshValue ? { navmesh: navmeshValue } : {}),
    };
  }

  function install(target = globalThis) {
    const probe = () => snapshot();
    target.__EYEGUARD_PROBE__ = probe;
    return {
      contract: CONTRACT,
      engine: 'three',
      snapshot,
      uninstall() {
        if (target.__EYEGUARD_PROBE__ === probe) delete target.__EYEGUARD_PROBE__;
      },
    };
  }

  return { contract: CONTRACT, engine: 'three', snapshot, install };
}

export default createThreeProbe;
