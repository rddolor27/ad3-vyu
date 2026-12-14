import { execFileSync } from 'node:child_process'
import {
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TEXTS = join(ROOT, 'scripts', 'license-texts')
const OUT = join(ROOT, 'THIRD-PARTY-NOTICES.txt')
const TARGET = 'x86_64-pc-windows-msvc'
const WIDTH = 79
const LICENSE_NAME = /^(licen[cs]e|copying|copyright|notice|unlicense)/i
const NOT_A_TEXT = /\.(rs|toml|json|[cm]?js|ts|html?|spdx)$/i
const RULE = '-'.repeat(WIDTH)

const normalize = (text) =>
	(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
		.replace(/\r\n?/g, '\n')
		.split('\n')
		.map((line) => line.trimEnd())
		.join('\n')
		.replace(/^\n+|\n+$/g, '')

const wrap = (text, indent) => {
	const lines = []
	let line = ''
	for (const word of text.split(' ')) {
		if (
			line !== '' &&
			indent.length + line.length + 1 + word.length > WIDTH
		) {
			lines.push(indent + line)
			line = word
		} else {
			line = line === '' ? word : `${line} ${word}`
		}
	}
	if (line !== '') lines.push(indent + line)
	return lines.join('\n')
}

const spdxIds = (expression) =>
	expression
		.split(/\s+(?:OR|AND|WITH)\s+|\/|[()]/)
		.map((id) => id.trim())
		.filter((id) => id !== '')

const withoutEmail = (person) => person.replace(/\s*<[^>]*>/g, '').trim()

const texts = new Map()

// Copies that differ only in whitespace are the same text; the first copy is printed.
const register = (text, user) => {
	const shown = normalize(text)
	const key = shown.replace(/\s+/g, ' ')
	let entry = texts.get(key)
	if (!entry) {
		entry = { id: texts.size + 1, users: [], text: shown }
		texts.set(key, entry)
	}
	if (!entry.users.includes(user)) entry.users.push(user)
	return entry.id
}

const standardText = (id) => {
	const path = join(TEXTS, `${id}.txt`)
	if (!existsSync(path)) {
		throw new Error(
			`no standard text for ${id}: add scripts/license-texts/${id}.txt`,
		)
	}
	return readFileSync(path, 'utf8')
}

const licenseFiles = (dir, extra) => {
	const files = []
	for (const name of readdirSync(dir).sort()) {
		const path = join(dir, name)
		const stat = statSync(path)
		if (stat.isDirectory() && /^licen[cs]es$/i.test(name)) {
			for (const inner of readdirSync(path).sort()) {
				files.push(join(path, inner))
			}
		} else if (
			stat.isFile() &&
			LICENSE_NAME.test(name) &&
			!NOT_A_TEXT.test(name)
		) {
			files.push(path)
		}
	}
	if (extra && existsSync(extra) && !files.includes(extra)) files.push(extra)
	return files
}

const refs = (ids) => [...new Set(ids)].map((id) => `[${id}]`).join(' ')

const describe = (item) => {
	const user = `${item.name} ${item.version}`
	const files = licenseFiles(item.dir, item.licenseFile)
	const lines = [user]
	if (files.length > 0) {
		const ids = files.map((file) =>
			register(readFileSync(file, 'utf8'), user),
		)
		lines.push(`    License: ${item.license}; text ${refs(ids)}`)
	} else {
		const ids = spdxIds(item.license).map((id) =>
			register(standardText(id), user),
		)
		lines.push(
			`    License: ${item.license}; standard text ${refs(ids)} (the package has no license file)`,
		)
		if (item.authors.length > 0) {
			lines.push(`    Authors: ${item.authors.join(', ')}`)
		}
	}
	lines.push(`    Source: ${item.source}`)
	return lines.join('\n')
}

const cargoMetadata = () =>
	JSON.parse(
		execFileSync(
			'cargo',
			[
				'metadata',
				'--format-version',
				'1',
				'--locked',
				'--filter-platform',
				TARGET,
				'--manifest-path',
				join(ROOT, 'src-tauri', 'Cargo.toml'),
			],
			{ encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 },
		),
	)

// Only normal dependencies end up in the exe; build scripts, dev-dependencies and proc macros run at compile time.
const rustCrates = (meta) => {
	const packages = new Map(meta.packages.map((p) => [p.id, p]))
	const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]))
	const isProcMacro = (p) =>
		p.targets.every((t) => t.kind.includes('proc-macro'))
	const seen = new Set()
	const stack = [meta.resolve.root]
	while (stack.length > 0) {
		const id = stack.pop()
		if (seen.has(id)) continue
		seen.add(id)
		for (const dep of nodes.get(id)?.deps ?? []) {
			const normal = dep.dep_kinds.some((k) => k.kind === null)
			if (normal && !isProcMacro(packages.get(dep.pkg)))
				stack.push(dep.pkg)
		}
	}
	seen.delete(meta.resolve.root)
	return [...seen]
		.map((id) => packages.get(id))
		.map((p) => ({
			name: p.name,
			version: p.version,
			license: p.license ?? 'see the license file',
			licenseFile: p.license_file
				? join(dirname(p.manifest_path), p.license_file)
				: null,
			dir: dirname(p.manifest_path),
			authors: p.authors.map(withoutEmail),
			registry: `https://crates.io/crates/${p.name}/${p.version}`,
			source: (
				p.repository ??
				p.homepage ??
				`https://crates.io/crates/${p.name}/${p.version}`
			).replace(/\.git$/, ''),
		}))
		.sort(byName)
}

