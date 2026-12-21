// Feature #1079 — deterministic SimX artifact identity manifest and canonical
// content digest. This module is dependency-free plain ESM so it can be used
// by CI, release tooling and `node --test` fixtures without a build step.
//
// The artifact digest covers only the exact staged file set (sorted by path,
// path/size/sha256), never the manifest itself and never timestamps. Identical
// bytes produce identical digests; any one-byte change produces a different
// digest.

import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

export const MANIFEST_FILE = "simx-artifact.json"
export const SCHEMA_VERSION = 1
export const SOURCE_REPO_PATH = "simx"
export const DEFAULT_CHANNEL = "unb-ece/pxt-unbdev-board"
export const DEFAULT_PROTOCOL_VERSION = 1
export const DEFAULT_CAPABILITIES = Object.freeze(["blixel", "motors"])

const COMMIT_PATTERN = /^[0-9a-f]{40}$/
const FILE_SHA_PATTERN = /^[0-9a-f]{64}$/
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/
const LOCK_DIGEST_PATTERN = /^(?:sha256:)?[0-9a-f]{64}$/
const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/

const TOP_LEVEL_KEYS = Object.freeze([
    "schemaVersion", "repo", "sourceCommit", "sourceRepoPath", "indexPath",
    "channel", "protocolVersion", "supportedProtocols", "capabilities",
    "files", "artifactDigest", "targetBuild", "build",
])
const TARGET_BUILD_KEYS = Object.freeze([
    "pxtMicrobitCommit", "pxtMicrobitVersion", "pxtCoreCommit",
    "pxtCoreVersion", "targetConfigDigest", "dependencyMode",
])
const BUILD_KEYS = Object.freeze([
    "workflow", "runId", "lockfileSha256", "nodeMajor",
])
const FILE_KEYS = Object.freeze(["path", "size", "sha256"])

