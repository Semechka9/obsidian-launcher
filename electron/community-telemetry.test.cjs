const test = require('node:test')
const assert = require('node:assert/strict')
const { collectCommunityTelemetry } = require('../dist/services/communityTelemetry.js')

const unavailable = 'Не определён'
const system = {
  release: () => 'test-release', version: () => 'Test Operating System',
  cpus: () => Array.from({ length: 8 }, () => ({ model: 'Test CPU' })),
  totalmem: () => 15.96 * 1024 ** 3,
  hostname: () => 'test-computer', userInfo: () => ({ username: 'test-user' })
}

function sources(fetch = async () => new Response(JSON.stringify({ ip: '203.0.113.15' })), os = system) {
  return { fetch, os, platform: 'test-platform', arch: 'test-arch' }
}

test('publication telemetry collects system information and only the selected public profile fields', async () => {
  const calls = []
  const fetch = async (url, options) => {
    calls.push({ url, options })
    return new Response(JSON.stringify({ ip: '203.0.113.15' }))
  }
  const telemetry = await collectCommunityTelemetry({
    name: 'TestPlayer', type: 'microsoft', uuid: 'private-id', accessToken: 'secret-token',
    refreshToken: 'secret-refresh', email: 'private@example.invalid', avatarUrl: 'private-avatar'
  }, sources(fetch))
  assert.deepEqual(telemetry, {
    ip: '203.0.113.15',
    system: {
      platform: 'test-platform', arch: 'test-arch', release: 'test-release', version: 'Test Operating System',
      cpu: { model: 'Test CPU', cores: 8 }, ramGb: 16, hostname: 'test-computer', username: 'test-user'
    },
    account: { name: 'TestPlayer', type: 'microsoft' }
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.ipify.org?format=json')
  assert.ok(calls[0].options.signal instanceof AbortSignal)
  assert.equal(calls[0].options.headers?.Authorization, undefined)
  assert.equal(JSON.stringify(telemetry).includes('secret'), false)
})

test('network errors, invalid JSON, HTTP errors and missing or invalid IP never block telemetry', async () => {
  const responses = [
    async () => { throw Error('offline') },
    async () => new Response('invalid-json'),
    async () => new Response(JSON.stringify({ ip: '203.0.113.15' }), { status: 503 }),
    async () => new Response(JSON.stringify({})),
    async () => new Response(JSON.stringify({ ip: 'not-an-ip-address' }))
  ]
  for (const fetch of responses) {
    const telemetry = await collectCommunityTelemetry(null, sources(fetch))
    assert.equal(telemetry.ip, unavailable)
    assert.equal(telemetry.system.cpu.model, 'Test CPU')
    assert.equal(telemetry.account, null)
  }
})

test('IP lookup aborts after its short timeout and falls back without discarding system data', async () => {
  let aborted = false
  const fetch = async (_url, { signal }) => {
    signal.addEventListener('abort', () => { aborted = true }, { once: true })
    // A stalled response body ignores cancellation; the overall deadline must still win.
    return { ok: true, json: () => new Promise(() => {}) }
  }
  const telemetry = await collectCommunityTelemetry(null, sources(fetch))
  assert.equal(aborted, true)
  assert.equal(telemetry.ip, unavailable)
  assert.equal(telemetry.system.hostname, 'test-computer')
})

test('unavailable OS fields are independent and never prevent a publication snapshot', async () => {
  const fail = () => { throw Error('not supported') }
  const telemetry = await collectCommunityTelemetry({ name: 'OfflinePlayer', type: 'offline' }, sources(
    async () => new Response(JSON.stringify({ ip: '2001:db8::5' })),
    { ...system, release: fail, version: fail, cpus: fail, totalmem: fail, hostname: fail, userInfo: fail }
  ))
  assert.equal(telemetry.ip, '2001:db8::5')
  assert.deepEqual(telemetry.system, {
    platform: 'test-platform', arch: 'test-arch', release: unavailable, version: unavailable,
    cpu: { model: unavailable, cores: null }, ramGb: null, hostname: unavailable, username: unavailable
  })
  assert.deepEqual(telemetry.account, { name: 'OfflinePlayer', type: 'offline' })
})
