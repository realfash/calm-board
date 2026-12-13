import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { test } from 'node:test'

const root = new URL('../', import.meta.url)
const manifest = JSON.parse(readFileSync(new URL('orca-plugin.json', root), 'utf8'))
const source = new URL('src/', root)
const filenames = readdirSync(source).filter(file => /\.(ts|css|html)$/.test(file))
const textOf = file => readFileSync(new URL(file, source), 'utf8')

test('manifest declares exactly the five required capabilities and local entries', () => {
  assert.deepEqual(manifest.capabilities.map(cap => cap.kind), [
    'workspace:read', 'workspace:write', 'agent:read', 'automation:read', 'storage:own'
  ])
  assert.equal(manifest.execution, 'trusted-worker')
  assert.equal(manifest.publisher, undefined)
  for (const path of [manifest.main, ...manifest.contributes.panels.map(panel => panel.entry)]) {
    assert.match(path, /^src\/[\w.-]+$/)
    assert.ok(existsSync(new URL(path, root)))
  }
})

test('runtime resources are local and code has no network, filesystem or process access', () => {
  const networkApis = /\b(fetch|XMLHttpRequest|WebSocket|EventSource|WebTransport|sendBeacon|RTCPeerConnection)\b/
  const externalSource = /\b(?:src|href)\s*=\s*["'](?:[a-z]+:|\/\/)|@import|url\s*\(/i
  const unauthorizedProcess = /\b(?:require\s*\(|process\.|child_process|localStorage|indexedDB|openExternal|Worker\s*\()/
  for (const filename of filenames) {
    const sourceText = textOf(filename)
    assert.doesNotMatch(sourceText, networkApis, filename)
    assert.doesNotMatch(sourceText, externalSource, filename)
    assert.doesNotMatch(sourceText, unauthorizedProcess, filename)
    for (const [, name] of sourceText.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
      if (name.startsWith('./')) {
        assert.ok(existsSync(new URL(name + '.ts', source)), name)
      } else {
        assert.match(name, /^orca\/(host|worker)$/, name)
        assert.match(sourceText, new RegExp("import type [^;]* from ['\"]" + name + "['\"]"), name)
      }
    }
  }
  assert.equal(existsSync(new URL('package.json', root)), false)
})

test('HTML references only shipped CSS and TypeScript and keeps host data out of raw markup', () => {
  const html = textOf('panel.html')
  for (const [, path] of html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)) {
    assert.match(path, /^\.\/[\w.-]+$/)
    assert.ok(existsSync(new URL(path, source)))
  }
  assert.doesNotMatch(textOf('panel.ts'), /innerHTML|outerHTML|insertAdjacentHTML|\beval\s*\(/)
})