/** Deterministic JSON with recursively sorted object keys and no whitespace. */
export function canonicalJson(value) {
    if (value === null || typeof value !== "object") {
        if (typeof value === "number" && !Number.isFinite(value)) {
            throw new Error("canonical JSON cannot encode non-finite numbers")
        }
        return JSON.stringify(value)
    }
    if (Array.isArray(value)) {
        return `[${value.map(item => canonicalJson(item)).join(",")}]`
    }
    const keys = Object.keys(value).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`
}

/** Raw lowercase SHA-256 hex digest of a string or byte buffer. */
export function sha256Hex(value) {
    return createHash("sha256").update(value).digest("hex")
}

/** Canonical `sha256:<64hex>` digest of a string, buffer or JSON value. */
export function sha256Digest(value) {
    if (typeof value === "string" || Buffer.isBuffer(value) || value instanceof Uint8Array) {
        return `sha256:${sha256Hex(value)}`
    }
    return `sha256:${sha256Hex(canonicalJson(value))}`
}

/** True when `value` is a canonical `sha256:<64hex>` digest. */
export function isCanonicalDigest(value) {
    return typeof value === "string" && DIGEST_PATTERN.test(value)
}

/** True when `value` is a bounded, non-empty printable label. */
function isSafeLabel(value, maxLength = 160) {
    return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength
        && !/[\u0000-\u001f\u007f]/.test(value)
}

/** Validate a staged file path as a safe POSIX relative path. */
export function validateRelativeArtifactPath(value) {
    if (typeof value !== "string" || value.length === 0 || value.length > 512) {
        return { ok: false, error: "artifact path must be a non-empty bounded string" }
    }
    if (/[\u0000-\u001f\u007f\\]/.test(value) || value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
        return { ok: false, error: `unsafe artifact path: ${JSON.stringify(value)}` }
    }
    const segments = value.split("/")
    if (segments.some(segment => !segment || segment === "." || segment === "..")) {
        return { ok: false, error: `unsafe artifact path: ${JSON.stringify(value)}` }
    }
    return { ok: true, path: value }
}

/** Lexicographic code-unit order independent of host locale. */
function comparePaths(a, b) {
    return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Collect all regular staged files under `distDir` as sorted path/size/sha256
 * records. Symlinks, special files, unsafe paths and the manifest itself are
 * rejected or excluded before hashing.
 */
export function collectArtifactFiles(distDir, options = {}) {
    const root = path.resolve(distDir)
    let rootStat
    try {
        rootStat = fs.lstatSync(root)
    } catch {
        throw new Error(`artifact directory does not exist: ${root}`)
    }
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        throw new Error(`artifact directory must be a real directory: ${root}`)
    }
    const excluded = new Set([MANIFEST_FILE, ...(options.exclude || [])])
    if (options.outFile) {
        const relativeOut = path.relative(root, path.resolve(options.outFile)).split(path.sep).join("/")
        if (relativeOut && !relativeOut.startsWith("../") && relativeOut !== "..") {
            excluded.add(relativeOut)
        }
    }
    const records = []
    const walk = (dir, prefix) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true })
            .sort((a, b) => comparePaths(a.name, b.name))
        for (const entry of entries) {
            const relative = prefix ? `${prefix}/${entry.name}` : entry.name
            const checked = validateRelativeArtifactPath(relative)
            if (!checked.ok) throw new Error(checked.error)
            const full = path.join(dir, entry.name)
            if (entry.isSymbolicLink()) {
                throw new Error(`unsafe artifact file (symlink): ${relative}`)
            }
            if (entry.isDirectory()) {
                walk(full, relative)
                continue
            }
            if (!entry.isFile()) {
                throw new Error(`unsafe artifact file (not a regular file): ${relative}`)
            }
            if (excluded.has(relative)) continue
            const bytes = fs.readFileSync(full)
            records.push({
                path: relative,
                size: bytes.length,
                sha256: sha256Hex(bytes),
            })
        }
    }
    walk(root, "")
    records.sort((a, b) => comparePaths(a.path, b.path))
    return records
}

/** Canonical artifact digest over the sorted file identity records. */
export function computeArtifactDigest(files) {
    if (!Array.isArray(files)) throw new Error("files must be an array")
    const sorted = files.map(file => ({
        path: file.path,
        size: file.size,
        sha256: file.sha256,
    })).sort((a, b) => comparePaths(a.path, b.path))
    return sha256Digest(sorted)
}

/** Validate exact keys of a plain object, returning missing/extra details. */
function checkExactKeys(value, keys, label) {
    const errors = []
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return [`${label} must be an object`]
    }
    for (const key of keys) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) {
            errors.push(`${label}.${key} is required`)
        }
    }
    for (const key of Object.keys(value)) {
        if (!keys.includes(key)) errors.push(`${label}.${key} is not allowed`)
    }
    return errors
}

/**
 * Validate a complete `SimxArtifactIdentity` v1 object, including required
 * target/build metadata, safe sorted file records and recomputed digest.
 */
export function validateArtifactIdentity(identity, options = {}) {
    const errors = []
    if (!identity || typeof identity !== "object" || Array.isArray(identity)) {
        return { ok: false, errors: ["artifact identity must be an object"] }
    }
    errors.push(...checkExactKeys(identity, TOP_LEVEL_KEYS, "identity"))
    if (identity.schemaVersion !== SCHEMA_VERSION) {
        errors.push("schemaVersion must be 1")
    }
    if (!isSafeLabel(identity.repo, 160) || !REPO_PATTERN.test(identity.repo || "")) {
        errors.push("repo must be a canonical owner/name repository slug")
    }
    if (typeof identity.sourceCommit !== "string" || !COMMIT_PATTERN.test(identity.sourceCommit)) {
        errors.push("sourceCommit must be a 40-character lowercase commit SHA")
    }
    if (identity.sourceRepoPath !== SOURCE_REPO_PATH) {
        errors.push(`sourceRepoPath must be ${JSON.stringify(SOURCE_REPO_PATH)}`)
    }
    const indexPath = validateRelativeArtifactPath(identity.indexPath)
    if (!indexPath.ok) {
        errors.push(`indexPath: ${indexPath.error}`)
    } else if (identity.indexPath === MANIFEST_FILE) {
        errors.push("indexPath cannot be the artifact manifest itself")
    }
    if (identity.channel !== DEFAULT_CHANNEL) {
        errors.push(`channel must be ${JSON.stringify(DEFAULT_CHANNEL)}`)
    }
    if (identity.protocolVersion !== DEFAULT_PROTOCOL_VERSION) {
        errors.push(`protocolVersion must be ${DEFAULT_PROTOCOL_VERSION}`)
    }
    if (!Array.isArray(identity.supportedProtocols)
        || identity.supportedProtocols.length !== 1
        || identity.supportedProtocols[0] !== DEFAULT_PROTOCOL_VERSION) {
        errors.push(`supportedProtocols must be [${DEFAULT_PROTOCOL_VERSION}]`)
    }
    if (!Array.isArray(identity.capabilities) || identity.capabilities.length === 0
        || identity.capabilities.some(label => !isSafeLabel(label, 64))
        || new Set(identity.capabilities).size !== identity.capabilities.length) {
        errors.push("capabilities must be a non-empty array of unique safe labels")
    }
    let previousPath = null
    const seenPaths = new Set()
    if (!Array.isArray(identity.files) || identity.files.length === 0) {
        errors.push("files must be a non-empty array")
    } else {
        for (const [index, file] of identity.files.entries()) {
            const label = `files[${index}]`
            errors.push(...checkExactKeys(file, FILE_KEYS, label))
            if (!file || typeof file !== "object") continue
            const checkedPath = validateRelativeArtifactPath(file.path)
            if (!checkedPath.ok) {
                errors.push(`${label}: ${checkedPath.error}`)
            } else {
                if (file.path === MANIFEST_FILE) {
                    errors.push(`${label}.path must not include the manifest itself`)
                }
                if (seenPaths.has(file.path)) {
                    errors.push(`${label}.path is duplicated: ${file.path}`)
                }
                seenPaths.add(file.path)
                if (previousPath !== null && comparePaths(previousPath, file.path) >= 0) {
                    errors.push("files must be sorted by exact path without duplicates")
                }
                previousPath = file.path
            }
            if (typeof file.size !== "number" || !Number.isSafeInteger(file.size) || file.size < 0) {
                errors.push(`${label}.size must be a non-negative safe integer`)
            }
            if (typeof file.sha256 !== "string" || !FILE_SHA_PATTERN.test(file.sha256)) {
                errors.push(`${label}.sha256 must be a lowercase 64-character SHA-256`)
            }
        }
        if (indexPath.ok && !seenPaths.has(identity.indexPath)) {
            errors.push("files must include the indexPath entry")
        }
        if (errors.length === 0 || (identity.files.every(file => file && typeof file === "object"
            && typeof file.path === "string" && typeof file.size === "number"
            && typeof file.sha256 === "string"))) {
            try {
                const expected = computeArtifactDigest(identity.files)
                if (!isCanonicalDigest(identity.artifactDigest)) {
                    errors.push("artifactDigest must be a canonical sha256 digest")
                } else if (options.requireDigestMatch !== false && identity.artifactDigest !== expected) {
                    errors.push(`artifactDigest does not match staged files (expected ${expected})`)
                }
            } catch (error) {
                errors.push(`artifactDigest could not be recomputed: ${error.message}`)
            }
        }
    }
    if (identity.targetBuild && typeof identity.targetBuild === "object"
        && !Array.isArray(identity.targetBuild)) {
        errors.push(...checkExactKeys(identity.targetBuild, TARGET_BUILD_KEYS, "targetBuild"))
        const target = identity.targetBuild
        for (const key of ["pxtMicrobitCommit", "pxtCoreCommit"]) {
            if (typeof target[key] !== "string" || !COMMIT_PATTERN.test(target[key])) {
                errors.push(`targetBuild.${key} must be a 40-character lowercase commit SHA`)
            }
        }
        for (const key of ["pxtMicrobitVersion", "pxtCoreVersion", "dependencyMode"]) {
            if (!isSafeLabel(target[key], 96)) {
                errors.push(`targetBuild.${key} must be a non-empty safe label`)
            }
        }
        if (typeof target.targetConfigDigest !== "string"
            || !DIGEST_PATTERN.test(target.targetConfigDigest)) {
            errors.push("targetBuild.targetConfigDigest must be a canonical sha256 digest")
        }
    } else {
        errors.push("targetBuild must be an object with required build target metadata")
    }
    if (identity.build && typeof identity.build === "object" && !Array.isArray(identity.build)) {
        errors.push(...checkExactKeys(identity.build, BUILD_KEYS, "build"))
        const build = identity.build
        for (const key of ["workflow", "runId"]) {
            if (!isSafeLabel(build[key], 160)) {
                errors.push(`build.${key} must be a non-empty safe label`)
            }
        }
        if (typeof build.lockfileSha256 !== "string"
            || !LOCK_DIGEST_PATTERN.test(build.lockfileSha256)) {
            errors.push("build.lockfileSha256 must be a sha256 digest of the lockfile")
        }
        const nodeMajorValid = (typeof build.nodeMajor === "number"
            && Number.isSafeInteger(build.nodeMajor) && build.nodeMajor >= 1)
            || (typeof build.nodeMajor === "string" && /^[1-9][0-9]*$/.test(build.nodeMajor))
        if (!nodeMajorValid) {
            errors.push("build.nodeMajor must be a positive integer major version")
        }
    } else {
        errors.push("build must be an object with required build metadata")
    }
    return errors.length === 0
        ? { ok: true, digest: identity.artifactDigest }
        : { ok: false, errors }
}

/**
 * Build a deterministic artifact identity for `distDir`. Required repo,
 * sourceCommit, targetBuild and build metadata must be supplied by the caller;
 * missing metadata is rejected instead of inventing values.
 */
export function buildArtifactIdentity(options = {}) {
    const {
        distDir, outFile,
        repo, sourceCommit, sourceRepoPath = SOURCE_REPO_PATH,
        indexPath = "index.html", channel = DEFAULT_CHANNEL,
        protocolVersion = DEFAULT_PROTOCOL_VERSION,
        supportedProtocols = [DEFAULT_PROTOCOL_VERSION],
        capabilities = DEFAULT_CAPABILITIES,
        targetBuild, build,
    } = options
    if (!distDir) throw new Error("distDir is required")
    if (!targetBuild || typeof targetBuild !== "object") {
        throw new Error("missing required targetBuild metadata")
    }
    if (!build || typeof build !== "object") {
        throw new Error("missing required build metadata")
    }
    const resolvedOut = outFile || path.join(path.resolve(distDir), MANIFEST_FILE)
    const files = collectArtifactFiles(distDir, { outFile: resolvedOut })
    let checkedIndex
    try {
        checkedIndex = validateRelativeArtifactPath(indexPath)
    } catch (error) {
        throw error
    }
    if (!checkedIndex.ok) throw new Error(checkedIndex.error)
    if (!files.some(file => file.path === indexPath)) {
        throw new Error(`staged artifact is missing indexPath ${JSON.stringify(indexPath)}`)
    }
    const identity = {
        schemaVersion: SCHEMA_VERSION,
        repo,
        sourceCommit,
        sourceRepoPath,
        indexPath,
        channel,
        protocolVersion,
        supportedProtocols: [...supportedProtocols],
        capabilities: [...capabilities],
        files,
        artifactDigest: computeArtifactDigest(files),
        targetBuild: {
            pxtMicrobitCommit: targetBuild.pxtMicrobitCommit,
            pxtMicrobitVersion: targetBuild.pxtMicrobitVersion,
            pxtCoreCommit: targetBuild.pxtCoreCommit,
            pxtCoreVersion: targetBuild.pxtCoreVersion,
            targetConfigDigest: targetBuild.targetConfigDigest,
            dependencyMode: targetBuild.dependencyMode,
        },
        build: {
            workflow: build.workflow,
            runId: build.runId,
            lockfileSha256: build.lockfileSha256,
            nodeMajor: build.nodeMajor,
        },
    }
    const checked = validateArtifactIdentity(identity)
    if (!checked.ok) {
        throw new Error(`invalid artifact identity: ${checked.errors.join("; ")}`)
    }
    return {
        identity,
        manifestText: `${JSON.stringify(identity, null, 2)}\n`,
        outFile: resolvedOut,
    }
}

/** Build, validate and write `simx-artifact.json` beside the staged index. */
export function writeArtifactManifest(options = {}) {
    const result = buildArtifactIdentity(options)
    fs.mkdirSync(path.dirname(result.outFile), { recursive: true })
    fs.writeFileSync(result.outFile, result.manifestText)
    return result
}
