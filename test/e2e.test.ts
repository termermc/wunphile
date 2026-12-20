import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'

const repoRoot = path.resolve(import.meta.dirname, '..')
const libraryUrl = pathToFileURL(path.join(repoRoot, 'index.mjs')).href

const utilSource = `export const double = (n) => n * 2
export const shout = (value) => value.toUpperCase()
`

const counterSource = `import { double } from '../lib/util.mjs'

export default {
	behaviorModuleUrl: import.meta.url,
	behavior: (element) => {
		element.textContent = String(double(2))
	},
}
`

const greetingSource = `import { type Point, shout } from '../lib/util.mjs'

type Label = {
	text: string
}

export default {
	behaviorModuleUrl: import.meta.url,
	behavior: (element: HTMLElement) => {
		const label: Label = { text: element.textContent ?? '' }
		const point: Point = { x: 1 }
		element.textContent = shout(label.text + point.x)
	},
}
`

const siteSource = `import {
	Wunphile,
	html,
	BehaviorComponent,
	BehaviorLoader,
} from ${JSON.stringify(libraryUrl)}

const ssg = new Wunphile(import.meta.url)

ssg.page('/', () => html\`<!doctype html>
<html>
	<head><title>\${'Home & <Test>'}</title></head>
	<body>
		<h1>Hello, \${'<world>'}</h1>
		\${BehaviorComponent(
			{ module: import('./src/client/behavior/Counter.mjs') },
			html\`<button data-count="0">Click me</button>\`,
		)}
		\${BehaviorComponent(
			{ module: import('./src/client/behavior/Greeting.ts') },
			html\`<p>second behavior</p>\`,
		)}
		\${BehaviorLoader()}
	</body>
</html>\`)

ssg.page('/about/', () => html\`<!doctype html>
<html>
	<body>
		<h1>About</h1>
		\${BehaviorComponent(
			{ module: import('./src/client/behavior/Greeting.ts') },
			html\`<p>quiet</p>\`,
		)}
		\${BehaviorLoader()}
	</body>
</html>\`)

ssg.page('/raw', () => html\`<p>raw page</p>\`)
ssg.page('/collision', () => html\`<p>page</p>\`)
ssg.notFoundPage(() => html\`<h1>Not Found</h1>\`)

ssg.redirect('/old/', '/new/')
ssg.redirect('/space redirect', '/some where')
ssg.overrideRedirectModes(['html', '_redirects'])

ssg.staticDir('/assets', './assets')
ssg.staticFile('/favicon.ico', './favicon.ico')
ssg.staticFile('/collision', './collision.txt')

await ssg.cli()
`

const delay = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms))

async function withTimeout<T>(
	promise: Promise<T>,
	ms: number,
	message: string,
): Promise<T> {
	let timer: NodeJS.Timeout | undefined
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(message)), ms)
			}),
		])
	} finally {
		if (timer != null) {
			clearTimeout(timer)
		}
	}
}

async function fileExists(filePath: string): Promise<boolean> {
	try {
		await stat(filePath)
		return true
	} catch {
		return false
	}
}

async function getFreePort(): Promise<number> {
	return await new Promise<number>((resolve, reject) => {
		const server = createServer()
		server.once('error', reject)
		server.listen(0, '127.0.0.1', () => {
			const address = server.address()
			if (address == null || typeof address === 'string') {
				server.close()
				reject(new Error('Could not determine a free port'))
				return
			}

			const port = address.port
			server.close((err) => {
				if (err) {
					reject(err)
				} else {
					resolve(port)
				}
			})
		})
	})
}

type SiteProcess = {
	child: ReturnType<typeof spawn>
	exited: Promise<{
		code: number | null
		signal: NodeJS.Signals | null
	}>
	stdout: () => string
	stderr: () => string
}

