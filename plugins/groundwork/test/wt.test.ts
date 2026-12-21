import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { gcInBackground, worktreeCreateHook, worktreeRemoveHook } from "../lib/isolation/hooks.ts";
import { gitDirOf, listTrees, placeOf, readLease, Refusal } from "../lib/isolation/place.ts";
import { createTree, gc, removeTarget, treeState } from "../lib/isolation/worktrees.ts";
import { runCheck } from "../lib/gate/check.ts";
import type { Config } from "../lib/types.ts";
import { PLUGIN, linkProject, tmpDir } from "./helpers.ts";

const DAY_MS = 86_400_000;
const OLD = new Date(Date.now() - 10 * DAY_MS).toISOString();

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, GIT_AUTHOR_DATE: OLD, GIT_COMMITTER_DATE: OLD } }).trim();

/** A repo pushed to a bare origin whose default branch is main, with `cfg` as its groundwork config and `files` committed. */
function repoWith(cfg: Config, files: Record<string, string> = {}): string {
  const root = tmpDir();
  const repo = path.join(root, "repo");
  git(root, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(root, "init", "-q", "-b", "main", "repo");
  for (const [rel, text] of Object.entries({ ".gitignore": ".env.local\nconfig/\nnode_modules\n.claude/\n.TODO\n", ...files })) write(repo, rel, text);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "remote", "add", "origin", path.join(root, "origin.git"));
  git(repo, "push", "-q", "-u", "origin", "main");
  git(repo, "remote", "set-head", "origin", "main");
  linkProject(repo, cfg, `p-${path.basename(root)}`);
  return fs.realpathSync(repo);
}

function write(dir: string, rel: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

/** Makes a tree look untouched for `days`: its folder and the git dir files idle time is read from. */
function age(tree: string, days: number): void {
  const then = new Date(Date.now() - days * DAY_MS);
  const gitDir = gitDirOf(tree)!;
  for (const p of [tree, ...["wt.json", "index", "HEAD"].map((f) => path.join(gitDir, f))]) if (fs.existsSync(p)) fs.utimesSync(p, then, then);
}

const BELOW_OUTGOING_PORTS = 32000;

/** A range of ports nothing is bound to on any address, so a bound port in the test is only the one it binds. */
async function portRange(size: number): Promise<number> {
  const free = (port: number) =>
    new Promise<boolean>((resolve) => {
      const probe = net.createServer();
      probe.once("error", () => resolve(false));
      probe.listen({ port, exclusive: true }, () => probe.close(() => resolve(true)));
    });
  for (;;) {
    const from = 20000 + Math.floor(Math.random() * (BELOW_OUTGOING_PORTS - 20000 - size));
    let all = true;
    for (let p = from; p < from + size && all; p++) all = await free(p);
    if (all) return from;
  }
}

const hasBranch = (repo: string, branch: string) => spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: repo }).status === 0;

const commit = (tree: string, file: string) => {
  write(tree, file, file);
  git(tree, "add", file);
  git(tree, "commit", "-q", "-m", file);
};

test("new makes the tree from origin's default branch on a branch of its name, copies the copy files and records its lease", async () => {
  const repo = repoWith({ worktrees: { copy: [".env.local", "config/dev.env", "absent.env"] } });
  write(repo, ".env.local", "A=1\n");
  write(repo, "config/dev.env", "B=2\n");
  const place = placeOf(repo);

  const tree = await createTree(place, "feat-a", { quiet: true });
  assert.deepEqual({ ...tree, path: path.relative(repo, tree.path) }, { name: "feat-a", path: ".claude/worktrees/feat-a", branch: "feat-a", base: "origin/main", port: null });
  assert.equal(git(tree.path, "branch", "--show-current"), "feat-a");
  assert.equal(fs.readFileSync(path.join(tree.path, "config/dev.env"), "utf8"), "B=2\n");
  assert.equal(fs.readFileSync(path.join(tree.path, ".env.local"), "utf8"), "A=1\n");
  assert.equal(git(tree.path, "status", "--porcelain"), "", "wt.json sits in the git dir, so the tree is clean");
  assert.deepEqual({ ...readLease(tree.path), created: undefined }, { name: "feat-a", base: "origin/main", port: null, created: undefined });

  const detached = await createTree(place, "look", { detach: true, quiet: true });
  assert.equal(detached.branch, null);
  assert.equal(git(detached.path, "branch", "--show-current"), "");
  await assert.rejects(createTree(place, "feat-a", { quiet: true }), (e) => e instanceof Refusal && /already exists/.test(e.message));
  await assert.rejects(createTree(place, "../escape", { quiet: true }), /not a worktree name/);
});

