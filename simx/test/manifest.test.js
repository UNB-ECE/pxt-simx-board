import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFileSync, spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

import {
    MANIFEST_FILE,
    buildArtifactIdentity,
    canonicalJson,
    collectArtifactFiles,
    computeArtifactDigest,
    sha256Digest,
    validateArtifactIdentity,
    validateRelativeArtifactPath,
    writeArtifactManifest,
} from "../scripts/manifest.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const CLI = path.join(ROOT, "scripts", "build-manifest.mjs")

const TARGET_BUILD = {
    pxtMicrobitCommit: "1".repeat(40),
    pxtMicrobitVersion: "9.1.1",
    pxtCoreCommit: "2".repeat(40),
    pxtCoreVersion: "13.2.4",
    targetConfigDigest: "sha256:" + "3".repeat(64),
    dependencyMode: "private-source",
}
const BUILD = {
    workflow: "build-simx",
    runId: "1234",
    lockfileSha256: "sha256:" + "4".repeat(64),
    nodeMajor: 22,
}

/** Create an isolated temp fixture root. */
function tempRoot(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "simx-manifest-"))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    return dir
}

/** Write a file under a fixture directory, creating parent dirs. */
function writeFixture(root, relative, content, mtimeSeconds) {
    const full = path.join(root, relative)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
    if (mtimeSeconds !== undefined) fs.utimesSync(full, mtimeSeconds, mtimeSeconds)
    return full
}

/** Build a valid manifest from an existing fixture directory. */
function buildFixture(distDir, overrides = {}) {
    return writeArtifactManifest({
        distDir,
        repo: "UNB-ECE/pxt-simx-blixel",
        sourceCommit: "a".repeat(40),
        targetBuild: { ...TARGET_BUILD },
        build: { ...BUILD },
        ...overrides,
    })
}

test("same staged bytes/order/mtime produce the same canonical digest and manifest bytes", (t) => {
    const root = tempRoot(t)
    const dirA = path.join(root, "dist-a")
    const dirB = path.join(root, "dist-b")
    writeFixture(dirA, "index.html", "<!doctype html><title>simx</title>", 1000)
    writeFixture(dirA, "assets/app.js", "console.log('simx')\n", 2000)
    writeFixture(dirA, "assets/app.css", "body{margin:0}\n", 3000)
    // Reverse creation order and use different mtimes with identical bytes.
    writeFixture(dirB, "assets/app.css", "body{margin:0}\n", 9000)
    writeFixture(dirB, "assets/app.js", "console.log('simx')\n", 8000)
    writeFixture(dirB, "index.html", "<!doctype html><title>simx</title>", 7000)
    const first = buildFixture(dirA)
    const second = buildFixture(dirB)
    assert.equal(first.identity.artifactDigest, second.identity.artifactDigest)
    assert.equal(first.manifestText, second.manifestText)
    assert.equal(first.identity.schemaVersion, 1)
    assert.equal(first.identity.sourceRepoPath, "simx")
    assert.equal(first.identity.indexPath, "index.html")
    assert.equal(first.identity.channel, "unb-ece/pxt-unbdev-board")
    assert.equal(first.identity.protocolVersion, 1)
    assert.deepEqual(first.identity.supportedProtocols, [1])
    assert.deepEqual(first.identity.capabilities, ["blixel", "motors"])
    assert.deepEqual(first.identity.targetBuild, TARGET_BUILD)
    assert.deepEqual(first.identity.build, BUILD)
    assert.deepEqual(first.identity.files.map(file => file.path), [
        "assets/app.css", "assets/app.js", "index.html",
    ])
    assert.equal(first.outFile, path.join(dirA, MANIFEST_FILE))
    assert.ok(fs.existsSync(path.join(dirA, MANIFEST_FILE)))
    assert.equal(first.identity.artifactDigest, computeArtifactDigest(first.identity.files))
    // Re-running on a directory that already contains the manifest excludes it
    // from the file set and preserves the digest and bytes.
    const rerun = buildFixture(dirA)
    assert.equal(rerun.identity.artifactDigest, first.identity.artifactDigest)
    assert.equal(rerun.manifestText, first.manifestText)
    assert.equal(rerun.identity.files.some(file => file.path === MANIFEST_FILE), false)
    assert.equal(validateArtifactIdentity(rerun.identity).ok, true)
})

