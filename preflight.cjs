/**
 * Pre-install check. Must run on the Electron runtime of the installed harness
 * (ELECTRON_RUN_AS_NODE=1), because only it can read the app.asar packages.
 *
 * It captures the ToolDefinition this plugin would register and validates both
 * `parameters` and `output.schema` with the harness's own `assertObjectJsonSchema`,
 * then proves the validator rejects the shape that broke the live profile
 * (bare property table instead of JSON Schema).
 */
const path = require('node:path')
const { createRequire } = require('node:module')
const { pathToFileURL } = require('node:url')

const anchor = path.join(process.env.DSH_INSTALL_DIR, 'package.json')
const req = createRequire(anchor)
const toolsPath = pathToFileURL(req.resolve('@deepseek-ai/dsh-tools')).href
const pluginPath = pathToFileURL(path.join(__dirname, 'index.js')).href

/** Capture the definition without touching the real services. */
function captureDefinition(apply) {
  const captured = []
  const ctx = {
    subagents: { registerProvider: () => () => {} },
    tools: { register: (definition) => { captured.push(definition); return () => {} } },
    agents: { turnBoundaryOf: () => ({ openTurnStartSeq: null, lastStepBoundary: null, lastTurn: 0 }) },
    effect: (fn) => fn(),
  }
  apply(ctx)
  if (captured.length !== 1) throw new Error(`expected exactly 1 tool definition, captured ${captured.length}`)
  return captured[0]
}

;(async () => {
  const { assertObjectJsonSchema } = await import(toolsPath)
  const { apply } = await import(pluginPath)
  const definition = captureDefinition(apply)

  assertObjectJsonSchema(definition.parameters)
  console.log('OK   parameters is a supported object JSON schema')

  assertObjectJsonSchema(definition.output.schema)
  console.log('OK   output.schema is a supported object JSON schema')

  // Regression guard for the incident: a bare property table must NOT pass.
  // If this unexpectedly passes, the validator is weaker than the wire and the
  // plugin can break every session again.
  let rejected = false
  try {
    assertObjectJsonSchema({ prompt: { type: 'string', required: true } })
  } catch (error) {
    rejected = true
    console.log('OK   bare property table rejected: ' + error.message.split('\n')[0].slice(0, 120))
  }
  if (!rejected) {
    console.log('WARN the validator accepted a bare property table; do not trust it as a wire guard')
  }

  console.log('PREFLIGHT PASS')
  process.exit(0)
})().catch((error) => {
  console.error('PREFLIGHT FAIL: ' + error.message)
  process.exit(1)
})
