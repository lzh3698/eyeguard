(function () {
  const params = new URLSearchParams(location.search);
  const bug = params.get('bug') ?? '';
  const canvas = document.getElementById('scene');
  const ctx = canvas.getContext('2d');
  const hud = document.getElementById('hud');
  const badge = document.getElementById('bug-badge');
  const W = canvas.width;
  const H = canvas.height;
  const ASPECT = W / H;
  const SPEED = 4;

  const cameraBase = { x: 0, y: 2.4, z: 7.2, fov: 55, near: 0.1, far: 100 };
  const camera = bug === 'camera'
    ? { ...cameraBase, y: -3.5, z: 0.02, fov: 2, valid: false, visible: false }
    : { ...cameraBase, valid: true, visible: true };

  const NAVMESH = {
    nodes: [
      { id: 'n0', x: 0, z: 0 },
      { id: 'n1', x: 0, z: -2 },
      { id: 'n2', x: 2, z: -1 },
      { id: 'n3', x: 2, z: 2 },
      { id: 'n4', x: -2, z: 2 },
      { id: 'n5', x: -2, z: -1 },
    ],
    edges: [
      ['n0', 'n1'],
      ['n1', 'n2'],
      ['n2', 'n3'],
      ['n3', 'n4'],
      ['n4', 'n5'],
      ['n5', 'n0'],
      ['n0', 'n2'],
    ],
    floor_y: 0,
  };

  const player = {
    x: bug === 'navmesh-off' ? 0.8 : 0,
    y: 0,
    z: bug === 'navmesh-off' ? 0.8 : 0,
    visible: bug !== 'camera',
    animation: 'idle',
    rotation: 0,
  };
  let falling = false;
  const keys = new Set();
  const TRACKED_KEYS = new Set([
    'KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  ]);

  const JOINTS = {
    root: [0, 0, 0],
    pelvis: [0, 0.55, 0],
    chest: [0, 1.05, 0],
    neck: [0, 1.35, 0],
    head: [0, 1.65, 0],
    shoulderL: [-0.45, 1.28, 0],
    elbowL: [-0.78, 0.98, 0.05],
    handL: [-0.95, 0.72, 0.1],
    shoulderR: [0.45, 1.28, 0],
    elbowR: [0.78, 0.98, 0.05],
    handR: [0.95, 0.72, 0.1],
    hipL: [-0.22, 0.5, 0],
    kneeL: [-0.25, 0.26, 0.04],
    footL: [-0.26, 0.03, 0.12],
    hipR: [0.22, 0.5, 0],
    kneeR: [0.25, 0.26, 0.04],
    footR: [0.26, 0.03, 0.12],
  };
  const BONES = [
    ['root', 'pelvis'],
    ['pelvis', 'chest'],
    ['chest', 'neck'],
    ['neck', 'head'],
    ['chest', 'shoulderL'],
    ['shoulderL', 'elbowL'],
    ['elbowL', 'handL'],
    ['chest', 'shoulderR'],
    ['shoulderR', 'elbowR'],
    ['elbowR', 'handR'],
    ['pelvis', 'hipL'],
    ['hipL', 'kneeL'],
    ['kneeL', 'footL'],
    ['pelvis', 'hipR'],
    ['hipR', 'kneeR'],
    ['kneeR', 'footR'],
  ];

  const missingBone = bug === 'bone' ? ['armR'] : [];
  const mounted = missingBone.length === 0;
  const materialBroken = bug === 'material';
  const missingMaterials = materialBroken ? ['trim', 'visor'] : [];
  const loadedMaterials = materialBroken ? ['armor'] : ['armor', 'trim', 'visor'];
  const playerVisible = bug !== 'camera';

  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function normalize(v) {
    const len = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / len, v[1] / len, v[2] / len];
  }

  function buildProjector() {
    const eye = [camera.x, camera.y, camera.z];
    const target = [0, 1.1, 0];
    const forward = normalize(sub(target, eye));
    const right = normalize(cross(forward, [0, 1, 0]));
    const up = cross(right, forward);
    const focal = 1 / Math.tan((camera.fov * Math.PI) / 360);
    return function project(point) {
      const d = sub(point, eye);
      const cz = dot(d, forward);
      if (cz <= camera.near) return null;
      const cx = dot(d, right);
      const cy = dot(d, up);
      return {
        x: W / 2 + ((cx * focal) / cz) * (H / 2) * ASPECT,
        y: H / 2 - ((cy * focal) / cz) * (H / 2),
      };
    };
  }

  const project = buildProjector();

  function line(a, b, color, width) {
    const pa = project(a);
    const pb = project(b);
    if (!pa || !pb) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.stroke();
  }

  function disc(point, radius, color) {
    const p = project(point);
    if (!p) return;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawBackdrop() {
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#243244');
    sky.addColorStop(0.55, '#38506a');
    sky.addColorStop(1, '#22303d');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = 'rgba(140, 180, 210, 0.16)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 6; i += 1) {
      const y = H * 0.55 + i * 22;
      ctx.beginPath();
      ctx.moveTo(W * 0.1, y);
      ctx.lineTo(W * 0.9, y);
      ctx.stroke();
    }

    ctx.fillStyle = '#314b4a';
    ctx.beginPath();
    ctx.ellipse(W / 2, H * 0.87, W * 0.34, H * 0.1, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(126, 196, 180, 0.35)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function drawNavmesh() {
    const byId = new Map(NAVMESH.nodes.map((node) => [node.id, node]));
    for (const [fromId, toId] of NAVMESH.edges) {
      const from = byId.get(fromId);
      const to = byId.get(toId);
      const blocked = bug === 'navmesh-wall'
        && Math.max(from.x, to.x) > 1.5
        && Math.max(from.z, to.z) > 0;
      line([from.x, 0.01, from.z], [to.x, 0.01, to.z],
        blocked ? 'rgba(255, 63, 164, 0.35)' : 'rgba(126, 196, 180, 0.32)', 2);
    }
    for (const node of NAVMESH.nodes) {
      if (bug === 'navmesh-hole' && Math.abs(node.x) < 0.2 && Math.abs(node.z + 1) < 0.2) {
        disc([node.x, 0.02, node.z], 10, 'rgba(255, 63, 164, 0.45)');
      }
      disc([node.x, 0.02, node.z], 5, 'rgba(126, 196, 180, 0.85)');
      const p = project([node.x, 0.12, node.z]);
      if (p) {
        ctx.fillStyle = 'rgba(200, 230, 230, 0.75)';
        ctx.font = '10px "Segoe UI", sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(node.id, p.x + 7, p.y - 5);
      }
    }
  }

  function drawCharacter() {
    if (!playerVisible) return;
    const J = {};
    for (const [key, point] of Object.entries(JOINTS)) {
      J[key] = [point[0] + player.x, point[1] + player.y, point[2] + player.z];
    }
    const armor = '#7d8fa8';
    const stone = '#9aabbf';
    const skin = '#c9d4de';
    const trimColor = materialBroken ? '#ff3fa4' : '#d9a441';
    const visorColor = materialBroken ? '#ff3fa4' : '#6fd0c3';

    line(J.root, J.pelvis, armor, 16);
    line(J.pelvis, J.chest, armor, 20);
    line(J.chest, J.neck, stone, 9);
    disc(J.head, 24, skin);
    if (!materialBroken) {
      disc([player.x, 1.67 + player.y, player.z + 0.12], 16, '#8fa2b5');
    }

    line(J.pelvis, [player.x, 0.57 + player.y, player.z], trimColor, 7);
    line([-0.44 + player.x, 1.28 + player.y, player.z + 0.02], [0.44 + player.x, 1.28 + player.y, player.z + 0.02], trimColor, 5);
    line([-0.2 + player.x, 1.72 + player.y, player.z + 0.16], [0.2 + player.x, 1.72 + player.y, player.z + 0.16], visorColor, 4);

    line(J.chest, J.shoulderL, armor, 9);
    line(J.shoulderL, J.elbowL, stone, 7);
    line(J.elbowL, J.handL, stone, 6);
    disc(J.handL, 5, skin);

    if (bug !== 'bone') {
      line(J.chest, J.shoulderR, armor, 9);
      line(J.shoulderR, J.elbowR, stone, 7);
      line(J.elbowR, J.handR, stone, 6);
      disc(J.handR, 5, skin);
    } else {
      const stump = project(J.shoulderR);
      if (stump) {
        ctx.strokeStyle = '#ff3fa4';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(stump.x, stump.y, 14, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    line(J.pelvis, J.hipL, armor, 9);
    line(J.hipL, J.kneeL, stone, 8);
    line(J.kneeL, J.footL, stone, 7);
    line(J.pelvis, J.hipR, armor, 9);
    line(J.hipR, J.kneeR, stone, 8);
    line(J.kneeR, J.footR, stone, 7);

    if (materialBroken) {
      const p = project([0.62 + player.x, 1.48 + player.y, 0.1 + player.z]);
      if (p) {
        ctx.strokeStyle = '#ff3fa4';
        ctx.lineWidth = 2;
        ctx.strokeRect(p.x - 18, p.y - 12, 36, 24);
      }
    }
  }

  function drawCameraWarning() {
    if (playerVisible) return;
    ctx.fillStyle = 'rgba(15, 20, 26, 0.82)';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#ff3fa4';
    ctx.lineWidth = 4;
    ctx.strokeRect(28, 28, W - 56, H - 56);
    ctx.fillStyle = '#ff9bc8';
    ctx.font = 'bold 30px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('CAMERA LOST', W / 2, H / 2 - 6);
    ctx.font = '16px "Segoe UI", sans-serif';
    ctx.fillText('camera.valid = false', W / 2, H / 2 + 30);
  }

  function drawHud() {
    ctx.fillStyle = 'rgba(16, 22, 28, 0.55)';
    ctx.fillRect(14, 14, 236, 92);
    ctx.fillStyle = '#d8e6ee';
    ctx.font = '14px "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('相机 fov ' + camera.fov + '° · z ' + camera.z, 26, 40);
    ctx.fillText('骨骼 ' + (mounted ? 16 : 14) + ' 根 · 材质 ' + loadedMaterials.length, 26, 62);
    ctx.fillText('位置 (' + player.x.toFixed(2) + ', ' + player.y.toFixed(2) + ', ' + player.z.toFixed(2) + ')', 26, 84);
  }

  const probe = {
    scene: { name: 'crystal-golem', dimension: '3d', bug: bug || 'none' },
    player: {
      x: player.x,
      y: player.y,
      z: player.z,
      visible: playerVisible,
      animation: player.animation,
      rotation: player.rotation,
    },
    camera: {
      x: camera.x,
      y: camera.y,
      z: camera.z,
      fov: camera.fov,
      near: camera.near,
      far: camera.far,
      valid: camera.valid,
      visible: camera.visible,
    },
    skeleton: {
      root: 'root',
      mounted,
      boneCount: mounted ? 16 : 14,
      missing: missingBone,
      poseValid: mounted,
      bones: Object.keys(JOINTS),
    },
    materials: {
      status: materialBroken ? 'missing' : 'ready',
      loaded: loadedMaterials,
      missing: missingMaterials,
      drawCalls: loadedMaterials.length,
    },
    navmesh: {
      nodes: NAVMESH.nodes,
      edges: NAVMESH.edges,
      floor_y: NAVMESH.floor_y,
    },
    render: { frames: 0, fps: 0, triangles: 486, resolution: [W, H] },
  };
  window.__EYEGUARD_PROBE__ = probe;

  function refreshProbe() {
    probe.player.x = Math.round(player.x * 1000) / 1000;
    probe.player.y = Math.round(player.y * 1000) / 1000;
    probe.player.z = Math.round(player.z * 1000) / 1000;
    probe.player.animation = player.animation;
    probe.player.rotation = player.rotation;
    probe.render.frames += 1;
    hud.textContent =
      '相机 ' + (camera.valid ? '就绪' : '异常') +
      ' · 骨骼 ' + (mounted ? '完整' : '缺失 ' + missingBone.join(',')) +
      ' · 材质 ' + (materialBroken ? '缺失 ' + missingMaterials.join(',') : '就绪') +
      ' · 节点 n0-n5';
  }

  let lastFrame = 0;
  let fps = 0;
  function update(dt) {
    if (falling) {
      player.y = Math.max(-8, player.y - 3.2 * dt);
      player.animation = 'falling';
      return;
    }
    let vx = 0;
    let vz = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) vz -= 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) vz += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) vx -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) vx += 1;
    const moving = vx !== 0 || vz !== 0;
    if (moving) {
      const length = Math.hypot(vx, vz);
      vx /= length;
      vz /= length;
      let nx = player.x + vx * SPEED * dt;
      let nz = player.z + vz * SPEED * dt;
      if (bug === 'navmesh-wall' && nx > 1.5 && player.z <= 0 && nz > 0) {
        nz = player.z;
      }
      player.x = nx;
      player.z = nz;
      player.rotation = Math.atan2(vx, vz);
      if (bug === 'navmesh-hole' && Math.hypot(player.x, player.z + 1) < 0.5) {
        falling = true;
      }
    }
    player.animation = moving ? 'run' : 'idle';
  }

  function render(dt) {
    drawBackdrop();
    drawNavmesh();
    drawCharacter();
    drawCameraWarning();
    drawHud();
    if (dt > 0) {
      fps = fps === 0 ? 1 / dt : fps * 0.9 + (1 / dt) * 0.1;
      probe.render.fps = Math.round(fps);
    }
    refreshProbe();
  }

  function frame(now) {
    const dt = lastFrame === 0 ? 0 : Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;
    update(dt);
    render(dt);
    requestAnimationFrame(frame);
  }

  window.addEventListener('keydown', (event) => {
    if (!TRACKED_KEYS.has(event.code)) return;
    keys.add(event.code);
    event.preventDefault();
  });
  window.addEventListener('keyup', (event) => {
    if (!TRACKED_KEYS.has(event.code)) return;
    keys.delete(event.code);
    event.preventDefault();
  });
  window.addEventListener('blur', () => keys.clear());

  refreshProbe();
  requestAnimationFrame(frame);

  if (bug) {
    badge.hidden = false;
    badge.textContent = '注入 bug：' + bug;
  }
})();