function spawnSite(
	projectDir: string,
	args: string[] = [],
	env: Record<string, string> = {},
): SiteProcess {
	const child = spawn(
		process.execPath,
		[path.join(projectDir, 'site.mjs'), ...args],
		{
			cwd: projectDir,
			env: { ...process.env, ...env },
			stdio: 'pipe',
		},
	)

	let stdout = ''
	let stderr = ''

	child.stdout.setEncoding('utf8')
	child.stderr.setEncoding('utf8')
	child.stdout.on('data', (chunk: string) => {
		stdout += chunk
	})
	child.stderr.on('data', (chunk: string) => {
		stderr += chunk
	})

	const exited = new Promise<{
		code: number | null
		signal: NodeJS.Signals | null
	}>((resolve) => {
		child.once('exit', (code, signal) => resolve({ code, signal }))
	})

	return {
		child,
		exited,
		stdout: () => stdout,
		stderr: () => stderr,
	}
}

/**
 * Creates a project that exercises the main parts of the library:
 * pages, raw pages, a not found page, redirects, static files and directories,
 * and client behaviors written in both JavaScript and TypeScript.
 */
async function createProject(t: TestContext): Promise<string> {
	const projectDir = await mkdtemp(path.join(tmpdir(), 'wunphile-e2e-'))
	t.after(async () => {
		await rm(projectDir, { recursive: true, force: true })
	})

	await mkdir(path.join(projectDir, 'src/client/behavior'), {
		recursive: true,
	})
	await mkdir(path.join(projectDir, 'src/client/lib'), { recursive: true })
	await mkdir(path.join(projectDir, 'assets/nested'), { recursive: true })

	await writeFile(path.join(projectDir, 'site.mjs'), siteSource)
	await writeFile(
		path.join(projectDir, 'src/client/behavior/Counter.mjs'),
		counterSource,
	)
	await writeFile(
		path.join(projectDir, 'src/client/behavior/Greeting.ts'),
		greetingSource,
	)
	await writeFile(
		path.join(projectDir, 'src/client/lib/util.mjs'),
		utilSource,
	)
	await writeFile(path.join(projectDir, 'assets/logo.txt'), 'logo')
	await writeFile(
		path.join(projectDir, 'assets/nested/data.txt'),
		'nested data',
	)
	await writeFile(path.join(projectDir, 'favicon.ico'), 'favicon')
	await writeFile(path.join(projectDir, 'collision.txt'), 'static file wins')

	return projectDir
}

type FetchResult = {
	response: Response
	body: string
}

async function fetchEventually(
	url: string,
	timeout = 10_000,
): Promise<FetchResult> {
	const start = Date.now()
	let lastError: unknown

	while (Date.now() - start < timeout) {
		try {
			const response = await fetch(url, {
				signal: AbortSignal.timeout(2_000),
			})
			return { response, body: await response.text() }
		} catch (err) {
			lastError = err
			await delay(50)
		}
	}

	throw new Error(`Timed out waiting for ${url}: ${String(lastError)}`)
}

