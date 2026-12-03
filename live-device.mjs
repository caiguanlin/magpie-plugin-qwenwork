// Live international device-flow smoke test. Credentials stay in this process.
import assert from 'node:assert/strict'
import { QwenWorkIntlAuthPlugin } from './index.mjs'

let account
const plugin = await QwenWorkIntlAuthPlugin({ client: { auth: { set: async ({ body }) => { account = body } } } })
const login = await plugin.auth.methods[0].authorize()
console.log(login.url)
const result = await login.callback()
assert.equal(result.type, 'success', 'Device authorization failed')
account = { ...result, type: 'oauth' }
const getAccount = () => account
const catalog = await plugin.provider.models({ models: {} }, { auth: account })
const model = process.argv[2] ?? (Object.hasOwn(catalog, 'flash') ? 'flash' : Object.keys(catalog)[0])
assert.ok(model, 'The account returned no models')
assert.ok(catalog[model], 'The requested model is not in this account catalogue')
console.log(`PASS catalog (${Object.keys(catalog).length} models), testing ${model}`)
const quota = await plugin.auth.usage(getAccount)
assert.ok(quota.windows?.length, quota.error ?? 'Missing credits')
console.log('PASS credits')
const loader = await plugin.auth.loader(getAccount)
async function ask(prompt, options) {
  const res = await loader.fetch(loader.baseURL + '/chat/completions', {
    body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], max_tokens: 256, ...options }),
    signal: AbortSignal.timeout(120_000),
  })
  assert.equal(res.status, 200, `Chat returned HTTP ${res.status}`)
  return res
}
const plain = await (await ask('Reply with OK.')).json()
assert.ok(plain.choices[0].message.content?.trim())
console.log('PASS chat')
const stream = await (await ask('Reply with OK.', { stream: true })).text()
assert.match(stream, /chat\.completion\.chunk/)
assert.match(stream, /data: \[DONE\]/)
console.log('PASS streaming')
const tool = { type: 'function', function: { name: 'get_project_files', description: 'List the project files', parameters: { type: 'object', properties: {} } } }
const called = await (await ask('Call get_project_files now. Use the tool to list files.', { tools: [tool], tool_choice: 'auto' })).json()
const message = called.choices[0].message
assert.ok(message.tool_calls?.some(call => call.function?.name === tool.function.name))
assert.doesNotMatch(message.content ?? '', /<tool_call>/)
console.log('PASS structured tool call')