test("two worktrees lease different port blocks, a block with a bound port is skipped, and with none free new refuses and leaves nothing", async () => {
  const from = await portRange(12);
  const repo = repoWith({ worktrees: { ports: { env: "E2E_PORT", from, step: 3, blocks: 4 } } });
  const place = placeOf(repo);
  const bound = net.createServer();
  await new Promise<void>((resolve) => bound.listen({ port: from + 3 * 2 + 1, host: "127.0.0.1" }, resolve));
  try {
    const [a, b] = await Promise.all([createTree(place, "a", { quiet: true }), createTree(place, "b", { quiet: true })]);
    assert.deepEqual([a.port, b.port].sort(), [from, from + 3]);
    const c = await createTree(place, "c", { quiet: true });
    assert.equal(c.port, from + 3 * 3, "the third block has a bound port");
    assert.equal(readLease(c.path)?.port, c.port);

    await assert.rejects(createTree(place, "d", { quiet: true }), /all 4 port blocks .* are held or bound/);
    assert.equal(fs.existsSync(path.join(place.dir, "d")), false);
    assert.equal(hasBranch(repo, "d"), false);
  } finally {
    bound.close();
  }
});

test("list states each tree's dirty, unpushed and merged state; merged defaults to the base", async () => {
  const repo = repoWith({ worktrees: { ports: { from: await portRange(20), step: 10, blocks: 2 } } });
  const place = placeOf(repo);
  const fresh = await createTree(place, "fresh", { quiet: true });
  const busy = await createTree(place, "busy", { quiet: true });
  commit(busy.path, "work.txt");
  write(busy.path, "scratch.txt", "x");

  const byName = Object.fromEntries(listTrees(place).map((t) => [t.name, { ...treeState(place, t), port: t.lease?.port }]));
  assert.deepEqual({ ...byName.fresh, idleDays: undefined }, { dirty: false, unpushed: 0, merged: true, idleDays: undefined, port: fresh.port });
  assert.deepEqual({ ...byName.busy, idleDays: undefined, port: undefined }, { dirty: true, unpushed: 1, merged: false, idleDays: undefined, port: undefined });
});

test("rm refuses dirty or unpushed work without --force; a branch holding the only copy of a commit is kept, a stray folder removed", async () => {
  const repo = repoWith({});
  const place = placeOf(repo);
  const clean = await createTree(place, "clean", { quiet: true });
  const work = await createTree(place, "work", { quiet: true });
  write(work.path, "new.txt", "x");

  assert.throws(() => removeTarget(place, "work", false), (e) => e instanceof Refusal && /uncommitted changes; commit and push them, or groundwork wt rm work --force/.test(e.message));
  commit(work.path, "new.txt");
  assert.throws(() => removeTarget(place, work.path, false), /1 commit\(s\) on no remote/);
  assert.deepEqual(removeTarget(place, work.path, true), { path: work.path, unregistered: false, keptBranch: { branch: "work", commits: 1 } });
  assert.equal(hasBranch(repo, "work"), true);

  assert.equal(removeTarget(place, "clean", false).keptBranch, null);
  assert.equal(fs.existsSync(clean.path), false);
  assert.equal(hasBranch(repo, "clean"), false, "a branch with nothing of its own goes with the tree");

  fs.mkdirSync(path.join(place.dir, "crashed"), { recursive: true });
  assert.equal(removeTarget(place, "crashed", false).unregistered, true);
  assert.throws(() => removeTarget(place, "nothing", false), /no worktree at .*groundwork wt list/);
});