test("a one-byte change changes the file hash, size and canonical digest", (t) => {
    const root = tempRoot(t)
    const dist = path.join(root, "dist")
    writeFixture(dist, "index.html", "abcdef")
    writeFixture(dist, "assets/a.bin", "0123456789")
    const before = buildFixture(dist)
    writeFixture(dist, "assets/a.bin", "0123456780")
    const after = buildFixture(dist)
    assert.notEqual(after.identity.artifactDigest, before.identity.artifactDigest)
    const beforeFile = before.identity.files.find(file => file.path === "assets/a.bin")
    const afterFile = after.identity.files.find(file => file.path === "assets/a.bin")
    assert.notEqual(afterFile.sha256, beforeFile.sha256)
    assert.equal(afterFile.size, beforeFile.size)
    // A size change is also reflected.
    writeFixture(dist, "assets/a.bin", "0123456789!")
    const grown = buildFixture(dist)
    assert.notEqual(grown.identity.artifactDigest, after.identity.artifactDigest)
    assert.equal(grown.identity.files.find(file => file.path === "assets/a.bin").size, 11)
})

test("required identity fields, metadata and digest integrity are validated", (t) => {
    const root = tempRoot(t)
    const dist = path.join(root, "dist")
    writeFixture(dist, "index.html", "<html>fixture</html>")
    writeFixture(dist, "assets/a.js", "asset()")
    const { identity } = buildFixture(dist)
    assert.equal(validateArtifactIdentity(identity).ok, true)
    const clone = () => JSON.parse(JSON.stringify(identity))
    const badCases = []
    for (const key of [
        "schemaVersion", "repo", "sourceCommit", "sourceRepoPath", "indexPath",
        "channel", "protocolVersion", "supportedProtocols", "capabilities",
        "files", "artifactDigest", "targetBuild", "build",
    ]) {
        const value = clone()
        delete value[key]
        badCases.push([`missing ${key}`, value])
    }
    for (const key of Object.keys(TARGET_BUILD)) {
        const value = clone()
        delete value.targetBuild[key]
        badCases.push([`missing targetBuild.${key}`, value])
    }
    for (const key of Object.keys(BUILD)) {
        const value = clone()
        delete value.build[key]
        badCases.push([`missing build.${key}`, value])
    }
    const mutations = [
        ["schemaVersion 2", value => { value.schemaVersion = 2 }],
        ["bad repo", value => { value.repo = "not-a-repo" }],
        ["short sourceCommit", value => { value.sourceCommit = "abc" }],
        ["wrong sourceRepoPath", value => { value.sourceRepoPath = "app" }],
        ["manifest as indexPath", value => { value.indexPath = MANIFEST_FILE }],
        ["wrong channel", value => { value.channel = "other/channel" }],
        ["protocol v2", value => { value.protocolVersion = 2; value.supportedProtocols = [2] }],
        ["supportedProtocols mismatch", value => { value.supportedProtocols = [1, 2] }],
        ["duplicate capabilities", value => { value.capabilities = ["blixel", "blixel"] }],
        ["empty capabilities", value => { value.capabilities = [] }],
        ["unsorted files", value => { value.files.reverse() }],
        ["duplicate files", value => { value.files.push({ ...value.files.at(-1) }) }],
        ["manifest in files", value => { value.files.push({ path: MANIFEST_FILE, size: 1, sha256: "0".repeat(64) }) }],
        ["missing index in files", value => { value.files = value.files.filter(file => file.path !== "index.html"); value.artifactDigest = computeArtifactDigest(value.files) }],
        ["negative size", value => { value.files[0].size = -1 }],
        ["bad file sha", value => { value.files[0].sha256 = "nope" }],
        ["traversal path", value => { value.files[0].path = "../escape"; value.artifactDigest = computeArtifactDigest(value.files) }],
        ["absolute path", value => { value.files[0].path = "/etc/passwd"; value.artifactDigest = computeArtifactDigest(value.files) }],
        ["backslash path", value => { value.files[0].path = "assets\\file.js"; value.artifactDigest = computeArtifactDigest(value.files) }],
        ["artifact digest mismatch", value => { value.artifactDigest = "sha256:" + "f".repeat(64) }],
        ["extra top-level key", value => { value.timestamp = "2026-01-01T00:00:00Z" }],
        ["extra target key", value => { value.targetBuild.extra = true }],
        ["extra build key", value => { value.build.extra = true }],
        ["bad target commit", value => { value.targetBuild.pxtMicrobitCommit = "xyz" }],
        ["bad target config digest", value => { value.targetBuild.targetConfigDigest = "sha256:short" }],
        ["bad dependency mode", value => { value.targetBuild.dependencyMode = "" }],
        ["bad lockfile digest", value => { value.build.lockfileSha256 = "nope" }],
        ["bad nodeMajor", value => { value.build.nodeMajor = 0 }],
        ["missing build workflow", value => { value.build.workflow = "" }],
        ["missing build runId", value => { value.build.runId = "" }],
    ]
    for (const [label, mutate] of mutations) {
        const value = clone()
        mutate(value)
        badCases.push([label, value])
    }
    for (const [label, value] of badCases) {
        const result = validateArtifactIdentity(value)
        assert.equal(result.ok, false, label)
        assert.ok(Array.isArray(result.errors) && result.errors.length > 0, label)
    }
    // Missing required build/target metadata is rejected by the builder too.
    assert.throws(() => buildFixture(dist, { targetBuild: undefined }), /targetBuild/)
    assert.throws(() => buildFixture(dist, { build: undefined }), /build/)
    assert.throws(() => buildFixture(dist, {
        targetBuild: { ...TARGET_BUILD, pxtCoreCommit: undefined },
    }), /invalid artifact identity/)
    assert.throws(() => buildFixture(dist, {
        build: { ...BUILD, workflow: undefined },
    }), /invalid artifact identity/)
    assert.throws(() => buildFixture(dist, { indexPath: "missing.html" }), /missing indexPath/)
})

