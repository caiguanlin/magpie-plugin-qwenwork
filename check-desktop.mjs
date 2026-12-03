import assert from 'node:assert/strict'
import { QwenWorkIntlAuthPlugin } from './index.mjs'
import { anthropicRequest } from './qwenwork-desktop.mjs'

export async function checkDesktop() {
  const original = fetch, clock = Date.now
  const account = { type: 'oauth', access: 'fixture-access-a', refresh: 'fixture-refresh', uid: 'same-user', machineId: 'fixture', expires: Date.now() + 10_000_000 }
  let now = Date.now(), mints = 0, status = 200, lastBody, lastSignal, mode = 'plain', catalogueStatus = 200
  const requests = [], issued = new Map()
  const catalog = [
    { key: 'qwen4-max', format: 'anthropic/messages', enable: true, frontier: true, is_reasoning: true, is_vl: true, price_factor: 1.4, max_input_tokens: 1000000, i18n: { display_name: { en: 'Qwen4-Max' } } },
    { key: 'qwen3.8-max', format: 'openai/chat-completions', enable: true, frontier: true },
    { key: 'qwen3.8-max', format: 'openai/chat-completions', enable: true, frontier: true },
    { key: 'disabled', format: 'openai/chat-completions', enable: false, frontier: true },
    { key: 'tier', format: 'openai/chat-completions', enable: true, frontier: false },
    { key: 'unsupported', format: 'openai/responses', enable: true, frontier: true },
  ]
  const sse = events => {
    const bytes = new TextEncoder().encode(events.map(e => `event: ${e.type}\r\ndata: ${JSON.stringify(e)}\r\n\r\n`).join(''))
    return new Response(new ReadableStream({ start(c) { for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7)); c.close() } }))
  }
  try {
    Date.now = () => now
    globalThis.fetch = async (input, init = {}) => {
      const u = new URL(input)
      requests.push(u.pathname)
      assert.equal(init.redirect, u.pathname.startsWith('/algo/') ? undefined : 'error')
      if (u.pathname === '/algo/api/v2/model/list') return Response.json({ qwork: [{ key: 'qwork-auto', enable: true }] })
      if (u.pathname === '/api/desktop/chat-modes') {
        assert.equal(u.origin, 'https://gateway.qwenwork.ai')
        assert.equal(init.headers.Authorization, `Bearer ${account.access}`)
        return Response.json({ catalog }, { status: catalogueStatus })
      }
      if (u.pathname === '/api/desktop-sessions') {
        mints++
        const owner = init.headers.Authorization
        const old = issued.get(owner)
        assert.deepEqual(JSON.parse(init.body), old ? { session_id: old } : {})
        const id = old ?? `session-${mints}`
        issued.set(owner, id)
        return Response.json({ access_token: `maas-${id}`, base_url: 'https://models.example.invalid', expires_at_ms: now + 3_600_000, session_id: id, ttl_ms: 3_600_000 })
      }
      assert.equal(u.origin, 'https://models.example.invalid')
      assert.match(init.headers.Authorization, /^Bearer maas-session-/)
      lastBody = JSON.parse(init.body); lastSignal = init.signal
      if (status !== 200) return Response.json({ message: 'Bearer secret-must-not-leak' }, { status })
      if (u.pathname === '/v1/chat/completions') return Response.json({ choices: [{ message: { content: 'OPENAI_OK' } }] })
      assert.equal(u.pathname, '/v1/messages')
      if (mode === 'plain') return Response.json({ id: 'msg_1', type: 'message', content: [{ type: 'thinking', thinking: 'reason' }, { type: 'text', text: '你好' }, { type: 'tool_use', id: 'call_1', name: 'lookup', input: { q: 'x' } }], stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 5 } })
      const events = [
        { type: 'message_start', message: { id: 'msg_1', usage: { input_tokens: 10, cache_read_input_tokens: 5 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '你好' } },
        { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'call_1', name: 'lookup', input: {} } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"q":' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"x"}' } },
        { type: 'content_block_stop', index: 1 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 4 } },
      ]
      if (mode === 'stream') events.push({ type: 'message_stop' })
      return sse(events)
    }
    const p = await QwenWorkIntlAuthPlugin({ client: {} })
    const models = await p.provider.models({ models: {} }, { auth: account })
    assert.deepEqual(Object.keys(models), ['qwork-auto', 'qwen4-max', 'qwen3.8-max'])
    assert.equal(models['qwen4-max'].name, 'Qwen4-Max')
    assert.equal(models['qwen4-max'].free, false)
    assert.equal(models['qwen4-max'].rate, 1.4)
    assert.equal(models['qwen4-max'].capabilities.reasoning, true)
    const loader = await p.auth.loader(() => account)
    const ask = (options = {}) => loader.fetch(loader.baseURL + '/chat/completions', { body: JSON.stringify({ model: 'qwen4-max', messages: [{ role: 'user', content: 'hello' }], ...options }) })
    const [a, b] = await Promise.all([ask(), ask()])
    assert.equal(mints, 1, 'concurrent calls share one account session')
    const body = await a.json(); await b.body.cancel()
    assert.equal(body.choices[0].message.content, '你好')
    assert.equal(body.choices[0].message.reasoning_content, 'reason')
    assert.equal(body.choices[0].message.tool_calls[0].function.arguments, '{"q":"x"}')
    assert.equal(body.choices[0].finish_reason, 'tool_calls')
    assert.equal(body.usage.total_tokens, 19)
    const openai = await ask({ model: 'qwen3.8-max' })
    assert.equal((await openai.json()).choices[0].message.content, 'OPENAI_OK')
    assert.equal(lastBody.model, 'qwen3.8-max')
    mode = 'stream'
    const stream = await (await ask({ stream: true })).text()
    assert.match(stream, /你好/)
    assert.match(stream, /data: \[DONE\]/)
    const chunks = stream.split('\n\n').filter(l => l && !l.includes('[DONE]')).map(l => JSON.parse(l.slice(6)))
    const args = chunks.flatMap(c => c.choices[0].delta.tool_calls ?? []).map(c => c.function?.arguments ?? '').join('')
    assert.deepEqual(JSON.parse(args), { q: 'x' })
    assert.equal(chunks.at(-1).choices[0].finish_reason, 'tool_calls')
    assert.equal(chunks.at(-1).usage.total_tokens, 19)
    mode = 'truncated'
    await assert.rejects((await ask({ stream: true })).text(), /stream failed/)
    mode = 'stream'
    const canceled = await ask({ stream: true })
    await canceled.body.cancel()
    assert.equal(lastSignal.aborted, true)
    mode = 'plain'
    now += 3_590_000
    await (await ask()).body.cancel()
    assert.equal(mints, 2, 'expired session is renewed for the same server session id')
    status = 403
    const denied = await ask()
    assert.equal(denied.status, 403)
    assert.notEqual(denied.headers.get('X-Magpie-Sign-In'), 'expired')
    assert.doesNotMatch(await denied.text(), /secret-must-not-leak|sign-in lapsed/)
    status = 200
    account.access = 'fixture-access-b'
    await (await ask()).body.cancel()
    assert.equal(mints, 3, 'same uid with another credential gets an isolated session')
    catalogueStatus = 404
    assert.deepEqual(Object.keys(await p.provider.models({ models: {} }, { auth: account })), ['qwork-auto'])

    const request = anthropicRequest({ model: 'qwen4-max', max_tokens: 90, messages: [
      { role: 'system', content: 'host instructions' },
      { role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] },
      { role: 'assistant', content: '', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }] },
      { role: 'tool', tool_call_id: 'call_1', content: 'result' },
    ], tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }], tool_choice: 'required', parallel_tool_calls: false })
    assert.equal(request.system[0].text, 'host instructions')
    assert.equal(request.messages[0].content[0].source.type, 'base64')
    assert.equal(request.messages[1].content[0].type, 'tool_use')
    assert.equal(request.messages[1].content.length, 1, 'tool-only assistant messages do not emit empty text blocks')
    assert.equal(request.messages[2].content[0].tool_use_id, 'call_1')
    assert.deepEqual(request.tool_choice, { type: 'any', disable_parallel_tool_use: true })
    assert.equal(request.max_tokens, 90)
    assert.equal(request.tools[0].input_schema.type, 'object')
    assert.ok(!requests.includes('/algo/api/v2/service/pro/sse/agent_chat_generation'), 'designated models never use the legacy chat endpoint')
  } finally { globalThis.fetch = original; Date.now = clock }
}