test("gc removes merged and idle trees and strays, never dirty, unpushed, locked or in-use work, and skips while another gc holds the lock", async () => {
  const repo = repoWith({ worktrees: { idleDays: 3 } });
  const place = placeOf(repo);
  const merged = await createTree(place, "merged", { quiet: true });
  const idle = await createTree(place, "idle", { quiet: true });
  commit(idle.path, "pushed.txt");
  git(idle.path, "push", "-q", "origin", "idle");
  const dirty = await createTree(place, "dirty", { quiet: true });
  write(dirty.path, "x.txt", "x");
  const unpushed = await createTree(place, "unpushed", { quiet: true });
  commit(unpushed.path, "mine.txt");
  const locked = await createTree(place, "locked", { quiet: true });
  git(repo, "worktree", "lock", locked.path);
  const occupied = await createTree(place, "occupied", { quiet: true });
  const young = await createTree(place, "young", { quiet: true });
  fs.mkdirSync(path.join(place.dir, "stray"));
  for (const t of [merged, dirty, unpushed, locked, occupied]) age(t.path, 1);
  age(idle.path, 4);
  age(dirty.path, 4);
  age(unpushed.path, 4);
  const resident = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { cwd: occupied.path, stdio: "ignore" });
  try {
    const dry = await gc(place, { dryRun: true });
    assert.notEqual(dry, "held");
    assert.equal(fs.existsSync(merged.path), true, "a dry run removes nothing");

    const report = await gc(place);
    assert.notEqual(report, "held");
    if (report === "held") return;
    assert.deepEqual(report.removed, [
      { name: "idle", why: "idle 4.0d" },
      { name: "merged", why: "merged" },
    ]);
    assert.deepEqual(report.kept.map((k) => k.name), ["dirty", "unpushed"]);
    assert.deepEqual(report.inUse.sort(), ["locked", "occupied"]);
    assert.deepEqual(report.strayFolders, ["stray"]);
    assert.deepEqual(listTrees(place).map((t) => t.name).sort(), ["dirty", "locked", "occupied", "unpushed", "young"]);
    assert.equal(hasBranch(repo, "unpushed"), true);
    assert.equal(hasBranch(repo, "idle"), false, "its commit is on origin");

    fs.writeFileSync(path.join(place.dir, ".gc.lock"), String(process.pid));
    assert.equal(await gc(place), "held");
  } finally {
    resident.kill();
  }
});

test("sharedDeps builds one cache per lockfile with commands.install, hard-links it into each tree, and gc drops unused old caches", async () => {
  const root = tmpDir();
  const runs = path.join(root, "installs.log");
  const install = [process.execPath, "-e", `const fs=require("fs");fs.appendFileSync(${JSON.stringify(runs)},fs.readdirSync(".").sort().join(",")+"\\n");fs.mkdirSync("node_modules/fake",{recursive:true});fs.writeFileSync("node_modules/fake/index.js","1")`];
  const repo = repoWith({ commands: { install }, worktrees: { sharedDeps: true } }, { "package.json": "{}", "package-lock.json": '{"v":1}', "src/app.ts": "" });
  const place = placeOf(repo);

  const a = await createTree(place, "a", { quiet: true });
  const b = await createTree(place, "b", { quiet: true });
  assert.deepEqual(fs.readFileSync(runs, "utf8").trim().split("\n"), ["package-lock.json,package.json"], "installed once, from only the manifest and lockfile");
  const [cache] = fs.readdirSync(path.join(place.dir, ".deps"));
  const inode = (p: string) => fs.statSync(p).ino;
  assert.equal(inode(path.join(a.path, "node_modules/fake/index.js")), inode(path.join(place.dir, ".deps", cache, "node_modules/fake/index.js")));
  assert.equal(inode(path.join(b.path, "node_modules/fake/index.js")), inode(path.join(a.path, "node_modules/fake/index.js")));

  const then = new Date(Date.now() - 2 * DAY_MS);
  fs.mkdirSync(path.join(place.dir, ".deps", "oldkey"));
  fs.mkdirSync(path.join(place.dir, ".deps", "newkey"));
  for (const key of [cache, "oldkey"]) fs.utimesSync(path.join(place.dir, ".deps", key), then, then);
  const report = await gc(place);
  assert.deepEqual(report !== "held" && report.depsCaches, ["oldkey"]);

  const noInstall = repoWith({ worktrees: { sharedDeps: true } });
  await assert.rejects(createTree(placeOf(noInstall), "x", { quiet: true }), /sharedDeps needs commands.install/);
  assert.equal(fs.existsSync(path.join(noInstall, ".claude/worktrees/x")), false);
});