test("unsafe staged paths and symlinks are rejected", (t) => {
    for (const unsafe of [
        "", "/absolute", "../escape", "a/../b", "a//b", "a/./b", "a\\b",
        "C:/drive", "bad\u0000name", "trailing/",
    ]) {
        assert.equal(validateRelativeArtifactPath(unsafe).ok, false, JSON.stringify(unsafe))
    }
    for (const safe of ["index.html", "assets/index-abc.js", "nested/dir/file.bin"]) {
        assert.equal(validateRelativeArtifactPath(safe).ok, true, safe)
    }
    const root = tempRoot(t)
    const dist = path.join(root, "dist")
    writeFixture(dist, "index.html", "ok")
    const outside = writeFixture(root, "secret.txt", "outside")
    fs.symlinkSync(outside, path.join(dist, "link.txt"))
    assert.throws(() => collectArtifactFiles(dist), /symlink/)
    // Missing index directory/file is rejected before emitting a manifest.
    const empty = path.join(root, "empty")
    fs.mkdirSync(empty)
    assert.throws(() => buildFixture(empty), /missing indexPath|invalid artifact identity/)
})

test("canonical JSON is key-order independent and digest-prefixed", () => {
    assert.equal(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }), '{"a":[2,{"c":4,"d":3}],"b":1}')
    assert.equal(sha256Digest({ a: 1, b: 2 }), sha256Digest({ b: 2, a: 1 }))
    assert.match(sha256Digest("x"), /^sha256:[0-9a-f]{64}$/)
    assert.equal(buildArtifactIdentity, buildArtifactIdentity)
})

