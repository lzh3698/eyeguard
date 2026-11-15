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

  const cameraBase = { x: 0, y: 2.4, z: 7.2, fov: 55, near: 0.1, far: 100 };
  const camera = bug === 'camera'
    ? { ...cameraBase, y: -3.5, z: 0.02, fov: 2, valid: false, visible: false }
    : { ...cameraBase, valid: true, visible: true };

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

  function drawCharacter() {
    if (!playerVisible) return;
    const armor = '#7d8fa8';
    const stone = '#9aabbf';
    const skin = '#c9d4de';
    const trimColor = materialBroken ? '#ff3fa4' : '#d9a441';
    const visorColor = materialBroken ? '#ff3fa4' : '#6fd0c3';

    line(JOINTS.root, JOINTS.pelvis, armor, 16);
    line(JOINTS.pelvis, JOINTS.chest, armor, 20);
    line(JOINTS.chest, JOINTS.neck, stone, 9);
    disc(JOINTS.head, 24, skin);
    if (!materialBroken) {
      disc([0, 1.67, 0.12], 16, '#8fa2b5');
    }

    line(JOINTS.pelvis, [0, 0.57, 0], trimColor, 7);
    line([-0.44, 1.28, 0.02], [0.44, 1.28, 0.02], trimColor, 5);
    line([-0.2, 1.72, 0.16], [0.2, 1.72, 0.16], visorColor, 4);

    line(JOINTS.chest, JOINTS.shoulderL, armor, 9);
    line(JOINTS.shoulderL, JOINTS.elbowL, stone, 7);
    line(JOINTS.elbowL, JOINTS.handL, stone, 6);
    disc(JOINTS.handL, 5, skin);

    if (bug !== 'bone') {
      line(JOINTS.chest, JOINTS.shoulderR, armor, 9);
      line(JOINTS.shoulderR, JOINTS.elbowR, stone, 7);
      line(JOINTS.elbowR, JOINTS.handR, stone, 6);
      disc(JOINTS.handR, 5, skin);
    } else {
      const stump = project(JOINTS.shoulderR);
      if (stump) {
        ctx.strokeStyle = '#ff3fa4';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(stump.x, stump.y, 14, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    line(JOINTS.pelvis, JOINTS.hipL, armor, 9);
    line(JOINTS.hipL, JOINTS.kneeL, stone, 8);
    line(JOINTS.kneeL, JOINTS.footL, stone, 7);
    line(JOINTS.pelvis, JOINTS.hipR, armor, 9);
    line(JOINTS.hipR, JOINTS.kneeR, stone, 8);
    line(JOINTS.kneeR, JOINTS.footR, stone, 7);

    if (materialBroken) {
      const p = project([0.62, 1.48, 0.1]);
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
    ctx.fillRect(14, 14, 208, 70);
    ctx.fillStyle = '#d8e6ee';
    ctx.font = '14px "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('相机 fov ' + camera.fov + '° · z ' + camera.z, 26, 40);
    ctx.fillText('骨骼 ' + (mounted ? 16 : 14) + ' 根 · 材质 ' + loadedMaterials.length, 26, 62);
  }

  drawBackdrop();
  drawCharacter();
  drawCameraWarning();
  drawHud();

  const probe = {
    scene: { name: 'crystal-golem', dimension: '3d', bug: bug || 'none' },
    player: {
      x: 0,
      y: 0,
      z: 0,
      visible: playerVisible,
      animation: 'idle',
      rotation: 0,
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
    render: { frames: 1, fps: 0, triangles: 486, resolution: [W, H] },
  };
  window.__EYEGUARD_PROBE__ = probe;

  hud.textContent =
    '相机 ' + (camera.valid ? '就绪' : '异常') +
    ' · 骨骼 ' + (mounted ? '完整' : '缺失 ' + missingBone.join(',')) +
    ' · 材质 ' + (materialBroken ? '缺失 ' + missingMaterials.join(',') : '就绪');
  if (bug) {
    badge.hidden = false;
    badge.textContent = '注入 bug：' + bug;
  }
})();
