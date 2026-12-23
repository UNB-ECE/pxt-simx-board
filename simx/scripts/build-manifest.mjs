#!/usr/bin/env node
// Feature #1079 — CLI wrapper that builds and writes the deterministic
// `simx-artifact.json` beside the staged SimX `index.html`.
//
// Local invocation (from `simx/`):
//   npm run build
//   npm run build:manifest -- \
//     --repo UNB-ECE/pxt-simx-blixel \
//     --source-commit "$(git rev-parse HEAD)" \
//     --pxt-microbit-commit <40-hex> --pxt-microbit-version 9.1.1 \
//     --pxt-core-commit <40-hex> --pxt-core-version 13.2.4 \
//     --target-config ../../pxt-microbit/targetconfig.json \
//     --dependency-mode private-source \
//     --workflow local --run-id local
//
// Required target/build metadata may also be supplied through environment
// variables (GITHUB_REPOSITORY/GITHUB_SHA/GITHUB_WORKFLOW/GITHUB_RUN_ID and
// SIMX_TARGET_*) or a --target-metadata JSON fixture. Missing metadata and
// unsafe paths fail the command instead of emitting an unverifiable manifest.

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
    DEFAULT_CAPABILITIES,
    DEFAULT_CHANNEL,
    DEFAULT_PROTOCOL_VERSION,
    MANIFEST_FILE,
    buildArtifactIdentity,
    canonicalJson,
    sha256Digest,
    sha256Hex,
    writeArtifactManifest,
} from "./manifest.mjs"

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(SCRIPT_DIR, "..")

/** Parse `--key value` / `--key=value` CLI arguments into a plain map. */
function parseArgs(argv) {
    const parsed = {}
    for (let index = 0; index < argv.length; index += 1) {
        const token = argv[index]
        if (token === "--help" || token === "-h") {
            parsed.help = true
            continue
        }
        if (!token.startsWith("--")) throw new Error(`unexpected argument: ${token}`)
        const equals = token.indexOf("=")
        if (equals >= 0) {
            parsed[token.slice(2, equals)] = token.slice(equals + 1)
            continue
        }
        const key = token.slice(2)
        const value = argv[index + 1]
        if (value === undefined || value.startsWith("--")) {
            throw new Error(`missing value for --${key}`)
        }
        parsed[key] = value
        index += 1
    }
    return parsed
}

/** Try to read the current commit from the git checkout containing simx/. */
function gitHeadCommit() {
    try {
        return execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: APP_DIR,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
        }).trim()
    } catch {
        return undefined
    }
}

/** Read and parse a JSON file with a descriptive error on failure. */
function readJsonFile(file, label) {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"))
    } catch (error) {
        throw new Error(`${label} could not be read as JSON (${file}): ${error.message}`)
    }
}

/** Pick the first non-empty CLI, environment or file value. */
function pick(...values) {
    for (const value of values) {
        if (value !== undefined && value !== null && String(value).trim() !== "") {
            return String(value).trim()
        }
    }
    return undefined
}

/** Resolve target build metadata from flags/env/target-metadata file. */
function resolveTargetBuild(args, env) {
    let source = {}
    if (args["target-metadata"]) {
        const parsed = readJsonFile(path.resolve(args["target-metadata"]), "target metadata")
        source = parsed && parsed.targetBuild ? parsed.targetBuild : parsed || {}
    }
    const target = {
        pxtMicrobitCommit: pick(args["pxt-microbit-commit"], env.SIMX_TARGET_PXT_MICROBIT_COMMIT, source.pxtMicrobitCommit),
        pxtMicrobitVersion: pick(args["pxt-microbit-version"], env.SIMX_TARGET_PXT_MICROBIT_VERSION, source.pxtMicrobitVersion),
        pxtCoreCommit: pick(args["pxt-core-commit"], env.SIMX_TARGET_PXT_CORE_COMMIT, source.pxtCoreCommit),
        pxtCoreVersion: pick(args["pxt-core-version"], env.SIMX_TARGET_PXT_CORE_VERSION, source.pxtCoreVersion),
        targetConfigDigest: pick(source.targetConfigDigest),
        dependencyMode: pick(args["dependency-mode"], env.SIMX_TARGET_DEPENDENCY_MODE, source.dependencyMode),
    }
    const configPath = args["target-config"] || env.SIMX_TARGET_CONFIG
    let computedConfigDigest
    if (configPath) {
        const config = readJsonFile(path.resolve(configPath), "target config")
        computedConfigDigest = sha256Digest(config)
    }
    const explicitConfigDigest = pick(args["target-config-digest"], env.SIMX_TARGET_CONFIG_DIGEST)
    if (computedConfigDigest && explicitConfigDigest && computedConfigDigest !== explicitConfigDigest) {
        throw new Error("targetConfigDigest does not match the supplied --target-config content")
    }
    target.targetConfigDigest = computedConfigDigest || explicitConfigDigest || target.targetConfigDigest
    const missing = [
        ["pxtMicrobitCommit", target.pxtMicrobitCommit],
        ["pxtMicrobitVersion", target.pxtMicrobitVersion],
        ["pxtCoreCommit", target.pxtCoreCommit],
        ["pxtCoreVersion", target.pxtCoreVersion],
        ["targetConfigDigest", target.targetConfigDigest],
        ["dependencyMode", target.dependencyMode],
    ].filter(([, value]) => !value).map(([key]) => key)
    if (missing.length) {
        throw new Error(`missing required target build metadata: ${missing.join(", ")}`)
    }
    return target
}