const byName = (a, b) =>
	a.name.localeCompare(b.name, 'en') ||
	a.version.localeCompare(b.version, 'en', { numeric: true })

const findPackage = (name, fromDir) => {
	for (let dir = fromDir; ; dir = dirname(dir)) {
		if (basename(dir) !== 'node_modules') {
			const candidate = join(dir, 'node_modules', name)
			if (existsSync(join(candidate, 'package.json'))) return candidate
		}
		if (dirname(dir) === dir) return null
	}
}

const repositoryUrl = (pkg) => {
	const repo =
		typeof pkg.repository === 'string'
			? pkg.repository
			: pkg.repository?.url
	if (!repo) {
		return (
			pkg.homepage ??
			`https://www.npmjs.com/package/${pkg.name}/v/${pkg.version}`
		)
	}
	return repo
		.replace(/^git\+/, '')
		.replace(/^git:\/\//, 'https://')
		.replace(/^github:/, 'https://github.com/')
		.replace(/^([\w.-]+\/[\w.-]+)$/, 'https://github.com/$1')
		.replace(/\.git$/, '')
}

const npmLicense = (pkg) =>
	typeof pkg.license === 'string'
		? pkg.license
		: (pkg.license?.type ??
			pkg.licenses?.map((l) => l.type).join(' OR ') ??
			'see the license file')

const npmAuthors = (pkg) =>
	[pkg.author, ...(pkg.contributors ?? [])]
		.filter(Boolean)
		.map((p) => withoutEmail(typeof p === 'string' ? p : (p.name ?? '')))
		.filter((p) => p !== '')

// Only runtime dependencies are bundled into the web view; dev tools are not shipped.
const npmPackages = () => {
	const found = new Map()
	const visit = (name, fromDir) => {
		const location = findPackage(name, fromDir)
		if (!location) throw new Error(`can't find ${name} from ${fromDir}`)
		const dir = realpathSync(location)
		const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
		const key = `${pkg.name}@${pkg.version}`
		if (found.has(key)) return
		found.set(key, {
			name: pkg.name,
			version: pkg.version,
			license: npmLicense(pkg),
			licenseFile: null,
			dir,
			authors: npmAuthors(pkg),
			registry: `https://www.npmjs.com/package/${pkg.name}/v/${pkg.version}`,
			source: repositoryUrl(pkg),
		})
		for (const dep of Object.keys(pkg.dependencies ?? {})) visit(dep, dir)
	}
	const root = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
	for (const dep of Object.keys(root.dependencies ?? {})) visit(dep, ROOT)
	return [...found.values()].sort(byName)
}

const section = (title) => `${title}\n${'='.repeat(title.length)}`

const main = () => {
	const meta = cargoMetadata()
	const app = meta.packages.find((p) => p.id === meta.resolve.root)
	const crates = rustCrates(meta)
	const npm = npmPackages()
	const webview2 = crates.find((c) => c.name === 'webview2-com-sys')
	const mpl = [...crates, ...npm].filter(
		(p) => /MPL-2\.0/.test(p.license) && !/\bOR\b|\//.test(p.license),
	)

	const scrcpy = [
		'scrcpy-server 5.0.1',
		'    Bundled unmodified as scrcpy-server-v5.0.1, next to ad3-vyu.exe.',
		'    Copyright (C) 2018 Genymobile',
		'    Copyright (C) 2018-2026 Romain Vimont',
		`    License: Apache-2.0; text ${refs([register(standardText('Apache-2.0'), 'scrcpy-server 5.0.1')])}`,
		'    Source: https://github.com/Genymobile/scrcpy',
	].join('\n')

	const linked = []
	if (webview2) {
		const user = `Microsoft WebView2 SDK loader (from webview2-com-sys ${webview2.version})`
		linked.push(
			[
				user,
				'    WebView2LoaderStatic.lib, linked into ad3-vyu.exe.',
				'    Copyright (C) Microsoft Corporation. All rights reserved.',
				`    License: Microsoft WebView2 SDK license; text ${refs([register(standardText('Microsoft-WebView2-SDK'), user)])}`,
				'    Source: https://www.nuget.org/packages/Microsoft.Web.WebView2',
			].join('\n'),
		)
	}
	const std = 'Rust standard library'
	linked.push(
		[
			`${std} (std, core, alloc)`,
			'    Compiled into ad3-vyu.exe by the Rust toolchain.',
			'    Copyright: the Rust Project Developers',
			`    License: MIT OR Apache-2.0; standard text ${refs([register(standardText('MIT'), std), register(standardText('Apache-2.0'), std)])}`,
			'    Source: https://github.com/rust-lang/rust',
		].join('\n'),
	)

	const crateEntries = crates.map(describe)
	const npmEntries = npm.map(describe)

	const parts = [
		section('ad3-vyu third-party notices'),
		wrap(
			`ad3-vyu ${app.version} is licensed under the Apache License 2.0 (see LICENSE). It is built from, and ships, the third-party software listed below. Each component keeps its own license; the license texts are at the end of this file, numbered [1], [2] and so on.`,
			'',
		),
		wrap(
			'This file is generated by `pnpm notices` (scripts/third-party-notices.mjs). Do not edit it by hand.',
			'',
		),
		section('1. Bundled program'),
		scrcpy,
		section('2. Linked into ad3-vyu.exe'),
		linked.join('\n\n'),
		section(`3. Rust crates compiled into ad3-vyu.exe (${crates.length})`),
		crateEntries.join('\n\n'),
		section(
			`4. JavaScript packages in the app's interface (${npm.length})`,
		),
		npmEntries.join('\n\n'),
	]
	if (mpl.length > 0) {
		parts.push(
			section('5. Source code of the MPL-2.0 components'),
			wrap(
				'ad3-vyu uses these Mozilla Public License 2.0 components unmodified. Their source code is available at the addresses below.',
				'',
			),
			mpl
				.map(
					(p) =>
						`${p.name} ${p.version}\n    ${p.registry}\n    ${p.source}`,
				)
				.join('\n\n'),
		)
	}
	parts.push(section(`${mpl.length > 0 ? 6 : 5}. License texts`))
	for (const entry of texts.values()) {
		parts.push(
			[
				RULE,
				`[${entry.id}]`,
				wrap(`Used by: ${entry.users.join(', ')}`, ''),
				RULE,
				'',
				entry.text,
			].join('\n'),
		)
	}
	writeFileSync(OUT, `${parts.join('\n\n')}\n`)
	process.stdout.write(
		`THIRD-PARTY-NOTICES.txt: ${crates.length} crates, ${npm.length} npm packages, ${texts.size} license texts\n`,
	)
}

main()
