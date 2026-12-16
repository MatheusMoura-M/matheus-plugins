import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const ler = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8')

test('formato e comandos falam a mesma língua', () => {
  const formato = ler('formato.md')
  for (const marca of ['🔴', '🟠', '🟡', '⚪', 'corrigir antes do merge', 'corrigir antes do próximo deploy']) assert.ok(formato.includes(marca), marca)
  for (const cmd of ['commands/revisar.md', 'commands/varrer.md']) {
    const texto = ler(cmd)
    assert.ok(texto.includes('${CLAUDE_PLUGIN_ROOT}/formato.md'), cmd)
    assert.ok(texto.includes('--conferir'), cmd)
    assert.match(texto, /leve.*medio.*forte/s, cmd)
  }
  // O gancho decide "achado alto" pelo texto do veredito.
  assert.match(ler('scripts/sozinho.mjs'), /corrigir antes do \(merge\|deploy\)/)
})
