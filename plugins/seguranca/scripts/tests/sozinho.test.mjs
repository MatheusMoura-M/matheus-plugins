import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { montarFixture } from './fixture.mjs'
import { pathSoComGitENode } from './ambiente.mjs'

const SCRIPT = fileURLToPath(new URL('../sozinho.mjs', import.meta.url))
const PREPARAR = fileURLToPath(new URL('../preparar.mjs', import.meta.url))

// `claude -p` falso: conta as chamadas e grava o relatório que o comando gravaria.
function claudeFalso(dir) {
  const bin = join(dir, 'claude-falso.mjs')
  writeFileSync(bin, `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
appendFileSync(process.env.FAKE_CONTADOR, 'x')
writeFileSync(process.env.FAKE_ARGS, JSON.stringify(process.argv.slice(2)))
const r = spawnSync('node', [${JSON.stringify(PREPARAR)}, 'leve', 'HEAD~1'], { encoding: 'utf8' })
if (r.status === 0) {
  const json = JSON.parse(r.stdout)
  if (!json.parar) writeFileSync(json.relatorio, '**Veredito:** ' + process.env.FAKE_VEREDITO + '\\n')
}
`)
  chmodSync(bin, 0o755)
  return bin
}

function ambiente(veredito = 'corrigir antes do merge') {
  const dir = mkdtempSync(join(tmpdir(), 'seguranca-sozinho-'))
  const raiz = montarFixture(join(dir, 'repo'))
  const contador = join(dir, 'contador')
  writeFileSync(contador, '')
  const env = { ...process.env, SEGURANCA_GANCHO_CLAUDE: '1', SEGURANCA_CLAUDE: claudeFalso(dir), FAKE_CONTADOR: contador, FAKE_VEREDITO: veredito, FAKE_ARGS: join(dir, 'args.json') }
  return { dir, raiz, env, chamadas: () => readFileSync(contador, 'utf8').length, args: () => JSON.parse(readFileSync(env.FAKE_ARGS, 'utf8')) }
}

function gancho(raiz, env, command) {
  const r = spawnSync('node', [SCRIPT, '--gancho-claude'], {
    cwd: raiz,
    env,
    encoding: 'utf8',
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: raiz }),
  })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim() ? JSON.parse(r.stdout) : null
}

test('gancho do Claude: git push revisa, avisa o achado alto sem bloquear e não repete no mesmo sha', () => {
  const { raiz, env, chamadas, args } = ambiente()
  assert.equal(gancho(raiz, env, 'ls -la'), null)
  assert.equal(chamadas(), 0)

  const saida = gancho(raiz, env, 'git push -u origin minha-branch')
  assert.equal(chamadas(), 1)
  // a sessão sem ninguém olhando só roda o script do plugin, nunca qualquer `node`
  assert.ok(args().includes(`Bash(node "${PREPARAR}":*)`), args().join(' '))
  assert.ok(!args().includes('Bash(node:*)'))
  assert.match(saida.systemMessage, /gravidade alta/)
  assert.match(saida.systemMessage, /\.seguranca\/\d{4}-\d{2}-\d{2}-[0-9a-f]{7}-revisao-leve\.md/)
  assert.equal(saida.hookSpecificOutput.hookEventName, 'PreToolUse')
  assert.equal(saida.hookSpecificOutput.permissionDecision, undefined)

  assert.equal(gancho(raiz, env, 'gh pr create -B main -t x'), null)
  assert.equal(chamadas(), 1)
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: raiz, encoding: 'utf8' }), '')
})

test('gancho do Claude vem desligado: sem SEGURANCA_GANCHO_CLAUDE=1, o git push não chama o claude', () => {
  const { raiz, env, chamadas } = ambiente()
  for (const valor of [undefined, '', '0']) {
    if (valor === undefined) delete env.SEGURANCA_GANCHO_CLAUDE
    else env.SEGURANCA_GANCHO_CLAUDE = valor
    assert.equal(gancho(raiz, env, 'git push -u origin minha-branch'), null)
  }
  assert.equal(chamadas(), 0)
})

test('gancho do Claude: sem achado alto só informa', () => {
  const { raiz, env } = ambiente('pode seguir')
  const saida = gancho(raiz, env, 'cd x && gh pr create --fill')
  assert.match(saida.systemMessage, /sem achado alto/)
  assert.equal(saida.hookSpecificOutput, undefined)
})

test('gancho do Claude: claude ausente não trava e tenta de novo no próximo push', () => {
  const { raiz, env } = ambiente()
  env.SEGURANCA_CLAUDE = join(raiz, 'nao-existe')
  assert.match(gancho(raiz, env, 'git push').systemMessage, /não rodou/)
  assert.match(gancho(raiz, env, 'git push').systemMessage, /não rodou/)
})