/** Resolve build provenance metadata from flags/env/current toolchain. */
function resolveBuild(args, env) {
    const workflow = pick(args.workflow, env.GITHUB_WORKFLOW, env.SIMX_BUILD_WORKFLOW)
    const runId = pick(args["run-id"], env.GITHUB_RUN_ID, env.SIMX_BUILD_RUN_ID)
    if (!workflow) throw new Error("missing required build metadata: workflow")
    if (!runId) throw new Error("missing required build metadata: runId")
    let lockfileSha256 = pick(args["lockfile-sha256"])
    if (!lockfileSha256) {
        const lockfile = path.resolve(args.lockfile || path.join(APP_DIR, "package-lock.json"))
        if (!fs.existsSync(lockfile)) {
            throw new Error(`missing required build metadata: lockfile (${lockfile})`)
        }
        lockfileSha256 = `sha256:${sha256Hex(fs.readFileSync(lockfile))}`
    }
    const nodeMajor = pick(args["node-major"], env.SIMX_BUILD_NODE_MAJOR, process.versions.node.split(".")[0])
    if (!nodeMajor) throw new Error("missing required build metadata: nodeMajor")
    return { workflow, runId, lockfileSha256, nodeMajor }
}

/** Print the CLI usage summary. */
function usage() {
    return [
        "Usage: node scripts/build-manifest.mjs --dist <dir> [options]",
        "",
        "Required metadata (flags, env or --target-metadata fixture):",
        "  --repo <owner/name>                 default: GITHUB_REPOSITORY or UNB-ECE/pxt-simx-blixel",
        "  --source-commit <40-hex>            default: GITHUB_SHA or git HEAD",
        "  --pxt-microbit-commit/-version      target build identity",
        "  --pxt-core-commit/-version          framework build identity",
        "  --target-config <file> or --target-config-digest <sha256:...>",
        "  --dependency-mode <mode>",
        "  --workflow <name> --run-id <id>     build provenance",
        "",
        "Other options: --index index.html --out <file> --lockfile <path>",
        "  --capabilities a,b --protocol 1 --node-major 22",
    ].join("\n")
}

/** Run the CLI entry point. */
function main() {
    const args = parseArgs(process.argv.slice(2))
    if (args.help) {
        console.log(usage())
        return
    }
    const env = process.env
    const distDir = path.resolve(args.dist || path.join(APP_DIR, "dist"))
    const outFile = path.resolve(args.out || path.join(distDir, MANIFEST_FILE))
    const repo = pick(args.repo, env.GITHUB_REPOSITORY, "UNB-ECE/pxt-simx-blixel")
    const sourceCommit = pick(args["source-commit"], env.GITHUB_SHA, gitHeadCommit())
    if (!repo) throw new Error("missing required metadata: repo")
    if (!sourceCommit) throw new Error("missing required metadata: sourceCommit")
    const targetBuild = resolveTargetBuild(args, env)
    const build = resolveBuild(args, env)
    const protocolVersion = args.protocol ? Number(args.protocol) : DEFAULT_PROTOCOL_VERSION
    const capabilities = args.capabilities
        ? args.capabilities.split(",").map(value => value.trim()).filter(Boolean)
        : [...DEFAULT_CAPABILITIES]
    const result = writeArtifactManifest({
        distDir,
        outFile,
        repo,
        sourceCommit,
        indexPath: args.index || "index.html",
        channel: args.channel || DEFAULT_CHANNEL,
        protocolVersion,
        supportedProtocols: [protocolVersion],
        capabilities,
        targetBuild,
        build,
    })
    const identity = result.identity
    console.log(`wrote ${path.relative(process.cwd(), result.outFile) || result.outFile}`)
    console.log(`  artifactDigest ${identity.artifactDigest}`)
    console.log(`  files          ${identity.files.length}`)
    console.log(`  sourceCommit   ${identity.sourceCommit}`)
}

// Keep exports available to tests without executing the CLI on import.
export { main as runBuildManifestCli, resolveTargetBuild, resolveBuild }

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        main()
    } catch (error) {
        console.error(`build-manifest: ${error.message}`)
        process.exit(1)
    }
}