test("after the tree's lockfile changes, wt deps relinks node_modules from the cache for the new lockfile, and leaves a current tree alone", async () => {
  const root = tmpDir();
  const runs = path.join(root, "installs.log");
  const install = [process.execPath, "-e", `const fs=require("fs");const lock=fs.readFileSync("package-lock.json","utf8");fs.appendFileSync(${JSON.stringify(runs)},lock+"\\n");fs.mkdirSync("node_modules/fake",{recursive:true});fs.writeFileSync("node_modules/fake/lock",lock)`];
  const repo = repoWith({ commands: { install }, worktrees: { sharedDeps: true } }, { "package.json": "{}", "package-lock.json": '{"v":1}' });
  const tree = await createTree(placeOf(repo), "a", { quiet: true });
  const deps = (...args: string[]) => spawnSync(process.execPath, [path.join(PLUGIN, "bin/groundwork.mjs"), "wt", "deps", ...args], { cwd: tree.path, encoding: "utf8" });

  const current = deps();
  assert.equal(current.status, 0, current.stderr);
  assert.match(current.stdout, /current/);

  write(tree.path, "package-lock.json", '{"v":2}');
  git(tree.path, "commit", "-qam", "a merge brings a new lockfile");
  const relinked = deps();
  assert.equal(relinked.status, 0, relinked.stderr);
  assert.match(relinked.stdout, /relinked/);
  assert.equal(fs.readFileSync(path.join(tree.path, "node_modules/fake/lock"), "utf8"), '{"v":2}');
  assert.equal(git(tree.path, "status", "--porcelain"), "", "relinking leaves the tree clean");

  assert.match(deps("a").stdout, /current/, "named from anywhere in the repo");
  assert.deepEqual(fs.readFileSync(runs, "utf8").trim().split("\n"), ['{"v":1}', '{"v":2}'], "one install per lockfile");
});

test("a gate check in a tree whose lockfile changed relinks its node_modules before any step runs", async () => {
  const install = [process.execPath, "-e", `const fs=require("fs");fs.mkdirSync("node_modules/fake",{recursive:true});fs.writeFileSync("node_modules/fake/lock",fs.readFileSync("package-lock.json"))`];
  const cfg: Config = { commands: { install }, worktrees: { sharedDeps: true } };
  const repo = repoWith(cfg, { "package.json": "{}", "package-lock.json": '{"v":1}' });
  const tree = await createTree(placeOf(repo), "a", { quiet: true });
  write(tree.path, "package-lock.json", '{"v":2}');
  git(tree.path, "commit", "-qam", "a merge brings a new lockfile");

  await runCheck(tree.path, cfg, { base: "main", baseRef: "main", steps: [], output: "stderr" });
  assert.equal(fs.readFileSync(path.join(tree.path, "node_modules/fake/lock"), "utf8"), '{"v":2}');
});

test("wt deps relinks a sharedDeps tree whose lease predates the deps record", async () => {
  const install = [process.execPath, "-e", `const fs=require("fs");fs.mkdirSync("node_modules/fake",{recursive:true});fs.writeFileSync("node_modules/fake/lock",fs.readFileSync("package-lock.json"))`];
  const repo = repoWith({ commands: { install }, worktrees: { sharedDeps: true } }, { "package.json": "{}", "package-lock.json": '{"v":1}' });
  const tree = await createTree(placeOf(repo), "a", { quiet: true });
  const { deps: _, ...legacy } = readLease(tree.path)!;
  fs.writeFileSync(path.join(gitDirOf(tree.path)!, "wt.json"), JSON.stringify(legacy));
  fs.rmSync(path.join(tree.path, "node_modules"), { recursive: true });

  const r = spawnSync(process.execPath, [path.join(PLUGIN, "bin/groundwork.mjs"), "wt", "deps"], { cwd: tree.path, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(tree.path, "node_modules/fake/lock"), "utf8"), '{"v":1}');
  assert.match(spawnSync(process.execPath, [path.join(PLUGIN, "bin/groundwork.mjs"), "wt", "deps"], { cwd: tree.path, encoding: "utf8" }).stdout, /current/);
});

test("the CLI prints the new path last, --json the tree, and exits 1 on a refusal and 2 on bad arguments", () => {
  const repo = repoWith({ worktrees: { base: "origin/main" } });
  const cli = (...args: string[]) => spawnSync(process.execPath, [path.join(PLUGIN, "bin/groundwork.mjs"), "wt", ...args], { cwd: repo, encoding: "utf8" });

  const made = cli("new", "one");
  assert.equal(made.status, 0, made.stderr);
  assert.equal(made.stdout.trim().split("\n").at(-1), path.join(repo, ".claude/worktrees/one"));
  const json = JSON.parse(cli("new", "two", "--branch", "topic", "--json").stdout);
  assert.deepEqual(json, { name: "two", path: path.join(repo, ".claude/worktrees/two"), branch: "topic", base: "origin/main", port: null });

  const again = cli("new", "one");
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already exists; reuse it, or groundwork wt rm one first/);
  assert.equal(cli("port", "one").status, 1, "no ports configured, so no port");
  assert.equal(cli("new").status, 2);
  assert.equal(cli("gc", "--no-such-flag").status, 2);
  assert.match(cli("rm", "--help").stdout, /groundwork wt rm <name\|path> \[--force\]/);
});

