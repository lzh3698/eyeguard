#!/usr/bin/env node
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const dataDir = path.resolve(process.cwd(), 'data');
const dataFile = path.join(dataDir, 'tasks.json');
const bug = process.env.BUG ?? '';

async function loadTasks() {
  try {
    return JSON.parse(await readFile(dataFile, 'utf8'));
  } catch {
    return [];
  }
}

async function saveTasks(tasks) {
  await mkdir(dataDir, { recursive: true });
  await writeFile(dataFile, `${JSON.stringify(tasks, null, 2)}\n`, 'utf8');
}

function stateOf(tasks) {
  if (tasks.length === 0) return 'empty';
  return tasks.every((task) => task.done) ? 'complete' : 'open';
}

function emitState(tasks) {
  console.log(JSON.stringify({ state: stateOf(tasks) }));
}

const rawArgs = process.argv.slice(2);
const jsonMode = rawArgs.includes('--json');
const args = rawArgs.filter((arg) => arg !== '--json');
const command = args[0] ?? 'help';

if (bug === 'crash') {
  console.error('fatal: simulated crash');
  process.exit(1);
}

if (command === 'reset') {
  await rm(dataFile, { force: true });
  if (jsonMode) {
    console.log(JSON.stringify({ state: 'empty' }));
    process.exit(0);
  }
  console.log('reset: tasks cleared');
  process.exit(0);
}

if (command === 'add') {
  const title = args.slice(1).join(' ').trim();
  if (!title) {
    console.error('usage: task-cli add <title>');
    process.exit(2);
  }
  const tasks = await loadTasks();
  const task = { id: tasks.length + 1, title, done: false };
  tasks.push(task);
  if (bug === 'no-write') {
    console.log(`created task ${task.id}: ${task.title} (simulated, not persisted)`);
    process.exit(0);
  }
  await saveTasks(tasks);
  if (jsonMode) {
    const state = bug === 'state-lie' ? 'complete' : stateOf(tasks);
    console.log(JSON.stringify({ state }));
    process.exit(0);
  }
  console.log(`created task ${task.id}: ${task.title}`);
  process.exit(0);
}

if (command === 'list') {
  const tasks = await loadTasks();
  for (const task of tasks) {
    console.log(`${task.done ? '[done]' : '[todo]'} ${task.id}: ${task.title}`);
  }
  const open = tasks.filter((task) => !task.done).length;
  console.log(`total=${tasks.length} open=${open}`);
  process.exit(0);
}

if (command === 'done') {
  const id = Number(args[1]);
  const tasks = await loadTasks();
  const task = tasks.find((item) => item.id === id);
  if (!task) {
    console.error(`task not found: ${args[1] ?? ''}`);
    process.exit(3);
  }
  if (task.done) {
    if (jsonMode) {
      emitState(tasks);
      process.exit(0);
    }
    console.log(`task ${id} already done`);
    process.exit(0);
  }
  task.done = true;
  await saveTasks(tasks);
  if (jsonMode) {
    emitState(tasks);
    process.exit(0);
  }
  console.log(`completed task ${id}`);
  process.exit(0);
}

console.error(`unknown command: ${command}`);
process.exit(2);
