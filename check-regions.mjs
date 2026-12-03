import assert from 'node:assert/strict'
import * as entry from 'opencode-qwenwork-auth'

// Both exports run in one host process with one auth store. Deliberately reuse the
// uid and refresh-token string to catch shared catalogue or rotation caches.
export async function checkRegions() {
  const accounts = new Map()
  const context = { client: { auth: { set: async ({ path, body }) => accounts.set(path.id, body) } } }
  const plugins = await Promise.all(Object.values(entry).map(load => load(context)))
  const config = {}
  for (const plugin of plugins) await plugin.config(config)
  assert.deepEqual(Object.keys(config.provider).sort(), ['qwenwork', 'qwenwork-intl'])
  const machines = new Map()
  const rotations = []
  const original = globalThis.fetch
  try {
    globalThis.fetch = async (input, init) => {
      const url = new URL(input)
      const intl = url.origin === 'https://gateway.qwenwork.ai'
      if (!intl) assert.equal(url.origin, 'https://gateway.qwenwork.cn')
      const id = intl ? 'qwenwork-intl' : 'qwenwork'
      switch (url.pathname) {
        case '/api/desktop/chat-modes':
          assert.equal(id, 'qwenwork-intl')
          assert.equal(init.headers.Authorization, `Bearer ${accounts.get(id).access}`)
          return Response.json({ catalog: [] })
        case '/api/v1/deviceToken/poll':
          return Response.json({ token: id, refresh_token: 'shared-fixture', user_id: 'same-user', expires_in: 3600 })
        case '/api/v1/adapter/user/account-context': {
          const expected = accounts.get(id)?.access ?? id
          assert.equal(init.headers.Authorization, `Bearer ${expected}`)
          return Response.json({ data: { user: { id: 'same-user', name: id }, plan: { name: id }, quota: { total: 10, used: 1 } } })
        }
        case '/api/v1/deviceToken/refresh':
          assert.deepEqual(JSON.parse(init.body), { refresh_token: 'shared-fixture', target: 'c', ...(intl ? { client_id: 'cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a', redirect_uri: 'qwenwork://' } : {}) })
          rotations.push(id)
          return Response.json({ token: `${id}-new`, refresh_token: `${id}-refresh`, expires_in: 3600 })
        case '/algo/api/v2/model/list':
          assert.equal(init.headers['Cosy-MachineId'], machines.get(id))
          return Response.json({ qwork: [{ key: `${id}-model`, enable: true }] })
        default: throw new Error(`Unexpected path ${url.pathname}`)
      }
    }
    for (const { auth } of plugins) {
      const id = auth.provider
      const intl = id === 'qwenwork-intl'
      const login = await auth.methods[0].authorize()
      const url = new URL(login.url)
      assert.equal(url.origin, `https://gateway.qwenwork.${intl ? 'ai' : 'cn'}`)
      assert.equal(url.searchParams.get('redirect_uri'), intl ? 'qwenwork://' : 'qwenwork-cn://')
      assert.equal(url.searchParams.get('client_id'), intl ? 'cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a' : 'e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb')
      machines.set(id, url.searchParams.get('machine_id'))
      const result = await login.callback()
      assert.equal(result.accountId, id)
      accounts.set(id, { ...result, type: 'oauth' })
    }
    for (const rotate of [false, true]) {
      for (const { auth, provider } of plugins) {
        const id = auth.provider
        if (rotate) accounts.get(id).expires = Date.now() - 1
        const models = await provider.models({ models: {} }, { auth: accounts.get(id) })
        assert.deepEqual(Object.keys(models), [`${id}-model`])
        assert.equal(models[`${id}-model`].providerID, id)
        assert.equal(accounts.get(id).access, rotate ? `${id}-new` : id)
        assert.equal((await auth.usage(() => accounts.get(id))).plan, id)
      }
    }
    assert.deepEqual(rotations.sort(), ['qwenwork', 'qwenwork-intl'])
  } finally { globalThis.fetch = original }
}