test("the session hooks create quietly and return the path, remove through rm's refusals, and gc starts only where worktrees are configured", async () => {
  const repo = repoWith({ worktrees: {} });
  const made = await worktreeCreateHook({ name: "agent-1", cwd: repo });
  assert.equal(made, path.join(repo, ".claude/worktrees/agent-1"));
  write(made, "unsaved.txt", "x");
  assert.throws(() => worktreeRemoveHook({ worktree_path: made, cwd: made }), /uncommitted changes/);
  fs.rmSync(path.join(made, "unsaved.txt"));
  assert.equal(worktreeRemoveHook({ worktree_path: made, cwd: repo }).path, made);
  assert.equal(fs.existsSync(made), false);

  assert.equal(gcInBackground(repoWith({})), false);
  assert.equal(gcInBackground(repoWith({ worktrees: { sessionHooks: false } })), false, "sessionHooks false keeps gc out of session start");
});

test("list --json carries each tree's git lock and its reason", async () => {
  const repo = repoWith({ worktrees: {} });
  const place = placeOf(repo);
  const kept = await createTree(place, "todo-42", { quiet: true });
  await createTree(place, "free", { quiet: true });
  execFileSync("git", ["worktree", "lock", "--reason", "devpipe todo 42", kept.path], { cwd: repo });
  const [node, cli] = [process.execPath, path.join(PLUGIN, "bin/groundwork.mjs")];
  const rows = JSON.parse(execFileSync(node, [cli, "wt", "list", "--json"], { cwd: repo, encoding: "utf8" })) as { name: string; locked: boolean; lockReason: string | null }[];
  assert.deepEqual(rows.map((r) => [r.name, r.locked, r.lockReason]).sort(), [["free", false, null], ["todo-42", true, "devpipe todo 42"]]);
});

test("new waits for the worktree lock another tool holds with flock on worktrees.addLock", { skip: spawnSync("flock", ["--version"]).status !== 0 }, async () => {
  const repo = repoWith({ worktrees: { addLock: ".git/pipeline-worktree.lock" } });
  const lock = path.join(repo, ".git/pipeline-worktree.lock");
  const holder = spawn("flock", [lock, "sleep", "0.4"]);
  await new Promise((r) => setTimeout(r, 100));
  const started = Date.now();
  await createTree(placeOf(repo), "after-lock", { quiet: true });
  holder.kill();
  assert.ok(Date.now() - started >= 200, "the add waited for the other tool's lock");
});

test("a repo with no remote: its own main is the base, a fresh tree goes without --force, work not in main is kept, and gc collects merged trees", async () => {
  const root = tmpDir();
  git(root, "init", "-q", "-b", "main", "repo");
  const repo = fs.realpathSync(path.join(root, "repo"));
  write(repo, ".gitignore", ".claude/\n.TODO\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  linkProject(repo, {}, `p-${path.basename(root)}`);
  const place = placeOf(repo);

  const fresh = await createTree(place, "fresh", { quiet: true });
  assert.equal(removeTarget(place, "fresh", false).keptBranch, null, "nothing of its own, so it goes like a tree whose work is pushed");
  assert.equal(fs.existsSync(fresh.path), false);

  const work = await createTree(place, "work", { quiet: true });
  write(work.path, "new.txt", "x");
  git(work.path, "add", "new.txt");
  git(work.path, "commit", "-q", "-m", "work");
  assert.throws(() => removeTarget(place, "work", false), /1 commit\(s\) in none of main; commit them and merge them into the base/);

  git(repo, "merge", "-q", "--no-ff", "-m", "merge work", "work");
  age(work.path, 10);
  const report = await gc(place);
  assert.ok(report !== "held" && report.removed.some((r) => r.name === "work" && r.why === "merged"), JSON.stringify(report));
});
