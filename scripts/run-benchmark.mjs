// E-101 分域缺陷基准执行器：按清单复制基准工程、应用确定性缺陷注入/文件补丁、
// 实际执行 eyeguard run，读取真实运行结果作为观测交给 src/benchmark/engine 统计与门禁。
import { spawnSync } from 'node:child_process';
import { access, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist', 'cli', 'index.js');
const manifestModule = await import(pathToFileURL(path.join(root, 'dist', 'benchmark', 'manifest.js')).href);
const engineModule = await import(pathToFileURL(path.join(root, 'dist', 'benchmark', 'engine.js')).href);
const { parseBenchmarkManifestText, applyBenchmarkInjections, applyBenchmarkFilePatches } = manifestModule;
const { evaluateBenchmark } = engineModule;

function parseArgs(argv) {
  const args = {
    manifest: path.join(root, 'benchmarks', 'seeded-defects.yaml'),
    out: path.join(root, '.tmp', 'benchmark', 'benchmark-report.json'),
    keep: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--manifest') args.manifest = path.resolve(root, argv[++index]);
    else if (arg === '--out') args.out = path.resolve(root, argv[++index]);
    else if (arg === '--keep') args.keep = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('用法：node scripts/run-benchmark.mjs [--manifest <path>] [--out <path>] [--keep]');
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return args;
}

async function exists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function copyProject(sourceDir, targetDir) {
  await rm(targetDir, { recursive: true, force: true });
  await mkdir(path.dirname(targetDir), { recursive: true });
  const ignoredSegments = new Set(['node_modules', '.git', '.tmp', 'dist', 'reports']);
  const ignoredEyeguard = new Set(['runs', 'soak', 'cache', 'spec', 'spec-keys', 'review-exceptions', 'perf-baselines']);
  await cp(sourceDir, targetDir, {
    recursive: true,
    filter: (source) => {
      const relative = path.relative(sourceDir, source).replace(/\\/g, '/');
      if (!relative) return true;
      const segments = relative.split('/');
      if (segments.some((segment) => ignoredSegments.has(segment))) return false;
      if (segments[0] === '.eyeguard' && segments.length >= 2 && ignoredEyeguard.has(segments[1])) return false;
      return true;
    },
  });
}

async function runVariant(manifestCase, variant, workRoot) {
  const sourceRel = variant.source ?? manifestCase.source;
  const sourceConfig = path.join(root, sourceRel);
  const sourceDir = path.dirname(sourceConfig);
  const workDir = path.join(workRoot, `${manifestCase.id}-${variant.id}`);
  // sourceDir 是配置所在目录；若源配置是复用的示例配置，则以其所在项目目录为基准工程。
  const targetDir = workDir;
  await copyProject(sourceDir, targetDir);
  const configPath = path.join(targetDir, 'eyeguard.yaml');
  const rawText = await readFile(sourceConfig, 'utf8');
  const document = applyBenchmarkInjections(parseYaml(rawText), variant.inject ?? []);
  const project = `bench-${manifestCase.id}-${variant.id}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
  document.project = project;
  await writeFile(configPath, stringifyYaml(document), 'utf8');
  for (const patch of variant.filePatches ?? []) {
    const target = path.resolve(targetDir, patch.path);
    if (!target.startsWith(`${path.resolve(targetDir)}${path.sep}`)) {
      throw new Error(`文件补丁越出基准工程目录：${patch.path}`);
    }
    const original = await readFile(target, 'utf8');
    const patched = applyBenchmarkFilePatches(original, [patch]);
    if (patched === original) throw new Error(`文件补丁未产生变化：${patch.path}`);
    await writeFile(target, patched, 'utf8');
  }
  const proc = spawnSync(process.execPath, [cli, 'run', project, '--config', configPath], {
    cwd: root,
    encoding: 'utf8',
    timeout: 240000,
    windowsHide: true,
    env: { ...process.env, ...(variant.env ?? {}) },
  });
  const runsDir = path.join(targetDir, '.eyeguard', 'runs');
  let runDir;
  if (await exists(runsDir)) {
    const entries = await readdir(runsDir, { withFileTypes: true });
    const dirs = entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(runsDir, entry.name));
    for (const dir of dirs) {
      if (await exists(path.join(dir, 'result.json'))) runDir = dir;
    }
  }
  const outputTail = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`.trim().slice(-1200);
  if (!runDir) {
    return {
      caseId: manifestCase.id,
      variantId: variant.id,
      status: proc.error || proc.status === null ? 'blocked' : 'error',
      reason: `未生成运行结果（exit=${proc.status ?? 'null'}${proc.error ? `, ${proc.error.message}` : ''}）：${outputTail}`,
    };
  }
  let result;
  try {
    result = JSON.parse(await readFile(path.join(runDir, 'result.json'), 'utf8'));
  } catch (error) {
    return {
      caseId: manifestCase.id,
      variantId: variant.id,
      status: 'error',
      reason: `result.json 不可解析：${error.message}`,
    };
  }
  const missingRefs = [];
  const artifacts = [];
  for (const [key, value] of Object.entries(result.artifacts ?? {})) {
    if (typeof value !== 'string' || !value) continue;
    const artifactPath = path.resolve(runDir, value);
    if (await exists(artifactPath)) artifacts.push(value);
    else missingRefs.push(`artifact:${key}=${value}`);
  }
  const scenes = [];
  for (const scene of result.scenes ?? []) {
    const checks = [];
    for (const check of scene.checks ?? []) {
      checks.push({ id: check.id, description: check.description ?? '', status: check.status });
      if (check.status === 'fail' && !check.detail && !check.expr && check.evaluated !== true) {
        missingRefs.push(`check:${scene.name}/${check.id}`);
      }
    }
    scenes.push({
      name: scene.name,
      verdict: scene.verdict,
      ...(scene.error ? { error: scene.error } : {}),
      checks,
    });
  }
  return {
    caseId: manifestCase.id,
    variantId: variant.id,
    status: 'executed',
    runId: result.runId,
    verdict: result.verdict,
    scenes,
    evidence: {
      resultJson: await exists(path.join(runDir, 'result.json')),
      reportMarkdown: await exists(path.join(runDir, 'report.md')),
      reportHtml: await exists(path.join(runDir, 'report.html')),
      artifacts,
      missingRefs,
    },
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const manifestText = await readFile(args.manifest, 'utf8');
  const manifest = parseBenchmarkManifestText(manifestText);
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const workRoot = path.join(root, '.tmp', 'benchmark', `work-${stamp}`);
  const observations = [];
  try {
    for (const manifestCase of manifest.cases) {
      for (const variant of manifestCase.variants) {
        let observation;
        try {
          observation = await runVariant(manifestCase, variant, workRoot);
        } catch (error) {
          observation = {
            caseId: manifestCase.id,
            variantId: variant.id,
            status: 'error',
            reason: `执行异常：${error.message}`,
          };
        }
        observations.push(observation);
        const label = `${manifestCase.id}/${variant.id}`.padEnd(28);
        const detail = observation.status === 'executed'
          ? `verdict=${observation.verdict}`
          : `${observation.status}：${(observation.reason ?? '').slice(0, 160)}`;
        console.log(`${label} ${manifestCase.domain.padEnd(10)} ${observation.status.padEnd(8)} ${detail}`);
      }
    }
    const report = evaluateBenchmark(manifest, observations);
    await mkdir(path.dirname(args.out), { recursive: true });
    await writeFile(args.out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    console.log('');
    for (const note of report.notes) console.log(note);
    console.log(`门禁：${report.gate.passed ? '通过' : '未通过'}${report.gate.reasons.length > 0 ? `（${report.gate.reasons.join('；')}）` : ''}`);
    console.log(`报告：${path.relative(root, args.out).replace(/\\/g, '/')}`);
    process.exitCode = report.gate.passed ? 0 : 1;
  } finally {
    if (!args.keep) await rm(workRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`基准执行失败：${error.stack ?? error.message}`);
  process.exitCode = 2;
});
