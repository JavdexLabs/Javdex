import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { STARTUP_PASSWORD_FILENAME, StartupPassword } from './startupPassword'

const originalPassword = '中文 启动密码 1'
const replacement = '本地 启动密码 2'

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'javdex-startup-password-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return { root, file: path.join(root, STARTUP_PASSWORD_FILENAME) }
}

test('first enable, change and disable require the right credentials and survive restart', async t => {
  const { root, file } = fixture(t)
  const first = new StartupPassword(root)
  assert.equal(first.isLocked, false)
  assert.deepEqual(await first.settings({ action: 'status' }), { enabled: false })
  await assert.rejects(first.settings({ action: 'enable', password: 'short', confirmation: 'short' }), /长度/)
  await assert.rejects(first.settings({ action: 'enable', password: originalPassword, confirmation: replacement }), /不一致/)
  await first.settings({ action: 'enable', password: originalPassword, confirmation: originalPassword })
  assert.equal(first.isLocked, false)
  assert.ok(!fs.readFileSync(file, 'utf8').includes(originalPassword))
  const restarted = new StartupPassword(root)
  assert.equal(restarted.isLocked, true)
  await assert.rejects(restarted.settings({ action: 'status' }), /解锁/)
  assert.equal((await restarted.unlock(originalPassword)).outcome, 'accepted')
  await assert.rejects(restarted.settings({ action: 'disable', currentPassword: 'incorrect' }), /密码有误/)
  await restarted.settings({ action: 'change', currentPassword: originalPassword, password: replacement, confirmation: replacement })
  restarted.lock()
  assert.equal((await restarted.unlock(originalPassword)).outcome, 'incorrect')
  assert.equal((await restarted.unlock(replacement)).outcome, 'accepted')
  assert.deepEqual(await restarted.settings({ action: 'disable', currentPassword: replacement }), { enabled: false })
  assert.equal(fs.existsSync(file), false)
  assert.equal(new StartupPassword(root).isLocked, false)
})

test('failure limit survives restart and clears on a successful attempt', async t => {
  const { root } = fixture(t)
  let now = 100_000
  const password = new StartupPassword(root, () => now)
  await password.settings({ action: 'enable', password: originalPassword, confirmation: originalPassword })
  password.lock()
  for (let index = 1; index <= 5; index++) {
    assert.deepEqual(await password.unlock('incorrect'), {
      outcome: 'incorrect',
      retryAt: index === 5 ? 130_000 : 0
    })
  }
  const restarted = new StartupPassword(root, () => now)
  assert.deepEqual(restarted.unlockStatus(), { available: true, retryAt: 130_000 })
  assert.deepEqual(await restarted.unlock(originalPassword), { outcome: 'wait', retryAt: 130_000 })
  now += 30_000
  assert.deepEqual(await restarted.unlock('incorrect'), { outcome: 'incorrect', retryAt: 160_000 })
  now += 30_000
  assert.deepEqual(await restarted.unlock(originalPassword), { outcome: 'accepted', retryAt: 0 })
  restarted.lock()
  assert.deepEqual(await restarted.unlock('incorrect'), { outcome: 'incorrect', retryAt: 0 })
})

test('closing invalidates an unfinished operation and damaged configuration stays locked', async t => {
  const { root, file } = fixture(t)
  const password = new StartupPassword(root)
  const pending = password.settings({ action: 'enable', password: originalPassword, confirmation: originalPassword })
  password.lock()
  await assert.rejects(pending, /窗口已关闭/)
  assert.equal(fs.existsSync(file), false)
  await password.settings({ action: 'enable', password: originalPassword, confirmation: originalPassword })
  password.lock()
  const unlocking = password.unlock(originalPassword)
  await assert.rejects(password.unlock(originalPassword), /正在验证/)
  password.lock()
  await assert.rejects(unlocking, /窗口已关闭/)
  assert.equal(password.isLocked, true)
  fs.writeFileSync(file, '{')
  const damaged = new StartupPassword(root)
  assert.equal(damaged.isLocked, true)
  assert.deepEqual(damaged.unlockStatus(), { available: false, retryAt: 0 })
  await assert.rejects(damaged.unlock(originalPassword), /无法读取/)
  fs.unlinkSync(file)
  assert.equal(new StartupPassword(root).isLocked, false)
})