test('gancho do Claude: revisão que não chega ao preparo não vira "sem achado" no cache', () => {
  const { raiz, env, chamadas } = ambiente()
  const vazio = join(raiz, '..', 'claude-que-nada-faz.mjs')
  writeFileSync(vazio, "#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs'\nappendFileSync(process.env.FAKE_CONTADOR, 'x')\n")
  chmodSync(vazio, 0o755)
  env.SEGURANCA_CLAUDE = vazio
  assert.match(gancho(raiz, env, 'git push').systemMessage, /não chegou ao preparo/)
  assert.match(gancho(raiz, env, 'git push').systemMessage, /não chegou ao preparo/)
  assert.equal(chamadas(), 2)
})

test('ligar põe o pre-push, o git push o roda sem terminal e --no-verify pula; desligar tira', () => {
  const { raiz, env, chamadas } = ambiente()
  const remoto = mkdtempSync(join(tmpdir(), 'seguranca-remoto-'))
  execFileSync('git', ['init', '-q', '--bare', remoto])
  execFileSync('git', ['remote', 'add', 'origin', remoto], { cwd: raiz })

  const ligar = spawnSync('node', [SCRIPT, '--ligar'], { cwd: raiz, env, encoding: 'utf8' })
  assert.equal(ligar.status, 0, ligar.stderr)
  const gancho = join(raiz, '.git/hooks/pre-push')
  assert.match(readFileSync(gancho, 'utf8'), /seguranca:pre-push/)

  const semVerificar = spawnSync('git', ['push', '-q', '--no-verify', 'origin', 'HEAD:refs/heads/a'], { cwd: raiz, env, encoding: 'utf8' })
  assert.equal(semVerificar.status, 0, semVerificar.stderr)
  assert.equal(chamadas(), 0)

  // stdin fechado e sem /dev/tty utilizável num teste: avisa e segue.
  const push = spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/b'], { cwd: raiz, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  assert.equal(push.status, 0, push.stderr)
  assert.equal(chamadas(), 1)
  assert.match(push.stderr, /gravidade alta/)

  const desligar = spawnSync('node', [SCRIPT, '--desligar'], { cwd: raiz, env, encoding: 'utf8' })
  assert.equal(desligar.status, 0, desligar.stderr)
  assert.ok(!existsSync(gancho))
})

test('ligar não mexe em pre-push de outra origem', () => {
  const { raiz, env } = ambiente()
  mkdirSync(join(raiz, '.git/hooks'), { recursive: true })
  writeFileSync(join(raiz, '.git/hooks/pre-push'), '#!/bin/sh\necho meu\n')
  const r = spawnSync('node', [SCRIPT, '--ligar'], { cwd: raiz, env, encoding: 'utf8' })
  assert.equal(r.status, 2)
  assert.match(r.stderr, /não é deste plugin/)
  assert.equal(readFileSync(join(raiz, '.git/hooks/pre-push'), 'utf8'), '#!/bin/sh\necho meu\n')
})

test('preparar sem gitleaks segue com a triagem e diz que pulou', () => {
  const dir = mkdtempSync(join(tmpdir(), 'seguranca-path-'))
  const raiz = montarFixture(join(dir, 'repo'))
  const { path, node } = pathSoComGitENode()
  const r = spawnSync(node, [PREPARAR, 'HEAD~1'], { cwd: raiz, encoding: 'utf8', env: { ...process.env, PATH: path } })
  assert.equal(r.status, 0, r.stderr)
  const json = JSON.parse(r.stdout)
  assert.equal(json.parar, false)
  assert.match(json.gitleaks, /^pulou/)
  assert.deepEqual(json.segredos, [])
})

test('pre-push ligado numa worktree vale no clone principal, com o script do plugin gravado', () => {
  const { dir, raiz, env, chamadas, args } = ambiente()
  const remoto = mkdtempSync(join(tmpdir(), 'seguranca-remoto-'))
  execFileSync('git', ['init', '-q', '--bare', remoto])
  execFileSync('git', ['remote', 'add', 'origin', remoto], { cwd: raiz })
  const wt = join(dir, 'wt')
  execFileSync('git', ['worktree', 'add', '-q', wt, '-b', 'outra'], { cwd: raiz })

  const ligar = spawnSync('node', [SCRIPT, '--ligar'], { cwd: wt, env, encoding: 'utf8' })
  assert.equal(ligar.status, 0, ligar.stderr)
  const push = spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/c'], { cwd: raiz, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  assert.equal(push.status, 0, push.stderr)
  assert.equal(chamadas(), 1)
  assert.ok(args().includes(`Bash(node "${PREPARAR}":*)`), args().join(' '))

  // sem a cópia (apagada à mão), o gancho sai 0 e o push segue
  execFileSync('git', ['worktree', 'remove', '--force', wt], { cwd: raiz })
  rmSync(join(raiz, '.git/seguranca/pre-push.mjs'), { force: true })
  const semCopia = spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/d'], { cwd: raiz, env, encoding: 'utf8' })
  assert.equal(semCopia.status, 0, semCopia.stderr)
})