test("CLI writes simx-artifact.json beside index and rejects missing metadata", (t) => {
    const root = tempRoot(t)
    const dist = path.join(root, "dist")
    writeFixture(dist, "index.html", "<html>cli</html>")
    writeFixture(dist, "assets/app.js", "app()")
    const config = path.join(root, "targetconfig.json")
    writeFixture(root, "targetconfig.json", JSON.stringify({ packages: { board: { version: "0.5.2" } } }))
    const expectedConfigDigest = sha256Digest(JSON.parse(fs.readFileSync(config, "utf8")))
    const common = [
        CLI,
        "--dist", dist,
        "--repo", "UNB-ECE/pxt-simx-blixel",
        "--source-commit", "b".repeat(40),
        "--pxt-microbit-commit", TARGET_BUILD.pxtMicrobitCommit,
        "--pxt-microbit-version", TARGET_BUILD.pxtMicrobitVersion,
        "--pxt-core-commit", TARGET_BUILD.pxtCoreCommit,
        "--pxt-core-version", TARGET_BUILD.pxtCoreVersion,
        "--target-config", config,
        "--dependency-mode", "private-source",
        "--workflow", "local-test",
        "--run-id", "run-1",
        "--lockfile-sha256", BUILD.lockfileSha256,
        "--node-major", "22",
    ]
    const env = { ...process.env }
    for (const key of Object.keys(env)) {
        if (key.startsWith("SIMX_") || key.startsWith("GITHUB_")) delete env[key]
    }
    const ok = spawnSync(process.execPath, common, { cwd: ROOT, env, encoding: "utf8" })
    assert.equal(ok.status, 0, ok.stderr || ok.stdout)
    const manifestPath = path.join(dist, MANIFEST_FILE)
    assert.ok(fs.existsSync(manifestPath))
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    assert.equal(manifest.targetBuild.targetConfigDigest, expectedConfigDigest)
    assert.equal(manifest.build.lockfileSha256, BUILD.lockfileSha256)
    assert.equal(manifest.files.some(file => file.path === MANIFEST_FILE), false)
    assert.equal(validateArtifactIdentity(manifest).ok, true)
    assert.match(ok.stdout, /artifactDigest sha256:[0-9a-f]{64}/)

    // Missing target metadata fails closed and writes no manifest.
    const distMissing = path.join(root, "dist-missing")
    writeFixture(distMissing, "index.html", "<html>missing</html>")
    const missingTarget = spawnSync(process.execPath, [
        CLI, "--dist", distMissing,
        "--repo", "UNB-ECE/pxt-simx-blixel",
        "--source-commit", "b".repeat(40),
        "--workflow", "local", "--run-id", "1",
        "--lockfile-sha256", BUILD.lockfileSha256,
    ], { cwd: ROOT, env, encoding: "utf8" })
    assert.notEqual(missingTarget.status, 0)
    assert.match(missingTarget.stderr, /missing required target build metadata/)
    assert.equal(fs.existsSync(path.join(distMissing, MANIFEST_FILE)), false)

    // Missing build provenance fails closed too.
    const missingBuild = spawnSync(process.execPath, [
        CLI, "--dist", distMissing,
        "--repo", "UNB-ECE/pxt-simx-blixel",
        "--source-commit", "b".repeat(40),
        "--pxt-microbit-commit", TARGET_BUILD.pxtMicrobitCommit,
        "--pxt-microbit-version", TARGET_BUILD.pxtMicrobitVersion,
        "--pxt-core-commit", TARGET_BUILD.pxtCoreCommit,
        "--pxt-core-version", TARGET_BUILD.pxtCoreVersion,
        "--target-config", config,
        "--dependency-mode", "private-source",
        "--lockfile-sha256", BUILD.lockfileSha256,
    ], { cwd: ROOT, env, encoding: "utf8" })
    assert.notEqual(missingBuild.status, 0)
    assert.match(missingBuild.stderr, /missing required build metadata/)
})