test(
	'builds a complete site through the CLI',
	{ timeout: 30_000 },
	async (t) => {
		const projectDir = await createProject(t)
		const distDir = path.join(projectDir, 'dist')

		// Pre-populate the output directory to make sure builds clear stale files.
		await mkdir(distDir, { recursive: true })
		await writeFile(path.join(distDir, 'stale.txt'), 'stale')

		const site = spawnSite(projectDir)
		const { code, signal } = await site.exited

		assert.equal(
			code,
			0,
			`site build failed:\nstdout:\n${site.stdout()}\nstderr:\n${site.stderr()}`,
		)
		assert.equal(signal, null)
		assert.match(site.stdout(), /Built site in \d+ms/)
		assert.equal(await fileExists(path.join(distDir, 'stale.txt')), false)

		const readOutput = (relativePath: string) =>
			readFile(path.join(distDir, relativePath), 'utf8')

		// Pages are rendered, and interpolated values are escaped.
		const home = await readOutput('index.html')
		assert.match(home, /<title>Home &amp; &lt;Test&gt;<\/title>/)
		assert.match(home, /<h1>Hello, &lt;world&gt;<\/h1>/)
		assert.match(home, /<button data-count="0">Click me<\/button>/)

		const counterMatch = home.match(
			/<!--wf-behavior:(behavior\/Counter-[A-Za-z0-9_-]{8}\.mjs)-->/,
		)
		assert.ok(
			counterMatch,
			'expected the home page to contain a Counter hydration comment',
		)
		const counterPath = counterMatch[1]
		assert.match(
			home,
			new RegExp(
				`import\\('/_wfclient/${counterPath.replaceAll('.', '\\.')}'\\)`,
			),
		)
		const homeScriptMatch = home.match(
			/<script type="module">([\s\S]*?)<\/script>/,
		)
		assert.ok(homeScriptMatch, 'expected a behavior loader script')
		assert.equal((homeScriptMatch[1].match(/import\(/g) ?? []).length, 2)
		assert.doesNotThrow(
			() => new Function(homeScriptMatch[1]),
			homeScriptMatch[1],
		)

		const about = await readOutput('about/index.html')
		assert.match(about, /<h1>About<\/h1>/)

		const greetingMatch = about.match(
			/<!--wf-behavior:(behavior\/Greeting-[A-Za-z0-9_-]{8}\.js)-->/,
		)
		assert.ok(
			greetingMatch,
			'expected the about page to contain a Greeting hydration comment',
		)
		const greetingPath = greetingMatch[1]
		assert.match(
			about,
			new RegExp(
				`import\\('/_wfclient/${greetingPath.replaceAll('.', '\\.')}'\\)`,
			),
		)

		// JavaScript behavior modules are rewritten with resolved imports.
		const counter = await readOutput(`_wfclient/${counterPath}`)
		assert.match(counter, /import \{ double \} from "\.\.\/lib\/util\.mjs"/)
		assert.match(counter, /behaviorModuleUrl: import\.meta\.url/)
		assert.match(counter, /String\(double\(2\)\)/)

		// TypeScript behavior modules are emitted as JavaScript, with type
		// imports and type annotations removed.
		const greeting = await readOutput(`_wfclient/${greetingPath}`)
		assert.match(greeting, /import \{ shout \} from "\.\.\/lib\/util\.mjs"/)
		assert.match(greeting, /shout\(label\.text \+ point\.x\)/)
		assert.doesNotMatch(greeting, /type Point/)
		assert.doesNotMatch(greeting, /HTMLElement/)

		// Imported plain modules are copied to the client mount path.
		assert.equal(await readOutput('_wfclient/lib/util.mjs'), utilSource)

		// Settings from environment-less defaults.
		assert.match(await readOutput('404.html'), /<h1>Not Found<\/h1>/)
		assert.equal(await readOutput('raw'), '<p>raw page</p>')

		// Static files are processed last, so they override pages at the same path.
		assert.equal(await readOutput('collision'), 'static file wins')

		// Static files and directories are copied, preserving their structure.
		assert.equal(await readOutput('assets/logo.txt'), 'logo')
		assert.equal(await readOutput('assets/nested/data.txt'), 'nested data')
		assert.equal(await readOutput('favicon.ico'), 'favicon')

		// Redirects are generated in both enabled modes.
		const redirect = await readOutput('old/index.html')
		assert.match(redirect, /Redirecting to <a href="\/new\/">\/new\/<\/a>/)
		assert.match(
			redirect,
			/<meta http-equiv="refresh" content="0; url=\/new\/" \/>/,
		)
		assert.match(redirect, /location\.assign\("\/new\/"\)/)

		assert.equal(
			await readOutput('_redirects'),
			'/old/ /new/ 301\n/space%20redirect /some%20where 301',
		)
	},
)

test(
	'serves the site in development mode and hot reloads',
	{ timeout: 30_000 },
	async (t) => {
		const projectDir = await createProject(t)
		const port = await getFreePort()
		const site = spawnSite(projectDir, ['--dev'], {
			SSG_DEV_PORT: String(port),
			SSG_DEV_HOST: '127.0.0.1',
		})

		try {
			const baseUrl = `http://127.0.0.1:${port}`

			// Pages are rendered on demand, with the hot reload script injected.
			const home = await fetchEventually(`${baseUrl}/`)
			assert.equal(home.response.status, 200)
			assert.match(home.body, /<h1>Hello, &lt;world&gt;<\/h1>/)
			assert.match(
				home.body,
				/Injected by Wunphile for development mode hot reloading/,
			)
			assert.match(home.body, /window\.__wunphile_hotreload/)

			// Directory index pages are resolved with and without a trailing slash.
			const about = await fetchEventually(`${baseUrl}/about/`)
			assert.equal(about.response.status, 200)
			assert.match(about.body, /<h1>About<\/h1>/)

			const aboutNoSlash = await fetchEventually(`${baseUrl}/about`)
			assert.equal(aboutNoSlash.response.status, 200)
			assert.match(aboutNoSlash.body, /<h1>About<\/h1>/)

			// Redirects are served directly in development mode.
			for (const redirectPath of ['/old/', '/old', '/old/index.html']) {
				const redirect = await fetch(`${baseUrl}${redirectPath}`, {
					redirect: 'manual',
				})
				assert.equal(redirect.status, 301)
				assert.equal(redirect.headers.get('location'), '/new/')
				await redirect.text()
			}

			// Redirect paths with whitespace are matched after decoding.
			const encodedRedirect = await fetch(`${baseUrl}/space%20redirect`, {
				redirect: 'manual',
			})
			assert.equal(encodedRedirect.status, 301)
			assert.equal(encodedRedirect.headers.get('location'), '/some where')
			await encodedRedirect.text()

			// Static directories and files are served.
			const logo = await fetchEventually(`${baseUrl}/assets/logo.txt`)
			assert.equal(logo.response.status, 200)
			assert.equal(logo.body, 'logo')
			assert.match(
				logo.response.headers.get('content-type') ?? '',
				/^text\/plain/,
			)

			const nested = await fetchEventually(
				`${baseUrl}/assets/nested/data.txt`,
			)
			assert.equal(nested.response.status, 200)
			assert.equal(nested.body, 'nested data')

			const favicon = await fetchEventually(`${baseUrl}/favicon.ico`)
			assert.equal(favicon.response.status, 200)
			assert.equal(favicon.body, 'favicon')

			// Missing pages fall back to the not found page.
			const missing = await fetchEventually(`${baseUrl}/does-not-exist`)
			assert.equal(missing.response.status, 404)
			assert.match(missing.body, /<h1>Not Found<\/h1>/)

			// The hot reload endpoint holds the request until a change is detected.
			const reloadResponse = await fetch(`${baseUrl}/__hotreload`)
			assert.equal(reloadResponse.status, 200)
			assert.equal(reloadResponse.headers.get('x-wunphile-reload'), '-1')
			const reloadBody = reloadResponse.text()

			await writeFile(path.join(projectDir, 'trigger.txt'), 'trigger')

			const reloaded = await withTimeout(
				reloadBody,
				10_000,
				'Timed out waiting for hot reload',
			)
			// The endpoint writes a placeholder before the reload happens.
			assert.equal(reloaded, '...ok')

			// The server keeps working after the reload.
			const homeAfterReload = await fetchEventually(`${baseUrl}/`)
			assert.equal(homeAfterReload.response.status, 200)
			assert.match(homeAfterReload.body, /<h1>Hello, &lt;world&gt;<\/h1>/)
		} finally {
			site.child.kill('SIGTERM')
			await site.exited
		}
	},
)

test('prints CLI help', { timeout: 30_000 }, async (t) => {
	const projectDir = await createProject(t)
	const site = spawnSite(projectDir, ['--help'])
	const { code } = await site.exited

	assert.equal(code, 0, site.stderr())
	assert.match(site.stdout(), /Usage: /)
	assert.match(site.stdout(), /--build, -b/)
	assert.match(site.stdout(), /--dev, -d/)
	assert.match(site.stdout(), /SSG_ROOT_PATH/)
	assert.match(site.stdout(), /SSG_OUTPUT_PATH/)

	// Help should not build the site.
	assert.equal(await fileExists(path.join(projectDir, 'dist')), false)
})
